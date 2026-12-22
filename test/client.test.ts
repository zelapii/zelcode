import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ZelClient } from "../src/api/client.ts";
import { ApiError } from "../src/api/types.ts";

let server: ReturnType<typeof Bun.serve>;
let baseUrl: string;
let lastAuth: string | null = null;
let lastBody: Record<string, unknown> | null = null;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      lastAuth = request.headers.get("authorization");
      const url = new URL(request.url);
      if (url.pathname === "/v1/models") {
        if (lastAuth === "Bearer nope") {
          return Response.json({ error: { message: "invalid api key" } }, { status: 401 });
        }
        return Response.json({ object: "list", data: [{ id: "model-a" }, { id: "model-b" }] });
      }
      if (url.pathname === "/v1/chat/completions") {
        lastBody = (await request.json()) as Record<string, unknown>;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const encoder = new TextEncoder();
            const send = (data: unknown) =>
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
            send({ choices: [{ delta: { content: "Hel" }, finish_reason: null }] });
            send({ choices: [{ delta: { content: "lo!" }, finish_reason: null }] });
            send({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: "call_1", function: { name: "bash", arguments: '{"comm' } },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            });
            send({
              choices: [
                {
                  delta: { tool_calls: [{ index: 0, function: { arguments: 'and":"ls"}' } }] },
                  finish_reason: "tool_calls",
                },
              ],
            });
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          },
        });
        return new Response(stream, { headers: { "content-type": "text/event-stream" } });
      }
      return new Response("not found", { status: 404 });
    },
  });
  baseUrl = `http://localhost:${server.port}/v1`;
});

afterAll(() => {
  server.stop(true);
});

describe("ZelClient", () => {
  test("lists models from /v1/models", async () => {
    const client = new ZelClient({ baseUrl });
    const models = await client.listModels();
    expect(models.map((m) => m.id)).toEqual(["model-a", "model-b"]);
    expect(lastAuth).toBe("Bearer zelapi");
  });

  test("sends the configured key and surfaces API errors", async () => {
    const client = new ZelClient({ baseUrl, apiKey: "nope" });
    const failure = client.listModels();
    await expect(failure).rejects.toBeInstanceOf(ApiError);
    await expect(failure).rejects.toMatchObject({ status: 401, message: "invalid api key" });
  });

  test("a request timeout aborts and is reported", async () => {
    const slow = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) });
    try {
      const client = new ZelClient({
        baseUrl: `http://localhost:${slow.port}/v1`,
        timeoutMs: 50,
        retries: 0,
      });
      await expect(client.listModels()).rejects.toMatchObject({ status: 408 });
    } finally {
      slow.stop(true);
    }
  });

  test("streams content and accumulates tool-call deltas", async () => {
    const client = new ZelClient({ baseUrl });
    const deltas: string[] = [];
    const result = await client.streamChat(
      { model: "model-a", messages: [{ role: "user", content: "hi" }] },
      { onContent: (text) => deltas.push(text) },
    );
    expect(deltas).toEqual(["Hel", "lo!"]);
    expect(result.content).toBe("Hello!");
    expect(result.toolCalls).toEqual([
      { id: "call_1", type: "function", function: { name: "bash", arguments: '{"command":"ls"}' } },
    ]);
    expect(result.finishReason).toBe("tool_calls");
    expect(lastBody?.stream).toBe(true);
    expect(lastBody?.model).toBe("model-a");
  });
});

describe("ZelClient retries", () => {
  test("retries transient 5xx failures", async () => {
    let failures = 2;
    let calls = 0;
    const flaky = Bun.serve({
      port: 0,
      fetch: () => {
        calls++;
        if (failures-- > 0) return new Response("boom", { status: 500 });
        return Response.json({ object: "list", data: [{ id: "m" }] });
      },
    });
    try {
      const client = new ZelClient({
        baseUrl: `http://localhost:${flaky.port}/v1`,
        retries: 4,
        retryDelayMs: 5,
      });
      const models = await client.listModels();
      expect(models.map((m) => m.id)).toEqual(["m"]);
      expect(calls).toBe(3);
    } finally {
      flaky.stop(true);
    }
  });

  test("does not retry a client error", async () => {
    let calls = 0;
    const strict = Bun.serve({
      port: 0,
      fetch: () => {
        calls++;
        return Response.json({ error: { message: "bad request" } }, { status: 400 });
      },
    });
    try {
      const client = new ZelClient({
        baseUrl: `http://localhost:${strict.port}/v1`,
        retries: 4,
        retryDelayMs: 5,
      });
      await expect(client.listModels()).rejects.toMatchObject({ status: 400 });
      expect(calls).toBe(1);
    } finally {
      strict.stop(true);
    }
  });

  test("retries a stream that failed before any output, reporting each attempt", async () => {
    let calls = 0;
    const flaky = Bun.serve({
      port: 0,
      fetch: () => {
        calls++;
        if (calls === 1) return new Response("upstream down", { status: 503 });
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const encoder = new TextEncoder();
            controller.enqueue(
              encoder.encode(
                'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n',
              ),
            );
            controller.close();
          },
        });
        return new Response(stream, { headers: { "content-type": "text/event-stream" } });
      },
    });
    try {
      const client = new ZelClient({
        baseUrl: `http://localhost:${flaky.port}/v1`,
        retries: 2,
        retryDelayMs: 5,
      });
      const retries: number[] = [];
      const result = await client.streamChat(
        { model: "m", messages: [{ role: "user", content: "hi" }] },
        { onRetry: (attempt) => retries.push(attempt) },
      );
      expect(result.content).toBe("hi");
      expect(retries).toEqual([1]);
      expect(calls).toBe(2);
    } finally {
      flaky.stop(true);
    }
  });
});
