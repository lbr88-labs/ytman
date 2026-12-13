export interface BulkItemResult<T> {
  item: T;
  ok: boolean;
  error?: string;
  skipped?: boolean;
}

export interface BulkProgress<T> {
  index: number;
  total: number;
  item: T;
  ok: boolean;
  error?: string;
}

export interface BulkQueueOptions<T> {
  delayMs: number;
  /** 0..1. 0.5 keeps the delay equal to delayMs. */
  jitter?: () => number;
  sleep?: (ms: number) => Promise<void>;
  worker: (item: T, index: number) => Promise<void>;
  onProgress?: (event: BulkProgress<T>) => void;
}

export function pacedDelay(baseMs: number, jitter: number): number {
  const clamped = Math.min(1, Math.max(0, jitter));
  return Math.round(baseMs * (0.85 + clamped * 0.3));
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Runs items one at a time with a pause between them.
 * A worker error is recorded and the queue continues.
 * stop() finishes the current item and does not start another.
 */
export class BulkQueue<T> {
  private stopped = false;

  constructor(
    private readonly items: readonly T[],
    private readonly options: BulkQueueOptions<T>,
  ) {}

  stop(): void {
    this.stopped = true;
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  async run(): Promise<BulkItemResult<T>[]> {
    const sleep = this.options.sleep ?? defaultSleep;
    const jitter = this.options.jitter ?? Math.random;
    const results: BulkItemResult<T>[] = [];
    for (let index = 0; index < this.items.length; index += 1) {
      if (this.stopped) break;
      if (index > 0) {
        await sleep(pacedDelay(this.options.delayMs, jitter()));
        if (this.stopped) break;
      }
      const item = this.items[index];
      try {
        await this.options.worker(item, index);
        results.push({ item, ok: true });
        this.options.onProgress?.({ index, total: this.items.length, item, ok: true });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        results.push({ item, ok: false, error: message });
        this.options.onProgress?.({ index, total: this.items.length, item, ok: false, error: message });
      }
    }
    return results;
  }
}

export function withoutBlocked<T extends { channelId: string }>(items: readonly T[], blockedIds: ReadonlySet<string>): T[] {
  return items.filter((item) => !blockedIds.has(item.channelId));
}
