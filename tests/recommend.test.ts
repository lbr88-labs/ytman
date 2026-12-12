import { describe, expect, it } from 'vitest';
import { inRecencyWindow, recencyWeight, recommendChannels } from '../src/core/scoring/recommend';
import { bucketLabel, computeCoverage } from '../src/core/scoring/coverage';
import type { HistoryEntry } from '../src/core/types';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 12, 12, 0, 0);

function entry(partial: Partial<HistoryEntry> & Pick<HistoryEntry, 'videoId' | 'channelId'>): HistoryEntry {
  return {
    title: partial.videoId,
    channelName: partial.channelName ?? partial.channelId,
    watchedAt: NOW,
    sectionLabel: 'Today',
    ...partial,
  };
}

describe('recency-weighted recommendations', () => {
  it('weights a watch one half-life ago at half, and ignores watches outside the window', () => {
    expect(recencyWeight(0, 30)).toBe(1);
    expect(recencyWeight(30 * DAY, 30)).toBeCloseTo(0.5);
    expect(recencyWeight(90 * DAY, 30)).toBeCloseTo(0.125);
    expect(inRecencyWindow(NOW - 90 * DAY, NOW, 90)).toBe(true);
    expect(inRecencyWindow(NOW - 90 * DAY - 1, NOW, 90)).toBe(false);
  });

  it('does not let an old binge outrank a few recent watches', () => {
    const oldChannel = Array.from({ length: 500 }, (_, index) =>
      entry({ videoId: `old${String(index).padStart(7, '0')}`, channelId: 'UColdchannel000000000000', channelName: 'Old Binge', watchedAt: NOW - 400 * DAY }),
    );
    const recent = [0, 1, 2].map((index) =>
      entry({ videoId: `new${String(index).padStart(7, '0')}`, channelId: 'UCnewchannel000000000000', channelName: 'Recent', watchedAt: NOW - index * DAY }),
    );
    const staleButInside = Array.from({ length: 10 }, (_, index) =>
      entry({
        videoId: `mid${String(index).padStart(7, '0')}`,
        channelId: 'UCmidchannel000000000000',
        channelName: 'Fading',
        watchedAt: NOW - 80 * DAY,
      }),
    );
    const rows = recommendChannels({
      entries: [...oldChannel, ...recent, ...staleButInside],
      subscribedIds: new Set(),
      dismissedIds: new Set(),
      now: NOW,
      windowDays: 90,
      minUniqueVideos: 3,
      halfLifeDays: 30,
    });
    expect(rows.map((row) => row.channelName)).toEqual(['Recent', 'Fading']);
    expect(rows[0].uniqueVideos).toBe(3);
    expect(rows[0].score).toBeGreaterThan(rows[1].score);
    expect(rows[1].score).toBeCloseTo(10 * recencyWeight(80 * DAY, 30));
  });

  it('requires the minimum number of unique recent videos and ignores rewatches', () => {
    const entries = [
      entry({ videoId: 'videounique', channelId: 'UConlyone000000000000000', watchedAt: NOW }),
      entry({ videoId: 'videounique', channelId: 'UConlyone000000000000000', watchedAt: NOW - DAY }),
      entry({ videoId: 'secondvideo', channelId: 'UConlyone000000000000000', watchedAt: NOW - 2 * DAY }),
    ];
    expect(
      recommendChannels({
        entries,
        subscribedIds: new Set(),
        dismissedIds: new Set(),
        now: NOW,
        windowDays: 90,
        minUniqueVideos: 3,
        halfLifeDays: 30,
      }),
    ).toEqual([]);
    const enough = recommendChannels({
      entries: [...entries, entry({ videoId: 'thirdvideo1', channelId: 'UConlyone000000000000000', watchedAt: NOW - 3 * DAY })],
      subscribedIds: new Set(),
      dismissedIds: new Set(),
      now: NOW,
      windowDays: 90,
      minUniqueVideos: 3,
      halfLifeDays: 30,
    });
    expect(enough).toHaveLength(1);
    expect(enough[0].uniqueVideos).toBe(3);
    expect(enough[0].score).toBeCloseTo(1 + recencyWeight(2 * DAY, 30) + recencyWeight(3 * DAY, 30));
  });

  it('hides subscribed and dismissed channels unless dismissed ones are requested', () => {
    const entries = [0, 1, 2].map((index) =>
      entry({ videoId: `keep${index}video`, channelId: 'UCkeepwatching0000000000', channelName: 'Keep', watchedAt: NOW - index * DAY }),
    );
    const base = {
      entries,
      subscribedIds: new Set<string>(),
      dismissedIds: new Set(['UCkeepwatching0000000000']),
      now: NOW,
      windowDays: 90,
      minUniqueVideos: 3,
      halfLifeDays: 30,
    };
    expect(recommendChannels(base)).toEqual([]);
    expect(recommendChannels({ ...base, includeDismissed: true })[0].dismissed).toBe(true);
    expect(recommendChannels({ ...base, dismissedIds: new Set(), subscribedIds: new Set(['UCkeepwatching0000000000']) })).toEqual([]);
  });

  it('puts history items into recency buckets', () => {
    expect(bucketLabel(7)).toBe('Last 7 days');
    expect(bucketLabel(8)).toBe('8–30 days');
    expect(bucketLabel(90)).toBe('31–90 days');
    expect(bucketLabel(365)).toBe('91–365 days');
    expect(bucketLabel(366)).toBe('Older');
    const coverage = computeCoverage(
      [
        entry({ videoId: 'todayvideo', channelId: 'UCchannel000000000000000', watchedAt: NOW }),
        entry({ videoId: 'monthvide', channelId: 'UCchannel000000000000000', watchedAt: NOW - 20 * DAY }),
        entry({ videoId: 'oldervid01', channelId: 'UCchannel000000000000000', watchedAt: NOW - 400 * DAY }),
      ],
      { exhausted: false, historyPaused: false, scannedCount: 4, updatedAt: NOW },
      NOW,
    );
    expect(coverage.uniqueCount).toBe(3);
    expect(coverage.buckets.find((bucket) => bucket.label === 'Last 7 days')?.count).toBe(1);
    expect(coverage.buckets.find((bucket) => bucket.label === '8–30 days')?.count).toBe(1);
    expect(coverage.buckets.find((bucket) => bucket.label === 'Older')?.count).toBe(1);
    expect(coverage.oldestWatchedAt).toBe(NOW - 400 * DAY);
  });
});
