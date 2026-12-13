import { describe, expect, it } from 'vitest';
import { classifyVideo, formatBreakdown, isInactive, isSuggested, isZeroWatched, summarize } from '../src/core/scoring/classify';
import type { HistoryCoverage, VideoItem } from '../src/core/types';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 12, 15, 0, 0);

function video(id: string, publishedAt: number | null, percent: number | null = null): VideoItem {
  return { videoId: id, title: id, publishedText: '', publishedAt, percentWatched: percent };
}

function coverage(partial: Partial<HistoryCoverage>): HistoryCoverage {
  return {
    scannedCount: 10,
    uniqueCount: 10,
    oldestWatchedAt: NOW - 30 * DAY,
    newestWatchedAt: NOW,
    exhausted: false,
    historyPaused: false,
    buckets: [],
    updatedAt: NOW,
    ...partial,
  };
}

describe('skip classification', () => {
  it('formats the watched / would watch / skipped breakdown', () => {
    expect(formatBreakdown({ watched: 2, wouldWatch: 4, skipped: 14, unknown: 0, total: 20, considered: 20, skipRate: 0.7 })).toBe(
      'Watched: 2 · Would watch: 4 · Skipped: 14',
    );
    expect(formatBreakdown({ watched: 1, wouldWatch: 0, skipped: 1, unknown: 3, total: 5, considered: 2, skipRate: 0.5 })).toBe(
      'Watched: 1 · Would watch: 0 · Skipped: 1 · Unknown: 3',
    );
  });

  it('does not count a would-have-watched video as skipped', () => {
    const base = coverage({ exhausted: true });
    const statuses = [
      classifyVideo(video('watchedvide', NOW), { watchedIds: new Set(['watchedvide']), wouldWatchIds: new Set(['watchedvide']), coverage: base }),
      classifyVideo(video('wouldwatch1', NOW), { watchedIds: new Set(), wouldWatchIds: new Set(['wouldwatch1']), coverage: base }),
      classifyVideo(video('skippedvid1', NOW), { watchedIds: new Set(), wouldWatchIds: new Set(), coverage: base }),
    ];
    expect(statuses).toEqual(['watched', 'would_watch', 'skipped']);
    const stats = summarize(statuses);
    expect(stats).toMatchObject({ watched: 1, wouldWatch: 1, skipped: 1, skipRate: 1 / 3 });
  });

  it('drops a channel under the unsubscribe threshold after would-have-watched marks', () => {
    const videos = Array.from({ length: 20 }, (_, index) => video(`vid${String(index).padStart(8, '0')}`, NOW - index * DAY));
    const watched = new Set([videos[0].videoId, videos[1].videoId]);
    const cov = coverage({ exhausted: true });
    const before = summarize(videos.map((item) => classifyVideo(item, { watchedIds: watched, wouldWatchIds: new Set(), coverage: cov })));
    expect(before).toMatchObject({ watched: 2, wouldWatch: 0, skipped: 18 });
    expect(isSuggested(before, { minSkipped: 8, minSkipPercent: 50 })).toBe(true);

    const would = new Set(videos.slice(2, 12).map((item) => item.videoId));
    const after = summarize(videos.map((item) => classifyVideo(item, { watchedIds: watched, wouldWatchIds: would, coverage: cov })));
    expect(after).toMatchObject({ watched: 2, wouldWatch: 10, skipped: 8 });
    expect(formatBreakdown(after)).toBe('Watched: 2 · Would watch: 10 · Skipped: 8');
    expect(isSuggested(after, { minSkipped: 10, minSkipPercent: 50 })).toBe(false);
    expect(after.skipRate).toBeCloseTo(8 / 20);
  });

  it('keeps videos outside the scanned history as unknown instead of skipped', () => {
    const cov = coverage({ exhausted: false, oldestWatchedAt: NOW - 10 * DAY });
    const ctx = { watchedIds: new Set<string>(), wouldWatchIds: new Set<string>(), coverage: cov };
    expect(classifyVideo(video('newervideo', NOW - 2 * DAY), ctx)).toBe('skipped');
    expect(classifyVideo(video('oldervideo', NOW - 40 * DAY), ctx)).toBe('unknown');
    expect(classifyVideo(video('progressed', NOW - 40 * DAY, 40), ctx)).toBe('watched');
    expect(classifyVideo(video('undatedvid', null), ctx)).toBe('unknown');
  });

  it('does not treat missing videos as skipped when history is paused or not scanned', () => {
    const paused = coverage({ historyPaused: true, exhausted: false, oldestWatchedAt: null, scannedCount: 0 });
    expect(classifyVideo(video('anyvideo01', NOW), { watchedIds: new Set(), wouldWatchIds: new Set(), coverage: paused })).toBe('unknown');
    const empty = coverage({ exhausted: true, oldestWatchedAt: null, scannedCount: 0, historyPaused: false });
    expect(classifyVideo(video('anyvideo02', NOW - DAY), { watchedIds: new Set(), wouldWatchIds: new Set(), coverage: empty })).toBe('skipped');
  });

  it('flags zero-watched and inactive channels on the boundary', () => {
    const stats = summarize(['skipped', 'skipped', 'would_watch']);
    expect(isZeroWatched(stats)).toBe(true);
    expect(isZeroWatched(summarize(['watched']))).toBe(false);
    expect(isZeroWatched(null)).toBe(false);
    expect(isInactive({ scanned: true, videoCount: 0, latestUploadAt: null }, NOW, 180)).toBe(true);
    expect(isInactive({ scanned: true, videoCount: 3, latestUploadAt: NOW - 180 * DAY }, NOW, 180)).toBe(true);
    expect(isInactive({ scanned: true, videoCount: 3, latestUploadAt: NOW - 179 * DAY }, NOW, 180)).toBe(false);
    expect(isInactive({ scanned: false, videoCount: 0, latestUploadAt: null }, NOW, 180)).toBe(false);
    expect(isInactive({ scanned: true, videoCount: 2, latestUploadAt: null }, NOW, 180)).toBe(false);
  });
});
