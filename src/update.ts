import { existsSync } from "node:fs";
import { resolve } from "node:path";

/** The checkout this build runs from (src/update.ts -> repo root). */
export function projectRoot(): string {
  return resolve(import.meta.dir, "..");
}

interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function run(
  command: string[],
  cwd: string,
  timeoutMs = 30_000,
): Promise<CommandResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const proc = Bun.spawn(command, {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
      signal: controller.signal,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat" },
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { code, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (error) {
    if (controller.signal.aborted) {
      return { code: 124, stdout: "", stderr: `timed out after ${timeoutMs}ms` };
    }
    return { code: 1, stdout: "", stderr: (error as Error).message };
  } finally {
    clearTimeout(timer);
  }
}

export interface UpdateInfo {
  kind: "git" | "none";
  branch?: string;
  dirty?: boolean;
  /** Commits behind the upstream; undefined when there is no upstream. */
  behind?: number;
  current?: string;
  latest?: string;
}

/** Look at the checkout without changing it. */
export async function checkForUpdate(root: string = projectRoot()): Promise<UpdateInfo> {
  const inside = await run(["git", "rev-parse", "--is-inside-work-tree"], root);
  if (inside.code !== 0 || inside.stdout !== "true") return { kind: "none" };

  const branch = (await run(["git", "rev-parse", "--abbrev-ref", "HEAD"], root)).stdout;
  const dirty = (await run(["git", "status", "--porcelain"], root)).stdout.length > 0;
  const upstream = await run(
    ["git", "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
    root,
  );
  if (upstream.code !== 0) return { kind: "git", branch, dirty };

  const fetched = await run(["git", "fetch", "--quiet"], root);
  const current = (await run(["git", "rev-parse", "--short", "HEAD"], root)).stdout;
  if (fetched.code !== 0) {
    return { kind: "git", branch, dirty, current, behind: undefined };
  }
  const behind =
    Number((await run(["git", "rev-list", "--count", "HEAD..@{u}"], root)).stdout) || 0;
  const latest = (await run(["git", "rev-parse", "--short", "@{u}"], root)).stdout;
  return { kind: "git", branch, dirty, behind, current, latest };
}

export interface UpdateResult {
  updated: boolean;
  message: string;
}

/**
 * Update this checkout from its git upstream (`--ff-only`) and refresh
 * dependencies. With `checkOnly`, report what would happen instead.
 */
export async function update(
  checkOnly = false,
  root: string = projectRoot(),
): Promise<UpdateResult> {
  const info = await checkForUpdate(root);
  if (info.kind === "none") {
    return {
      updated: false,
      message: "this zelcode build is not a git checkout; reinstall it manually",
    };
  }
  if (info.behind === undefined) {
    return {
      updated: false,
      message: `cannot reach the upstream of ${info.branch ?? "this branch"}; check the remote`,
    };
  }
  if (info.behind === 0) {
    return { updated: false, message: `already up to date (${info.current})` };
  }
  if (checkOnly) {
    return {
      updated: false,
      message: `${info.behind} commit(s) behind ${info.branch} (${info.current} → ${info.latest})`,
    };
  }
  if (info.dirty) {
    return {
      updated: false,
      message: "the checkout has local changes; commit or stash them first",
    };
  }

  const pull = await run(["git", "pull", "--ff-only"], root, 120_000);
  if (pull.code !== 0) {
    return { updated: false, message: `git pull failed: ${pull.stderr || pull.stdout}` };
  }
  if (existsSync(resolve(root, "package.json"))) {
    const install = await run([process.execPath, "install"], root, 300_000);
    if (install.code !== 0) {
      return {
        updated: true,
        message: `updated ${info.current} → ${info.latest}, but dependency install failed: ${install.stderr || install.stdout}`,
      };
    }
  }
  return {
    updated: true,
    message: `updated ${info.current} → ${info.latest}; restart zelcode to use it`,
  };
}
