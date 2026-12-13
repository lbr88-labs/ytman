import type { QuickFilter, SortDir, SortKey, UiMode, YtmanSettings } from './types';

export const MIN_LOOKBACK = 10;
export const MAX_LOOKBACK = 50;
export const UPLOAD_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
export const DAY_MS = 86_400_000;

export const MIN_WINDOW_DAYS = 14;
export const MAX_WINDOW_DAYS = 365;
export const DEFAULT_WINDOW_DAYS = 90;
export const HISTORY_SAFETY_CAP = 10_000;
export const DEFAULT_UPLOAD_CAP = 150;
export const MIN_UPLOAD_CAP = 20;
export const MAX_UPLOAD_CAP = 500;

/** Previous default. Replaced by the time window; migrated when `windowDays` was never saved. */
const LEGACY_HISTORY_LIMIT = 2000;

export const DEFAULT_SETTINGS: YtmanSettings = {
  lookback: 20,
  minSkipped: 8,
  minSkipPercent: 70,
  sortKey: 'skipCount',
  sortDir: 'desc',
  quickFilter: 'suggested',
  query: '',
  windowDays: DEFAULT_WINDOW_DAYS,
  minRecentVideos: 3,
  halfLifeDays: 30,
  historyScanLimit: HISTORY_SAFETY_CAP,
  uploadSafetyCap: DEFAULT_UPLOAD_CAP,
  inactiveDays: 180,
  requestDelayMs: 450,
  bulkDelayMs: 1000,
  uiMode: 'simple',
};

const SORT_KEYS: SortKey[] = ['skipCount', 'skipRate', 'watched', 'latestUpload', 'name'];
const SORT_DIRS: SortDir[] = ['asc', 'desc'];
const FILTERS: QuickFilter[] = ['all', 'suggested', 'zero_watched', 'inactive', 'whitelisted'];

type SettingsInput = Partial<YtmanSettings> & { recencyWindowDays?: number };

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

function readWindowDays(source: SettingsInput): number {
  const raw = source.windowDays ?? source.recencyWindowDays;
  return clampInt(raw, MIN_WINDOW_DAYS, MAX_WINDOW_DAYS, DEFAULT_SETTINGS.windowDays);
}

function readHistoryCap(source: SettingsInput): number {
  if (source.historyScanLimit === LEGACY_HISTORY_LIMIT && source.windowDays == null) return HISTORY_SAFETY_CAP;
  return clampInt(source.historyScanLimit, 100, 20_000, DEFAULT_SETTINGS.historyScanLimit);
}

function readMode(value: unknown): UiMode {
  return value === 'advanced' ? 'advanced' : 'simple';
}

export function sanitizeSettings(input: SettingsInput | null | undefined): YtmanSettings {
  const source = input ?? {};
  return {
    lookback: clampInt(source.lookback, MIN_LOOKBACK, MAX_LOOKBACK, DEFAULT_SETTINGS.lookback),
    minSkipped: clampInt(source.minSkipped, 0, 50, DEFAULT_SETTINGS.minSkipped),
    minSkipPercent: clampInt(source.minSkipPercent, 0, 100, DEFAULT_SETTINGS.minSkipPercent),
    sortKey: oneOf(source.sortKey, SORT_KEYS, DEFAULT_SETTINGS.sortKey),
    sortDir: oneOf(source.sortDir, SORT_DIRS, DEFAULT_SETTINGS.sortDir),
    quickFilter: oneOf(source.quickFilter, FILTERS, DEFAULT_SETTINGS.quickFilter),
    query: typeof source.query === 'string' ? source.query.slice(0, 200) : '',
    windowDays: readWindowDays(source),
    minRecentVideos: clampInt(source.minRecentVideos, 1, 20, DEFAULT_SETTINGS.minRecentVideos),
    halfLifeDays: clampInt(source.halfLifeDays, 1, 365, DEFAULT_SETTINGS.halfLifeDays),
    historyScanLimit: readHistoryCap(source),
    uploadSafetyCap: clampInt(source.uploadSafetyCap, MIN_UPLOAD_CAP, MAX_UPLOAD_CAP, DEFAULT_SETTINGS.uploadSafetyCap),
    inactiveDays: clampInt(source.inactiveDays, 7, 3650, DEFAULT_SETTINGS.inactiveDays),
    requestDelayMs: clampInt(source.requestDelayMs, 200, 5000, DEFAULT_SETTINGS.requestDelayMs),
    bulkDelayMs: clampInt(source.bulkDelayMs, 400, 8000, DEFAULT_SETTINGS.bulkDelayMs),
    uiMode: readMode(source.uiMode),
  };
}
