import { usableChannelName } from '../youtube/channel-name';
import { DAY_MS } from '../settings';
import type { HistoryEntry } from '../types';
import { formatWhen } from '../time';

export interface Recommendation {
  channelId: string;
  channelName: string;
  avatarUrl?: string;
  uniqueVideos: number;
  lastWatchedAt: number;
  lastWatchedLabel: string;
  score: number;
  dismissed: boolean;
  videoIds: string[];
}

export interface RecommendOptions {
  entries: readonly HistoryEntry[];
  subscribedIds: ReadonlySet<string>;
  dismissedIds: ReadonlySet<string>;
  now: number;
  windowDays: number;
  minUniqueVideos: number;
  halfLifeDays: number;
  includeDismissed?: boolean;
}

/** Newer watches count more. A watch one half-life ago is worth half of a watch just now. */
export function recencyWeight(ageMs: number, halfLifeDays: number): number {
  const age = Math.max(0, ageMs);
  if (halfLifeDays <= 0) return 1;
  return 0.5 ** (age / (halfLifeDays * DAY_MS));
}

export function inRecencyWindow(watchedAt: number, now: number, windowDays: number): boolean {
  const age = now - watchedAt;
  return age <= windowDays * DAY_MS;
}

/**
 * Channels the viewer is not subscribed to, scored only from watches inside the
 * recency window. Rewatches of the same video do not increase the unique count;
 * the most recent watch is the one that is weighted.
 */
export function recommendChannels(options: RecommendOptions): Recommendation[] {
  const grouped = new Map<string, Map<string, HistoryEntry>>();
  const names = new Map<string, { name: string; avatarUrl?: string; seenAt: number }>();

  for (const entry of options.entries) {
    if (!entry.channelId || entry.watchedAt == null) continue;
    if (!inRecencyWindow(entry.watchedAt, options.now, options.windowDays)) continue;
    if (options.subscribedIds.has(entry.channelId)) continue;

    let videos = grouped.get(entry.channelId);
    if (!videos) {
      videos = new Map();
      grouped.set(entry.channelId, videos);
    }
    const previous = videos.get(entry.videoId);
    if (!previous || (previous.watchedAt ?? 0) < entry.watchedAt) videos.set(entry.videoId, entry);

    const meta = names.get(entry.channelId);
    const named = usableChannelName(entry.channelName, entry.channelId);
    if (!meta || entry.watchedAt >= meta.seenAt) {
      names.set(entry.channelId, {
        name: named || (meta && usableChannelName(meta.name, entry.channelId)) || entry.channelId,
        avatarUrl: entry.channelAvatarUrl || meta?.avatarUrl,
        seenAt: entry.watchedAt,
      });
    } else {
      if (named && !usableChannelName(meta.name, entry.channelId)) meta.name = named;
      if (!meta.avatarUrl && entry.channelAvatarUrl) meta.avatarUrl = entry.channelAvatarUrl;
    }
  }

  const recommendations: Recommendation[] = [];
  for (const [channelId, videos] of grouped) {
    const dismissed = options.dismissedIds.has(channelId);
    if (dismissed && !options.includeDismissed) continue;
    if (videos.size < options.minUniqueVideos) continue;

    let score = 0;
    let lastWatchedAt = 0;
    const videoIds: string[] = [];
    for (const video of videos.values()) {
      const watchedAt = video.watchedAt ?? 0;
      score += recencyWeight(options.now - watchedAt, options.halfLifeDays);
      if (watchedAt > lastWatchedAt) lastWatchedAt = watchedAt;
      videoIds.push(video.videoId);
    }
    const meta = names.get(channelId);
    recommendations.push({
      channelId,
      channelName: meta?.name || channelId,
      avatarUrl: meta?.avatarUrl,
      uniqueVideos: videos.size,
      lastWatchedAt,
      lastWatchedLabel: formatWhen(lastWatchedAt, options.now),
      score,
      dismissed,
      videoIds,
    });
  }

  recommendations.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.uniqueVideos !== a.uniqueVideos) return b.uniqueVideos - a.uniqueVideos;
    if (b.lastWatchedAt !== a.lastWatchedAt) return b.lastWatchedAt - a.lastWatchedAt;
    return a.channelName.localeCompare(b.channelName);
  });
  return recommendations;
}
