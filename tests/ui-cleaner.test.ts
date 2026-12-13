// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { MemoryDriver } from '../src/core/storage/memory';
import { YtmanRepository } from '../src/core/storage/repository';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { startYtman } from '../src/app/start';
import type { YouTubeSession } from '../src/core/types';

describe('subscription row', () => {
  it('expands recent videos and live-updates skip counts when a video is marked would have watched', async () => {
    const now = Date.UTC(2026, 11, 12);
    const day = 86_400_000;
    const videos = [0, 1, 2, 3].map((index) => ({
      videoId: `slowvideo0${index}`,
      title: `Clip ${index}`,
      publishedText: `${index + 1} days ago`,
      publishedAt: now - (index + 1) * day,
      percentWatched: null,
    }));
    const storage = new MemoryDriver();
    const repo = new YtmanRepository(storage);
    await repo.saveSettings({ ...DEFAULT_SETTINGS, quickFilter: 'all', lookback: 10, uiMode: 'advanced' });
    await repo.saveChannels([{ channelId: 'UCslownews00000000000000', name: 'Slow News', fetchedAt: now, source: 'subscriptions' }]);
    await repo.saveVideos({ channelId: 'UCslownews00000000000000', videos, fetchedAt: now, complete: true });
    await repo.saveHistoryEntries([
      {
        videoId: videos[0].videoId,
        title: videos[0].title,
        channelId: 'UCslownews00000000000000',
        channelName: 'Slow News',
        watchedAt: now,
        sectionLabel: 'Today',
      },
    ]);
    await repo.saveCoverageFlags({ exhausted: true, historyPaused: false, scannedCount: 1, updatedAt: now });
    await repo.saveCheckpoint({ phase: 'done', historyScanned: 1, uploadIndex: 1, updatedAt: now });

    const session: YouTubeSession = {
      info: async () => ({ loggedIn: true, origin: 'https://www.youtube.com', clientName: 'WEB', clientVersion: 'test' }),
      subscriptionPage: async () => ({ channels: [] }),
      uploadsPage: async () => ({ videos: [] }),
      historyPage: async () => ({ entries: [], historyPaused: false }),
      subscribe: async () => {},
      unsubscribe: async () => {},
    };
    const root = document.createElement('div');
    document.body.append(root);
    await startYtman({ session, storage, mode: 'page', root, showLauncher: false });

    expect(root.textContent).toContain('Watched: 1');
    expect(root.textContent).toContain('Skipped: 3');
    const expand = [...root.querySelectorAll('button')].find((button) => button.textContent === 'Recent videos');
    expect(expand).toBeTruthy();
    expand?.click();
    const mark = [...root.querySelectorAll('button')].find((button) => button.textContent === 'Would have watched');
    expect(mark).toBeTruthy();
    mark?.click();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(root.textContent).toContain('Would watch: 1');
    expect(root.textContent).toContain('Skipped: 2');
    expect(root.textContent).not.toContain('Skipped: 3');
  });
});
