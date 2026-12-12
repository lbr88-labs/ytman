import type { QuickFilter, SortDir, SortKey } from '../types';
import type { SkipStats } from '../types';

export interface FilterableChannel {
  channelId: string;
  name: string;
  whitelisted: boolean;
  stats: SkipStats | null;
  latestUploadAt: number | null;
  suggested: boolean;
  inactive: boolean;
  zeroWatched: boolean;
}

export function matchesQuery(name: string, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return name.toLowerCase().includes(needle);
}

export function matchesFilter(channel: FilterableChannel, filter: QuickFilter, query: string): boolean {
  if (!matchesQuery(channel.name, query)) return false;
  switch (filter) {
    case 'all':
      return true;
    case 'suggested':
      return channel.suggested && !channel.whitelisted;
    case 'zero_watched':
      return channel.zeroWatched;
    case 'inactive':
      return channel.inactive;
    case 'whitelisted':
      return channel.whitelisted;
    default:
      return true;
  }
}

/** Bulk selection never includes kept channels. */
export function selectMatching(channels: readonly { channelId: string; whitelisted: boolean }[]): string[] {
  return channels.filter((channel) => !channel.whitelisted).map((channel) => channel.channelId);
}

function nullableNumber(value: number | null | undefined): number | null {
  return value == null || Number.isNaN(value) ? null : value;
}

function compareNullable(a: number | null, b: number | null, dir: SortDir): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  const diff = a - b;
  return dir === 'asc' ? diff : -diff;
}

export function compareChannels<T extends FilterableChannel>(a: T, b: T, key: SortKey, dir: SortDir): number {
  if (key === 'name') {
    const diff = a.name.localeCompare(b.name);
    return dir === 'asc' ? diff : -diff;
  }
  let primary = 0;
  if (key === 'skipCount') primary = compareNullable(nullableNumber(a.stats?.skipped), nullableNumber(b.stats?.skipped), dir);
  else if (key === 'skipRate') {
    const rate = (channel: FilterableChannel) => (channel.stats && channel.stats.considered > 0 ? channel.stats.skipRate : null);
    primary = compareNullable(rate(a), rate(b), dir);
  } else if (key === 'watched') primary = compareNullable(nullableNumber(a.stats?.watched), nullableNumber(b.stats?.watched), dir);
  else primary = compareNullable(a.latestUploadAt, b.latestUploadAt, dir);
  if (primary !== 0) return primary;
  return a.name.localeCompare(b.name);
}

export function sortChannels<T extends FilterableChannel>(channels: readonly T[], key: SortKey, dir: SortDir): T[] {
  return [...channels].sort((a, b) => compareChannels(a, b, key, dir));
}
