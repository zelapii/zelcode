import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChatMessage } from "../api/types.ts";
import { zelcodeHome } from "../settings.ts";

/** Token counters kept with a session. */
export interface SessionStats {
  input: number;
  output: number;
  cached: number;
  /** Prompt + completion tokens of the last model call. */
  context: number;
}

/** One conversation, as persisted on disk. */
export interface SessionRecord {
  id: string;
  title: string;
  model: string;
  cwd: string;
  createdAt: number;
  updatedAt: number;
  history: ChatMessage[];
  /** Absent in sessions written before stats existed. */
  stats?: SessionStats;
}

export type SessionMeta = Omit<SessionRecord, "history"> & { messages: number };

/** Where sessions live: `$ZELCODE_HOME/sessions`, default `~/.zelcode/sessions`. */
export function defaultSessionsDir(env: Record<string, string | undefined> = process.env): string {
  return join(zelcodeHome(env), "sessions");
}

function newId(now: number): string {
  const time = now.toString(36);
  const random = Math.random().toString(36).slice(2, 8);
  return `${time}-${random}`;
}

/**
 * The session index: one JSON file per conversation under `dir`.
 *
 * Writes are best-effort from the UI's point of view; a failed save is
 * reported by the caller instead of losing the in-memory conversation.
 */
export class SessionStore {
  readonly dir: string;

  constructor(dir: string = defaultSessionsDir()) {
    this.dir = dir;
  }

  private file(id: string): string {
    return join(this.dir, `${id}.json`);
  }

  /** Create an empty session; it is not written until the first `save`. */
  create(options: { model: string; cwd: string; history?: ChatMessage[] }): SessionRecord {
    const now = Date.now();
    return {
      id: newId(now),
      title: "",
      model: options.model,
      cwd: options.cwd,
      createdAt: now,
      updatedAt: now,
      history: options.history ?? [],
    };
  }

  async save(session: SessionRecord): Promise<void> {
    session.updatedAt = Date.now();
    await mkdir(this.dir, { recursive: true });
    const file = this.file(session.id);
    const tmp = `${file}.tmp`;
    await writeFile(tmp, JSON.stringify(session, null, 2), "utf8");
    await rename(tmp, file);
  }

  async load(id: string): Promise<SessionRecord | undefined> {
    try {
      const text = await readFile(this.file(id), "utf8");
      const parsed = JSON.parse(text) as SessionRecord;
      if (typeof parsed.id !== "string" || !Array.isArray(parsed.history)) return undefined;
      return parsed;
    } catch {
      return undefined;
    }
  }

  /** Every stored session, newest activity first. */
  async list(): Promise<SessionMeta[]> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return [];
    }
    const sessions: SessionMeta[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const record = await this.load(name.slice(0, -".json".length));
      if (!record) continue;
      const { history, ...meta } = record;
      sessions.push({ ...meta, messages: history.length });
    }
    return sessions.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async remove(id: string): Promise<void> {
    await rm(this.file(id), { force: true });
  }
}

/** "3m ago" style label for session lists. */
export function timeAgo(timestamp: number, now: number = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}
