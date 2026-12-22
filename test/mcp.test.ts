import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { executeTool, findTool } from "../src/agent/tools.ts";
import { connectMcpServers, mcpToolName } from "../src/mcp/index.ts";

const fixture = join(import.meta.dir, "fixtures", "mcp-server.ts");

describe("MCP", () => {
  test("tool names are sanitized for the model API", () => {
    expect(mcpToolName("my server", "do.thing")).toBe("my_server__do_thing");
    expect(mcpToolName("s", "x".repeat(80)).length).toBe(64);
  });

  test("connects, lists tools and calls them through the agent registry", async () => {
    const notices: string[] = [];
    const runtime = await connectMcpServers(
      { fixture: { type: "local", command: ["bun", fixture] } },
      (level, message) => notices.push(`${level}: ${message}`),
    );
    try {
      expect(runtime.connections).toEqual([{ name: "fixture", tools: ["echo"] }]);
      expect(runtime.toolCount).toBe(1);
      expect(notices).toEqual(["info: mcp fixture: 1 tool"]);

      const tool = findTool("fixture__echo");
      expect(tool?.definition.function.description).toBe("Echo the text back.");

      const result = await executeTool("fixture__echo", JSON.stringify({ text: "hi" }), {
        cwd: process.cwd(),
      });
      expect(result).toEqual({ ok: true, output: "echo: hi" });
    } finally {
      runtime.close();
    }
  });

  test("a broken server is reported, not thrown", async () => {
    const notices: { level: string; message: string }[] = [];
    const runtime = await connectMcpServers(
      { broken: { type: "local", command: ["zelcode-definitely-not-a-command"] } },
      (level, message) => notices.push({ level, message }),
    );
    try {
      expect(runtime.connections).toEqual([]);
      expect(notices).toHaveLength(1);
      expect(notices[0]!.level).toBe("error");
      expect(notices[0]!.message).toContain("broken");
    } finally {
      runtime.close();
    }
  });
});

describe("remote MCP", () => {
  test("connects over Streamable HTTP, keeps the session id, and reads SSE replies", async () => {
    let sawSessionHeader = false;
    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        const message = (await request.json()) as {
          id?: number;
          method?: string;
          params?: { arguments?: { text?: string } };
        };
        if (message.method === "initialize") {
          return Response.json(
            {
              jsonrpc: "2.0",
              id: message.id,
              result: {
                protocolVersion: "2025-06-18",
                capabilities: { tools: {} },
                serverInfo: { name: "remote", version: "1.0.0" },
              },
            },
            { headers: { "mcp-session-id": "sess-1" } },
          );
        }
        if (message.method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        if (message.method === "tools/list") {
          sawSessionHeader = request.headers.get("mcp-session-id") === "sess-1";
          return Response.json({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              tools: [
                {
                  name: "shout",
                  description: "Shout the text.",
                  inputSchema: { type: "object", properties: { text: { type: "string" } } },
                },
              ],
            },
          });
        }
        if (message.method === "tools/call") {
          const payload = JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: { content: [{ type: "text", text: `SHOUT: ${message.params?.arguments?.text ?? ""}` }] },
          });
          return new Response(`event: message\ndata: ${payload}\n\n`, {
            headers: { "content-type": "text/event-stream" },
          });
        }
        return new Response("not found", { status: 404 });
      },
    });

    try {
      const runtime = await connectMcpServers(
        { remote: { type: "remote", url: `http://127.0.0.1:${server.port}/mcp` } },
        () => {},
      );
      try {
        expect(runtime.connections).toEqual([{ name: "remote", tools: ["shout"] }]);
        expect(sawSessionHeader).toBe(true);
        const result = await executeTool("remote__shout", JSON.stringify({ text: "hi" }), {
          cwd: process.cwd(),
        });
        expect(result).toEqual({ ok: true, output: "SHOUT: hi" });
      } finally {
        runtime.close();
      }
    } finally {
      server.stop(true);
    }
  });
});
