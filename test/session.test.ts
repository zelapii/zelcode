import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore, defaultSessionsDir, timeAgo } from "../src/session/store.ts";

let dir: string;
let store: SessionStore;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "zelcode-sessions-"));
  store = new SessionStore(dir);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("SessionStore", () => {
  test("saves, lists, loads and removes a session", async () => {
    const session = store.create({ model: "model-a", cwd: "/tmp/work" });
    session.title = "fix the parser";
    session.history = [
      { role: "system", content: "sys" },
      { role: "user", content: "hello" },
    ];
    await store.save(session);

    const listed = await store.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      id: session.id,
      title: "fix the parser",
      model: "model-a",
      messages: 2,
    });

    const loaded = await store.load(session.id);
    expect(loaded?.history).toEqual(session.history);

    await store.remove(session.id);
    expect(await store.list()).toHaveLength(0);
    expect(await store.load(session.id)).toBeUndefined();
  });

  test("lists newest activity first", async () => {
    const older = store.create({ model: "m", cwd: "/tmp" });
    older.title = "older";
    await store.save(older);
    await Bun.sleep(5);
    const newer = store.create({ model: "m", cwd: "/tmp" });
    newer.title = "newer";
    await store.save(newer);
    const listed = await store.list();
    expect(listed.map((s) => s.title).slice(0, 2)).toEqual(["newer", "older"]);
  });

  test("ignores corrupt files and an absent directory", async () => {
    await Bun.write(join(dir, "broken.json"), "{not json");
    const listed = await store.list();
    expect(listed.every((s) => s.id !== "broken")).toBe(true);
    const empty = new SessionStore(join(dir, "does-not-exist"));
    expect(await empty.list()).toEqual([]);
  });
});

test("defaultSessionsDir honors ZELCODE_HOME", () => {
  expect(defaultSessionsDir({ ZELCODE_HOME: "/x" })).toBe("/x/sessions");
});

describe("timeAgo", () => {
  const now = Date.UTC(2026, 0, 1);
  test("formats seconds, minutes, hours, days", () => {
    expect(timeAgo(now - 5_000, now)).toBe("5s ago");
    expect(timeAgo(now - 3 * 60_000, now)).toBe("3m ago");
    expect(timeAgo(now - 5 * 3_600_000, now)).toBe("5h ago");
    expect(timeAgo(now - 48 * 3_600_000, now)).toBe("2d ago");
  });
});
