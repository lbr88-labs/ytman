import { describe, expect, it } from 'vitest';
import { ScanService } from '../src/app/scan-service';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { YtmanRepository } from '../src/core/storage/repository';
import { MemoryDriver } from '../src/core/storage/memory';
import type { HistoryPage, UploadsPage, VideoItem, YtmanSettings, YouTubeSession } from '../src/core/types';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 13, 12, 0, 0);
const CHANNEL = 'UCchannel000000000000000';

function historyEntry(day: number) {
  return {
    videoId: `hist${String(day).padStart(7, '0')}`,
    title: `Day ${day}`,
    watchedAt: NOW - day * DAY,
    sectionLabel: 'Earlier',
  };
}

function upload(day: number): VideoItem {
  return {
    videoId: `upld${String(day).padStart(7, '0')}`,
    title: `Upload ${day}`,
    publishedText: `${day} days ago`,
    publishedAt: NOW - day * DAY,
    percentWatched: null,
  };
}

function service(
  session: YouTubeSession,
  settings: YtmanSettings,
): ScanService {
  return new ScanService({
    session,
    repo: new YtmanRepository(new MemoryDriver()),
    getSettings: () => settings,
    sleep: async () => {},
    now: () => NOW,
  });
}

describe('history and upload scans follow the time window', () => {
  it('stops history at the cutoff and extends later without replaying earlier pages', async () => {
    const historyCalls: string[] = [];
    const subCalls: string[] = [];
    const settings: YtmanSettings = { ...DEFAULT_SETTINGS, requestDelayMs: 5, windowDays: 30, historyScanLimit: 10_000 };
    const session: YouTubeSession = {
      info: async () => ({ loggedIn: true, origin: 'https://www.youtube.com', clientName: 'WEB', clientVersion: '1' }),
      subscriptionPage: async (token) => {
        subCalls.push(token ?? 'start');
        return { channels: [{ channelId: CHANNEL, name: 'Channel' }] };
      },
      uploadsPage: async () => ({ videos: [] }),
      historyPage: async (token) => {
        historyCalls.push(token ?? 'start');
        const page = (from: number, to: number, next?: string): HistoryPage => ({
          entries: Array.from({ length: to - from + 1 }, (_, index) => historyEntry(from + index)),
          continuation: next,
          historyPaused: false,
        });
        if (!token) return page(1, 10, 'h2');
        if (token === 'h2') return page(25, 40, 'h3');
        if (token === 'h3') return page(100, 130, 'h4');
        return { entries: [], historyPaused: false };
      },
      subscribe: async () => {},
      unsubscribe: async () => {},
    };
    const scan = service(session, settings);
    await scan.start('fresh');
    expect(historyCalls).toEqual(['start', 'h2']);
    expect(scan.snapshot().coverage.exhausted).toBe(false);
    expect(scan.snapshot().coverage.oldestWatchedAt).toBe(NOW - 40 * DAY);
    expect(subCalls).toEqual(['start']);

    settings.windowDays = 120;
    expect(scan.needsDeeperHistory()).toBe(true);
    await scan.scanForWindow();
    expect(historyCalls).toEqual(['start', 'h2', 'h3']);
    expect(subCalls).toEqual(['start']);
    expect(scan.snapshot().coverage.oldestWatchedAt).toBe(NOW - 130 * DAY);
    expect(scan.snapshot().history.some((entry) => entry.videoId === historyEntry(1).videoId)).toBe(true);
    expect(scan.snapshot().history.some((entry) => entry.videoId === historyEntry(100).videoId)).toBe(true);
    expect(scan.needsDeeperHistory()).toBe(false);
  });

  it('stops a channel once an upload is older than the cutoff', async () => {
    const uploadCalls: string[] = [];
    const settings: YtmanSettings = { ...DEFAULT_SETTINGS, requestDelayMs: 5, windowDays: 90, uploadSafetyCap: 150 };
    const session: YouTubeSession = {
      info: async () => ({ loggedIn: true, origin: 'https://www.youtube.com', clientName: 'WEB', clientVersion: '1' }),
      subscriptionPage: async () => ({ channels: [{ channelId: CHANNEL, name: 'Channel' }] }),
      historyPage: async () => ({
        entries: [historyEntry(200)],
        historyPaused: false,
      }),
      uploadsPage: async (_channelId, token) => {
        uploadCalls.push(token ?? 'start');
        if (!token) return { videos: [upload(1), upload(10), upload(20)], continuation: 'u2' };
        if (token === 'u2') return { videos: [upload(40), upload(100)], continuation: 'u3' };
        return { videos: [upload(200)], continuation: 'u4' };
      },
      subscribe: async () => {},
      unsubscribe: async () => {},
    };
    const historyCalls: string[] = [];
    const scan = service(
      {
        ...session,
        historyPage: async (token) => {
          historyCalls.push(token ?? 'start');
          return { entries: [historyEntry(200)], historyPaused: false };
        },
      },
      settings,
    );
    await scan.start('fresh');
    expect(uploadCalls).toEqual(['start', 'u2']);
    expect(historyCalls).toEqual(['start']);
    await scan.scanForWindow();
    expect(historyCalls).toEqual(['start']);
    const cached = scan.snapshot().videos.get(CHANNEL);
    expect(cached?.videos.some((video) => video.publishedAt === NOW - 100 * DAY)).toBe(true);
    expect(cached?.videos.some((video) => video.publishedAt === NOW - 200 * DAY)).toBe(false);
  });

  it('caps each channel so a daily uploader cannot keep paging', async () => {
    const uploadCalls: string[] = [];
    const settings: YtmanSettings = { ...DEFAULT_SETTINGS, requestDelayMs: 5, windowDays: 90, uploadSafetyCap: 3 };
    let page = 0;
    const session: YouTubeSession = {
      info: async () => ({ loggedIn: true, origin: 'https://www.youtube.com', clientName: 'WEB', clientVersion: '1' }),
      subscriptionPage: async () => ({ channels: [{ channelId: CHANNEL, name: 'Daily' }] }),
      historyPage: async () => ({ entries: [historyEntry(200)], historyPaused: false }),
      uploadsPage: async (): Promise<UploadsPage> => {
        page += 1;
        uploadCalls.push(String(page));
        return {
          videos: [0, 1].map((slot) => ({ ...upload(1), videoId: `page${page}slot${slot}` })),
          continuation: `p${page + 1}`,
        };
      },
      subscribe: async () => {},
      unsubscribe: async () => {},
    };
    const scan = service(session, settings);
    await scan.start('fresh');
    expect(uploadCalls.length).toBe(2);
    expect((scan.snapshot().videos.get(CHANNEL)?.videos.length ?? 0) >= 3).toBe(true);
    expect(uploadCalls.length).toBeLessThan(5);
  });

  it('stops history at the safety cap before the window is covered', async () => {
    const historyCalls: string[] = [];
    const settings: YtmanSettings = { ...DEFAULT_SETTINGS, requestDelayMs: 5, windowDays: 365, historyScanLimit: 5 };
    const session: YouTubeSession = {
      info: async () => ({ loggedIn: true, origin: 'https://www.youtube.com', clientName: 'WEB', clientVersion: '1' }),
      subscriptionPage: async () => ({ channels: [{ channelId: CHANNEL, name: 'Channel' }] }),
      uploadsPage: async () => ({ videos: [] }),
      historyPage: async (token) => {
        historyCalls.push(token ?? 'start');
        const startDay = historyCalls.length * 3 - 2;
        return {
          entries: [historyEntry(startDay), historyEntry(startDay + 1), historyEntry(startDay + 2)],
          continuation: `p${historyCalls.length + 1}`,
          historyPaused: false,
        };
      },
      subscribe: async () => {},
      unsubscribe: async () => {},
    };
    const scan = service(session, settings);
    await scan.start('fresh');
    expect(historyCalls).toEqual(['start', 'p2']);
    expect(scan.snapshot().coverage.exhausted).toBe(false);
    expect(scan.snapshot().coverage.scannedCount).toBe(6);
    expect(scan.needsDeeperHistory()).toBe(false);
    expect(scan.snapshot().coverage.oldestWatchedAt).toBeGreaterThan(NOW - 365 * DAY);
  });
});
