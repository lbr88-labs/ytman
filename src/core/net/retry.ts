export function backoffMs(attempt: number, base = 1000, cap = 20_000): number {
  return Math.min(cap, base * 2 ** attempt);
}

export async function withRetries<T>(
  fn: () => Promise<T>,
  options: {
    attempts: number;
    sleep: (ms: number) => Promise<void>;
    isRetryable: (error: unknown) => boolean;
    baseDelayMs?: number;
  },
): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < options.attempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      last = error;
      const more = attempt < options.attempts - 1;
      if (!more || !options.isRetryable(error)) throw error;
      await options.sleep(backoffMs(attempt, options.baseDelayMs ?? 1000));
    }
  }
  throw last;
}
