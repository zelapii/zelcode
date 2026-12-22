/** A minimal MCP server over stdio, used by the MCP client tests. */

const send = (message: unknown) => {
  process.stdout.write(`${JSON.stringify(message)}\n`);
};

const decoder = new TextDecoder();
let buffer = "";

for await (const chunk of Bun.stdin.stream()) {
  buffer += decoder.decode(chunk, { stream: true });
  let newline: number;
  while ((newline = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    const message = JSON.parse(line) as {
      id?: number;
      method?: string;
      params?: { name?: string; arguments?: { text?: string } };
    };
    switch (message.method) {
      case "initialize":
        send({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "fixture", version: "1.0.0" },
          },
        });
        break;
      case "notifications/initialized":
        break;
      case "tools/list":
        send({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            tools: [
              {
                name: "echo",
                description: "Echo the text back.",
                inputSchema: {
                  type: "object",
                  properties: { text: { type: "string" } },
                  required: ["text"],
                },
              },
            ],
          },
        });
        break;
      case "tools/call":
        send({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            content: [{ type: "text", text: `echo: ${message.params?.arguments?.text ?? ""}` }],
          },
        });
        break;
      default:
        if (message.id !== undefined) {
          send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "method not found" } });
        }
    }
  }
}
