import { DAY_MS } from '../settings';
import type { HistoryBucket, HistoryCoverage, HistoryEntry } from '../types';
import { formatIsoDate } from '../time';

const BUCKETS: { label: string; maxDays: number }[] = [
  { label: 'Last 7 days', maxDays: 7 },
  { label: '8–30 days', maxDays: 30 },
  { label: '31–90 days', maxDays: 90 },
  { label: '91–365 days', maxDays: 365 },
  { label: 'Older', maxDays: Number.POSITIVE_INFINITY },
];

export function bucketLabel(ageDays: number): string {
  for (const bucket of BUCKETS) {
    if (ageDays <= bucket.maxDays) return bucket.label;
  }
  return 'Older';
}

export function emptyCoverage(now: number): HistoryCoverage {
  return {
    scannedCount: 0,
    uniqueCount: 0,
    oldestWatchedAt: null,
    newestWatchedAt: null,
    exhausted: false,
    historyPaused: false,
    buckets: BUCKETS.map((bucket) => ({ label: bucket.label, count: 0 })),
    updatedAt: now,
  };
}

export function computeCoverage(
  entries: readonly HistoryEntry[],
  flags: { exhausted: boolean; historyPaused: boolean; scannedCount: number; updatedAt: number; continuation?: string },
  now: number,
): HistoryCoverage {
  const buckets: HistoryBucket[] = BUCKETS.map((bucket) => ({ label: bucket.label, count: 0 }));
  let undated = 0;
  let oldest: number | null = null;
  let newest: number | null = null;
  const seen = new Set<string>();
  for (const entry of entries) {
    seen.add(entry.videoId);
    if (entry.watchedAt == null) {
      undated += 1;
      continue;
    }
    if (oldest == null || entry.watchedAt < oldest) oldest = entry.watchedAt;
    if (newest == null || entry.watchedAt > newest) newest = entry.watchedAt;
    const ageDays = Math.max(0, (now - entry.watchedAt) / DAY_MS);
    const label = bucketLabel(ageDays);
    const bucket = buckets.find((item) => item.label === label);
    if (bucket) bucket.count += 1;
  }
  if (undated > 0) buckets.push({ label: 'Undated', count: undated });
  return {
    scannedCount: flags.scannedCount,
    uniqueCount: seen.size,
    oldestWatchedAt: oldest,
    newestWatchedAt: newest,
    exhausted: flags.exhausted,
    historyPaused: flags.historyPaused,
    buckets,
    updatedAt: flags.updatedAt,
    continuation: flags.continuation,
  };
}

export function formatCoverage(coverage: HistoryCoverage): string {
  if (coverage.scannedCount === 0 && coverage.historyPaused) {
    return 'Watch history is paused or unavailable. Missing videos are not counted as skips.';
  }
  if (coverage.scannedCount === 0) return 'Watch history has not been scanned yet.';
  const oldest = coverage.oldestWatchedAt ? formatIsoDate(coverage.oldestWatchedAt) : 'an unknown date';
  const reach = coverage.exhausted ? 'reached the end of history' : 'more history is still available';
  const paused = coverage.historyPaused ? ' History is paused, so missing videos are not counted as skips.' : '';
  const buckets = coverage.buckets
    .filter((bucket) => bucket.count > 0)
    .map((bucket) => `${bucket.count} ${bucket.label.toLowerCase()}`)
    .join(', ');
  const bucketText = buckets ? ` Buckets: ${buckets}.` : '';
  return `History scanned: ${coverage.uniqueCount} unique videos (${coverage.scannedCount} items) back to ${oldest}; ${reach}.${bucketText}${paused}`;
}
