import { ZelClient } from "./api/client.ts";
import type { ChatMessage, Usage } from "./api/types.ts";
import { runTurn, systemPrompt, type AgentEvent, type AgentKind } from "./agent/loop.ts";
import { APP_NAME, APP_VERSION, type Config } from "./config.ts";
import { connectMcpServers } from "./mcp/index.ts";
import { SessionStore, type SessionStats } from "./session/store.ts";

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type, authorization",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
};

interface TurnBody {
  prompt?: string;
  session_id?: string;
  model?: string;
  agent?: AgentKind;
  stream?: boolean;
  yolo?: boolean;
}

/**
 * `zelcode serve`: the agent over HTTP, for scripts and other frontends.
 *
 * Endpoints (all under `/api`, plus `/health`):
 * - `GET  /api/models` - the gateway catalogue
 * - `GET  /api/sessions`, `GET|DELETE /api/sessions/:id`
 * - `POST /api/turn` - run one turn (`stream: true` for SSE)
 *
 * Set `ZELCODE_SERVER_TOKEN` to require `Authorization: Bearer <token>`.
 */
export async function runServer(config: Config): Promise<ReturnType<typeof Bun.serve>> {
  const client = new ZelClient({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    timeoutMs: config.requestTimeout,
    headerTimeoutMs: config.headerTimeout,
  });
  const store = new SessionStore();
  const busy = new Set<string>();
  const token = process.env.ZELCODE_SERVER_TOKEN;

  const mcp = await connectMcpServers(config.mcpServers, (level, message) => {
    console[level === "info" ? "log" : "error"](message);
  });

  const json = (data: unknown, status = 200): Response =>
    Response.json(data, { status, headers: CORS_HEADERS });

  const noteUsage = (stats: SessionStats, usage: Usage): void => {
    const prompt = usage.prompt_tokens ?? 0;
    const completion = usage.completion_tokens ?? 0;
    stats.input += prompt;
    stats.output += completion;
    stats.cached += usage.prompt_tokens_details?.cached_tokens ?? 0;
    stats.context = prompt + completion;
  };

  const handleTurn = async (request: Request): Promise<Response> => {
    let body: TurnBody;
    try {
      body = (await request.json()) as TurnBody;
    } catch {
      return json({ error: "invalid JSON body" }, 400);
    }
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt) return json({ error: "prompt is required" }, 400);

    const agent: AgentKind = body.agent === "plan" ? "plan" : "build";
    const model = typeof body.model === "string" && body.model ? body.model : config.model;
    const yolo = body.yolo === true || config.yolo;
    const session =
      typeof body.session_id === "string"
        ? await store.load(body.session_id)
        : store.create({ model, cwd: config.cwd });
    if (!session) return json({ error: `session not found: ${body.session_id}` }, 404);
    if (busy.has(session.id)) return json({ error: "session is busy" }, 409);
    busy.add(session.id);

    const history: ChatMessage[] =
      session.history.length > 0
        ? session.history
        : [{ role: "system", content: systemPrompt(session.cwd || config.cwd, agent) }];
    const stats: SessionStats = session.stats
      ? { ...session.stats }
      : { input: 0, output: 0, cached: 0, context: 0 };

    const finish = async (): Promise<void> => {
      session.history = history;
      session.model = model;
      session.stats = stats;
      await store.save(session).catch(() => undefined);
      busy.delete(session.id);
    };

    const onEvent = (event: AgentEvent): void => {
      if (event.type === "usage") noteUsage(stats, event.usage);
    };
    const approver = yolo ? async () => true : async () => false;

    if (body.stream === true) {
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const send = (event: unknown): void => {
            try {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
            } catch {
              // The client went away; the turn still finishes and saves.
            }
          };
          send({ type: "start", session_id: session.id });
          void (async () => {
            try {
              await runTurn(history, prompt, {
                client,
                model,
                cwd: session.cwd || config.cwd,
                agent,
                approver,
                smallModel: config.smallModel,
                onEvent: (event) => {
                  onEvent(event);
                  send(event);
                },
                maxSteps: config.maxSteps,
              });
              await finish();
              send({ type: "done", session_id: session.id });
            } catch (error) {
              busy.delete(session.id);
              send({ type: "error", message: (error as Error).message });
            } finally {
              try {
                controller.enqueue(encoder.encode("data: [DONE]\n\n"));
                controller.close();
              } catch {
                // Already closed.
              }
            }
          })();
        },
      });
      return new Response(stream, {
        headers: {
          ...CORS_HEADERS,
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
        },
      });
    }

    let text = "";
    let failure: string | undefined;
    const toolCalls: { tool: string; ok: boolean; output: string }[] = [];
    await runTurn(history, prompt, {
      client,
      model,
      cwd: session.cwd || config.cwd,
      agent,
      approver,
      smallModel: config.smallModel,
      onEvent: (event) => {
        onEvent(event);
        if (event.type === "assistant_done" && event.text) text = event.text;
        if (event.type === "tool_end") {
          toolCalls.push({ tool: event.call.function.name, ok: event.ok, output: event.output });
        }
        if (event.type === "error") failure = event.message;
      },
      maxSteps: config.maxSteps,
    });
    await finish();
    return json(
      { session_id: session.id, text, tool_calls: toolCalls, ...(failure ? { error: failure } : {}) },
      failure ? 502 : 200,
    );
  };

  const server = Bun.serve({
    hostname: config.host,
    port: config.port,
    // Turns can take minutes; do not let an idle socket end them.
    idleTimeout: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method === "OPTIONS") return new Response(null, { headers: CORS_HEADERS });
      if (token && request.headers.get("authorization") !== `Bearer ${token}`) {
        return json({ error: "unauthorized" }, 401);
      }
      if (request.method === "GET" && url.pathname === "/health") {
        return json({ ok: true, name: APP_NAME, version: APP_VERSION });
      }
      if (!url.pathname.startsWith("/api/")) return json({ error: "not found" }, 404);

      if (request.method === "GET" && url.pathname === "/api/models") {
        try {
          return json(await client.listModels());
        } catch (error) {
          return json({ error: (error as Error).message }, 502);
        }
      }
      if (request.method === "GET" && url.pathname === "/api/sessions") {
        return json(await store.list());
      }
      const match = /^\/api\/sessions\/([^/]+)$/.exec(url.pathname);
      if (match) {
        const id = decodeURIComponent(match[1]!);
        if (request.method === "GET") {
          const session = await store.load(id);
          return session ? json(session) : json({ error: "not found" }, 404);
        }
        if (request.method === "DELETE") {
          await store.remove(id);
          return json({ ok: true });
        }
        return json({ error: "method not allowed" }, 405);
      }
      if (request.method === "POST" && url.pathname === "/api/turn") {
        return handleTurn(request);
      }
      return json({ error: "not found" }, 404);
    },
  });

  const stop = (): void => {
    mcp.close();
    server.stop(true);
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  console.log(`zelcode serve listening on http://${config.host}:${server.port}`);
  return server;
}
