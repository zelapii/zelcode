import { describe, expect, test } from "bun:test";
import { agentCatalog, agentSpec, agentSystemPrompt, primaryAgents } from "../src/agent/agents.ts";

describe("agent catalog", () => {
  test("ships build, plan, general and explore", () => {
    const catalog = agentCatalog();
    expect(catalog.map((agent) => agent.name)).toEqual(["build", "plan", "general", "explore"]);
    expect(primaryAgents(catalog).map((agent) => agent.name)).toEqual(["build", "plan"]);
  });

  test("zelcode.json agents override and extend the defaults", () => {
    const catalog = agentCatalog({
      build: { description: "my builder", prompt: "BUILD PROMPT", mode: "subagent" },
      reviewer: { description: "reviews diffs" },
    });
    expect(agentSpec(catalog, "build")).toMatchObject({
      description: "my builder",
      prompt: "BUILD PROMPT",
      mode: "subagent",
    });
    // A new agent defaults to `all`, so it is selectable.
    expect(agentSpec(catalog, "reviewer")).toMatchObject({ mode: "all", description: "reviews diffs" });
    // build became a subagent; general and explore are subagents by default.
    expect(primaryAgents(catalog).map((agent) => agent.name)).toEqual(["plan", "reviewer"]);
  });

  test("a custom prompt replaces the built-in one", () => {
    expect(agentSystemPrompt({ name: "x", description: "", mode: "all", prompt: "CUSTOM" }, "/work")).toBe(
      "CUSTOM\n\nWorkspace: /work",
    );
    expect(agentSystemPrompt(undefined, "/work")).toContain("zelcode");
  });
});
