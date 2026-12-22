import { resolve } from "node:path";
import {
  isThemeMode,
  type AgentConfig,
  type McpConfig,
  type PermissionConfig,
  type RuntimeSettings,
  type ThemeMode,
} from "./settings.ts";

export const DEFAULT_BASE_URL = "https://zelapi.web.id/v1";
export const DEFAULT_MODEL = "agnes-3.0-flash";
export const APP_NAME = "zelcode";
export const APP_VERSION = "0.1.0";

export interface Config {
  baseUrl: string;
  apiKey?: string;
  model: string;
  cwd: string;
  theme: ThemeMode;
  /** Show the welcome/onboarding flow before the terminal UI. */
  onboard: boolean;
  /** MCP servers to connect at startup. */
  mcpServers: Record<string, McpConfig>;
  /** Leader key for the `Ctrl+X`-style shortcut sequences. */
  leader: string;
  /** Agent definitions layered over the built-in build/plan/general/explore. */
  agents: Record<string, AgentConfig>;
  /** Global tool-family permissions. */
  permission: PermissionConfig;
  /** Summarize automatically when the context estimate passes the threshold. */
  autoCompact: { enabled: boolean; threshold: number };
  /** Cheaper model for summaries, provider prefix stripped. */
  smallModel?: string;
  /** Model id -> display name from the gateway metadata. */
  modelLabels: Record<string, string>;
  /** Whole-request timeout in milliseconds. */
  requestTimeout?: number;
  /** Time to wait for response headers, in milliseconds. */
  headerTimeout?: number;
  /** Plugin module paths to load. */
  plugins: string[];
  yolo: boolean;
  maxSteps: number;
  print: boolean;
  /** `zelcode serve`: run the HTTP server instead of a frontend. */
  serve: boolean;
  /** `zelcode update`: update this checkout. */
  update: boolean;
  /** `zelcode update --check`: only report. */
  updateCheck: boolean;
  /** `--update auto|off|check`: one-shot mode switch or check. */
  updateMode?: "auto" | "off" | "check";
  /** Auto-update is enabled in zelcode.json (or by `--update auto`). */
  autoUpdate: boolean;
  host: string;
  port: number;
  prompt?: string;
  listModels: boolean;
}

/** `zelai/mistral-5-nano` -> `mistral-5-nano`: the gateway takes the bare id. */
export function bareModelId(model: string): string {
  const slash = model.indexOf("/");
  return slash === -1 ? model : model.slice(slash + 1);
}

function flagValue(argv: string[], i: number): string | undefined {
  const arg = argv[i]!;
  const eq = arg.indexOf("=");
  if (eq !== -1) return arg.slice(eq + 1);
  return argv[i + 1];
}

export function parseArgs(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
  settings: RuntimeSettings = { onboarded: false },
): Config {
  const envTheme = isThemeMode(env.ZELCODE_THEME) ? env.ZELCODE_THEME : undefined;
  const config: Config = {
    baseUrl: env.ZELAPI_BASE_URL ?? settings.baseUrl ?? DEFAULT_BASE_URL,
    apiKey: env.ZELAPI_API_KEY || settings.apiKey || undefined,
    model: bareModelId(env.ZELCODE_MODEL ?? env.ZELAPI_MODEL ?? settings.model ?? DEFAULT_MODEL),
    cwd: resolve(env.ZELCODE_CWD ?? process.cwd()),
    theme: envTheme ?? settings.theme ?? "dark",
    onboard: settings.onboarded !== true,
    mcpServers: settings.mcpServers ?? {},
    leader: settings.keybinds?.leader ?? "ctrl+x",
    agents: settings.agents ?? {},
    permission: settings.permission ?? {},
    autoCompact: settings.autoCompact ?? { enabled: false, threshold: 80_000 },
    smallModel: settings.smallModel ? bareModelId(settings.smallModel) : undefined,
    modelLabels: settings.modelLabels ?? {},
    requestTimeout: settings.requestTimeout,
    headerTimeout: settings.headerTimeout,
    plugins: settings.plugins ?? [],
    yolo: false,
    maxSteps: 24,
    print: false,
    serve: false,
    update: false,
    updateCheck: false,
    autoUpdate: settings.autoUpdate ?? false,
    host: "127.0.0.1",
    port: Number(env.ZELCODE_SERVER_PORT) || 4096,
    listModels: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    switch (arg.split("=")[0]) {
      case "-p":
      case "--print":
        config.print = true;
        break;
      case "--prompt":
        config.prompt = flagValue(argv, i);
        if (!arg.includes("=")) i++;
        config.print = true;
        break;
      case "-m":
      case "--model":
        config.model = bareModelId(flagValue(argv, i) ?? config.model);
        if (!arg.includes("=")) i++;
        break;
      case "--base-url":
        config.baseUrl = flagValue(argv, i) ?? config.baseUrl;
        if (!arg.includes("=")) i++;
        break;
      case "--api-key":
        config.apiKey = flagValue(argv, i);
        if (!arg.includes("=")) i++;
        break;
      case "-C":
      case "--cwd":
        config.cwd = resolve(flagValue(argv, i) ?? config.cwd);
        if (!arg.includes("=")) i++;
        break;
      case "--yolo":
        config.yolo = true;
        break;
      case "--theme": {
        const value = flagValue(argv, i);
        if (!isThemeMode(value)) throw new Error(`--theme takes "dark" or "light", got ${value ?? "nothing"}`);
        config.theme = value;
        if (!arg.includes("=")) i++;
        break;
      }
      case "--check":
        config.updateCheck = true;
        break;
      case "--update": {
        const value = flagValue(argv, i);
        if (value !== "auto" && value !== "off" && value !== "check") {
          throw new Error(`--update takes "auto", "off" or "check", got ${value ?? "nothing"}`);
        }
        config.updateMode = value;
        if (value === "auto") config.autoUpdate = true;
        if (value === "off") config.autoUpdate = false;
        if (!arg.includes("=")) i++;
        break;
      }
      case "--onboard":
      case "--onboarding":
        config.onboard = true;
        break;
      case "--no-onboarding":
        config.onboard = false;
        break;
      case "--host":
        config.host = flagValue(argv, i) ?? config.host;
        if (!arg.includes("=")) i++;
        break;
      case "--port":
        config.port = Number(flagValue(argv, i)) || config.port;
        if (!arg.includes("=")) i++;
        break;
      case "--max-steps":
        config.maxSteps = Number(flagValue(argv, i)) || config.maxSteps;
        if (!arg.includes("=")) i++;
        break;
      case "--list-models":
        config.listModels = true;
        break;
      case "-h":
      case "--help":
        printHelp();
        process.exit(0);
        break;
      case "-v":
      case "--version":
        console.log(`${APP_NAME} ${APP_VERSION}`);
        process.exit(0);
        break;
      default:
        if (arg.startsWith("-")) {
          throw new Error(`unknown option: ${arg}`);
        }
        if (arg === "serve" && !config.serve && !config.print && config.prompt === undefined) {
          config.serve = true;
          break;
        }
        if (arg === "update" && !config.update && !config.serve && !config.print && config.prompt === undefined) {
          config.update = true;
          break;
        }
        config.prompt = config.prompt ? `${config.prompt} ${arg}` : arg;
    }
  }

  config.baseUrl = config.baseUrl.replace(/\/+$/, "");
  return config;
}

export function printHelp(): void {
  console.log(`zelcode ${APP_VERSION} - a terminal coding agent for the ZelAI gateway

Usage:
  zelcode                     interactive terminal UI
  zelcode -p "fix the bug"     one headless turn, then exit
  echo "review this" | zelcode -p
  zelcode serve               HTTP server (default 127.0.0.1:4096)
  zelcode update [--check]    update this checkout from its git upstream
  zelcode --update auto       keep the CLI updated automatically (off/check too)

Options:
  -p, --print                 headless mode
      --prompt <text>         prompt to run (implies --print)
  -m, --model <id>            model id (default: ${DEFAULT_MODEL})
      --base-url <url>        API base URL (default: ${DEFAULT_BASE_URL})
      --api-key <key>         API key for models that require one
  -C, --cwd <dir>             working directory for the agent
      --yolo                  auto-approve every tool call
      --max-steps <n>         tool-loop step limit (default: 24)
      --host <addr>           bind address for serve (default: 127.0.0.1)
      --port <n>              port for serve (default: 4096)
      --theme <dark|light>    terminal palette
      --no-onboarding         skip the welcome/setup screen
      --onboard               force the welcome/setup screen
      --list-models           print the gateway catalogue and exit
  -h, --help                  show this help
  -v, --version               show the version

Environment:
  ZELAPI_BASE_URL   override the API base URL
  ZELAPI_API_KEY    key sent as Authorization: Bearer (optional)
  ZELCODE_MODEL     default model id
  ZELCODE_CWD       default working directory
  ZELCODE_THEME     dark or light
  ZELCODE_HOME      config and session storage (default ~/.zelcode)`);
}
