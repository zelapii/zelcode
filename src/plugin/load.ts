import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { registerTool } from "../agent/tools.ts";
import type { ZelcodePlugin } from "./types.ts";

export interface LoadedPlugin {
  path: string;
  plugin: ZelcodePlugin;
}

export type PluginNotice = (level: "info" | "error", message: string) => void;

const cache = new Map<string, Promise<LoadedPlugin>>();

/** A plugin shipped with zelcode itself, under `plugins/` in the repo. */
export function builtinPluginPath(name: string): string {
  return resolve(import.meta.dir, "../../plugins", `${name}.ts`);
}

function validate(value: unknown, path: string): ZelcodePlugin {
  if (typeof value !== "object" || value === null) {
    throw new Error("the module must default-export a plugin object");
  }
  const plugin = value as ZelcodePlugin;
  if (typeof plugin.name !== "string" || !plugin.name) {
    throw new Error('the plugin needs a string "name"');
  }
  if (plugin.watermark !== undefined && typeof plugin.watermark !== "function") {
    throw new Error('"watermark" must be a function returning a string');
  }
  if (plugin.commands !== undefined && !Array.isArray(plugin.commands)) {
    throw new Error('"commands" must be an array');
  }
  if (plugin.tools !== undefined && !Array.isArray(plugin.tools)) {
    throw new Error('"tools" must be an array');
  }
  return plugin;
}

/** Import one plugin module (cached per resolved path). */
export function loadPlugin(path: string, baseDir: string): Promise<LoadedPlugin> {
  const resolved = resolve(baseDir, path);
  const existing = cache.get(resolved);
  if (existing) return existing;
  const loading = (async () => {
    const module = (await import(pathToFileURL(resolved).href)) as { default?: unknown };
    const plugin = validate(module.default, resolved);
    return { path: resolved, plugin };
  })();
  cache.set(resolved, loading);
  loading.catch(() => cache.delete(resolved));
  return loading;
}

/** Load every configured plugin; a broken one is reported and skipped. */
export async function loadPlugins(
  paths: string[],
  baseDir: string,
  onNotice: PluginNotice,
): Promise<LoadedPlugin[]> {
  const loaded: LoadedPlugin[] = [];
  const seen = new Set<string>();
  for (const path of paths) {
    const resolved = resolve(baseDir, path);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    try {
      const entry = await loadPlugin(path, baseDir);
      loaded.push(entry);
      onNotice("info", `plugin ${entry.plugin.name}: loaded`);
    } catch (error) {
      onNotice("error", `plugin ${path}: ${(error as Error).message}`);
    }
  }
  return loaded;
}

/** Register the tools plugins contribute; returns how many were added. */
export function registerPluginTools(plugins: LoadedPlugin[]): number {
  let count = 0;
  for (const { plugin } of plugins) {
    for (const tool of plugin.tools ?? []) {
      registerTool(tool);
      count++;
    }
  }
  return count;
}
