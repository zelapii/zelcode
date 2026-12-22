import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeTool } from "../src/agent/tools.ts";

let cwd: string;

beforeAll(async () => {
  cwd = await mkdtemp(join(tmpdir(), "zelcode-test-"));
});

afterAll(async () => {
  await rm(cwd, { recursive: true, force: true });
});

const run = (name: string, args: unknown) =>
  executeTool(name, JSON.stringify(args), { cwd });

describe("file tools", () => {
  test("write_file then read_file round-trips with line numbers", async () => {
    const write = await run("write_file", { path: "src/hello.ts", content: "const a = 1;\nconst b = 2;\n" });
    expect(write.ok).toBe(true);
    const read = await run("read_file", { path: "src/hello.ts" });
    expect(read.ok).toBe(true);
    expect(read.output).toBe("1\tconst a = 1;\n2\tconst b = 2;");
  });

  test("read_file supports offsets and limits", async () => {
    await run("write_file", { path: "lines.txt", content: "one\ntwo\nthree\nfour\n" });
    const read = await run("read_file", { path: "lines.txt", offset: 2, limit: 2 });
    expect(read.output).toBe("2\ttwo\n3\tthree\n[… 1 more lines]");
  });

  test("edit_file replaces exactly one occurrence", async () => {
    await run("write_file", { path: "edit.txt", content: "alpha beta alpha" });
    const single = await run("edit_file", { path: "edit.txt", old_string: "beta", new_string: "gamma" });
    expect(single.ok).toBe(true);
    const ambiguous = await run("edit_file", { path: "edit.txt", old_string: "alpha", new_string: "x" });
    expect(ambiguous.ok).toBe(false);
    expect(ambiguous.output).toContain("2 times");
    const all = await run("edit_file", {
      path: "edit.txt",
      old_string: "alpha",
      new_string: "x",
      replace_all: true,
    });
    expect(all.ok).toBe(true);
    const read = await run("read_file", { path: "edit.txt" });
    expect(read.output).toBe("1\tx gamma x");
  });

  test("path traversal outside the workspace is refused", async () => {
    const read = await run("read_file", { path: "../../etc/passwd" });
    expect(read.ok).toBe(false);
    expect(read.output).toContain("escapes the workspace");
  });

  test("list_files walks directories and skips .git/node_modules", async () => {
    await run("write_file", { path: "tree/a.txt", content: "a" });
    await run("write_file", { path: "tree/nested/b.txt", content: "b" });
    await run("write_file", { path: "tree/node_modules/skip.txt", content: "no" });
    const list = await run("list_files", { path: "tree", depth: 3 });
    expect(list.output.split("\n").sort()).toEqual(["tree/a.txt", "tree/nested/", "tree/nested/b.txt"]);
  });
});

describe("bash tool", () => {
  test("returns combined output and the exit code", async () => {
    const ok = await run("bash", { command: "echo hello && pwd" });
    expect(ok.ok).toBe(true);
    expect(ok.output).toContain("hello");
    expect(ok.output).toContain(cwd);
    const failed = await run("bash", { command: "echo oops >&2; exit 3" });
    expect(failed.ok).toBe(false);
    expect(failed.output).toContain("oops");
    expect(failed.output).toContain("exit code 3");
  });
});

describe("dispatch", () => {
  test("unknown tools and malformed arguments become tool errors", async () => {
    const unknown = await executeTool("nope", "{}", { cwd });
    expect(unknown.ok).toBe(false);
    const malformed = await executeTool("bash", "{not json", { cwd });
    expect(malformed.ok).toBe(false);
    expect(malformed.output).toContain("invalid arguments");
  });
});
