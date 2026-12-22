export const DEFAULT_RETRIES = 4;
export const DEFAULT_RETRY_DELAY_MS = 30_000;

export interface RetryInfo {
  attempt: number;
  retries: number;
  delayMs: number;
  error: unknown;
}

export interface RetryOptions {
  retries?: number;
  delayMs?: number;
  signal?: AbortSignal;
  shouldRetry?: (error: unknown) => boolean;
  onRetry?: (info: RetryInfo) => void;
}

function abortError(): DOMException {
  return new DOMException("aborted", "AbortError");
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function withRetry<T>(
  operation: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const retries = options.retries ?? DEFAULT_RETRIES;
  const delayMs = options.delayMs ?? DEFAULT_RETRY_DELAY_MS;
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= retries) throw error;
      if (options.signal?.aborted) throw abortError();
      if (options.shouldRetry?.(error) === false) throw error;
      options.onRetry?.({ attempt: attempt + 1, retries, delayMs, error });
      await sleep(delayMs, options.signal);
    }
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
