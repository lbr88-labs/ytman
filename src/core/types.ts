export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };

export interface ParsedChannel {
  channelId: string;
  name: string;
  avatarUrl?: string;
  unsubscribeParams?: string;
  subscribeParams?: string;
}

export interface ChannelRecord extends ParsedChannel {
  fetchedAt: number;
  source: 'subscriptions' | 'manual';
  unsubscribedAt?: number;
}

export interface VideoItem {
  videoId: string;
  title: string;
  publishedText: string;
  publishedAt: number | null;
  thumbnailUrl?: string;
  percentWatched: number | null;
  channelId?: string;
  channelName?: string;
  channelAvatarUrl?: string;
}

export interface VideoCacheEntry {
  channelId: string;
  videos: VideoItem[];
  fetchedAt: number;
  complete: boolean;
  /** Present when the channel has more uploads than the last page we stored. */
  continuation?: string;
  error?: string;
}

export interface HistoryEntry {
  videoId: string;
  title: string;
  channelId?: string;
  channelName?: string;
  channelAvatarUrl?: string;
  thumbnailUrl?: string;
  watchedAt: number | null;
  sectionLabel: string;
}

export type WatchStatus = 'watched' | 'would_watch' | 'skipped' | 'unknown';

export interface SkipStats {
  watched: number;
  wouldWatch: number;
  skipped: number;
  unknown: number;
  total: number;
  /** Videos whose status is known: watched + would watch + skipped. */
  considered: number;
  /** skipped / considered, or 0 when nothing has been classified. */
  skipRate: number;
}

export interface HistoryBucket {
  label: string;
  count: number;
}

export interface HistoryCoverage {
  scannedCount: number;
  uniqueCount: number;
  oldestWatchedAt: number | null;
  newestWatchedAt: number | null;
  exhausted: boolean;
  historyPaused: boolean;
  buckets: HistoryBucket[];
  updatedAt: number;
  continuation?: string;
}

export type ScanPhase = 'subs' | 'history' | 'uploads' | 'done';

export interface ScanCheckpoint {
  phase: ScanPhase;
  subContinuation?: string;
  historyContinuation?: string;
  historyScanned: number;
  uploadIndex: number;
  updatedAt: number;
}

export type SortKey = 'skipCount' | 'skipRate' | 'watched' | 'latestUpload' | 'name';
export type SortDir = 'asc' | 'desc';
export type QuickFilter = 'all' | 'suggested' | 'zero_watched' | 'inactive' | 'whitelisted';
export type UiMode = 'simple' | 'advanced';

export interface YtmanSettings {
  lookback: number;
  minSkipped: number;
  minSkipPercent: number;
  sortKey: SortKey;
  sortDir: SortDir;
  quickFilter: QuickFilter;
  query: string;
  /** Single cutoff for history, uploads, skip scoring, and discover. */
  windowDays: number;
  minRecentVideos: number;
  halfLifeDays: number;
  /** Safety cap on watch-history items. The scan stops earlier once it reaches `windowDays`. */
  historyScanLimit: number;
  /** Per-channel cap so a daily uploader cannot stall the upload scan. */
  uploadSafetyCap: number;
  inactiveDays: number;
  requestDelayMs: number;
  bulkDelayMs: number;
  uiMode: UiMode;
}

export interface SessionInfo {
  loggedIn: boolean;
  origin: string;
  clientName: string;
  clientVersion: string;
}

export interface SubscriptionPage {
  channels: ParsedChannel[];
  continuation?: string;
}

export interface UploadsPage {
  videos: VideoItem[];
  continuation?: string;
}

export interface HistoryPage {
  entries: HistoryEntry[];
  continuation?: string;
  historyPaused: boolean;
}

export interface YouTubeSession {
  info(): Promise<SessionInfo>;
  subscriptionPage(continuation?: string): Promise<SubscriptionPage>;
  uploadsPage(channelId: string, continuation?: string): Promise<UploadsPage>;
  historyPage(continuation?: string): Promise<HistoryPage>;
  subscribe(channelId: string, params?: string): Promise<void>;
  unsubscribe(channelId: string, params?: string): Promise<void>;
  /** Display name for a channel id, used when history did not include one. */
  channelTitle?(channelId: string): Promise<string | undefined>;
}
