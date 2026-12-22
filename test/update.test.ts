import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkForUpdate, update } from "../src/update.ts";

let dir: string;
let origin: string;
let seed: string;
let work: string;

const git = (cwd: string, ...args: string[]): string => {
  const proc = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${proc.stderr.toString()}`);
  return proc.stdout.toString().trim();
};

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "zelcode-update-"));
  origin = join(dir, "origin.git");
  seed = join(dir, "seed");
  work = join(dir, "work");
  git(dir, "init", "--bare", "-q", origin);
  git(dir, "clone", "-q", origin, seed);
  git(seed, "config", "user.email", "test@example.com");
  git(seed, "config", "user.name", "test");
  await Bun.write(join(seed, "file.txt"), "one\n");
  git(seed, "add", ".");
  git(seed, "commit", "-qm", "one");
  git(seed, "push", "-q", "origin", "HEAD");
  git(dir, "clone", "-q", origin, work);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("update", () => {
  test("a plain directory is reported as not updatable", async () => {
    const info = await checkForUpdate(join(dir, "seed", "..", "work", "file.txt"));
    expect(info.kind).toBe("none");
  });

  test("detects being behind, then fast-forwards", async () => {
    await Bun.write(join(seed, "file.txt"), "one\ntwo\n");
    git(seed, "commit", "-qam", "two");
    git(seed, "push", "-q");

    const check = await checkForUpdate(work);
    expect(check.kind).toBe("git");
    expect(check.behind).toBe(1);
    expect(check.current).not.toBe(check.latest);

    const dry = await update(true, work);
    expect(dry.updated).toBe(false);
    expect(dry.message).toContain("1 commit(s) behind");

    const result = await update(false, work);
    expect(result.updated).toBe(true);
    expect(result.message).toContain("restart zelcode");
    expect(await Bun.file(join(work, "file.txt")).text()).toBe("one\ntwo\n");
    expect((await checkForUpdate(work)).behind).toBe(0);
  });

  test("a dirty checkout is not pulled", async () => {
    await Bun.write(join(work, "file.txt"), "local edit\n");
    await Bun.write(join(seed, "file.txt"), "one\ntwo\nthree\n");
    git(seed, "commit", "-qam", "three");
    git(seed, "push", "-q");

    const result = await update(false, work);
    expect(result.updated).toBe(false);
    expect(result.message).toContain("local changes");
  });
});
