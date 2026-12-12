import { channelUrl, videoUrl, type ExportRow } from '../../core/export/table';
import { classifyVideo, formatBreakdown, isInactive, isSuggested, isZeroWatched, summarize } from '../../core/scoring/classify';
import { matchesFilter, selectMatching, sortChannels, type FilterableChannel } from '../../core/scoring/filter';
import { videosInLookback } from '../../core/settings';
import type { ChannelRecord, HistoryCoverage, SkipStats, VideoCacheEntry, VideoItem, WatchStatus, YtmanSettings } from '../../core/types';
import { formatWhen } from '../../core/time';

export interface CleanerVideoRow {
  videoId: string;
  title: string;
  url: string;
  thumbnailUrl?: string;
  publishedLabel: string;
  status: WatchStatus;
  wouldWatch: boolean;
}

export interface CleanerChannelRow extends FilterableChannel {
  url: string;
  avatarUrl?: string;
  selectable: boolean;
  breakdown: string;
  skipPercentLabel: string;
  latestUploadLabel: string;
  error?: string;
  uploadsScanned: boolean;
  videos: CleanerVideoRow[];
  unsubscribeParams?: string;
}

export interface CleanerView {
  rows: CleanerChannelRow[];
  totalChannels: number;
  selectableIds: string[];
}

function latestUploadAt(videos: readonly VideoItem[]): number | null {
  let latest: number | null = null;
  for (const video of videos) {
    if (video.publishedAt == null) continue;
    if (latest == null || video.publishedAt > latest) latest = video.publishedAt;
  }
  return latest;
}

function percentLabel(stats: SkipStats | null): string {
  if (!stats || stats.considered === 0) return '—';
  return `${Math.round(stats.skipRate * 100)}%`;
}

export function buildCleanerView(input: {
  channels: readonly ChannelRecord[];
  videosByChannel: ReadonlyMap<string, VideoCacheEntry>;
  watchedIds: ReadonlySet<string>;
  wouldWatchIds: ReadonlySet<string>;
  whitelist: ReadonlySet<string>;
  coverage: HistoryCoverage;
  settings: YtmanSettings;
  now: number;
}): CleanerView {
  const context = {
    watchedIds: input.watchedIds,
    wouldWatchIds: input.wouldWatchIds,
    coverage: input.coverage,
  };
  const built: CleanerChannelRow[] = [];
  for (const channel of input.channels) {
    if (channel.source !== 'subscriptions' || channel.unsubscribedAt) continue;
    const cache = input.videosByChannel.get(channel.channelId);
    const uploadsScanned = Boolean(cache && !cache.error);
    const windowVideos = cache ? videosInLookback(cache.videos, input.settings.lookback) : [];
    const statuses = uploadsScanned ? windowVideos.map((video) => classifyVideo(video, context)) : [];
    const stats = uploadsScanned ? summarize(statuses) : null;
    const latest = cache ? latestUploadAt(cache.videos) : null;
    const whitelisted = input.whitelist.has(channel.channelId);
    const suggested = stats ? isSuggested(stats, input.settings) : false;
    const inactive = isInactive(
      { scanned: uploadsScanned, videoCount: cache?.videos.length ?? 0, latestUploadAt: latest },
      input.now,
      input.settings.inactiveDays,
    );
    const zeroWatched = isZeroWatched(stats);
    const newest = windowVideos[0];
    let latestUploadLabel = 'Not scanned';
    if (cache?.error) latestUploadLabel = 'Could not load';
    else if (uploadsScanned && windowVideos.length === 0) latestUploadLabel = 'No videos found';
    else if (newest?.publishedText) latestUploadLabel = newest.publishedText;
    else if (latest != null) latestUploadLabel = formatWhen(latest, input.now);
    else if (uploadsScanned) latestUploadLabel = 'Date unavailable';

    built.push({
      channelId: channel.channelId,
      name: channel.name,
      url: channelUrl(channel.channelId),
      avatarUrl: channel.avatarUrl,
      whitelisted,
      selectable: !whitelisted,
      stats,
      latestUploadAt: latest,
      suggested,
      inactive,
      zeroWatched,
      breakdown: stats ? formatBreakdown(stats) : cache?.error ? cache.error : 'Recent videos not scanned yet',
      skipPercentLabel: percentLabel(stats),
      latestUploadLabel,
      error: cache?.error,
      uploadsScanned,
      unsubscribeParams: channel.unsubscribeParams,
      videos: windowVideos.map((video, index) => ({
        videoId: video.videoId,
        title: video.title,
        url: videoUrl(video.videoId),
        thumbnailUrl: video.thumbnailUrl,
        publishedLabel: video.publishedText || (video.publishedAt != null ? formatWhen(video.publishedAt, input.now) : 'Unknown date'),
        status: statuses[index] ?? 'unknown',
        wouldWatch: input.wouldWatchIds.has(video.videoId) && statuses[index] !== 'watched',
      })),
    });
  }

  const filtered = built.filter((row) => matchesFilter(row, input.settings.quickFilter, input.settings.query));
  const rows = sortChannels(filtered, input.settings.sortKey, input.settings.sortDir);
  return {
    rows,
    totalChannels: built.length,
    selectableIds: selectMatching(rows),
  };
}

export function exportRowFromChannel(row: CleanerChannelRow, status = ''): ExportRow {
  return {
    channelId: row.channelId,
    name: row.name,
    url: row.url,
    watched: row.stats?.watched ?? '',
    wouldWatch: row.stats?.wouldWatch ?? '',
    skipped: row.stats?.skipped ?? '',
    unknown: row.stats?.unknown ?? '',
    skipPercent: row.skipPercentLabel,
    latestUpload: row.latestUploadLabel,
    whitelisted: row.whitelisted,
    status,
  };
}
