import { describe, expect, test } from "bun:test";
import type { ChatMessage, ChatRequest, ToolCall, Usage } from "../src/api/types.ts";
import { runSubAgent, runTurn, type AgentEvent, type ChatClient } from "../src/agent/loop.ts";
import type { StreamCallbacks, StreamResult } from "../src/api/client.ts";

function toolCall(name: string, args: unknown): ToolCall {
  return { id: `call_${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } };
}

function reply(partial: Partial<StreamResult>): StreamResult {
  return { content: "", reasoning: "", toolCalls: [], finishReason: "stop", ...partial };
}

function scripted(replies: StreamResult[]): { client: ChatClient; requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  const client: ChatClient = {
    async streamChat(request: ChatRequest, _callbacks?: StreamCallbacks): Promise<StreamResult> {
      requests.push(structuredClone(request));
      const next = replies.shift();
      if (!next) throw new Error("scripted client ran out of replies");
      return next;
    },
  };
  return { client, requests };
}

describe("runTurn", () => {
  test("runs a task tool as a nested sub-agent and feeds its answer back", async () => {
    const { client, requests } = scripted([
      reply({
        toolCalls: [
          toolCall("task", { description: "look around", prompt: "say sub", subagent_type: "general" }),
        ],
        finishReason: "tool_calls",
      }),
      reply({ content: "sub answer" }),
      reply({ content: "final answer" }),
    ]);
    const events: AgentEvent[] = [];
    const history: ChatMessage[] = [{ role: "system", content: "parent" }];

    await runTurn(history, "delegate this", {
      client,
      model: "m",
      cwd: process.cwd(),
      approver: async () => true,
      onEvent: (event) => events.push(event),
    });

    expect(requests).toHaveLength(3);
    expect(requests[1]!.messages[0]!.content).toContain("sub-agent");
    const toolMessage = history.find((m) => m.role === "tool");
    expect(toolMessage?.content).toBe("sub answer");
    expect(history.at(-1)?.content).toBe("final answer");
    const end = events.find((e) => e.type === "tool_end");
    expect(end).toMatchObject({ ok: true, output: "sub answer" });
  });

  test("a sub-agent cannot spawn another sub-agent", async () => {
    const { client, requests } = scripted([
      reply({ toolCalls: [toolCall("task", { description: "a", prompt: "first" })], finishReason: "tool_calls" }),
      reply({ toolCalls: [toolCall("task", { description: "b", prompt: "second" })], finishReason: "tool_calls" }),
      reply({ content: "sub done" }),
      reply({ content: "final" }),
    ]);
    const history: ChatMessage[] = [{ role: "system", content: "parent" }];

    await runTurn(history, "go", {
      client,
      model: "m",
      cwd: process.cwd(),
      approver: async () => true,
      onEvent: () => {},
    });

    expect(requests).toHaveLength(4);
    expect(JSON.stringify(requests[2]!.messages)).toContain("cannot spawn further sub-agents");
    expect(history.at(-1)?.content).toBe("final");
  });

  test("plan mode offers read-only tools only and blocks writes", async () => {
    const { client, requests } = scripted([
      reply({ toolCalls: [toolCall("bash", { command: "rm -rf /tmp/x" })], finishReason: "tool_calls" }),
      reply({ content: "here is the plan" }),
    ]);
    let approvals = 0;
    const history: ChatMessage[] = [{ role: "system", content: "parent" }];

    await runTurn(history, "plan it", {
      client,
      model: "m",
      cwd: process.cwd(),
      agent: "plan",
      approver: async () => {
        approvals++;
        return true;
      },
      onEvent: () => {},
    });

    const offered = (requests[0]!.tools ?? []).map((tool) => tool.function.name);
    expect(offered).toContain("read_file");
    expect(offered).toContain("task");
    expect(offered).not.toContain("bash");
    expect(approvals).toBe(0);
    expect(history.find((m) => m.role === "tool")?.content).toContain("plan mode is read-only");
  });

  test("forwards usage from the gateway", async () => {
    const usage: Usage = {
      prompt_tokens: 100,
      completion_tokens: 20,
      prompt_tokens_details: { cached_tokens: 40 },
    };
    const { client } = scripted([reply({ content: "hi", usage })]);
    const events: AgentEvent[] = [];

    await runTurn([{ role: "system", content: "s" }], "hello", {
      client,
      model: "m",
      cwd: process.cwd(),
      approver: async () => false,
      onEvent: (event) => events.push(event),
    });

    expect(events.find((e) => e.type === "usage")).toEqual({ type: "usage", usage });
  });

  test("a denied mutating call is recorded and explained", async () => {
    const { client } = scripted([
      reply({ toolCalls: [toolCall("bash", { command: "rm -rf build" })], finishReason: "tool_calls" }),
      reply({ content: "ok, staying put" }),
    ]);
    const history: ChatMessage[] = [{ role: "system", content: "s" }];

    await runTurn(history, "clean it", {
      client,
      model: "m",
      cwd: process.cwd(),
      approver: async () => false,
      onEvent: () => {},
    });

    expect(history.find((m) => m.role === "tool")?.content).toContain("denied");
  });
});

describe("permissions and tool activation", () => {
  const runOnce = async (
    options: { permission?: Record<string, "allow" | "deny">; tools?: Record<string, boolean> },
  ) => {
    const { client, requests } = scripted([
      reply({ toolCalls: [toolCall("bash", { command: "echo permitted" })], finishReason: "tool_calls" }),
      reply({ content: "done" }),
    ]);
    let approvals = 0;
    const history: ChatMessage[] = [{ role: "system", content: "s" }];
    await runTurn(history, "go", {
      client,
      model: "m",
      cwd: process.cwd(),
      approver: async () => {
        approvals++;
        return true;
      },
      onEvent: () => {},
      ...options,
    });
    return { history, approvals, requests };
  };

  test("permission allow runs without asking", async () => {
    const { history, approvals } = await runOnce({ permission: { bash: "allow" } });
    expect(approvals).toBe(0);
    expect(history.find((m) => m.role === "tool")?.content).toContain("permitted");
  });

  test("permission deny blocks the call", async () => {
    const { history, approvals } = await runOnce({ permission: { bash: "deny" } });
    expect(approvals).toBe(0);
    expect(history.find((m) => m.role === "tool")?.content).toContain("denied by configuration");
  });

  test("a tool disabled for the agent is neither offered nor executed", async () => {
    const { history, requests } = await runOnce({ tools: { bash: false } });
    const offered = (requests[0]!.tools ?? []).map((tool) => tool.function.name);
    expect(offered).not.toContain("bash");
    expect(history.find((m) => m.role === "tool")?.content).toContain("disabled for this agent");
  });
});

describe("auto-compaction", () => {
  test("summarizes an oversized history before the new prompt is sent", async () => {
    const requests: ChatRequest[] = [];
    const client: ChatClient = {
      async streamChat(request: ChatRequest): Promise<StreamResult> {
        requests.push(structuredClone(request));
        const last = request.messages.at(-1);
        if (last?.content?.includes("Summarize this conversation")) return reply({ content: "SUM" });
        return reply({ content: "done" });
      },
    };
    const history: ChatMessage[] = [
      { role: "system", content: "s" },
      { role: "user", content: "x".repeat(400) },
      { role: "assistant", content: "y".repeat(400) },
    ];
    const events: AgentEvent[] = [];
    await runTurn(history, "go", {
      client,
      model: "m",
      cwd: process.cwd(),
      approver: async () => false,
      autoCompact: { enabled: true, threshold: 10 },
      smallModel: "small",
      onEvent: (event) => events.push(event),
    });

    expect(requests).toHaveLength(2);
    expect(requests[0]!.model).toBe("small");
    expect(requests[1]!.model).toBe("m");
    expect(events.some((event) => event.type === "compacted")).toBe(true);
    expect(history[1]?.content).toContain("[Summary of the earlier conversation]");
    expect(history.map((m) => m.content)).toContain("go");
    expect(history.at(-1)?.content).toBe("done");
  });
});

describe("sub-agents", () => {
  test("the task tool offers the configured sub-agent names", async () => {
    const { client, requests } = scripted([reply({ content: "ok" })]);
    await runTurn([{ role: "system", content: "s" }], "hi", {
      client,
      model: "m",
      cwd: process.cwd(),
      approver: async () => false,
      onEvent: () => {},
      subagentNames: ["general", "explore", "tester"],
    });
    const task = requests[0]!.tools?.find((tool) => tool.function.name === "task");
    const parameters = task?.function.parameters as {
      properties: { subagent_type: { enum: string[] } };
    };
    expect(parameters.properties.subagent_type.enum).toEqual(["general", "explore", "tester"]);
  });

  test("runSubAgent runs a named agent with its own prompt", async () => {
    const { client, requests } = scripted([reply({ content: "done by tester" })]);
    const result = await runSubAgent(
      { name: "tester", task: "check the diff", systemPrompt: "SYS" },
      {
        client,
        model: "m",
        cwd: process.cwd(),
        approver: async () => false,
        onEvent: () => {},
      },
    );
    expect(result).toEqual({ ok: true, output: "done by tester" });
    expect(requests[0]!.messages[0]!.content).toBe("SYS");
  });

  test("the depth limit refuses nested sub-agents", async () => {
    const { client } = scripted([]);
    const result = await runSubAgent(
      { name: "tester", task: "go", systemPrompt: "SYS" },
      {
        client,
        model: "m",
        cwd: process.cwd(),
        approver: async () => false,
        onEvent: () => {},
        depth: 1,
      },
    );
    expect(result.ok).toBe(false);
    expect(result.output).toContain("cannot spawn further sub-agents");
  });
});
