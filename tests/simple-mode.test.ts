// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { startYtman } from '../src/app/start';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { MemoryDriver } from '../src/core/storage/memory';
import { YtmanRepository } from '../src/core/storage/repository';
import type { VideoItem, YouTubeSession } from '../src/core/types';
import { YTMAN_CSS } from '../src/ui/styles';

const NOW = Date.UTC(2026, 11, 13, 12, 0, 0);
const DAY = 86_400_000;

function videos(prefix: string, count: number): VideoItem[] {
  return Array.from({ length: count }, (_, index) => ({
    videoId: `${prefix}${index}`.padEnd(11, '0').slice(0, 11),
    title: `${prefix} ${index}`,
    publishedText: `${index + 1} days ago`,
    publishedAt: NOW - (index + 1) * DAY,
    percentWatched: null,
  }));
}

describe('simple and advanced modes', () => {
  it('keeps the phone layout from scrolling sideways', () => {
    expect(YTMAN_CSS).toContain('overflow-x: hidden');
    expect(YTMAN_CSS).toContain('max-width: 100%');
    expect(YTMAN_CSS).toContain('flex-wrap: wrap');
    expect(YTMAN_CSS).toMatch(/\.ytman-nav\[hidden\].*display:\s*none/);
  });

  it('shows three live sliders in simple mode and the power controls only in advanced mode', async () => {
    const high = videos('highvideo', 10);
    const low = videos('lowwvideo', 10);
    const kept = videos('keptvideo', 10);
    const storage = new MemoryDriver();
    const repo = new YtmanRepository(storage);
    await repo.saveSettings({ ...DEFAULT_SETTINGS, uiMode: 'simple', minSkipped: 8, minSkipPercent: 70, windowDays: 90 });
    await repo.saveChannels([
      { channelId: 'UChighskip00000000000000', name: 'High Skip', fetchedAt: NOW, source: 'subscriptions' },
      { channelId: 'UClowskip000000000000000', name: 'Low Skip', fetchedAt: NOW, source: 'subscriptions' },
      { channelId: 'UCkeptshow00000000000000', name: 'Kept Show', fetchedAt: NOW, source: 'subscriptions' },
    ]);
    await repo.saveVideos({ channelId: 'UChighskip00000000000000', videos: high, fetchedAt: NOW, complete: true });
    await repo.saveVideos({ channelId: 'UClowskip000000000000000', videos: low, fetchedAt: NOW, complete: true });
    await repo.saveVideos({ channelId: 'UCkeptshow00000000000000', videos: kept, fetchedAt: NOW, complete: true });
    const watched = [
      high[0],
      ...low.slice(0, 9),
    ].map((video, index) => ({
      videoId: video.videoId,
      title: video.title,
      watchedAt: NOW - index * DAY,
      sectionLabel: 'Today',
    }));
    const discover = [0, 1, 2].map((index) => ({
      videoId: `fresh${index}video`,
      title: `Fresh ${index}`,
      channelId: 'UCfreshfinds000000000000',
      channelName: 'Fresh Finds',
      watchedAt: NOW - index * DAY,
      sectionLabel: 'Today',
    }));
    await repo.saveHistoryEntries([...watched, ...discover]);
    await repo.setIdSet('whitelist', ['UCkeptshow00000000000000']);
    await repo.saveCoverageFlags({ exhausted: true, historyPaused: false, scannedCount: 20, updatedAt: NOW });
    await repo.saveCheckpoint({ phase: 'done', historyScanned: 20, uploadIndex: 3, updatedAt: NOW });

    const session: YouTubeSession = {
      info: async () => ({ loggedIn: true, origin: 'https://www.youtube.com', clientName: 'WEB', clientVersion: 'test' }),
      subscriptionPage: async () => ({ channels: [] }),
      uploadsPage: async () => ({ videos: [] }),
      historyPage: async () => ({ entries: [], historyPaused: false }),
      subscribe: async () => {},
      unsubscribe: async () => {},
    };
    const root = document.createElement('div');
    document.body.replaceChildren(root);
    await startYtman({ session, storage, mode: 'page', root, showLauncher: false });

    expect(root.textContent).toContain('YouTube Manager 0.2.0');
    expect(root.textContent).toContain('Last 90 days (since ');
    expect(root.querySelector('[data-ytman-count="unsubscribe"]')?.textContent).toBe('1 to unsubscribe · 1 kept');
    expect(root.querySelector('[data-ytman-count="discover"]')?.textContent).toBe('1 channel to subscribe to');
    expect(root.textContent).toContain('To Unsubscribe (1)');
    expect(root.textContent).toContain('To Subscribe (1)');
    expect(root.textContent).toContain('High Skip');
    expect(root.textContent).not.toContain('Low Skip');
    expect(root.textContent).not.toContain('Kept Show');
    for (const hidden of ['Lookback', 'Minimum skipped', 'Inactive after', 'History depth', 'Scan pace', 'Would have watched', 'Export', 'Uploads per channel', 'Half-life']) {
      expect(root.textContent).not.toContain(hidden);
    }

    const skip = root.querySelector('[data-ytman-slider="skip"]') as HTMLInputElement;
    skip.value = '0';
    skip.dispatchEvent(new Event('input', { bubbles: true }));
    expect(root.querySelector('[data-ytman-count="unsubscribe"]')?.textContent).toBe('2 to unsubscribe · 1 kept');
    expect(root.textContent).toContain('Low Skip');

    const discoverSlider = root.querySelector('[data-ytman-slider="discover"]') as HTMLInputElement;
    discoverSlider.value = '4';
    discoverSlider.dispatchEvent(new Event('input', { bubbles: true }));
    expect(root.querySelector('[data-ytman-count="discover"]')?.textContent).toBe('0 channels to subscribe to');
    discoverSlider.value = '3';
    discoverSlider.dispatchEvent(new Event('input', { bubbles: true }));

    const windowSlider = root.querySelector('[data-ytman-slider="window"]') as HTMLInputElement;
    windowSlider.value = '14';
    windowSlider.dispatchEvent(new Event('input', { bubbles: true }));
    expect(root.querySelector('[data-ytman-window]')?.textContent).toMatch(/^Last 14 days \(since \d{4}-\d{2}-\d{2}\)$/);

    const subscribeTab = [...root.querySelectorAll('button')].find((button) => button.textContent?.startsWith('To Subscribe'));
    subscribeTab?.click();
    expect(root.textContent).toContain('Fresh Finds');
    expect(root.textContent).toContain('3 videos watched');
    expect([...root.querySelectorAll('button')].some((button) => button.textContent === 'Subscribe')).toBe(true);
    expect([...root.querySelectorAll('button')].some((button) => button.textContent === 'Dismiss')).toBe(true);

    [...root.querySelectorAll('button')].find((button) => button.textContent === 'Advanced')?.click();
    expect(root.textContent).toContain('Minimum skipped');
    expect(root.textContent).toContain('Inactive after');
    expect(root.textContent).toContain('History depth');
    expect(root.textContent).toContain('Scan pace');
    expect(root.textContent).toContain('Uploads per channel');
    expect(root.textContent).toContain('Export');
    expect(root.textContent).not.toContain('Lookback');
    const expand = [...root.querySelectorAll('button')].find((button) => button.textContent === 'Recent videos');
    expect(expand).toBeTruthy();
    expand?.click();
    expect(root.textContent).toContain('Would have watched');
  });
});
