import type { HistoryCoverage, SkipStats, VideoItem, WatchStatus } from '../types';

export interface ClassifyContext {
  watchedIds: ReadonlySet<string>;
  wouldWatchIds: ReadonlySet<string>;
  coverage: Pick<HistoryCoverage, 'exhausted' | 'historyPaused' | 'oldestWatchedAt' | 'scannedCount'>;
}

export function historyIsUsable(coverage: ClassifyContext['coverage']): boolean {
  if (coverage.historyPaused) return false;
  if (coverage.exhausted) return true;
  return coverage.oldestWatchedAt != null;
}

/**
 * A video counts as skipped only when the scanned history is enough to say
 * the viewer did not watch it. "Would have watched" is an explicit correction
 * and never counts as a skip. A real watch wins over that mark.
 */
export function classifyVideo(video: Pick<VideoItem, 'videoId' | 'publishedAt' | 'percentWatched'>, context: ClassifyContext): WatchStatus {
  if ((video.percentWatched ?? 0) > 0 || context.watchedIds.has(video.videoId)) return 'watched';
  if (context.wouldWatchIds.has(video.videoId)) return 'would_watch';
  if (!historyIsUsable(context.coverage)) return 'unknown';
  if (context.coverage.exhausted) return 'skipped';
  if (video.publishedAt == null || context.coverage.oldestWatchedAt == null) return 'unknown';
  if (video.publishedAt >= context.coverage.oldestWatchedAt) return 'skipped';
  return 'unknown';
}

export function summarize(statuses: readonly WatchStatus[]): SkipStats {
  let watched = 0;
  let wouldWatch = 0;
  let skipped = 0;
  let unknown = 0;
  for (const status of statuses) {
    if (status === 'watched') watched += 1;
    else if (status === 'would_watch') wouldWatch += 1;
    else if (status === 'skipped') skipped += 1;
    else unknown += 1;
  }
  const total = statuses.length;
  const considered = watched + wouldWatch + skipped;
  return {
    watched,
    wouldWatch,
    skipped,
    unknown,
    total,
    considered,
    skipRate: considered === 0 ? 0 : skipped / considered,
  };
}

export function formatBreakdown(stats: SkipStats): string {
  const parts = [
    `Watched: ${stats.watched}`,
    `Would watch: ${stats.wouldWatch}`,
    `Skipped: ${stats.skipped}`,
  ];
  if (stats.unknown > 0) parts.push(`Unknown: ${stats.unknown}`);
  return parts.join(' · ');
}

export function isSuggested(
  stats: SkipStats,
  threshold: { minSkipped: number; minSkipPercent: number; applyMinSkipped?: boolean },
): boolean {
  if (stats.considered === 0 || stats.total < 1) return false;
  if (threshold.applyMinSkipped !== false && stats.skipped < threshold.minSkipped) return false;
  return stats.skipRate * 100 >= threshold.minSkipPercent - 1e-6;
}

export function isZeroWatched(stats: SkipStats | null): boolean {
  if (!stats) return false;
  return stats.considered > 0 && stats.watched === 0;
}

export function isInactive(
  input: { scanned: boolean; videoCount: number; latestUploadAt: number | null },
  now: number,
  inactiveDays: number,
): boolean {
  if (!input.scanned) return false;
  if (input.videoCount === 0) return true;
  if (input.latestUploadAt == null) return false;
  return now - input.latestUploadAt >= inactiveDays * 86_400_000;
}

export function classifyChannelVideos(videos: readonly VideoItem[], context: ClassifyContext): { statuses: WatchStatus[]; stats: SkipStats } {
  const statuses = videos.map((video) => classifyVideo(video, context));
  return { statuses, stats: summarize(statuses) };
}
