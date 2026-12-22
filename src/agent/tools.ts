import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import type { ToolDefinition } from "../api/types.ts";

export interface ToolContext {
  cwd: string;
  signal?: AbortSignal;
}

export interface ToolResult {
  ok: boolean;
  output: string;
}

export interface Tool {
  name: string;
  readOnly: boolean;
  definition: ToolDefinition;
  execute(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}

const MAX_TOOL_OUTPUT = 30_000;
const SHELL_TIMEOUT_MS = 120_000;

function clip(text: string, max = MAX_TOOL_OUTPUT): string {
  if (text.length <= max) return text;
  const half = Math.floor(max / 2);
  return `${text.slice(0, half)}\n…[${text.length - max} characters clipped]…\n${text.slice(-half)}`;
}

function safePath(cwd: string, path: string): string {
  const root = resolve(cwd);
  const target = resolve(root, path);
  if (target !== root && !target.startsWith(root + sep)) {
    throw new Error(`path escapes the workspace: ${path}`);
  }
  return target;
}

function str(args: Record<string, unknown>, key: string, fallback?: string): string {
  const value = args[key];
  if (typeof value === "string") return value;
  if (fallback !== undefined) return fallback;
  throw new Error(`missing string argument "${key}"`);
}

function num(args: Record<string, unknown>, key: string, fallback: number): number {
  const value = args[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

const bashTool: Tool = {
  name: "bash",
  readOnly: false,
  definition: {
    type: "function",
    function: {
      name: "bash",
      description:
        "Run a shell command in the workspace and return its combined stdout/stderr. Use it to build, test, search, and inspect the repository.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "The shell command to run." },
          timeout_ms: { type: "number", description: "Optional timeout in milliseconds (default 120000)." },
        },
        required: ["command"],
      },
    },
  },
  async execute(args, ctx) {
    const command = str(args, "command");
    const timeout = Math.min(num(args, "timeout_ms", SHELL_TIMEOUT_MS), SHELL_TIMEOUT_MS);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const onAbort = () => controller.abort();
    ctx.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const proc = Bun.spawn(["bash", "-lc", command], {
        cwd: ctx.cwd,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        signal: controller.signal,
        env: { ...process.env, GIT_PAGER: "cat", PAGER: "cat", TERM: "dumb" },
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      const combined = [stdout, stderr].filter((s) => s.length > 0).join("\n");
      const status = code === 0 ? "" : `\n[exit code ${code}]`;
      return { ok: code === 0, output: clip(combined.trimEnd() + status || "(no output)") };
    } catch (error) {
      if (controller.signal.aborted) {
        return { ok: false, output: `command aborted after ${timeout}ms` };
      }
      throw error;
    } finally {
      clearTimeout(timer);
      ctx.signal?.removeEventListener("abort", onAbort);
    }
  },
};

const readFileTool: Tool = {
  name: "read_file",
  readOnly: true,
  definition: {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a text file from the workspace, optionally a line range. Output is 1-indexed by line number.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "File path relative to the workspace." },
          offset: { type: "number", description: "First line to return (1-indexed)." },
          limit: { type: "number", description: "Maximum number of lines to return (default 2000)." },
        },
        required: ["path"],
      },
    },
  },
  async execute(args, ctx) {
    const path = safePath(ctx.cwd, str(args, "path"));
    const info = await stat(path);
    if (info.isDirectory()) throw new Error(`${args.path} is a directory; use list_files`);
    const text = await readFile(path, "utf8");
    const offset = Math.max(1, num(args, "offset", 1));
    const limit = Math.max(1, num(args, "limit", 2000));
    const lines = text.split("\n");
    if (lines.length > 1 && lines.at(-1) === "") lines.pop();
    const slice = lines.slice(offset - 1, offset - 1 + limit);
    const numbered = slice.map((line, i) => `${offset + i}\t${line}`).join("\n");
    const more = offset - 1 + slice.length < lines.length ? `\n[… ${lines.length - (offset - 1 + slice.length)} more lines]` : "";
    return { ok: true, output: clip(numbered + more) };
  },
};

const writeFileTool: Tool = {
  name: "write_file",
  readOnly: false,
  definition: {
    type: "function",
    function: {
      name: "write_file",
      description: "Create or overwrite a file in the workspace with the given content.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "File path relative to the workspace." },
          content: { type: "string", description: "Full new file content." },
        },
        required: ["path", "content"],
      },
    },
  },
  async execute(args, ctx) {
    const path = safePath(ctx.cwd, str(args, "path"));
    const content = str(args, "content");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, "utf8");
    return { ok: true, output: `wrote ${content.length} bytes to ${relative(ctx.cwd, path) || path}` };
  },
};

const editFileTool: Tool = {
  name: "edit_file",
  readOnly: false,
  definition: {
    type: "function",
    function: {
      name: "edit_file",
      description:
        "Replace an exact string in a file. old_string must appear exactly once unless replace_all is true.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "File path relative to the workspace." },
          old_string: { type: "string", description: "Exact text to replace." },
          new_string: { type: "string", description: "Replacement text." },
          replace_all: { type: "boolean", description: "Replace every occurrence." },
        },
        required: ["path", "old_string", "new_string"],
      },
    },
  },
  async execute(args, ctx) {
    const path = safePath(ctx.cwd, str(args, "path"));
    const oldString = str(args, "old_string");
    const newString = str(args, "new_string");
    if (oldString === newString) throw new Error("old_string and new_string are identical");
    const text = await readFile(path, "utf8");
    const count = text.split(oldString).length - 1;
    if (count === 0) throw new Error("old_string was not found in the file");
    const replaceAll = args.replace_all === true;
    if (count > 1 && !replaceAll) {
      throw new Error(`old_string appears ${count} times; provide more context or set replace_all`);
    }
    const updated = replaceAll ? text.split(oldString).join(newString) : text.replace(oldString, newString);
    await writeFile(path, updated, "utf8");
    return { ok: true, output: `replaced ${replaceAll ? count : 1} occurrence(s) in ${relative(ctx.cwd, path)}` };
  },
};

const listFilesTool: Tool = {
  name: "list_files",
  readOnly: true,
  definition: {
    type: "function",
    function: {
      name: "list_files",
      description: "List files and directories under a workspace path (skips .git and node_modules).",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Directory relative to the workspace (default '.')." },
          depth: { type: "number", description: "Recursion depth (default 2, max 6)." },
        },
        required: [],
      },
    },
  },
  async execute(args, ctx) {
    const root = safePath(ctx.cwd, str(args, "path", "."));
    const depth = Math.min(Math.max(1, num(args, "depth", 2)), 6);
    const entries: string[] = [];
    const walk = async (dir: string, level: number): Promise<void> => {
      if (entries.length >= 500) return;
      const names = await readdir(dir, { withFileTypes: true });
      names.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
      for (const entry of names) {
        if (entry.name === ".git" || entry.name === "node_modules") continue;
        const full = resolve(dir, entry.name);
        const shown = relative(ctx.cwd, full) + (entry.isDirectory() ? "/" : "");
        entries.push(shown);
        if (entry.isDirectory() && level < depth) await walk(full, level + 1);
        if (entries.length >= 500) return;
      }
    };
    await walk(root, 1);
    const more = entries.length >= 500 ? "\n[… list truncated at 500 entries]" : "";
    return { ok: true, output: clip(entries.join("\n") + more) };
  },
};

const taskTool: Tool = {
  name: "task",
  readOnly: false,
  definition: {
    type: "function",
    function: {
      name: "task",
      description:
        "Launch a sub-agent with its own context to handle one self-contained job, and return its final answer. Use it for broad searches or independent work you do not want in your own context.",
      parameters: {
        type: "object",
        properties: {
          description: { type: "string", description: "Short (3-5 word) label for the job." },
          prompt: { type: "string", description: "The complete instruction for the sub-agent, including all context it needs." },
          subagent_type: {
            type: "string",
            enum: ["general", "explore"],
            description:
              "general: all tools (may edit and run commands). explore: read-only investigation.",
          },
        },
        required: ["description", "prompt"],
      },
    },
  },
  async execute() {
    return { ok: false, output: "the task tool can only run inside the agent loop" };
  },
};

const BUILTIN_TOOLS: Tool[] = [
  bashTool,
  readFileTool,
  writeFileTool,
  editFileTool,
  listFilesTool,
  taskTool,
];

const dynamicTools: Tool[] = [];

export function registerTool(tool: Tool): void {
  dynamicTools.push(tool);
}

export function allTools(): Tool[] {
  return [...BUILTIN_TOOLS, ...dynamicTools];
}

export function toolDefinitions(
  mode: string = "build",
  enabled: Record<string, boolean> = {},
  subagents: string[] = [],
): ToolDefinition[] {
  return allTools()
    .filter(
      (tool) =>
        enabled[tool.name] !== false &&
        (mode !== "plan" || tool.readOnly || tool.name === "task"),
    )
    .map((tool) => (tool.name === "task" ? taskDefinition(subagents) : tool.definition));
}

function taskDefinition(subagents: string[]): ToolDefinition {
  const base = taskTool.definition;
  const parameters = structuredClone(base.function.parameters) as {
    properties: Record<string, unknown>;
  };
  parameters.properties.subagent_type = {
    type: "string",
    enum: subagents,
    description: "Which sub-agent handles it. Pick the one whose description fits the job.",
  };
  return { ...base, function: { ...base.function, parameters } };
}

export function permissionCategory(name: string): string {
  if (name === "bash" || name === "powershell") return "bash";
  if (name === "write_file" || name === "edit_file" || name === "apply_patch") return "edit";
  if (name === "task") return "task";
  if (name.includes("__")) return "mcp";
  return "read";
}

export function findTool(name: string): Tool | undefined {
  return allTools().find((tool) => tool.name === name);
}

export function isReadOnlyTool(name: string): boolean {
  return findTool(name)?.readOnly ?? false;
}

export async function executeTool(
  name: string,
  rawArgs: string,
  ctx: ToolContext,
): Promise<ToolResult> {
  const tool = findTool(name);
  if (!tool) return { ok: false, output: `unknown tool: ${name}` };
  let args: Record<string, unknown>;
  try {
    const parsed = rawArgs.trim() ? JSON.parse(rawArgs) : {};
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("arguments must be a JSON object");
    }
    args = parsed as Record<string, unknown>;
  } catch (error) {
    return { ok: false, output: `invalid arguments for ${name}: ${(error as Error).message}` };
  }
  try {
    return await tool.execute(args, ctx);
  } catch (error) {
    return { ok: false, output: `${name} failed: ${(error as Error).message}` };
  }
}

export function describeCall(name: string, rawArgs: string): string {
  try {
    const args = JSON.parse(rawArgs) as Record<string, unknown>;
    if (name === "bash" && typeof args.command === "string") return args.command;
    if (name === "task" && typeof args.description === "string") return `task: ${args.description}`;
    if (typeof args.path === "string") return `${name} ${args.path}`;
  } catch {
  }
  return name;
}
