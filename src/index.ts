#!/usr/bin/env bun
import { ZelClient } from "./api/client.ts";
import type { ChatMessage } from "./api/types.ts";
import { runTurn, systemPrompt, type AgentEvent } from "./agent/loop.ts";
import { parseArgs, type Config } from "./config.ts";
import { connectMcpServers } from "./mcp/index.ts";
import { modelTierLabel } from "./models.ts";
import { loadZelcodeConfig, toRuntimeSettings, updateZelcodeConfig, zelcodeHome } from "./settings.ts";
import { loadPlugins, registerPluginTools } from "./plugin/load.ts";

const settings = toRuntimeSettings(await loadZelcodeConfig(process.env, process.cwd()));
const config = parseArgs(Bun.argv.slice(2), process.env, settings);

async function readStdin(): Promise<string | undefined> {
  if (process.stdin.isTTY) return undefined;
  const text = await Bun.stdin.text();
  return text.trim() ? text : undefined;
}

async function listModels(config: Config): Promise<void> {
  const client = new ZelClient({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    timeoutMs: config.requestTimeout,
    headerTimeoutMs: config.headerTimeout,
  });
  const models = await client.listModels();
  for (const model of models) {
    const key = model.requires_api_key === true ? " (key required)" : "";
    console.log(`${model.id}  [${modelTierLabel(model.id)}]${key}`);
  }
}

async function headless(config: Config): Promise<void> {
  const prompt = config.prompt ?? (await readStdin());
  if (!prompt) {
    console.error("zelcode: no prompt (pass one as an argument or pipe it on stdin)");
    process.exit(2);
  }
  const client = new ZelClient({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    timeoutMs: config.requestTimeout,
    headerTimeoutMs: config.headerTimeout,
  });
  const history: ChatMessage[] = [{ role: "system", content: systemPrompt(config.cwd) }];
  let failed = false;

  const onEvent = (event: AgentEvent): void => {
    switch (event.type) {
      case "assistant_delta":
        process.stdout.write(event.text);
        break;
      case "tool_start":
        process.stderr.write(`\n⏺ ${event.description}\n`);
        break;
      case "tool_end": {
        const lines = event.output.trimEnd().split("\n").slice(0, 6);
        process.stderr.write(`${lines.map((line) => `  ${line}`).join("\n")}\n`);
        break;
      }
      case "error":
        failed = true;
        process.stderr.write(`\nerror: ${event.message}\n`);
        break;
      case "aborted":
        process.stderr.write("\ninterrupted\n");
        break;
      case "retry":
        process.stderr.write(
          `\nretrying in ${Math.round(event.delayMs / 1000)}s (${event.attempt}/${event.maxAttempts}): ${event.message}\n`,
        );
        break;
      case "reasoning_delta":
      case "assistant_done":
      case "tool_approval":
      case "turn_done":
        break;
    }
  };

  const mcp = await connectMcpServers(config.mcpServers, (_level, message) => {
    process.stderr.write(`${message}\n`);
  });
  try {
    await runTurn(history, prompt, {
      client,
      model: config.model,
      cwd: config.cwd,
      approver: config.yolo ? async () => true : async () => false,
      onEvent,
      maxSteps: config.maxSteps,
    });
  } finally {
    mcp.close();
  }
  process.stdout.write("\n");
  if (failed) process.exitCode = 1;
}

const autoUpdate = async (): Promise<void> => {
  if (!config.autoUpdate) return;
  const { update } = await import("./update.ts");
  const result = await update(false);
  if (!result.message.startsWith("already up to date")) console.error(result.message);
};

const loadPluginTools = async (): Promise<void> => {
  const plugins = await loadPlugins(config.plugins, zelcodeHome(), (_level, message) => {
    console.error(message);
  });
  registerPluginTools(plugins);
};

if (config.updateMode) {
  if (config.updateMode !== "check") {
    await updateZelcodeConfig({ update: { auto: config.updateMode === "auto" } });
    console.log(`auto-update ${config.updateMode === "auto" ? "enabled" : "disabled"}`);
  }
  if (config.updateMode !== "off") {
    const { update } = await import("./update.ts");
    console.log((await update(config.updateMode === "check")).message);
  }
} else if (config.update) {
  const { update } = await import("./update.ts");
  const result = await update(config.updateCheck);
  console.log(result.message);
  if (!result.updated && !result.message.startsWith("already up to date")) process.exitCode = 1;
} else if (config.serve) {
  const { runServer } = await import("./server.ts");
  await loadPluginTools();
  await autoUpdate();
  await runServer(config);
} else if (config.listModels) {
  await listModels(config);
} else if (config.print) {
  await loadPluginTools();
  await autoUpdate();
  await headless(config);
} else if (!process.stdout.isTTY) {
  console.error("zelcode: the terminal UI needs a TTY; use -p for headless mode");
  process.exit(1);
} else {
  const { runTui } = await import("./ui/app.ts");
  await runTui(config);
}
