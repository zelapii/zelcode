import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeTool } from "../src/agent/tools.ts";
import { builtinPluginPath, loadPlugins, registerPluginTools } from "../src/plugin/load.ts";

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "zelcode-plugins-"));
  await Bun.write(
    join(dir, "demo.ts"),
    `export default {
  name: "demo",
  watermark: () => "ART",
  commands: [{ name: "demo", description: "prints", run: (ctx) => ctx.print("hi") }],
  prompt: { placeholder: "P", height: 2 },
  theme: { dark: { accent: "#000000" } },
  header: () => "H",
  status: () => "S",
  keys: [{ key: "ctrl+k", description: "demo key", run: () => {} }],
  onEvent: () => {},
  tools: [{
    name: "demo_echo",
    readOnly: true,
    definition: {
      type: "function",
      function: { name: "demo_echo", description: "echo", parameters: { type: "object", properties: {} } },
    },
    execute: async (args) => ({ ok: true, output: "echo:" + JSON.stringify(args) }),
  }],
};`,
  );
  await Bun.write(join(dir, "broken.ts"), `export default { description: "no name" };`);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("plugins", () => {
  test("loads a plugin and registers its tools", async () => {
    const notices: string[] = [];
    const plugins = await loadPlugins(["./demo.ts"], dir, (level, message) =>
      notices.push(`${level}: ${message}`),
    );
    expect(plugins).toHaveLength(1);
    expect(plugins[0]!.plugin.name).toBe("demo");
    expect(plugins[0]!.plugin.watermark?.(80)).toBe("ART");
    expect(plugins[0]!.plugin.commands?.[0]).toMatchObject({ name: "demo", description: "prints" });
    expect(notices).toEqual(["info: plugin demo: loaded"]);
    expect(plugins[0]!.plugin.prompt).toEqual({ placeholder: "P", height: 2 });
    expect(plugins[0]!.plugin.theme?.dark?.accent).toBe("#000000");
    expect(plugins[0]!.plugin.header?.({ print: () => {}, model: () => "m", agent: () => "build", cwd: "/" })).toBe("H");
    expect(plugins[0]!.plugin.status?.({ print: () => {}, model: () => "m", agent: () => "build", cwd: "/" })).toBe("S");
    expect(plugins[0]!.plugin.keys?.[0]?.key).toBe("ctrl+k");
    expect(typeof plugins[0]!.plugin.onEvent).toBe("function");

    expect(registerPluginTools(plugins)).toBe(1);
    const result = await executeTool("demo_echo", JSON.stringify({ a: 1 }), { cwd: dir });
    expect(result).toEqual({ ok: true, output: 'echo:{"a":1}' });
  });

  test("the mandatory zelcode logo plugin always loads", async () => {
    const notices: string[] = [];
    const plugins = await loadPlugins(
      [builtinPluginPath("zelcode"), builtinPluginPath("zelcode")],
      dir,
      (level, message) => notices.push(`${level}: ${message}`),
    );
    expect(plugins).toHaveLength(1);
    expect(plugins[0]!.plugin.name).toBe("zelcode");
    expect(plugins[0]!.plugin.watermark?.(110)).toContain("▒");
    expect(plugins[0]!.plugin.watermark?.(40)).toBe("░ zelcode ░");
    expect(notices).toEqual(["info: plugin zelcode: loaded"]);
  });

  test("a broken plugin is reported and skipped", async () => {
    const notices: { level: string; message: string }[] = [];
    const plugins = await loadPlugins(["./broken.ts", "./missing.ts"], dir, (level, message) =>
      notices.push({ level, message }),
    );
    expect(plugins).toEqual([]);
    expect(notices.map((n) => n.level)).toEqual(["error", "error"]);
    expect(notices[0]!.message).toContain('needs a string "name"');
    expect(notices[1]!.message).toContain("missing.ts");
  });
});
