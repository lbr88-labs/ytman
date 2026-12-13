import { DAY_MS } from './settings';
import { formatIsoDate } from './time';
import type { HistoryCoverage } from './types';

export function windowCutoffMs(now: number, windowDays: number): number {
  return now - windowDays * DAY_MS;
}

/** `Last 90 days (since 2026-09-14)` */
export function formatWindowLabel(windowDays: number, now: number): string {
  return `Last ${windowDays} days (since ${formatIsoDate(windowCutoffMs(now, windowDays))})`;
}

type CoverageSlice = Pick<HistoryCoverage, 'exhausted' | 'historyPaused' | 'oldestWatchedAt' | 'scannedCount' | 'continuation'>;

/**
 * History was scanned newest-first and stopped before the requested window,
 * with a saved continuation, so Scan can walk further back instead of starting over.
 */
export function historyNeedsExtend(coverage: CoverageSlice, now: number, windowDays: number, safetyCap: number): boolean {
  if (coverage.historyPaused || coverage.exhausted) return false;
  if (!coverage.continuation) return false;
  if (coverage.scannedCount >= safetyCap) return false;
  if (coverage.oldestWatchedAt == null) return true;
  return coverage.oldestWatchedAt > windowCutoffMs(now, windowDays);
}

/**
 * Uploads are fetched back to the time window. When history hit the safety cap
 * before that date, stop at the oldest scanned watch instead — older uploads
 * cannot be scored yet.
 */
export function uploadScanCutoff(
  now: number,
  windowDays: number,
  coverage: Pick<HistoryCoverage, 'exhausted' | 'historyPaused' | 'oldestWatchedAt' | 'scannedCount'>,
  safetyCap: number,
): number {
  const windowCutoff = windowCutoffMs(now, windowDays);
  const hitCap =
    !coverage.exhausted &&
    !coverage.historyPaused &&
    coverage.scannedCount >= safetyCap &&
    coverage.oldestWatchedAt != null &&
    coverage.oldestWatchedAt > windowCutoff;
  if (hitCap && coverage.oldestWatchedAt != null) return Math.max(windowCutoff, coverage.oldestWatchedAt);
  return windowCutoff;
}

export function oldestPublishedAt(videos: readonly { publishedAt: number | null }[]): number | null {
  let oldest: number | null = null;
  for (const video of videos) {
    if (video.publishedAt == null) continue;
    if (oldest == null || video.publishedAt < oldest) oldest = video.publishedAt;
  }
  return oldest;
}

/** Keep newest-first order. Undated uploads stay; anything older than the cutoff drops out. */
export function videosInWindow<T extends { publishedAt: number | null }>(videos: readonly T[], cutoff: number): T[] {
  return videos.filter((video) => video.publishedAt == null || video.publishedAt >= cutoff);
}

export function cacheCoversCutoff(
  cache: {
    videos: readonly { publishedAt: number | null }[];
    complete: boolean;
    continuation?: string;
    error?: string;
    fetchedAt: number;
  },
  cutoff: number,
  cap: number,
  now: number,
  ttlMs: number,
): boolean {
  if (cache.error) return false;
  if (now - cache.fetchedAt >= ttlMs) return false;
  if (cache.videos.length >= cap) return true;
  if (cache.videos.some((video) => video.publishedAt != null && video.publishedAt < cutoff)) return true;
  if (cache.complete && !cache.continuation) return true;
  return false;
}
