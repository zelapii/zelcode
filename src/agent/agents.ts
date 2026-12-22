import type { AgentConfig, PermissionConfig } from "../settings.ts";
import { systemPrompt } from "./loop.ts";

/** One agent, after defaults and `zelcode.json` are merged. */
export interface AgentSpec {
  name: string;
  description: string;
  /** `primary` is selectable in the UI, `subagent` only via the task tool. */
  mode: "primary" | "subagent" | "all";
  prompt?: string;
  model?: string;
  tools?: Record<string, boolean>;
  permission?: PermissionConfig;
}

const DEFAULT_AGENTS: AgentSpec[] = [
  { name: "build", description: "full toolset: edit, run, test", mode: "primary" },
  { name: "plan", description: "read-only: inspect and propose a plan", mode: "primary" },
  { name: "general", description: "sub-agent with all tools", mode: "subagent" },
  { name: "explore", description: "read-only sub-agent", mode: "subagent" },
];

/** The built-in agents with the configured ones layered over them. */
export function agentCatalog(configured: Record<string, AgentConfig> = {}): AgentSpec[] {
  const catalog = new Map<string, AgentSpec>(DEFAULT_AGENTS.map((agent) => [agent.name, { ...agent }]));
  for (const [name, config] of Object.entries(configured)) {
    const base = catalog.get(name);
    catalog.set(name, {
      name,
      description: config.description ?? base?.description ?? `custom agent ${name}`,
      mode: config.mode ?? base?.mode ?? "all",
      prompt: config.prompt ?? base?.prompt,
      model: config.model ?? base?.model,
      tools: config.tools ?? base?.tools,
      permission: config.permission ?? base?.permission,
    });
  }
  return [...catalog.values()];
}

/** Agents the picker and Shift+Tab offer. */
export function primaryAgents(catalog: AgentSpec[]): AgentSpec[] {
  return catalog.filter((agent) => agent.mode !== "subagent");
}

export function agentSpec(catalog: AgentSpec[], name: string): AgentSpec | undefined {
  return catalog.find((agent) => agent.name === name);
}

/** The system prompt one agent runs with. */
export function agentSystemPrompt(spec: AgentSpec | undefined, cwd: string): string {
  if (spec?.prompt) return `${spec.prompt}\n\nWorkspace: ${cwd}`;
  return systemPrompt(cwd, spec?.name === "plan" ? "plan" : "build");
}
