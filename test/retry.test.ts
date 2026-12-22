import { describe, expect, test } from "bun:test";
import { DEFAULT_RETRIES, DEFAULT_RETRY_DELAY_MS, withRetry } from "../src/retry.ts";

describe("withRetry", () => {
  test("defaults to at least four retries, 30s apart", () => {
    expect(DEFAULT_RETRIES).toBeGreaterThanOrEqual(4);
    expect(DEFAULT_RETRY_DELAY_MS).toBe(30_000);
  });

  test("retries until the operation succeeds", async () => {
    let calls = 0;
    const value = await withRetry(
      async () => {
        calls++;
        if (calls < 3) throw new Error("flaky");
        return "ok";
      },
      { delayMs: 1 },
    );
    expect(value).toBe("ok");
    expect(calls).toBe(3);
  });

  test("gives up after the configured retries and rethrows the last error", async () => {
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls++;
          throw new Error(`fail ${calls}`);
        },
        { retries: 2, delayMs: 1 },
      ),
    ).rejects.toThrow("fail 3");
    expect(calls).toBe(3);
  });

  test("shouldRetry=false stops immediately", async () => {
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls++;
          throw new Error("fatal");
        },
        { delayMs: 1, shouldRetry: () => false },
      ),
    ).rejects.toThrow("fatal");
    expect(calls).toBe(1);
  });

  test("reports each retry", async () => {
    const attempts: number[] = [];
    let calls = 0;
    const value = await withRetry(
      async () => {
        if (++calls < 3) throw new Error("x");
        return "done";
      },
      {
        delayMs: 1,
        onRetry: (info) => {
          attempts.push(info.attempt);
          expect(info.delayMs).toBe(1);
        },
      },
    );
    expect(value).toBe("done");
    expect(attempts).toEqual([1, 2]);
  });

  test("aborting during the wait stops retrying", async () => {
    const controller = new AbortController();
    let calls = 0;
    const promise = withRetry(
      async () => {
        calls++;
        throw new Error("x");
      },
      { delayMs: 1000, signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 10);
    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toBe(1);
  });
});
