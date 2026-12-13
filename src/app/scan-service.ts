import { enrichHistoryNames, missingChannelName } from '../core/youtube/channel-name';
import { computeCoverage, emptyCoverage } from '../core/scoring/coverage';
import { UPLOAD_CACHE_TTL_MS } from '../core/settings';
import { cacheCoversCutoff, historyNeedsExtend, uploadScanCutoff, windowCutoffMs } from '../core/window';
import type { YtmanRepository } from '../core/storage/repository';
import { toChannelRecord } from '../core/storage/repository';
import type { CoverageFlags } from '../core/storage/repository';
import { indexHistory } from '../core/history-merge';
import type {
  ChannelRecord,
  HistoryCoverage,
  HistoryEntry,
  ScanCheckpoint,
  VideoCacheEntry,
  YouTubeSession,
  YtmanSettings,
} from '../core/types';

export class ScanAborted extends Error {
  constructor() {
    super('Scan cancelled');
    this.name = 'ScanAborted';
  }
}

export type ScanStatus = 'idle' | 'running' | 'paused' | 'error' | 'done';

export interface ScanProgress {
  subsFound: number;
  historyScanned: number;
  uploadsDone: number;
  uploadsTotal: number;
  uploadErrors: number;
}

export interface ScanSnapshot {
  status: ScanStatus;
  phase: ScanCheckpoint['phase'];
  channels: ChannelRecord[];
  videos: ReadonlyMap<string, VideoCacheEntry>;
  history: HistoryEntry[];
  watchedIds: ReadonlySet<string>;
  coverage: HistoryCoverage;
  progress: ScanProgress;
  error?: string;
  subscribedIds: ReadonlySet<string>;
}

export interface ScanDeps {
  session: YouTubeSession;
  repo: YtmanRepository;
  getSettings: () => YtmanSettings;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

function initialCheckpoint(now: number): ScanCheckpoint {
  return { phase: 'subs', historyScanned: 0, uploadIndex: 0, updatedAt: now };
}

export class ScanService {
  private status: ScanStatus = 'idle';
  private channels: ChannelRecord[] = [];
  private videos = new Map<string, VideoCacheEntry>();
  private history: HistoryEntry[] = [];
  private watchedIds = new Set<string>();
  private coverage: HistoryCoverage;
  private checkpoint: ScanCheckpoint;
  private error: string | undefined;
  private pauseRequested = false;
  private abortRequested = false;
  /** User asked to rescan uploads even when the cache is still inside its TTL. */
  private forceUploads = false;
  private resumeResolvers: (() => void)[] = [];
  private runPromise: Promise<void> | null = null;
  /** Channels unsubscribed while this service is alive. A later scan page must not resurrect them. */
  private readonly unsubscribedIds = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly deps: ScanDeps) {
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.coverage = emptyCoverage(this.now());
    this.checkpoint = initialCheckpoint(this.now());
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener();
  }

  isActive(): boolean {
    return this.runPromise != null;
  }

  snapshot(): ScanSnapshot {
    const activeChannels = this.channels.filter((channel) => !channel.unsubscribedAt);
    let uploadErrors = 0;
    for (const entry of this.videos.values()) if (entry.error) uploadErrors += 1;
    return {
      status: this.status,
      phase: this.checkpoint.phase,
      channels: this.channels,
      videos: this.videos,
      history: this.history,
      watchedIds: this.watchedIds,
      coverage: this.coverage,
      error: this.error,
      subscribedIds: new Set(activeChannels.map((channel) => channel.channelId)),
      progress: {
        subsFound: this.channels.filter((channel) => channel.source === 'subscriptions' && !channel.unsubscribedAt).length,
        historyScanned: this.checkpoint.historyScanned,
        uploadsDone: Math.min(this.checkpoint.uploadIndex, activeChannels.length),
        uploadsTotal: activeChannels.filter((channel) => channel.source === 'subscriptions').length,
        uploadErrors,
      },
    };
  }

  async hydrate(): Promise<void> {
    const [channels, videos, history, checkpoint, flags] = await Promise.all([
      this.deps.repo.getChannels(),
      this.deps.repo.getAllVideos(),
      this.deps.repo.getHistoryEntries(),
      this.deps.repo.getCheckpoint(),
      this.deps.repo.getCoverageFlags(),
    ]);
    this.channels = channels;
    this.videos = new Map(videos.map((entry) => [entry.channelId, entry]));
    this.history = history;
    this.rebuildWatched();
    this.checkpoint = checkpoint ?? initialCheckpoint(this.now());
    this.coverage = computeCoverage(
      this.history,
      flags ?? { exhausted: false, historyPaused: false, scannedCount: this.checkpoint.historyScanned, updatedAt: this.now() },
      this.now(),
    );
    if (this.checkpoint.phase === 'done' && channels.length) this.status = 'done';
    this.emit();
    void this.enrichMissingNames();
  }

  pause(): void {
    if (!this.isActive()) return;
    this.pauseRequested = true;
    this.status = 'paused';
    this.emit();
  }

  resume(): void {
    this.pauseRequested = false;
    if (this.status === 'paused' && this.isActive()) this.status = 'running';
    const waiting = this.resumeResolvers;
    this.resumeResolvers = [];
    for (const resolve of waiting) resolve();
    this.emit();
  }

  async cancel(): Promise<void> {
    if (!this.isActive()) return;
    this.abortRequested = true;
    this.resume();
    await this.runPromise?.catch(() => undefined);
    this.abortRequested = false;
  }

  start(mode: 'fresh' | 'resume'): Promise<void> {
    if (this.runPromise) return this.runPromise;
    this.pauseRequested = false;
    this.abortRequested = false;
    this.runPromise = this.run(mode).finally(() => {
      this.runPromise = null;
    });
    return this.runPromise;
  }

  async restart(): Promise<void> {
    this.forceUploads = false;
    await this.cancel();
    return this.start('fresh');
  }

  needsDeeperHistory(): boolean {
    const settings = this.deps.getSettings();
    return historyNeedsExtend(this.coverage, this.now(), settings.windowDays, settings.historyScanLimit);
  }

  /**
   * Scan, resume, or extend. Widening the time window continues watch history
   * from the saved continuation and does not clear subscriptions or history.
   */
  async scanForWindow(): Promise<void> {
    if (this.isActive()) return;
    const started = this.channels.length > 0 || this.checkpoint.phase !== 'subs' || this.checkpoint.historyScanned > 0;
    if (this.checkpoint.phase !== 'done' && started) return this.start('resume');
    if (this.needsDeeperHistory()) {
      await this.armHistoryExtend();
      return this.start('resume');
    }
    if (this.checkpoint.phase === 'done') {
      this.forceUploads = true;
      this.checkpoint.phase = 'subs';
      this.checkpoint.subContinuation = undefined;
      this.checkpoint.uploadIndex = 0;
      this.checkpoint.updatedAt = this.now();
      await this.deps.repo.saveCheckpoint(this.checkpoint);
      return this.start('resume');
    }
    return this.start('fresh');
  }

  async continueHistory(): Promise<void> {
    if (this.isActive() || !this.needsDeeperHistory()) return;
    await this.armHistoryExtend();
    return this.start('resume');
  }

  private async armHistoryExtend(): Promise<void> {
    this.checkpoint.phase = 'history';
    this.checkpoint.historyContinuation = this.coverage.continuation;
    this.checkpoint.historyScanned = this.coverage.scannedCount;
    this.checkpoint.uploadIndex = 0;
    this.checkpoint.updatedAt = this.now();
    await this.deps.repo.saveCheckpoint(this.checkpoint);
  }

  async noteUnsubscribed(channelId: string, at: number): Promise<void> {
    this.unsubscribedIds.add(channelId);
    const channel = this.channels.find((item) => item.channelId === channelId);
    if (channel) channel.unsubscribedAt = at;
    await this.deps.repo.markUnsubscribed(channelId, at);
    this.emit();
  }

  async noteSubscribed(channelId: string, name: string, avatarUrl?: string): Promise<void> {
    this.unsubscribedIds.delete(channelId);
    const existing = this.channels.find((channel) => channel.channelId === channelId);
    if (existing) {
      existing.unsubscribedAt = undefined;
      existing.name = name || existing.name;
      if (avatarUrl) existing.avatarUrl = avatarUrl;
      await this.deps.repo.saveChannels([existing]);
    } else {
      const record: ChannelRecord = {
        channelId,
        name: name || channelId,
        avatarUrl,
        fetchedAt: this.now(),
        source: 'manual',
      };
      this.channels.push(record);
      await this.deps.repo.saveChannels([record]);
    }
    this.emit();
  }

  private rebuildWatched(): void {
    this.watchedIds = new Set(indexHistory(this.history).keys());
  }

  private delay(): number {
    return this.deps.getSettings().requestDelayMs;
  }

  private async gate(): Promise<void> {
    if (this.abortRequested) throw new ScanAborted();
    while (this.pauseRequested && !this.abortRequested) {
      this.status = 'paused';
      this.emit();
      await new Promise<void>((resolve) => this.resumeResolvers.push(resolve));
    }
    if (this.abortRequested) throw new ScanAborted();
  }

  private async pace(): Promise<void> {
    await this.sleep(this.delay());
  }

  private async run(mode: 'fresh' | 'resume'): Promise<void> {
    this.status = 'running';
    this.error = undefined;
    this.emit();
    try {
      if (mode === 'fresh') {
        await this.deps.repo.clearScanData();
        this.channels = [];
        this.videos = new Map();
        this.history = [];
        this.watchedIds = new Set();
        this.checkpoint = initialCheckpoint(this.now());
        this.coverage = emptyCoverage(this.now());
        await this.deps.repo.saveCheckpoint(this.checkpoint);
      } else {
        this.checkpoint = (await this.deps.repo.getCheckpoint()) ?? this.checkpoint;
      }

      if (this.checkpoint.phase === 'subs') await this.scanSubs();
      if (this.checkpoint.phase === 'subs') this.checkpoint.phase = 'history';
      if (this.checkpoint.phase === 'history') await this.scanHistory();
      if (this.checkpoint.phase === 'history') this.checkpoint.phase = 'uploads';
      if (this.checkpoint.phase === 'uploads') await this.scanUploads();
      this.checkpoint.phase = 'done';
      this.checkpoint.updatedAt = this.now();
      await this.deps.repo.saveCheckpoint(this.checkpoint);
      this.status = 'done';
    } catch (error) {
      if (error instanceof ScanAborted) {
        this.status = 'idle';
      } else {
        this.status = 'error';
        this.error = error instanceof Error ? error.message : String(error);
        this.checkpoint.updatedAt = this.now();
        await this.deps.repo.saveCheckpoint(this.checkpoint);
      }
    }
    this.emit();
  }

  private droppedDuringScan(channelId: string): boolean {
    if (this.unsubscribedIds.has(channelId)) return true;
    return Boolean(this.channels.find((channel) => channel.channelId === channelId)?.unsubscribedAt);
  }

  private mergeChannel(incoming: ChannelRecord): void {
    const index = this.channels.findIndex((channel) => channel.channelId === incoming.channelId);
    if (this.unsubscribedIds.has(incoming.channelId)) {
      if (index === -1) return;
      const existing = this.channels[index];
      if (incoming.name) existing.name = incoming.name;
      if (incoming.avatarUrl) existing.avatarUrl = incoming.avatarUrl;
      if (incoming.unsubscribeParams) existing.unsubscribeParams = incoming.unsubscribeParams;
      if (!existing.unsubscribedAt) existing.unsubscribedAt = this.now();
      return;
    }
    if (index === -1) {
      this.channels.push(incoming);
      return;
    }
    const existing = this.channels[index];
    this.channels[index] = {
      ...existing,
      ...incoming,
      name: incoming.name || existing.name,
      avatarUrl: incoming.avatarUrl || existing.avatarUrl,
      source: 'subscriptions',
      unsubscribedAt: undefined,
      fetchedAt: incoming.fetchedAt,
    };
  }

  private async scanSubs(): Promise<void> {
    const seenTokens = new Set<string>();
    let pages = 0;
    let continuation = this.checkpoint.subContinuation;
    while (pages < 400) {
      await this.gate();
      const page = await this.deps.session.subscriptionPage(continuation);
      const now = this.now();
      const records = page.channels.map((channel) => toChannelRecord(channel, now));
      for (const record of records) this.mergeChannel(record);
      if (records.length) await this.deps.repo.saveChannels(this.channels.filter((channel) => records.some((record) => record.channelId === channel.channelId)));
      continuation = page.continuation;
      this.checkpoint.subContinuation = continuation;
      this.checkpoint.phase = 'subs';
      this.checkpoint.updatedAt = now;
      await this.deps.repo.saveCheckpoint(this.checkpoint);
      this.emit();
      if (!continuation || seenTokens.has(continuation)) break;
      seenTokens.add(continuation);
      pages += 1;
      await this.pace();
    }
  }

  private async enrichMissingNames(): Promise<void> {
    const lookup = this.deps.session.channelTitle;
    if (!lookup) return;
    const needs = this.history.some((entry) => entry.channelId && missingChannelName(entry.channelName, entry.channelId));
    if (!needs) return;
    const enriched = await enrichHistoryNames(this.history, (channelId) => lookup(channelId));
    const updates = enriched.filter((entry, index) => entry.channelName !== this.history[index]?.channelName);
    if (!updates.length) return;
    await this.deps.repo.saveHistoryEntries(updates);
    this.history = enriched;
    this.emit();
  }

  private async refreshCoverage(flags: CoverageFlags): Promise<void> {
    await this.deps.repo.saveCoverageFlags(flags);
    this.coverage = computeCoverage(this.history, flags, this.now());
  }

  private historyCutoff(): number {
    return windowCutoffMs(this.now(), this.deps.getSettings().windowDays);
  }

  private reachedHistoryWindow(): boolean {
    const oldest = this.coverage.oldestWatchedAt;
    if (oldest == null) return false;
    return oldest <= this.historyCutoff();
  }

  private async scanHistory(): Promise<void> {
    // An earlier pass already walked history to its end. Scanning again should
    // not start over from the newest page.
    if (!this.checkpoint.historyContinuation && this.checkpoint.historyScanned > 0) return;
    const seenTokens = new Set<string>();
    let continuation = this.checkpoint.historyContinuation;
    let pages = 0;
    let historyPaused = false;
    while (pages < 2000 && this.checkpoint.historyScanned < this.deps.getSettings().historyScanLimit) {
      if (this.reachedHistoryWindow()) break;
      await this.gate();
      const page = await this.deps.session.historyPage(continuation);
      if (page.entries.length) {
        await this.deps.repo.saveHistoryEntries(page.entries);
        const indexed = indexHistory([...this.history, ...page.entries]);
        this.history = [...indexed.values()];
        this.rebuildWatched();
      }
      this.checkpoint.historyScanned += page.entries.length;
      continuation = page.continuation;
      this.checkpoint.historyContinuation = continuation;
      historyPaused = page.historyPaused;
      const exhausted = (!continuation || page.entries.length === 0) && !historyPaused;
      const flags: CoverageFlags = {
        exhausted,
        historyPaused,
        scannedCount: this.checkpoint.historyScanned,
        updatedAt: this.now(),
        continuation,
      };
      await this.refreshCoverage(flags);
      this.checkpoint.updatedAt = this.now();
      await this.deps.repo.saveCheckpoint(this.checkpoint);
      this.emit();
      if (historyPaused || exhausted || this.reachedHistoryWindow()) break;
      if (continuation && seenTokens.has(continuation)) break;
      if (continuation) seenTokens.add(continuation);
      pages += 1;
      await this.pace();
    }
    await this.enrichMissingNames();
    if (!historyPaused && !this.coverage.exhausted && this.checkpoint.historyScanned >= this.deps.getSettings().historyScanLimit) {
      const flags = (await this.deps.repo.getCoverageFlags()) ?? {
        exhausted: false,
        historyPaused: false,
        scannedCount: this.checkpoint.historyScanned,
        updatedAt: this.now(),
        continuation,
      };
      flags.scannedCount = this.checkpoint.historyScanned;
      flags.continuation = continuation;
      flags.exhausted = false;
      await this.refreshCoverage(flags);
    }
  }

  private uploadCutoff(): number {
    const settings = this.deps.getSettings();
    return uploadScanCutoff(this.now(), settings.windowDays, this.coverage, settings.historyScanLimit);
  }

  private async fetchUploads(
    channelId: string,
    seed?: VideoCacheEntry,
  ): Promise<{ videos: VideoCacheEntry['videos']; complete: boolean; continuation?: string }> {
    const cutoff = this.uploadCutoff();
    const cap = this.deps.getSettings().uploadSafetyCap;
    const videos = seed ? [...seed.videos] : [];
    const seen = new Set(videos.map((video) => video.videoId));
    let continuation = seed?.continuation;
    let pages = 0;
    const passedCutoff = () => videos.some((video) => video.publishedAt != null && video.publishedAt < cutoff);
    if (passedCutoff() || videos.length >= cap) {
      return { videos, complete: !continuation, continuation };
    }
    while (pages < 40 && videos.length < cap) {
      await this.gate();
      const page = await this.deps.session.uploadsPage(channelId, continuation);
      for (const video of page.videos) {
        if (seen.has(video.videoId)) continue;
        seen.add(video.videoId);
        videos.push(video);
      }
      pages += 1;
      const ended = !page.continuation || page.videos.length === 0;
      if (ended || passedCutoff() || videos.length >= cap) {
        return { videos, complete: ended, continuation: ended ? undefined : page.continuation };
      }
      continuation = page.continuation;
      await this.pace();
    }
    return { videos, complete: false, continuation };
  }

  private async scanUploads(): Promise<void> {
    const force = this.forceUploads;
    this.forceUploads = false;
    const ids = this.channels
      .filter((channel) => channel.source === 'subscriptions' && !channel.unsubscribedAt)
      .map((channel) => channel.channelId);
    let index = this.checkpoint.uploadIndex;
    const settings = () => this.deps.getSettings();
    while (index < ids.length) {
      await this.gate();
      const channel = this.channels.find((item) => item.channelId === ids[index]);
      if (!channel || channel.unsubscribedAt || this.unsubscribedIds.has(ids[index])) {
        index += 1;
        this.checkpoint.uploadIndex = index;
        continue;
      }
      const cached = this.videos.get(channel.channelId);
      const cutoff = this.uploadCutoff();
      const fresh = !force && cached && cacheCoversCutoff(cached, cutoff, settings().uploadSafetyCap, this.now(), UPLOAD_CACHE_TTL_MS);
      if (!fresh) {
        const keepSeed =
          !force &&
          Boolean(cached && !cached.error && cached.continuation && this.now() - cached.fetchedAt < UPLOAD_CACHE_TTL_MS);
        try {
          const result = await this.fetchUploads(channel.channelId, keepSeed ? cached : undefined);
          if (!this.droppedDuringScan(channel.channelId)) {
            const entry: VideoCacheEntry = {
              channelId: channel.channelId,
              videos: result.videos,
              fetchedAt: this.now(),
              complete: result.complete,
              continuation: result.continuation,
            };
            this.videos.set(channel.channelId, entry);
            await this.deps.repo.saveVideos(entry);
          }
        } catch (error) {
          if (!this.droppedDuringScan(channel.channelId)) {
            const entry: VideoCacheEntry = {
              channelId: channel.channelId,
              videos: cached?.videos ?? [],
              fetchedAt: this.now(),
              complete: false,
              error: error instanceof Error ? error.message : String(error),
            };
            this.videos.set(channel.channelId, entry);
            await this.deps.repo.saveVideos(entry);
          }
        }
        await this.pace();
      }
      index += 1;
      this.checkpoint.uploadIndex = index;
      this.checkpoint.phase = 'uploads';
      this.checkpoint.updatedAt = this.now();
      if (index % 3 === 0 || index === ids.length) await this.deps.repo.saveCheckpoint(this.checkpoint);
      this.emit();
    }
    const failed = [...this.videos.values()]
      .filter((entry) => entry.error && !this.droppedDuringScan(entry.channelId))
      .map((entry) => entry.channelId);
    for (const channelId of failed) {
      if (this.droppedDuringScan(channelId)) continue;
      await this.gate();
      try {
        const result = await this.fetchUploads(channelId);
        if (this.droppedDuringScan(channelId)) continue;
        const entry: VideoCacheEntry = {
          channelId,
          videos: result.videos,
          fetchedAt: this.now(),
          complete: result.complete,
          continuation: result.continuation,
        };
        this.videos.set(channelId, entry);
        await this.deps.repo.saveVideos(entry);
      } catch (error) {
        if (this.droppedDuringScan(channelId)) continue;
        const existing = this.videos.get(channelId);
        if (existing) existing.error = error instanceof Error ? error.message : String(error);
      }
      await this.pace();
      this.emit();
    }
  }
}
