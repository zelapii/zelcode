import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "../src/config.ts";
import { runServer } from "../src/server.ts";

let home: string;
let previousHome: string | undefined;
let gateway: ReturnType<typeof Bun.serve>;
let server: ReturnType<typeof Bun.serve>;
let base: string;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "zelcode-serve-"));
  previousHome = process.env.ZELCODE_HOME;
  process.env.ZELCODE_HOME = home;

  gateway = Bun.serve({
    port: 0,
    fetch: async (request) => {
      if (new URL(request.url).pathname !== "/v1/chat/completions") {
        return new Response("not found", { status: 404 });
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(
            encoder.encode(
              'data: {"choices":[{"delta":{"content":"hello from the server"}}]}\n\n' +
                'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n' +
                "data: [DONE]\n\n",
            ),
          );
          controller.close();
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    },
  });

  const config = {
    ...parseArgs([], { ZELAPI_BASE_URL: `http://127.0.0.1:${gateway.port}/v1` }, { onboarded: true }),
    port: 0,
  };
  server = await runServer(config);
  base = `http://127.0.0.1:${server.port}`;
});

afterAll(async () => {
  server.stop(true);
  gateway.stop(true);
  if (previousHome === undefined) delete process.env.ZELCODE_HOME;
  else process.env.ZELCODE_HOME = previousHome;
  await rm(home, { recursive: true, force: true });
});

describe("zelcode serve", () => {
  test("health reports the app", async () => {
    const response = await fetch(`${base}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, name: "zelcode" });
  });

  test("unknown routes are 404 JSON", async () => {
    const response = await fetch(`${base}/nope`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not found" });
  });

  test("a turn runs, answers, and is saved as a session", async () => {
    const response = await fetch(`${base}/api/turn`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "say hi" }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { session_id: string; text: string };
    expect(body.text).toBe("hello from the server");
    expect(body.session_id).toBeString();

    const saved = await fetch(`${base}/api/sessions/${body.session_id}`);
    expect(saved.status).toBe(200);
    const session = (await saved.json()) as { history: { role: string }[] };
    expect(session.history.some((message) => message.role === "user")).toBe(true);

    const list = (await (await fetch(`${base}/api/sessions`)).json()) as { id: string }[];
    expect(list.map((item) => item.id)).toContain(body.session_id);
  });

  test("a turn without a prompt is rejected", async () => {
    const response = await fetch(`${base}/api/turn`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(response.status).toBe(400);
  });

  test("sessions can be deleted", async () => {
    const created = await fetch(`${base}/api/turn`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "one more" }),
    });
    const { session_id } = (await created.json()) as { session_id: string };
    const deleted = await fetch(`${base}/api/sessions/${session_id}`, { method: "DELETE" });
    expect(await deleted.json()).toEqual({ ok: true });
    expect((await fetch(`${base}/api/sessions/${session_id}`)).status).toBe(404);
  });
});
