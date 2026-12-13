import type { QuickFilter, SortDir, SortKey, YtmanSettings } from './types';

export const MIN_LOOKBACK = 10;
export const MAX_LOOKBACK = 50;
export const UPLOAD_FETCH_LIMIT = 50;
export const UPLOAD_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
export const DAY_MS = 86_400_000;

export const RECENCY_WINDOWS = [30, 60, 90, 180, 365] as const;

export const DEFAULT_SETTINGS: YtmanSettings = {
  lookback: 20,
  minSkipped: 8,
  minSkipPercent: 70,
  sortKey: 'skipCount',
  sortDir: 'desc',
  quickFilter: 'suggested',
  query: '',
  recencyWindowDays: 90,
  minRecentVideos: 3,
  halfLifeDays: 30,
  historyScanLimit: 2000,
  inactiveDays: 180,
  requestDelayMs: 450,
  bulkDelayMs: 1000,
};

const SORT_KEYS: SortKey[] = ['skipCount', 'skipRate', 'watched', 'latestUpload', 'name'];
const SORT_DIRS: SortDir[] = ['asc', 'desc'];
const FILTERS: QuickFilter[] = ['all', 'suggested', 'zero_watched', 'inactive', 'whitelisted'];

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

export function clampLookback(value: number): number {
  return clampInt(value, MIN_LOOKBACK, MAX_LOOKBACK, DEFAULT_SETTINGS.lookback);
}

/** Newest-first list, cut to the user's lookback. */
export function videosInLookback<T>(videos: readonly T[], lookback: number): T[] {
  return videos.slice(0, clampLookback(lookback));
}

export function sanitizeSettings(input: Partial<YtmanSettings> | null | undefined): YtmanSettings {
  const source = input ?? {};
  return {
    lookback: clampInt(source.lookback, MIN_LOOKBACK, MAX_LOOKBACK, DEFAULT_SETTINGS.lookback),
    minSkipped: clampInt(source.minSkipped, 0, 50, DEFAULT_SETTINGS.minSkipped),
    minSkipPercent: clampInt(source.minSkipPercent, 0, 100, DEFAULT_SETTINGS.minSkipPercent),
    sortKey: oneOf(source.sortKey, SORT_KEYS, DEFAULT_SETTINGS.sortKey),
    sortDir: oneOf(source.sortDir, SORT_DIRS, DEFAULT_SETTINGS.sortDir),
    quickFilter: oneOf(source.quickFilter, FILTERS, DEFAULT_SETTINGS.quickFilter),
    query: typeof source.query === 'string' ? source.query.slice(0, 200) : '',
    recencyWindowDays: clampInt(source.recencyWindowDays, 7, 3650, DEFAULT_SETTINGS.recencyWindowDays),
    minRecentVideos: clampInt(source.minRecentVideos, 1, 50, DEFAULT_SETTINGS.minRecentVideos),
    halfLifeDays: clampInt(source.halfLifeDays, 1, 365, DEFAULT_SETTINGS.halfLifeDays),
    historyScanLimit: clampInt(source.historyScanLimit, 100, 20000, DEFAULT_SETTINGS.historyScanLimit),
    inactiveDays: clampInt(source.inactiveDays, 7, 3650, DEFAULT_SETTINGS.inactiveDays),
    requestDelayMs: clampInt(source.requestDelayMs, 200, 5000, DEFAULT_SETTINGS.requestDelayMs),
    bulkDelayMs: clampInt(source.bulkDelayMs, 400, 8000, DEFAULT_SETTINGS.bulkDelayMs),
  };
}
