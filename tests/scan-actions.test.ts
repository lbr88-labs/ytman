import { describe, expect, it } from 'vitest';
import { ScanService } from '../src/app/scan-service';
import { UserMarks } from '../src/app/user-marks';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { MemoryDriver } from '../src/core/storage/memory';
import { YtmanRepository } from '../src/core/storage/repository';
import type { HistoryEntry, YouTubeSession, YtmanSettings } from '../src/core/types';
import { buildCleanerView } from '../src/features/sub-cleaner/view-model';
import { buildRecommendationRows } from '../src/features/sub-recommendations/view-model';

const NOW = Date.UTC(2026, 11, 13, 12, 0, 0);
const DAY = 86_400_000;
const KEEP = 'UCkeepshow00000000000000';
const DROP = 'UCdropshow00000000000000';
const LATE = 'UClateshow00000000000000';
const FRESH = 'UCfreshfinds000000000000';
const DISMISS = 'UCdismissme0000000000000';

const settings: YtmanSettings = { ...DEFAULT_SETTINGS, requestDelayMs: 5, windowDays: 90, minRecentVideos: 3 };

function watch(channelId: string, name: string, index: number): HistoryEntry {
  return {
    videoId: `${channelId.slice(2, 8)}${index}`.padEnd(11, '0').slice(0, 11),
    title: `${name} ${index}`,
    channelId,
    channelName: name,
    watchedAt: NOW - index * DAY,
    sectionLabel: 'Today',
  };
}

describe('actions during an active scan', () => {
  it('keeps unsubscribe, subscribe, dismiss, and keep across later scan progress', async () => {
    let releasePage2: () => void = () => {};
    const page2 = new Promise<void>((resolve) => {
      releasePage2 = resolve;
    });
    const uploadCalls: string[] = [];
    const session: YouTubeSession = {
      info: async () => ({ loggedIn: true, origin: 'https://www.youtube.com', clientName: 'WEB', clientVersion: '1' }),
      subscriptionPage: async (token) => {
        if (!token) {
          return {
            channels: [
              { channelId: KEEP, name: 'Keep Show' },
              { channelId: DROP, name: 'Drop Show' },
            ],
            continuation: 'page-2',
          };
        }
        await page2;
        return {
          channels: [
            { channelId: DROP, name: 'Drop Show' },
            { channelId: LATE, name: 'Late Show' },
            { channelId: FRESH, name: 'Fresh Finds' },
          ],
        };
      },
      historyPage: async () => ({
        entries: [
          ...[0, 1, 2].map((index) => watch(DISMISS, 'Dismiss Me', index)),
          ...[0, 1, 2].map((index) => watch(FRESH, 'Fresh Finds', index)),
        ],
        historyPaused: false,
      }),
      uploadsPage: async (channelId) => {
        uploadCalls.push(channelId);
        return { videos: [] };
      },
      subscribe: async () => {},
      unsubscribe: async () => {},
    };
    const repo = new YtmanRepository(new MemoryDriver());
    const marks = new UserMarks(repo);
    await marks.hydrate();
    const scan = new ScanService({
      session,
      repo,
      getSettings: () => settings,
      sleep: async () => {},
      now: () => NOW,
    });

    const problems: string[] = [];
    let watchTicks = false;
    scan.subscribe(() => {
      if (!watchTicks) return;
      const snap = scan.snapshot();
      const ids = snap.subscribedIds;
      if (ids.has(LATE)) problems.push('late channel was re-added');
      if (ids.has(DROP)) problems.push('unsubscribed channel was re-added');
      if (!ids.has(FRESH)) problems.push('subscribed channel was dropped');
      if (!marks.dismissed.has(DISMISS)) problems.push('dismiss was cleared');
      if (!marks.whitelist.has(KEEP)) problems.push('keep was cleared');
      const discover = buildRecommendationRows({
        entries: snap.history,
        subscribedIds: ids,
        dismissedIds: marks.dismissed,
        settings,
        now: NOW,
      }).map((row) => row.channelId);
      if (discover.includes(DISMISS)) problems.push('dismissed channel reappeared in discover');
      if (discover.includes(FRESH)) problems.push('subscribed channel reappeared in discover');
      const cleaner = buildCleanerView({
        channels: snap.channels,
        videosByChannel: snap.videos,
        watchedIds: snap.watchedIds,
        wouldWatchIds: marks.wouldWatch,
        whitelist: marks.whitelist,
        coverage: snap.coverage,
        settings,
        now: NOW,
      });
      const kept = cleaner.rows.find((row) => row.channelId === KEEP);
      if (kept && !kept.whitelisted) problems.push('keep was lost on the subscription row');
      if (cleaner.unsubscribeRows.some((row) => row.channelId === KEEP)) problems.push('kept channel was suggested again');
      if (cleaner.rows.some((row) => row.channelId === DROP || row.channelId === LATE)) {
        problems.push('unsubscribed channel reappeared in subscriptions');
      }
    });

    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('first subscription page did not land')), 2000);
      const unsub = scan.subscribe(() => {
        const ids = scan.snapshot().channels.map((channel) => channel.channelId);
        if (ids.includes(KEEP) && ids.includes(DROP)) {
          clearTimeout(timer);
          unsub();
          resolve();
        }
      });
    });
    const done = scan.start('fresh');
    await ready;

    await scan.noteUnsubscribed(LATE, NOW);
    await scan.noteUnsubscribed(DROP, NOW);
    await scan.noteSubscribed(FRESH, 'Fresh Finds');
    await marks.dismiss(DISMISS);
    await marks.toggleWhitelist(KEEP);
    watchTicks = true;
    releasePage2();
    await done;

    expect(problems).toEqual([]);
    expect(scan.snapshot().subscribedIds.has(LATE)).toBe(false);
    expect(scan.snapshot().subscribedIds.has(DROP)).toBe(false);
    expect(scan.snapshot().subscribedIds.has(FRESH)).toBe(true);
    expect(uploadCalls).not.toContain(LATE);
    expect(uploadCalls).not.toContain(DROP);

    const saved = await repo.getChannels();
    const late = saved.find((channel) => channel.channelId === LATE);
    const drop = saved.find((channel) => channel.channelId === DROP);
    const fresh = saved.find((channel) => channel.channelId === FRESH);
    expect(late == null || late.unsubscribedAt != null).toBe(true);
    expect(drop?.unsubscribedAt).toBe(NOW);
    expect(fresh?.unsubscribedAt).toBeUndefined();

    const resumed = new ScanService({
      session,
      repo,
      getSettings: () => settings,
      sleep: async () => {},
      now: () => NOW,
    });
    await resumed.hydrate();
    expect(resumed.snapshot().subscribedIds.has(LATE)).toBe(false);
    expect(resumed.snapshot().subscribedIds.has(DROP)).toBe(false);
    expect(resumed.snapshot().subscribedIds.has(FRESH)).toBe(true);

    const marksAgain = new UserMarks(repo);
    await marksAgain.hydrate();
    expect(marksAgain.dismissed.has(DISMISS)).toBe(true);
    expect(marksAgain.whitelist.has(KEEP)).toBe(true);

    const hidden = buildRecommendationRows({
      entries: scan.snapshot().history,
      subscribedIds: scan.snapshot().subscribedIds,
      dismissedIds: marksAgain.dismissed,
      settings,
      now: NOW,
    });
    const ifNotDismissed = buildRecommendationRows({
      entries: scan.snapshot().history,
      subscribedIds: scan.snapshot().subscribedIds,
      dismissedIds: new Set(),
      settings,
      now: NOW,
    });
    expect(hidden.map((row) => row.channelId)).not.toContain(DISMISS);
    expect(ifNotDismissed.map((row) => row.channelId)).toContain(DISMISS);
    expect(hidden.map((row) => row.channelId)).not.toContain(FRESH);
  });
});
