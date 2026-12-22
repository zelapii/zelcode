import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "../src/config.ts";
import {
  authPath,
  configPath,
  loadAuth,
  loadZelcodeConfig,
  normalizeTheme,
  saveApiKey,
  toRuntimeSettings,
  updateZelcodeConfig,
  zelcodeHome,
} from "../src/settings.ts";
import { palette } from "../src/ui/theme.ts";
import { modelTier } from "../src/models.ts";

let dir: string;
let env: Record<string, string>;

const mode = async (path: string): Promise<number> => (await stat(path)).mode & 0o777;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "zelcode-settings-"));
  env = { ZELCODE_HOME: dir };
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("zelcode.json", () => {
  test("paths honor ZELCODE_HOME", () => {
    expect(zelcodeHome(env)).toBe(dir);
    expect(configPath(env)).toBe(join(dir, "zelcode.json"));
    expect(authPath(env)).toBe(join(dir, "auth.json"));
  });

  test("an absent file is not a configured install", async () => {
    const loaded = await loadZelcodeConfig(env);
    expect(loaded.exists).toBe(false);
    expect(loaded.config).toEqual({});
    expect(toRuntimeSettings(loaded).onboarded).toBe(false);
  });

  test("writes zelcode.json with 0600 and merges nested sections", async () => {
    await updateZelcodeConfig({ theme: "light", model: "model-a" }, env);
    await updateZelcodeConfig(
      { mcp: { one: { type: "local", command: ["bun", "one.ts"] } } },
      env,
    );
    await updateZelcodeConfig(
      { mcp: { two: { type: "local", command: ["bun", "two.ts"], enabled: false } } },
      env,
    );
    expect(await mode(configPath(env))).toBe(0o600);
    const loaded = await loadZelcodeConfig(env);
    expect(loaded.exists).toBe(true);
    expect(loaded.config.theme).toBe("light");
    expect(loaded.config.model).toBe("model-a");
    expect(Object.keys(loaded.config.mcp ?? {}).sort()).toEqual(["one", "two"]);
  });

  test("the API key lives in auth.json, not zelcode.json", async () => {
    await saveApiKey("secret-key", env);
    expect(await mode(authPath(env))).toBe(0o600);
    expect(await loadAuth(env)).toEqual({ zelai: { type: "api", key: "secret-key" } });
    const loaded = await loadZelcodeConfig(env);
    expect(JSON.stringify(loaded.config)).not.toContain("secret-key");
    expect(toRuntimeSettings(loaded).apiKey).toBe("secret-key");
  });

  test("a project zelcode.json layers over the global one", async () => {
    const project = await mkdtemp(join(tmpdir(), "zelcode-project-"));
    try {
      await Bun.write(
        join(project, "zelcode.json"),
        JSON.stringify({ model: "project-model", mcp: { three: { type: "local", command: ["bun"] } } }),
      );
      const loaded = await loadZelcodeConfig(env, project);
      expect(loaded.config.model).toBe("project-model");
      expect(Object.keys(loaded.config.mcp ?? {}).sort()).toEqual(["one", "three", "two"]);
      expect(loaded.config.theme).toBe("light");
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });
});

describe("legacy config.json migration", () => {
  test("moves the old shape into zelcode.json + auth.json", async () => {
    const legacyHome = await mkdtemp(join(tmpdir(), "zelcode-legacy-"));
    const legacyEnv = { ZELCODE_HOME: legacyHome };
    try {
      await Bun.write(
        join(legacyHome, "config.json"),
        JSON.stringify({
          apiKey: "old-key",
          theme: "light",
          model: "old-model",
          onboarded: true,
          mcpServers: { fixture: { command: "bun", args: ["server.ts"], env: { A: "1" } } },
        }),
      );
      const loaded = await loadZelcodeConfig(legacyEnv);
      expect(loaded.exists).toBe(true);
      expect(loaded.config.theme).toBe("light");
      expect(loaded.config.model).toBe("old-model");
      expect(loaded.config.mcp?.fixture).toEqual({
        type: "local",
        command: ["bun", "server.ts"],
        environment: { A: "1" },
      });
      expect(loaded.auth.zelai?.key).toBe("old-key");
      expect(await Bun.file(join(legacyHome, "config.json.migrated")).exists()).toBe(true);
      expect(await Bun.file(join(legacyHome, "config.json")).exists()).toBe(false);
    } finally {
      await rm(legacyHome, { recursive: true, force: true });
    }
  });
});

describe("mapping into the runtime", () => {
  test("theme accepts opencode-style values", () => {
    expect(normalizeTheme("light")).toBe("light");
    expect(normalizeTheme("tokyonight")).toBe("dark");
    expect(normalizeTheme({ mode: "light" })).toBe("light");
    expect(normalizeTheme({ name: "paper-light" })).toBe("light");
    expect(normalizeTheme(undefined)).toBeUndefined();
  });

  test("provider options supply the base URL and key", async () => {
    const loaded = await loadZelcodeConfig(env);
    const settings = toRuntimeSettings({
      ...loaded,
      config: {
        ...loaded.config,
        provider: { zelai: { options: { baseURL: "https://example.test/v1", apiKey: "provider-key" } } },
      },
    });
    expect(settings.baseUrl).toBe("https://example.test/v1");
    expect(settings.apiKey).toBe("provider-key");
  });

  test("parseArgs consumes the runtime settings", async () => {
    const settings = toRuntimeSettings(await loadZelcodeConfig(env));
    const config = parseArgs([], {}, settings);
    expect(config.theme).toBe("light");
    expect(config.model).toBe("model-a");
    expect(config.apiKey).toBe("secret-key");
    expect(config.onboard).toBe(false);
    expect(config.leader).toBe("ctrl+x");

    const overridden = parseArgs(
      ["--theme", "dark", "--onboard", "--model", "m2"],
      {},
      { ...settings, keybinds: { leader: "ctrl+a" } },
    );
    expect(overridden.theme).toBe("dark");
    expect(overridden.onboard).toBe(true);
    expect(overridden.model).toBe("m2");
    expect(overridden.leader).toBe("ctrl+a");
  });

  test("the ZelAI schema drives model ids, labels and timeouts", () => {
    const settings = toRuntimeSettings(
      {
        path: "/tmp/zelcode.json",
        exists: true,
        auth: {},
        config: {
          provider: {
            zelai: {
              options: {
                apiKey: "{env:MY_KEY}",
                baseURL: "https://example.test/v1",
                timeout: 5000,
                headerTimeout: 1000,
              },
              models: { "mistral-5-nano": { name: "Mistral 5 Nano" } },
            },
          },
          model: "zelai/mistral-5-nano",
          small_model: "zelai/glm-5.3-flash",
        },
      },
      { MY_KEY: "from-env" },
    );
    expect(settings.apiKey).toBe("from-env");
    expect(settings.modelLabels).toEqual({ "mistral-5-nano": "Mistral 5 Nano" });

    const config = parseArgs([], {}, settings);
    expect(config.model).toBe("mistral-5-nano");
    expect(config.smallModel).toBe("glm-5.3-flash");
    expect(config.modelLabels).toEqual({ "mistral-5-nano": "Mistral 5 Nano" });
    expect(config.baseUrl).toBe("https://example.test/v1");
    expect(config.requestTimeout).toBe(5000);
    expect(config.headerTimeout).toBe(1000);
    expect(parseArgs(["--model", "zelai/other-model"], {}, settings).model).toBe("other-model");
  });

  test("--no-onboarding wins and --theme is validated", () => {
    expect(parseArgs(["--no-onboarding"], {}, { onboarded: false }).onboard).toBe(false);
    expect(() => parseArgs(["--theme", "neon"], {}, { onboarded: true })).toThrow(/dark.*light/);
  });
});

test("both palettes define the same tokens", () => {
  expect(Object.keys(palette("light")).sort()).toEqual(Object.keys(palette("dark")).sort());
});

test("serve subcommand and its flags", () => {
  const config = parseArgs(["serve", "--port", "1234", "--host", "0.0.0.0"], {}, { onboarded: true });
  expect(config.serve).toBe(true);
  expect(config.port).toBe(1234);
  expect(config.host).toBe("0.0.0.0");
  expect(config.prompt).toBeUndefined();

  const prompt = parseArgs(["-p", "serve this"], {}, { onboarded: true });
  expect(prompt.serve).toBe(false);
  expect(prompt.prompt).toBe("serve this");
});

test("the agnes family is free, everything else is payg", () => {
  expect(modelTier("agnes-3.0-flash")).toBe("free");
  expect(modelTier("Agnes-4-pro")).toBe("free");
  expect(modelTier("deepseek-v4.1-flash")).toBe("payg");
  expect(modelTier("mistral-5-nano")).toBe("payg");
});

test("auto-update comes from zelcode.json and --update", async () => {
  const home = await mkdtemp(join(tmpdir(), "zelcode-autoupdate-"));
  const localEnv = { ZELCODE_HOME: home };
  try {
    await updateZelcodeConfig({ update: { auto: true } }, localEnv);
    const settings = toRuntimeSettings(await loadZelcodeConfig(localEnv));
    expect(settings.autoUpdate).toBe(true);
    expect(parseArgs([], {}, settings).autoUpdate).toBe(true);

    const off = parseArgs(["--update", "off"], {}, settings);
    expect(off.updateMode).toBe("off");
    expect(off.autoUpdate).toBe(false);

    expect(parseArgs(["--update", "auto"], {}, { onboarded: true }).autoUpdate).toBe(true);
    expect(parseArgs(["--update", "check"], {}, { onboarded: true }).updateMode).toBe("check");
    expect(() => parseArgs(["--update", "sometimes"], {}, { onboarded: true })).toThrow(/auto/);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("a provider-prefixed model selects that provider", () => {
  const settings = toRuntimeSettings(
    {
      path: "/tmp/zelcode.json",
      exists: true,
      auth: { openai: { type: "api", key: "openai-key" } },
      config: {
        model: "openai/gpt-4o",
        provider: {
          zelai: { options: { baseURL: "https://zelapi.web.id/v1", apiKey: "zk" } },
          openai: {
            options: { baseURL: "https://api.openai.com/v1" },
            models: { "gpt-4o": { name: "GPT-4o" } },
          },
        },
      },
    },
    {},
  );
  expect(settings.provider).toBe("openai");
  expect(settings.baseUrl).toBe("https://api.openai.com/v1");
  expect(settings.apiKey).toBe("openai-key");
  expect(settings.modelLabels).toEqual({ "gpt-4o": "GPT-4o" });
  expect(settings.providers?.zelai?.baseURL).toBe("https://zelapi.web.id/v1");

  const config = parseArgs([], {}, settings);
  expect(config.provider).toBe("openai");
  expect(config.model).toBe("gpt-4o");
  expect(config.providers.openai?.baseURL).toBe("https://api.openai.com/v1");
});
