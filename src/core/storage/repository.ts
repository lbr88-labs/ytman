import type { ExportRow } from '../export/table';
import { indexHistory, mergeHistoryEntries } from '../history-merge';
import { sanitizeSettings } from '../settings';
import type { ChannelRecord, HistoryEntry, ParsedChannel, ScanCheckpoint, VideoCacheEntry, YtmanSettings } from '../types';
import type { KeyValueDriver } from './memory';

export interface CoverageFlags {
  exhausted: boolean;
  historyPaused: boolean;
  scannedCount: number;
  updatedAt: number;
  continuation?: string;
}

const SETS = ['whitelist', 'dismissed', 'wouldWatch'] as const;
export type MarkSetName = (typeof SETS)[number];

export class YtmanRepository {
  constructor(private readonly driver: KeyValueDriver) {}

  async getSettings(): Promise<YtmanSettings> {
    const stored = await this.driver.get<Partial<YtmanSettings>>('meta', 'settings');
    return sanitizeSettings(stored);
  }

  async saveSettings(settings: YtmanSettings): Promise<void> {
    await this.driver.set('meta', 'settings', sanitizeSettings(settings));
  }

  async saveChannels(channels: ChannelRecord[]): Promise<void> {
    for (const channel of channels) await this.driver.set('channels', channel.channelId, channel);
  }

  async getChannels(): Promise<ChannelRecord[]> {
    return this.driver.getAll<ChannelRecord>('channels');
  }

  async markUnsubscribed(channelId: string, at: number): Promise<void> {
    const existing = await this.driver.get<ChannelRecord>('channels', channelId);
    if (!existing) return;
    existing.unsubscribedAt = at;
    await this.driver.set('channels', channelId, existing);
  }

  async saveVideos(entry: VideoCacheEntry): Promise<void> {
    await this.driver.set('videos', entry.channelId, entry);
  }

  async getAllVideos(): Promise<VideoCacheEntry[]> {
    return this.driver.getAll<VideoCacheEntry>('videos');
  }

  async saveHistoryEntries(entries: HistoryEntry[]): Promise<void> {
    for (const entry of entries) {
      const existing = await this.driver.get<HistoryEntry>('history', entry.videoId);
      await this.driver.set('history', entry.videoId, existing ? mergeHistoryEntries(existing, entry) : entry);
    }
  }

  async getHistoryEntries(): Promise<HistoryEntry[]> {
    return [...indexHistory(await this.driver.getAll<HistoryEntry>('history')).values()];
  }

  async getCoverageFlags(): Promise<CoverageFlags | undefined> {
    return this.driver.get<CoverageFlags>('meta', 'coverage');
  }

  async saveCoverageFlags(flags: CoverageFlags): Promise<void> {
    await this.driver.set('meta', 'coverage', flags);
  }

  async getIdSet(name: MarkSetName): Promise<string[]> {
    return (await this.driver.get<string[]>('sets', name)) ?? [];
  }

  async setIdSet(name: MarkSetName, ids: readonly string[]): Promise<void> {
    await this.driver.set('sets', name, [...ids]);
  }

  async getCheckpoint(): Promise<ScanCheckpoint | undefined> {
    return this.driver.get<ScanCheckpoint>('meta', 'checkpoint');
  }

  async saveCheckpoint(checkpoint: ScanCheckpoint): Promise<void> {
    await this.driver.set('meta', 'checkpoint', checkpoint);
  }

  async saveLastExport(rows: ExportRow[]): Promise<void> {
    await this.driver.set('meta', 'lastExport', rows);
  }

  async getLastExport(): Promise<ExportRow[]> {
    return (await this.driver.get<ExportRow[]>('meta', 'lastExport')) ?? [];
  }

  async clearScanData(): Promise<void> {
    await this.driver.clear('channels');
    await this.driver.clear('videos');
    await this.driver.clear('history');
    await this.driver.delete('meta', 'checkpoint');
    await this.driver.delete('meta', 'coverage');
  }
}

export function toChannelRecord(channel: ParsedChannel, now: number): ChannelRecord {
  return { ...channel, fetchedAt: now, source: 'subscriptions' };
}
