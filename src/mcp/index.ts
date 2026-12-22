import { registerTool } from "../agent/tools.ts";
import type { McpConfig } from "../settings.ts";
import { McpClient, McpHttpClient, type McpToolClient } from "./client.ts";

export interface McpConnection {
  name: string;
  tools: string[];
}

export interface McpRuntime {
  connections: McpConnection[];
  toolCount: number;
  close: () => void;
}

export type McpNotice = (level: "info" | "error", message: string) => void;

/** Model-facing tool name; OpenAI function names allow only `[a-zA-Z0-9_-]`. */
export function mcpToolName(server: string, tool: string): string {
  return `${server}__${tool}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
}

/**
 * Connect every configured MCP server, register its tools with the agent, and
 * return a handle that closes them all.
 *
 * A server that fails to start is reported and skipped; the rest still load.
 */
export async function connectMcpServers(
  servers: Record<string, McpConfig>,
  onNotice: McpNotice,
): Promise<McpRuntime> {
  const connections: McpConnection[] = [];
  const clients: McpToolClient[] = [];
  let toolCount = 0;

  for (const [name, config] of Object.entries(servers)) {
    if (config.enabled === false) continue;
    try {
      let client: McpToolClient;
      if (config.type === "remote") {
        client = await McpHttpClient.connect(name, config.url, config.headers);
      } else {
        const [command, ...args] = config.command;
        if (!command) {
          onNotice("error", `mcp ${name}: command is empty`);
          continue;
        }
        client = await McpClient.connect(name, {
          command,
          args,
          env: config.environment,
          cwd: config.cwd,
        });
      }
      clients.push(client);
      const tools = await client.listTools();
      for (const tool of tools) {
        const toolName = mcpToolName(name, tool.name);
        registerTool({
          name: toolName,
          readOnly: false,
          definition: {
            type: "function",
            function: {
              name: toolName,
              description: tool.description ?? `MCP tool "${tool.name}" from server "${name}"`,
              parameters: tool.inputSchema ?? { type: "object", properties: {} },
            },
          },
          execute: (args) => client.callTool(tool.name, args),
        });
      }
      connections.push({ name, tools: tools.map((tool) => tool.name) });
      toolCount += tools.length;
      onNotice("info", `mcp ${name}: ${tools.length} tool${tools.length === 1 ? "" : "s"}`);
    } catch (error) {
      onNotice("error", `mcp ${name}: ${(error as Error).message}`);
    }
  }

  return {
    connections,
    toolCount,
    close: () => {
      for (const client of clients) client.close();
    },
  };
}
