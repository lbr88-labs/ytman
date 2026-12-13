import { describe, expect, it } from 'vitest';
import { buildCleanerView } from '../src/features/sub-cleaner/view-model';
import { matchesFilter, selectMatching } from '../src/core/scoring/filter';
import { emptyCoverage } from '../src/core/scoring/coverage';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import type { ChannelRecord, HistoryCoverage, VideoCacheEntry, VideoItem } from '../src/core/types';

const NOW = Date.UTC(2026, 11, 12, 12, 0, 0);
const DAY = 86_400_000;

function channel(id: string, name: string): ChannelRecord {
  return { channelId: id, name, fetchedAt: NOW, source: 'subscriptions' };
}

function videos(count: number, prefix: string): VideoItem[] {
  return Array.from({ length: count }, (_, index) => ({
    videoId: `${prefix}${String(index).padStart(2, '0')}xxxxx`.slice(0, 11),
    title: `${prefix} ${index}`,
    publishedText: `${index + 1} days ago`,
    publishedAt: NOW - (index + 1) * DAY,
    percentWatched: null,
  }));
}

function cache(channelId: string, items: VideoItem[]): VideoCacheEntry {
  return { channelId, videos: items, fetchedAt: NOW, complete: true };
}

const exhausted: HistoryCoverage = {
  ...emptyCoverage(NOW),
  exhausted: true,
  scannedCount: 100,
  uniqueCount: 100,
  oldestWatchedAt: NOW - 10 * DAY,
};

describe('cleaner filters, whitelist, and would-have-watched ordering', () => {
  const alphaVideos = videos(10, 'a');
  const betaVideos = videos(10, 'b');
  const channels = [channel('UCalpha00000000000000000', 'Alpha'), channel('UCbeta000000000000000000', 'Beta')];
  const videosByChannel = new Map<string, VideoCacheEntry>([
    ['UCalpha00000000000000000', cache('UCalpha00000000000000000', alphaVideos)],
    ['UCbeta000000000000000000', cache('UCbeta000000000000000000', betaVideos)],
  ]);

  function render(extra: { would?: string[]; whitelist?: string[]; settings?: Partial<typeof DEFAULT_SETTINGS> } = {}) {
    return buildCleanerView({
      channels,
      videosByChannel,
      watchedIds: new Set([alphaVideos[0].videoId, alphaVideos[1].videoId]),
      wouldWatchIds: new Set(extra.would ?? []),
      whitelist: new Set(extra.whitelist ?? []),
      coverage: exhausted,
      settings: { ...DEFAULT_SETTINGS, lookback: 10, minSkipped: 5, minSkipPercent: 50, quickFilter: 'all', sortKey: 'skipCount', sortDir: 'desc', ...extra.settings },
      now: NOW,
    });
  }

  it('moves a channel down the skip sort and off the suggestion list when videos are marked would-have-watched', () => {
    const before = render();
    expect(before.rows.map((row) => row.name)).toEqual(['Beta', 'Alpha']);
    expect(before.rows[1].breakdown).toBe('Watched: 2 · Would watch: 0 · Skipped: 8');
    expect(before.rows[1].suggested).toBe(true);

    const marked = alphaVideos.slice(2, 6).map((video) => video.videoId);
    const after = render({ would: marked });
    const alpha = after.rows.find((row) => row.name === 'Alpha');
    expect(alpha?.breakdown).toBe('Watched: 2 · Would watch: 4 · Skipped: 4');
    expect(alpha?.stats?.skipRate).toBeCloseTo(0.4);
    expect(alpha?.suggested).toBe(false);
    expect(after.rows.map((row) => row.name)).toEqual(['Beta', 'Alpha']);
    expect(alpha?.videos.filter((video) => video.wouldWatch)).toHaveLength(4);
    expect(alpha?.videos.find((video) => video.videoId === alphaVideos[0].videoId)?.status).toBe('watched');
  });

  it('keeps whitelisted channels out of the suggested filter and out of select-all', () => {
    const view = render({ whitelist: ['UCbeta000000000000000000'], settings: { quickFilter: 'suggested' } });
    expect(view.rows.map((row) => row.name)).toEqual(['Alpha']);
    expect(view.selectableIds).toEqual(['UCalpha00000000000000000']);
    expect(selectMatching(view.rows)).not.toContain('UCbeta000000000000000000');
    const kept = render({ whitelist: ['UCbeta000000000000000000'], settings: { quickFilter: 'whitelisted' } });
    expect(kept.rows.map((row) => row.name)).toEqual(['Beta']);
    expect(kept.rows[0].selectable).toBe(false);
  });

  it('matches search text and the zero-watched filter', () => {
    const searched = render({ settings: { query: 'alp', quickFilter: 'all' } });
    expect(searched.rows.map((row) => row.name)).toEqual(['Alpha']);
    expect(matchesFilter({ ...searched.rows[0], zeroWatched: false }, 'zero_watched', '')).toBe(false);
    const zero = render();
    expect(zero.rows.find((row) => row.name === 'Beta')?.zeroWatched).toBe(true);
  });

  it('says date unavailable after a scan that did not include publish dates, and not scanned before that', () => {
    const undated = videos(2, 'c').map((video) => ({ ...video, publishedText: '', publishedAt: null }));
    const scanned = buildCleanerView({
      channels: [channel('UCgamma0000000000000000', 'Gamma')],
      videosByChannel: new Map([['UCgamma0000000000000000', cache('UCgamma0000000000000000', undated)]]),
      watchedIds: new Set(),
      wouldWatchIds: new Set(),
      whitelist: new Set(),
      coverage: exhausted,
      settings: { ...DEFAULT_SETTINGS, quickFilter: 'all', lookback: 10 },
      now: NOW,
    });
    expect(scanned.rows[0].latestUploadLabel).toBe('Date unavailable');
    expect(scanned.rows[0].videos[0].publishedLabel).toBe('Unknown date');
    const pending = render();
    const alpha = pending.rows.find((row) => row.name === 'Alpha');
    expect(alpha?.latestUploadLabel).not.toBe('Not scanned');
    const missing = buildCleanerView({
      channels: [channel('UCdelta0000000000000000', 'Delta')],
      videosByChannel: new Map(),
      watchedIds: new Set(),
      wouldWatchIds: new Set(),
      whitelist: new Set(),
      coverage: exhausted,
      settings: { ...DEFAULT_SETTINGS, quickFilter: 'all' },
      now: NOW,
    });
    expect(missing.rows[0].latestUploadLabel).toBe('Not scanned');
  });
});
