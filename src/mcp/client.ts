import type { Subprocess } from "bun";
import { SseParser } from "../api/sse.ts";
import type { ToolResult } from "../agent/tools.ts";

/** What the client needs to spawn one server. */
export interface McpSpawnConfig {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string };
}

const PROTOCOL_VERSION = "2025-06-18";
const CLIENT_INFO = { name: "zelcode", version: "0.1.0" };

/**
 * A Model Context Protocol server spoken to over stdio: newline-delimited
 * JSON-RPC 2.0 on the child's stdin/stdout.
 *
 * Only the client side is implemented (initialize, tools/list, tools/call);
 * server requests are answered with "method not found".
 */
export class McpClient {
  readonly name: string;
  private readonly proc: Subprocess<"pipe", "pipe", "pipe">;
  private readonly pending = new Map<number, Pending>();
  private buffer = "";
  private nextId = 1;
  private closed = false;
  private stderrTail = "";

  private constructor(name: string, proc: Subprocess<"pipe", "pipe", "pipe">) {
    this.name = name;
    this.proc = proc;
    void this.readLoop();
    void this.drainStderr();
  }

  /** Spawn the server and complete the initialize handshake. */
  static async connect(
    name: string,
    config: McpSpawnConfig,
    timeoutMs = 15_000,
  ): Promise<McpClient> {
    const proc = Bun.spawn([config.command, ...(config.args ?? [])], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      cwd: config.cwd,
      env: { ...process.env, ...config.env },
    });
    const client = new McpClient(name, proc);
    try {
      await client.request(
        "initialize",
        {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: CLIENT_INFO,
        },
        timeoutMs,
      );
      await client.notify("notifications/initialized");
      return client;
    } catch (error) {
      client.close();
      const detail = client.stderrTail.trim();
      throw new Error(`${(error as Error).message}${detail ? ` (${detail.split("\n").slice(-2).join(" ")})` : ""}`);
    }
  }

  /** Last few KB of the server's stderr, for diagnostics. */
  get stderr(): string {
    return this.stderrTail;
  }

  private async readLoop(): Promise<void> {
    const stdout = this.proc.stdout;
    const reader = stdout.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        this.buffer += decoder.decode(value, { stream: true });
        let newline: number;
        while ((newline = this.buffer.indexOf("\n")) >= 0) {
          const line = this.buffer.slice(0, newline).trim();
          this.buffer = this.buffer.slice(newline + 1);
          if (line) this.onLine(line);
        }
      }
    } catch {
      // The process went away; pending requests are rejected below.
    } finally {
      reader.releaseLock();
    }
    this.rejectPending(new Error(`MCP server ${this.name} exited`));
  }

  private async drainStderr(): Promise<void> {
    const stderr = this.proc.stderr;
    const reader = stderr.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        this.stderrTail = (this.stderrTail + decoder.decode(value, { stream: true })).slice(-4000);
      }
    } catch {
      // Nothing to report from a broken stderr.
    } finally {
      reader.releaseLock();
    }
  }

  private onLine(line: string): void {
    let message: JsonRpcMessage;
    try {
      message = JSON.parse(line) as JsonRpcMessage;
    } catch {
      return;
    }
    if (typeof message.id === "number" && (message.result !== undefined || message.error)) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message ?? "MCP error"));
      else pending.resolve(message.result);
      return;
    }
    if (typeof message.id === "number" && message.method) {
      void this.write({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32601, message: `unsupported: ${message.method}` },
      });
    }
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }

  private async write(message: unknown): Promise<void> {
    if (this.closed || !this.proc.stdin) throw new Error(`MCP server ${this.name} is closed`);
    this.proc.stdin.write(`${JSON.stringify(message)}\n`);
    await this.proc.stdin.flush();
  }

  private async notify(method: string): Promise<void> {
    await this.write({ jsonrpc: "2.0", method });
  }

  private request(method: string, params: unknown, timeoutMs = 60_000): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.write({ jsonrpc: "2.0", id, method, params }).catch((error) => {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error as Error);
      });
    });
  }

  async listTools(): Promise<McpTool[]> {
    const result = (await this.request("tools/list", {})) as { tools?: McpTool[] };
    return result?.tools ?? [];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const result = (await this.request("tools/call", { name, arguments: args })) as {
      content?: { type: string; text?: string }[];
      isError?: boolean;
    };
    const text = (result?.content ?? [])
      .map((part) => (part.type === "text" ? (part.text ?? "") : `[${part.type}]`))
      .join("\n")
      .trim();
    return { ok: result?.isError !== true, output: text || "(no output)" };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.rejectPending(new Error(`MCP server ${this.name} closed`));
    try {
      this.proc.stdin?.end();
    } catch {
      // Already closed.
    }
    this.proc.kill();
  }
}

/** What the connector needs from either transport. */
export interface McpToolClient {
  listTools(): Promise<McpTool[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  close(): void;
}

interface JsonRpcReply {
  id?: number | string;
  result?: unknown;
  error?: { message?: string };
}

/**
 * MCP over Streamable HTTP: JSON-RPC posted to one URL, answered with either
 * `application/json` or a `text/event-stream` carrying the response.
 */
export class McpHttpClient implements McpToolClient {
  readonly name: string;
  private readonly url: string;
  private readonly headers: Record<string, string>;
  private sessionId?: string;
  private nextId = 1;
  private closed = false;

  private constructor(name: string, url: string, headers: Record<string, string>) {
    this.name = name;
    this.url = url;
    this.headers = headers;
  }

  static async connect(
    name: string,
    url: string,
    headers: Record<string, string> = {},
    timeoutMs = 15_000,
  ): Promise<McpHttpClient> {
    const client = new McpHttpClient(name, url, headers);
    await client.request(
      "initialize",
      { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO },
      timeoutMs,
    );
    await client.notify("notifications/initialized");
    return client;
  }

  private async post(message: unknown, timeoutMs: number): Promise<Response> {
    if (this.closed) throw new Error(`MCP server ${this.name} is closed`);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(this.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
          ...this.headers,
        },
        body: JSON.stringify(message),
        signal: controller.signal,
      });
      const session = response.headers.get("mcp-session-id");
      if (session) this.sessionId = session;
      return response;
    } finally {
      clearTimeout(timer);
    }
  }

  private async notify(method: string): Promise<void> {
    const response = await this.post({ jsonrpc: "2.0", method }, 15_000);
    await response.body?.cancel().catch(() => undefined);
  }

  private async request(method: string, params: unknown, timeoutMs = 60_000): Promise<unknown> {
    const id = this.nextId++;
    const response = await this.post({ jsonrpc: "2.0", id, method, params }, timeoutMs);
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`${method}: HTTP ${response.status} ${detail.slice(0, 200)}`.trim());
    }
    const type = response.headers.get("content-type") ?? "";
    if (type.includes("text/event-stream") && response.body) {
      const parser = new SseParser();
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          for (const event of parser.push(decoder.decode(value, { stream: true }))) {
            let message: JsonRpcReply;
            try {
              message = JSON.parse(event.data) as JsonRpcReply;
            } catch {
              continue;
            }
            if (message.id !== id) continue;
            if (message.error) throw new Error(message.error.message ?? "MCP error");
            return message.result;
          }
        }
      } finally {
        reader.releaseLock();
      }
      throw new Error(`${method}: the stream ended without a response`);
    }
    const message = (await response.json()) as JsonRpcReply;
    if (message.error) throw new Error(message.error.message ?? "MCP error");
    return message.result;
  }

  async listTools(): Promise<McpTool[]> {
    const result = (await this.request("tools/list", {})) as { tools?: McpTool[] };
    return result?.tools ?? [];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const result = (await this.request("tools/call", { name, arguments: args })) as {
      content?: { type: string; text?: string }[];
      isError?: boolean;
    };
    const text = (result?.content ?? [])
      .map((part) => (part.type === "text" ? (part.text ?? "") : `[${part.type}]`))
      .join("\n")
      .trim();
    return { ok: result?.isError !== true, output: text || "(no output)" };
  }

  close(): void {
    this.closed = true;
  }
}
