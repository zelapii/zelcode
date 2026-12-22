import type { StreamCallbacks, StreamResult } from "../api/client.ts";
import type { ChatMessage, ChatRequest } from "../api/types.ts";

export interface StreamingClient {
  streamChat(
    request: ChatRequest,
    callbacks?: StreamCallbacks,
    signal?: AbortSignal,
  ): Promise<StreamResult>;
}

export interface CompactionResult {

  before: number;

  after: number;
}

export const SUMMARY_PREFIX = "[Summary of the earlier conversation]";

const SUMMARY_INSTRUCTION =
  "Summarize this conversation so it can continue from the summary alone. Keep the user's goals, decisions, files changed, commands run and their key results, and open questions. Reply with the summary only.";

export function approxTokens(messages: ChatMessage[]): number {
  return Math.ceil(messages.reduce((n, m) => n + (m.content?.length ?? 0), 0) / 4);
}

export async function compactMessages(
  client: StreamingClient,
  model: string,
  history: ChatMessage[],
  signal?: AbortSignal,
): Promise<CompactionResult | null> {
  const system = history[0]?.role === "system" ? history[0] : undefined;
  const conversation = history.filter((message) => message !== system);
  if (conversation.length < 2) return null;

  const request: ChatMessage[] = [
    ...(system ? [system] : []),
    ...conversation,
    { role: "user", content: SUMMARY_INSTRUCTION },
  ];
  const result = await client.streamChat({ model, messages: request }, undefined, signal);
  const summary = result.content.trim();
  if (!summary) return null;

  const replacement: ChatMessage[] = [
    ...(system ? [system] : []),
    { role: "user", content: `${SUMMARY_PREFIX}\n${summary}` },
  ];
  const before = approxTokens(conversation);
  history.splice(0, history.length, ...replacement);
  return { before, after: approxTokens(replacement) };
}
