import type { HistoryEntry } from './types';

function latestTime(a: number | null, b: number | null): number | null {
  if (a == null) return b;
  if (b == null) return a;
  return Math.max(a, b);
}

export function mergeHistoryEntries(a: HistoryEntry, b: HistoryEntry): HistoryEntry {
  const watchedAt = latestTime(a.watchedAt, b.watchedAt);
  const preferred = watchedAt != null && b.watchedAt === watchedAt ? b : a;
  const other = preferred === a ? b : a;
  return {
    videoId: a.videoId,
    title: preferred.title || other.title,
    channelId: preferred.channelId || other.channelId,
    channelName: preferred.channelName || other.channelName,
    channelAvatarUrl: preferred.channelAvatarUrl || other.channelAvatarUrl,
    thumbnailUrl: preferred.thumbnailUrl || other.thumbnailUrl,
    watchedAt,
    sectionLabel: preferred.sectionLabel || other.sectionLabel,
  };
}

export function indexHistory(entries: readonly HistoryEntry[]): Map<string, HistoryEntry> {
  const map = new Map<string, HistoryEntry>();
  for (const entry of entries) {
    const existing = map.get(entry.videoId);
    map.set(entry.videoId, existing ? mergeHistoryEntries(existing, entry) : entry);
  }
  return map;
}
