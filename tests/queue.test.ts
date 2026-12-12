import { describe, expect, it } from 'vitest';
import { BulkQueue, pacedDelay, withoutBlocked } from '../src/core/queue/bulk-queue';
import { backoffMs, withRetries } from '../src/core/net/retry';
import { YouTubeRequestError } from '../src/core/youtube/errors';

describe('throttled bulk queue', () => {
  it('waits between items, continues after errors, and stops before the next item', async () => {
    const sleeps: number[] = [];
    const worked: string[] = [];
    const queue = new BulkQueue(['a', 'b', 'c'], {
      delayMs: 1000,
      jitter: () => 0.5,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      worker: async (item) => {
        worked.push(item);
        if (item === 'a') queue.stop();
        if (item === 'b') throw new Error('nope');
      },
    });
    const results = await queue.run();
    expect(worked).toEqual(['a']);
    expect(sleeps).toEqual([]);
    expect(results).toEqual([{ item: 'a', ok: true }]);
    expect(pacedDelay(1000, 0.5)).toBe(1000);
    expect(pacedDelay(1000, 0)).toBe(850);
    expect(pacedDelay(1000, 1)).toBe(1150);
  });

  it('records a failed item and still processes the rest after the delay', async () => {
    const sleeps: number[] = [];
    const queue = new BulkQueue(['a', 'b', 'c'], {
      delayMs: 800,
      jitter: () => 0.5,
      sleep: async (ms) => {
        sleeps.push(ms);
        queue.stop();
      },
      worker: async (item) => {
        if (item === 'a') throw new Error('rate limit');
      },
    });
    const results = await queue.run();
    expect(results.map((result) => result.item)).toEqual(['a']);
    expect(results[0].ok).toBe(false);
    expect(sleeps).toEqual([800]);
  });

  it('runs every item when nothing stops it', async () => {
    const seen: number[] = [];
    const queue = new BulkQueue([1, 2, 3], {
      delayMs: 10,
      jitter: () => 0.5,
      sleep: async () => {},
      worker: async (_item, index) => {
        seen.push(index);
      },
    });
    const results = await queue.run();
    expect(seen).toEqual([0, 1, 2]);
    expect(results.every((result) => result.ok)).toBe(true);
  });

  it('never returns whitelisted channels to the worker list', () => {
    const items = [{ channelId: 'keep' }, { channelId: 'drop' }];
    expect(withoutBlocked(items, new Set(['keep']))).toEqual([{ channelId: 'drop' }]);
  });
});

describe('retries', () => {
  it('backs off and retries retryable failures', async () => {
    const waits: number[] = [];
    let attempts = 0;
    const value = await withRetries(
      async () => {
        attempts += 1;
        if (attempts < 3) throw new YouTubeRequestError('slow down', 429, true);
        return 'ok';
      },
      {
        attempts: 4,
        sleep: async (ms) => {
          waits.push(ms);
        },
        isRetryable: (error) => error instanceof YouTubeRequestError && error.retryable,
      },
    );
    expect(value).toBe('ok');
    expect(waits).toEqual([backoffMs(0), backoffMs(1)]);
  });

  it('does not retry a signed-out response', async () => {
    let attempts = 0;
    await expect(
      withRetries(
        async () => {
          attempts += 1;
          throw new YouTubeRequestError('Sign in to YouTube to use ytman.', 401, false);
        },
        { attempts: 4, sleep: async () => {}, isRetryable: (error) => error instanceof YouTubeRequestError && error.retryable },
      ),
    ).rejects.toThrow(/Sign in/);
    expect(attempts).toBe(1);
  });
});
