import type { StreamCallbacks, StreamResult } from "../api/client.ts";
import { ApiError, type ChatMessage, type ChatRequest, type ToolCall, type Usage } from "../api/types.ts";
import type { PermissionAction } from "../settings.ts";
import { approxTokens, compactMessages } from "./compact.ts";
import {
  describeCall,
  executeTool,
  findTool,
  isReadOnlyTool,
  permissionCategory,
  toolDefinitions,
  type ToolResult,
} from "./tools.ts";

/** The part of the ZelAI client the loop needs; tests provide their own. */
export interface ChatClient {
  streamChat(
    request: ChatRequest,
    callbacks?: StreamCallbacks,
    signal?: AbortSignal,
  ): Promise<StreamResult>;
}

/** Agent names are configurable; `plan` is the built-in read-only one. */
export type AgentKind = string;

export type AgentEvent =
  | { type: "reasoning_delta"; text: string }
  | { type: "assistant_delta"; text: string }
  | { type: "assistant_done"; text: string; toolCalls: ToolCall[] }
  | { type: "tool_start"; call: ToolCall; description: string }
  | { type: "tool_approval"; call: ToolCall; approved: boolean }
  | { type: "tool_end"; call: ToolCall; ok: boolean; output: string }
  | { type: "usage"; usage: Usage }
  | { type: "compacted"; before: number; after: number }
  | { type: "turn_done" }
  | { type: "aborted" }
  | { type: "error"; message: string };

export interface ApprovalRequest {
  call: ToolCall;
  description: string;
}

export type Approver = (request: ApprovalRequest) => Promise<boolean>;

export interface TurnOptions {
  client: ChatClient;
  model: string;
  cwd: string;
  approver: Approver;
  onEvent: (event: AgentEvent) => void;
  signal?: AbortSignal;
  maxSteps?: number;
  /** Primary agent running this turn (default `build`). */
  agent?: AgentKind;
  /** Sub-agent nesting level; 0 is the top-level turn. */
  depth?: number;
  /** Tool name -> enabled (the agent's `tools` config). */
  tools?: Record<string, boolean>;
  /** Tool-family permissions (`ask`/`allow`/`deny`). */
  permission?: Record<string, PermissionAction>;
  /** Summarize automatically when the context estimate passes `threshold`. */
  autoCompact?: { enabled: boolean; threshold: number };
  /** Cheaper model for summaries; the main model when absent. */
  smallModel?: string;
}

/** A sub-agent may not spawn another one. */
export const MAX_SUBAGENT_DEPTH = 1;

export function systemPrompt(cwd: string, agent: AgentKind = "build"): string {
  const plan =
    agent === "plan"
      ? `

You are in PLAN mode: do not create, edit, or delete files and do not run commands that change state. Investigate with read-only tools, then propose a concrete plan. The user switches back to build mode to carry it out.`
      : "";
  return `You are zelcode, a terminal coding agent working in the user's repository.

Workspace: ${cwd}

Guidelines:
- Inspect the relevant files before changing anything; prefer read_file and list_files over guessing.
- Make focused edits and keep unrelated code untouched.
- Run builds and tests with bash to verify your work when the project has them.
- Tool calls may be denied by the user; if so, explain and propose an alternative.
- Keep answers short and concrete. Mention anything you could not verify.${plan}`;
}

function subAgentPrompt(kind: AgentKind, cwd: string): string {
  const role =
    kind === "plan"
      ? "You are an explore sub-agent: read-only. Investigate and report findings; never modify the workspace."
      : "You are a general sub-agent: you may edit files and run commands, but stay strictly inside the job you were given.";
  return `${role}

You are a sub-agent of zelcode, working in: ${cwd}

Do the job completely, then reply with a concise final report for the parent agent. You cannot ask the user questions.`;
}

interface TaskArgs {
  description?: string;
  prompt?: string;
  subagent_type?: string;
}

/** Run the `task` tool as a nested turn with its own history. */
async function runTask(rawArgs: string, options: TurnOptions): Promise<ToolResult> {
  const depth = options.depth ?? 0;
  if (depth >= MAX_SUBAGENT_DEPTH) {
    return { ok: false, output: "sub-agents cannot spawn further sub-agents; do the work yourself" };
  }
  let args: TaskArgs;
  try {
    args = JSON.parse(rawArgs.trim() || "{}") as TaskArgs;
  } catch {
    return { ok: false, output: "invalid task arguments: expected a JSON object" };
  }
  if (typeof args.prompt !== "string" || !args.prompt.trim()) {
    return { ok: false, output: "the task tool needs a prompt" };
  }
  const kind: AgentKind = options.agent === "plan" || args.subagent_type === "explore" ? "plan" : "build";
  const name = args.description?.trim() || "sub-agent";
  const history: ChatMessage[] = [{ role: "system", content: subAgentPrompt(kind, options.cwd) }];
  let final = "";

  await runTurn(history, args.prompt, {
    ...options,
    agent: kind,
    depth: depth + 1,
    onEvent: (event) => {
      switch (event.type) {
        case "assistant_done":
          if (event.text.trim()) final = event.text;
          break;
        case "tool_start":
          options.onEvent({ ...event, description: `[${name}] ${event.description}` });
          break;
        case "tool_end":
        case "error":
          options.onEvent(event);
          break;
        default:
          break;
      }
    },
  });
  return { ok: true, output: final || "(sub-agent finished without a message)" };
}

/**
 * Run one user turn to completion: stream the model, execute any tool calls,
 * feed their results back, and repeat until the model answers without tools.
 *
 * `history` is mutated in place with the user, assistant, and tool messages so
 * the caller keeps a single source of truth for the conversation.
 */
export async function runTurn(
  history: ChatMessage[],
  input: string,
  options: TurnOptions,
): Promise<void> {
  const { client, model, cwd, approver, onEvent, signal } = options;
  const maxSteps = options.maxSteps ?? 24;
  const mode = options.agent ?? "build";

  if (options.autoCompact?.enabled && approxTokens(history) >= options.autoCompact.threshold) {
    // Before the new prompt is appended, so compaction never folds it away.
    try {
      const compacted = await compactMessages(client, options.smallModel ?? model, history, signal);
      if (compacted) {
        onEvent({ type: "compacted", before: compacted.before, after: compacted.after });
      }
    } catch {
      // Best effort: the request still goes out.
    }
  }
  history.push({ role: "user", content: input });

  let offerTools = true;

  for (let step = 0; step < maxSteps; step++) {
    if (signal?.aborted) {
      onEvent({ type: "aborted" });
      return;
    }
    let result: StreamResult;
    try {
      result = await client.streamChat(
        {
          model,
          messages: history,
          tools: offerTools ? toolDefinitions(mode, options.tools) : undefined,
          tool_choice: offerTools ? "auto" : undefined,
        },
        {
          onContent: (text) => onEvent({ type: "assistant_delta", text }),
          onReasoning: (text) => onEvent({ type: "reasoning_delta", text }),
        },
        signal,
      );
    } catch (error) {
      if (signal?.aborted || (error as Error).name === "AbortError") {
        onEvent({ type: "aborted" });
        return;
      }
      if (offerTools && error instanceof ApiError && error.status === 400 && /tool/i.test(error.message)) {
        offerTools = false;
        step--;
        continue;
      }
      onEvent({ type: "error", message: (error as Error).message });
      return;
    }

    if (result.usage) onEvent({ type: "usage", usage: result.usage });

    history.push({
      role: "assistant",
      content: result.content.length > 0 ? result.content : null,
      tool_calls: result.toolCalls.length > 0 ? result.toolCalls : undefined,
    });
    onEvent({ type: "assistant_done", text: result.content, toolCalls: result.toolCalls });

    if (result.toolCalls.length === 0) {
      onEvent({ type: "turn_done" });
      return;
    }

    for (const call of result.toolCalls) {
      const name = call.function.name;
      const description = describeCall(name, call.function.arguments);
      onEvent({ type: "tool_start", call, description });

      const tool = findTool(name);
      if (options.tools?.[name] === false) {
        const output = `the "${name}" tool is disabled for this agent`;
        history.push({ role: "tool", tool_call_id: call.id, content: output });
        onEvent({ type: "tool_end", call, ok: false, output });
        continue;
      }

      const blockedByPlan = mode === "plan" && !isReadOnlyTool(name) && name !== "task";
      const category = permissionCategory(name);
      const decision: PermissionAction = blockedByPlan
        ? "deny"
        : (options.permission?.[category] ?? (tool?.readOnly ? "allow" : "ask"));
      if (decision === "deny") {
        const output = blockedByPlan
          ? "plan mode is read-only: describe the change you would make instead of making it"
          : `the "${category}" permission is denied by configuration`;
        history.push({ role: "tool", tool_call_id: call.id, content: output });
        onEvent({ type: "tool_end", call, ok: false, output });
        continue;
      }
      const approved = decision === "allow" ? true : await approver({ call, description });
      if (decision === "ask") onEvent({ type: "tool_approval", call, approved });
      if (!approved) {
        const output = "The user denied this tool call. Ask how to proceed instead.";
        history.push({ role: "tool", tool_call_id: call.id, content: output });
        onEvent({ type: "tool_end", call, ok: false, output: "denied by user" });
        continue;
      }

      const toolResult =
        name === "task"
          ? await runTask(call.function.arguments, options)
          : await executeTool(name, call.function.arguments, { cwd, signal });
      history.push({ role: "tool", tool_call_id: call.id, content: toolResult.output });
      onEvent({ type: "tool_end", call, ok: toolResult.ok, output: toolResult.output });
    }
  }

  onEvent({
    type: "error",
    message: `stopped after ${maxSteps} steps without a final answer`,
  });
}
