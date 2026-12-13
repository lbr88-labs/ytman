import { describe, expect, it } from 'vitest';
import { sanitizeSettings, DEFAULT_SETTINGS, HISTORY_SAFETY_CAP } from '../src/core/settings';
import { formatIsoDate } from '../src/core/time';
import {
  cacheCoversCutoff,
  formatWindowLabel,
  historyNeedsExtend,
  oldestPublishedAt,
  uploadScanCutoff,
  videosInWindow,
  windowCutoffMs,
} from '../src/core/window';
import { UPLOAD_CACHE_TTL_MS } from '../src/core/settings';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 13, 12, 0, 0);

describe('time window cutoff', () => {
  it('labels the slider with the day count and the cutoff date', () => {
    const cutoff = windowCutoffMs(NOW, 90);
    expect(formatWindowLabel(90, NOW)).toBe(`Last 90 days (since ${formatIsoDate(cutoff)})`);
    expect(formatWindowLabel(14, NOW)).toMatch(/^Last 14 days \(since \d{4}-\d{2}-\d{2}\)$/);
    expect(cutoff).toBe(NOW - 90 * DAY);
  });

  it('keeps extending history until the oldest watch reaches the cutoff, and stops at the safety cap', () => {
    const recent = {
      exhausted: false,
      historyPaused: false,
      oldestWatchedAt: NOW - 30 * DAY,
      scannedCount: 400,
      continuation: 'next',
    };
    expect(historyNeedsExtend(recent, NOW, 90, HISTORY_SAFETY_CAP)).toBe(true);
    expect(historyNeedsExtend({ ...recent, oldestWatchedAt: NOW - 90 * DAY }, NOW, 90, HISTORY_SAFETY_CAP)).toBe(false);
    expect(historyNeedsExtend({ ...recent, oldestWatchedAt: NOW - 90 * DAY - 1 }, NOW, 90, HISTORY_SAFETY_CAP)).toBe(false);
    expect(historyNeedsExtend({ ...recent, continuation: undefined }, NOW, 90, HISTORY_SAFETY_CAP)).toBe(false);
    expect(historyNeedsExtend({ ...recent, exhausted: true }, NOW, 90, HISTORY_SAFETY_CAP)).toBe(false);
    expect(historyNeedsExtend({ ...recent, scannedCount: HISTORY_SAFETY_CAP }, NOW, 90, HISTORY_SAFETY_CAP)).toBe(false);
  });

  it('fetches uploads back to the window, or only as far as history when the safety cap hit first', () => {
    const windowCutoff = windowCutoffMs(NOW, 90);
    const covered = {
      exhausted: false,
      historyPaused: false,
      oldestWatchedAt: NOW - 120 * DAY,
      scannedCount: 500,
    };
    expect(uploadScanCutoff(NOW, 90, covered, HISTORY_SAFETY_CAP)).toBe(windowCutoff);

    const oldest = NOW - 40 * DAY;
    const capped = {
      exhausted: false,
      historyPaused: false,
      oldestWatchedAt: oldest,
      scannedCount: HISTORY_SAFETY_CAP,
    };
    expect(uploadScanCutoff(NOW, 90, capped, HISTORY_SAFETY_CAP)).toBe(oldest);
    expect(oldest).toBeGreaterThan(windowCutoff);

    const ended = { ...capped, exhausted: true, scannedCount: 80 };
    expect(uploadScanCutoff(NOW, 90, ended, HISTORY_SAFETY_CAP)).toBe(windowCutoff);

    const stillGoing = { ...capped, scannedCount: 80 };
    expect(uploadScanCutoff(NOW, 90, stillGoing, HISTORY_SAFETY_CAP)).toBe(windowCutoff);
  });

  it('drops uploads older than the cutoff and treats a cache as covered once it has passed that date', () => {
    const cutoff = windowCutoffMs(NOW, 90);
    const videos = [
      { publishedAt: NOW - 2 * DAY },
      { publishedAt: null },
      { publishedAt: NOW - 100 * DAY },
    ];
    expect(videosInWindow(videos, cutoff).map((video) => video.publishedAt)).toEqual([NOW - 2 * DAY, null]);
    expect(oldestPublishedAt(videos)).toBe(NOW - 100 * DAY);
    const cache = {
      channelId: 'UCone',
      videos,
      fetchedAt: NOW,
      complete: false,
      continuation: 'more',
    };
    expect(cacheCoversCutoff(cache, cutoff, 150, NOW, UPLOAD_CACHE_TTL_MS)).toBe(true);
    const shallow = { ...cache, videos: [{ publishedAt: NOW - 2 * DAY }] };
    expect(cacheCoversCutoff(shallow, cutoff, 150, NOW, UPLOAD_CACHE_TTL_MS)).toBe(false);
    expect(cacheCoversCutoff({ ...shallow, videos: Array.from({ length: 150 }, () => ({ publishedAt: NOW - DAY })) }, cutoff, 150, NOW, UPLOAD_CACHE_TTL_MS)).toBe(true);
  });

  it('migrates the old history limit and recency window into the unified settings', () => {
    expect(sanitizeSettings(null).windowDays).toBe(90);
    expect(sanitizeSettings(null).uiMode).toBe('simple');
    expect(sanitizeSettings(null).historyScanLimit).toBe(HISTORY_SAFETY_CAP);
    expect(sanitizeSettings(null).uploadSafetyCap).toBe(150);
    expect(sanitizeSettings(null).minSkipPercent).toBe(70);
    expect(sanitizeSettings(null).minRecentVideos).toBe(3);
    expect(sanitizeSettings({ recencyWindowDays: 30 }).windowDays).toBe(30);
    expect(sanitizeSettings({ windowDays: 10 }).windowDays).toBe(14);
    expect(sanitizeSettings({ windowDays: 900 }).windowDays).toBe(365);
    expect(sanitizeSettings({ historyScanLimit: 2000, recencyWindowDays: 90 }).historyScanLimit).toBe(HISTORY_SAFETY_CAP);
    expect(sanitizeSettings({ historyScanLimit: 2000, windowDays: 90 }).historyScanLimit).toBe(2000);
    expect(sanitizeSettings({ historyScanLimit: 500, windowDays: 90 }).historyScanLimit).toBe(500);
    expect(sanitizeSettings({ uiMode: 'advanced' }).uiMode).toBe('advanced');
    expect(sanitizeSettings({ uiMode: 'nope' as 'simple' }).uiMode).toBe('simple');
    expect(sanitizeSettings({ uploadSafetyCap: 3 }).uploadSafetyCap).toBe(20);
    expect(sanitizeSettings({ minRecentVideos: 40 }).minRecentVideos).toBe(20);
    expect(DEFAULT_SETTINGS.uiMode).toBe('simple');
  });
});
