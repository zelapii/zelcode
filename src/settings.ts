import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export type ThemeMode = "dark" | "light";

export interface McpLocalConfig {
  type?: "local";
  command: string[];
  environment?: Record<string, string>;
  enabled?: boolean;

  cwd?: string;
}

export interface McpRemoteConfig {
  type: "remote";
  url: string;
  headers?: Record<string, string>;
  enabled?: boolean;
}

export type McpConfig = McpLocalConfig | McpRemoteConfig;

export type PermissionAction = "ask" | "allow" | "deny";

export type PermissionConfig = Record<string, PermissionAction>;

export interface AgentConfig {
  description?: string;
  model?: string;
  prompt?: string;

  tools?: Record<string, boolean>;
  permission?: PermissionConfig;

  mode?: "primary" | "subagent" | "all";
}

export interface UpdateConfig {

  auto?: boolean;
}

export interface CompactionConfig {
  auto?: boolean;

  threshold?: number;
}

export interface ModelMetadata {
  name?: string;
  id?: string;
  reasoning?: boolean;
  tool_call?: boolean;
  attachment?: boolean;
  temperature?: boolean;
  [key: string]: unknown;
}

export interface ProviderConfig {
  npm?: string;
  name?: string;
  options?: {
    baseURL?: string;
    apiKey?: string;

    timeout?: number;

    headerTimeout?: number;
  };
  models?: Record<string, ModelMetadata>;
}

export interface ZelcodeConfig {
  $schema?: string;
  theme?: string | { name?: string; mode?: "system" | "dark" | "light" };
  model?: string;

  small_model?: string;
  mcp?: Record<string, McpConfig>;
  keybinds?: Record<string, string>;
  provider?: Record<string, ProviderConfig>;
  instructions?: string[];
  permission?: PermissionConfig;
  agent?: Record<string, AgentConfig>;
  compaction?: CompactionConfig;
  update?: UpdateConfig;

  plugin?: string[];

  autocompact?: boolean;
  [key: string]: unknown;
}

export interface AuthEntry {
  type: "api";
  key: string;
}

export type AuthFile = Record<string, AuthEntry>;

export interface LoadedConfig {
  path: string;

  exists: boolean;
  config: ZelcodeConfig;
  auth: AuthFile;
}

export interface RuntimeSettings {
  apiKey?: string;
  theme?: ThemeMode;
  model?: string;
  baseUrl?: string;
  mcpServers?: Record<string, McpConfig>;
  keybinds?: Record<string, string>;
  agents?: Record<string, AgentConfig>;
  permission?: PermissionConfig;
  autoCompact?: { enabled: boolean; threshold: number };
  autoUpdate?: boolean;
  plugins?: string[];

  smallModel?: string;

  modelLabels?: Record<string, string>;
  requestTimeout?: number;
  headerTimeout?: number;
  onboarded: boolean;
}

export function zelcodeHome(env: Record<string, string | undefined> = process.env): string {
  return env.ZELCODE_HOME ?? join(homedir(), ".zelcode");
}

export function configPath(env: Record<string, string | undefined> = process.env): string {
  return join(zelcodeHome(env), "zelcode.json");
}

export function authPath(env: Record<string, string | undefined> = process.env): string {
  return join(zelcodeHome(env), "auth.json");
}

export function legacyConfigPath(env: Record<string, string | undefined> = process.env): string {
  return join(zelcodeHome(env), "config.json");
}

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === "dark" || value === "light";
}

export function normalizeTheme(value: ZelcodeConfig["theme"]): ThemeMode | undefined {
  if (!value) return undefined;
  if (typeof value === "string") {
    return value.toLowerCase().includes("light") ? "light" : "dark";
  }
  if (value.mode === "light" || value.mode === "dark") return value.mode;
  if (value.name?.toLowerCase().includes("light")) return "light";
  return undefined;
}

async function readJson<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return undefined;
  }
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await rename(tmp, path);
}

export async function loadAuth(
  env: Record<string, string | undefined> = process.env,
): Promise<AuthFile> {
  const auth = await readJson<AuthFile>(authPath(env));
  return auth && typeof auth === "object" ? auth : {};
}

export async function saveApiKey(
  key: string,
  env: Record<string, string | undefined> = process.env,
): Promise<void> {
  const auth = { ...(await loadAuth(env)), zelai: { type: "api" as const, key } };
  await writeJson(authPath(env), auth);
}

interface LegacySettings {
  apiKey?: string;
  theme?: ThemeMode;
  model?: string;
  onboarded?: boolean;
  mcpServers?: Record<string, { command: string; args?: string[]; env?: Record<string, string>; cwd?: string }>;
}

async function migrateLegacy(env: Record<string, string | undefined>): Promise<void> {
  const legacyPath = legacyConfigPath(env);
  const legacy = await readJson<LegacySettings>(legacyPath);
  if (!legacy) return;
  const config: ZelcodeConfig = {};
  if (legacy.theme) config.theme = legacy.theme;
  if (legacy.model) config.model = legacy.model;
  if (legacy.mcpServers) {
    config.mcp = Object.fromEntries(
      Object.entries(legacy.mcpServers).map(([name, server]) => [
        name,
        {
          type: "local" as const,
          command: [server.command, ...(server.args ?? [])],
          ...(server.env ? { environment: server.env } : {}),
          ...(server.cwd ? { cwd: server.cwd } : {}),
        },
      ]),
    );
  }
  await writeJson(configPath(env), config);
  if (legacy.apiKey) await saveApiKey(legacy.apiKey, env);
  await rename(legacyPath, `${legacyPath}.migrated`).catch(() => undefined);
}

function mergeConfig(base: ZelcodeConfig, over: ZelcodeConfig): ZelcodeConfig {
  return {
    ...base,
    ...over,
    mcp: { ...base.mcp, ...over.mcp },
    keybinds: { ...base.keybinds, ...over.keybinds },
    provider: { ...base.provider, ...over.provider },
  };
}

export async function loadZelcodeConfig(
  env: Record<string, string | undefined> = process.env,
  cwd?: string,
): Promise<LoadedConfig> {
  let config = await readJson<ZelcodeConfig>(configPath(env));
  if (config === undefined && (await readJson<LegacySettings>(legacyConfigPath(env)))) {
    await migrateLegacy(env);
    config = await readJson<ZelcodeConfig>(configPath(env));
  }
  const exists = config !== undefined;
  let merged: ZelcodeConfig = config ?? {};
  if (cwd) {
    const projectPath = resolve(cwd, "zelcode.json");
    if (projectPath !== resolve(configPath(env))) {
      const project = await readJson<ZelcodeConfig>(projectPath);
      if (project) merged = mergeConfig(merged, project);
    }
  }
  return { path: configPath(env), exists, config: merged, auth: await loadAuth(env) };
}

export async function updateZelcodeConfig(
  patch: Partial<ZelcodeConfig>,
  env: Record<string, string | undefined> = process.env,
): Promise<ZelcodeConfig> {
  const current = (await readJson<ZelcodeConfig>(configPath(env))) ?? {};
  const next = mergeConfig(current, patch);
  await writeJson(configPath(env), next);
  return next;
}

export function resolveEnvRef(
  value: string | undefined,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  if (!value) return undefined;
  const match = /^\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(value.trim());
  return match ? env[match[1]!] : value;
}

export function toRuntimeSettings(
  loaded: LoadedConfig,
  env: Record<string, string | undefined> = process.env,
): RuntimeSettings {
  const provider = loaded.config.provider?.zelai ?? loaded.config.provider?.zelapi;
  const labels: Record<string, string> = {};
  for (const [id, meta] of Object.entries(provider?.models ?? {})) {
    if (meta?.name) labels[meta.id ?? id] = meta.name;
  }
  return {
    apiKey:
      resolveEnvRef(provider?.options?.apiKey, env) ??
      loaded.auth.zelai?.key ??
      loaded.auth.zelapi?.key,
    theme: normalizeTheme(loaded.config.theme),
    model: loaded.config.model,
    smallModel: loaded.config.small_model,
    modelLabels: labels,
    requestTimeout: provider?.options?.timeout,
    headerTimeout: provider?.options?.headerTimeout,
    baseUrl: provider?.options?.baseURL,
    mcpServers: loaded.config.mcp,
    plugins: loaded.config.plugin,
    keybinds: loaded.config.keybinds,
    agents: loaded.config.agent,
    permission: loaded.config.permission,
    autoCompact: {
      enabled: loaded.config.compaction?.auto ?? loaded.config.autocompact ?? false,
      threshold: loaded.config.compaction?.threshold ?? 80_000,
    },
    autoUpdate: loaded.config.update?.auto ?? false,
    onboarded: loaded.exists,
  };
}
