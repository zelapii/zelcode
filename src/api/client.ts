import { readSse, type SseEvent } from "./sse.ts";
import {
  ApiError,
  type ChatMessage,
  type ChatRequest,
  type ModelInfo,
  type ToolCall,
  type ToolCallDelta,
  type Usage,
} from "./types.ts";

/** Any non-empty value works for keyless models, per the gateway docs. */
const PLACEHOLDER_KEY = "zelapi";

export interface ClientOptions {
  baseUrl: string;
  apiKey?: string;
  /** Whole-request timeout in milliseconds (`provider.zelai.options.timeout`). */
  timeoutMs?: number;
  /** Time to wait for response headers (`headerTimeout`). */
  headerTimeoutMs?: number;
}

export interface StreamCallbacks {
  onContent?: (delta: string) => void;
  onReasoning?: (delta: string) => void;
  onToolCall?: (delta: ToolCallDelta) => void;
}

export interface StreamResult {
  content: string;
  reasoning: string;
  toolCalls: ToolCall[];
  finishReason: string | null;
  usage?: Usage;
}

/**
 * Minimal client for the ZelAI gateway, an OpenAI-compatible API rooted at
 * `/v1` (see https://zelapi.web.id/docs): `GET /models`, `POST /chat/completions`,
 * `POST /responses`, `POST /messages`.
 */
export class ZelClient {
  readonly baseUrl: string;
  apiKey?: string;
  private readonly timeoutMs?: number;
  private readonly headerTimeoutMs?: number;

  constructor(options: ClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs;
    this.headerTimeoutMs = options.headerTimeoutMs;
  }

  /**
   * Combine the caller's signal with the configured timeouts.
   *
   * `headersArrived` stops the header timer; `done` clears everything.
   */
  private guard(signal?: AbortSignal): {
    signal: AbortSignal;
    headersArrived: () => void;
    done: () => void;
    timeout: () => string | undefined;
  } {
    const controller = new AbortController();
    let timeout: string | undefined;
    const onAbort = (): void => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    let headerTimer: ReturnType<typeof setTimeout> | undefined;
    if (this.headerTimeoutMs) {
      headerTimer = setTimeout(() => {
        timeout = `no response headers after ${this.headerTimeoutMs}ms`;
        controller.abort();
      }, this.headerTimeoutMs);
    }
    let totalTimer: ReturnType<typeof setTimeout> | undefined;
    if (this.timeoutMs) {
      totalTimer = setTimeout(() => {
        timeout = `request timed out after ${this.timeoutMs}ms`;
        controller.abort();
      }, this.timeoutMs);
    }
    return {
      signal: controller.signal,
      headersArrived: () => {
        if (headerTimer) clearTimeout(headerTimer);
        headerTimer = undefined;
      },
      done: () => {
        if (headerTimer) clearTimeout(headerTimer);
        if (totalTimer) clearTimeout(totalTimer);
        signal?.removeEventListener("abort", onAbort);
      },
      timeout: () => timeout,
    };
  }

  private timeoutError(guard: { timeout: () => string | undefined }, signal?: AbortSignal): never {
    const reason = guard.timeout();
    if (reason && !signal?.aborted) throw new ApiError(reason, 408);
    throw new DOMException("aborted", "AbortError");
  }

  private headers(): Record<string, string> {
    return {
      "content-type": "application/json",
      authorization: `Bearer ${this.apiKey ?? PLACEHOLDER_KEY}`,
    };
  }

  private async errorFrom(response: Response): Promise<ApiError> {
    const body = await response.text().catch(() => "");
    let message = `${response.status} ${response.statusText}`;
    try {
      const parsed = JSON.parse(body) as { error?: { message?: string } | string; message?: string };
      const err = parsed.error;
      const detail = typeof err === "string" ? err : err?.message ?? parsed.message;
      if (detail) message = detail;
    } catch {
      if (body.trim()) message = body.trim().slice(0, 500);
    }
    return new ApiError(message, response.status, body);
  }

  /** List the models the gateway serves (`GET /v1/models`). */
  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const guard = this.guard(signal);
    try {
      let response: Response;
      try {
        response = await fetch(`${this.baseUrl}/models`, {
          headers: this.headers(),
          signal: guard.signal,
        });
      } catch (error) {
        if (guard.timeout()) this.timeoutError(guard, signal);
        throw error;
      }
      guard.headersArrived();
      if (!response.ok) throw await this.errorFrom(response);
      const body = (await response.json()) as { data?: ModelInfo[] } | ModelInfo[];
      const models = Array.isArray(body) ? body : body.data ?? [];
      return models.filter((m) => typeof m?.id === "string");
    } finally {
      guard.done();
    }
  }

  /**
   * Stream one chat completion (`POST /v1/chat/completions`, `stream: true`).
   *
   * Deltas are forwarded to `callbacks` while the aggregated assistant message
   * is returned once the stream ends.
   */
  async streamChat(
    request: ChatRequest,
    callbacks: StreamCallbacks = {},
    signal?: AbortSignal,
  ): Promise<StreamResult> {
    const guard = this.guard(signal);
    try {
      return await this.streamChatGuarded(request, callbacks, guard);
    } finally {
      guard.done();
    }
  }

  private async streamChatGuarded(
    request: ChatRequest,
    callbacks: StreamCallbacks,
    guard: { signal: AbortSignal; headersArrived: () => void; timeout: () => string | undefined },
  ): Promise<StreamResult> {
    const signal = guard.signal;
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ ...request, stream: true }),
        signal,
      });
    } catch (error) {
      if (guard.timeout()) this.timeoutError(guard);
      throw error;
    }
    guard.headersArrived();
    if (!response.ok) throw await this.errorFrom(response);
    if (!response.body) throw new ApiError("the gateway returned an empty body", 502);

    let content = "";
    let reasoning = "";
    let finishReason: string | null = null;
    let usage: Usage | undefined;
    const calls = new Map<number, { id: string; name: string; arguments: string }>();

    const handle = (event: SseEvent): void => {
      const data = event.data.trim();
      if (!data || data === "[DONE]") return;
      let chunk: {
        choices?: {
          delta?: {
            content?: string | null;
            reasoning_content?: string | null;
            reasoning?: string | null;
            tool_calls?: {
              index?: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }[];
          };
          finish_reason?: string | null;
        }[];
        usage?: Usage;
      };
      try {
        chunk = JSON.parse(data);
      } catch {
        return;
      }
      if (chunk.usage) usage = chunk.usage;
      const choice = chunk.choices?.[0];
      if (!choice) return;
      const delta = choice.delta ?? {};
      const text = delta.content;
      if (typeof text === "string" && text.length > 0) {
        content += text;
        callbacks.onContent?.(text);
      }
      const thought = delta.reasoning_content ?? delta.reasoning;
      if (typeof thought === "string" && thought.length > 0) {
        reasoning += thought;
        callbacks.onReasoning?.(thought);
      }
      for (const tc of delta.tool_calls ?? []) {
        const index = tc.index ?? 0;
        const entry = calls.get(index) ?? { id: "", name: "", arguments: "" };
        if (tc.id) entry.id = tc.id;
        if (tc.function?.name) entry.name += tc.function.name;
        if (tc.function?.arguments) entry.arguments += tc.function.arguments;
        calls.set(index, entry);
        callbacks.onToolCall?.({
          index,
          id: tc.id,
          name: tc.function?.name,
          arguments: tc.function?.arguments ?? "",
        });
      }
      if (choice.finish_reason) finishReason = choice.finish_reason;
    };

    await readSse(response.body, handle, signal);

    const toolCalls: ToolCall[] = [...calls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([index, call]) => ({
        id: call.id || `call_${index}`,
        type: "function" as const,
        function: { name: call.name, arguments: call.arguments },
      }));

    return { content, reasoning, toolCalls, finishReason, usage };
  }
}
