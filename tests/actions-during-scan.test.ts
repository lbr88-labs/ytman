// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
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

function buttonNamed(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll('button')].find((button) => button.textContent === text);
}

function rowNamed(root: ParentNode, name: string): HTMLElement {
  const row = [...root.querySelectorAll('.ytman-row')].find((node) => node.textContent?.includes(name));
  if (!(row instanceof HTMLElement)) throw new Error(`missing row ${name}`);
  return row;
}

function assertTextColumn(root: ParentNode): void {
  const texts = [...root.querySelectorAll('.ytman-row-text')];
  expect(texts.length).toBeGreaterThan(0);
  for (const text of texts) {
    expect(text.parentElement?.classList.contains('ytman-identity')).toBe(true);
    const head = text.closest('.ytman-row-head');
    expect(head).toBeTruthy();
    expect(head?.querySelector('.ytman-row-buttons')).toBeTruthy();
  }
}

describe('phone cards and actions while a scan is running', () => {
  it('gives channel names the remaining width on a narrow screen', () => {
    expect(YTMAN_CSS).not.toContain('grid-template-columns: 44px 40px');
    expect(YTMAN_CSS).not.toContain('grid-template-columns: 40px');
    const mobileAt = YTMAN_CSS.indexOf('@media (max-width: 799px)');
    const desktopAt = YTMAN_CSS.indexOf('@media (min-width: 800px)');
    expect(mobileAt).toBeGreaterThan(-1);
    expect(desktopAt).toBeGreaterThan(mobileAt);
    const mobile = YTMAN_CSS.slice(mobileAt, desktopAt);
    expect(mobile).toMatch(/\.ytman-identity\s*\{[^}]*min-width:\s*0/);
    expect(mobile).toMatch(/\.ytman-row-text\s*\{[^}]*flex:\s*1/);
    expect(mobile).toMatch(/\.ytman-row-text\s*\{[^}]*min-width:\s*0/);
    expect(mobile).toMatch(/\.ytman-row-buttons\s*\{[^}]*flex:\s*1 1 100%/);
    const desktop = YTMAN_CSS.slice(desktopAt);
    expect(desktop).toMatch(/\.ytman-row-buttons\s*\{[^}]*flex-wrap:\s*nowrap/);
  });

  it('leaves subscribe, unsubscribe, dismiss, and keep usable while a scan is running', async () => {
    const high = videos('highvideo', 10);
    const storage = new MemoryDriver();
    const repo = new YtmanRepository(storage);
    await repo.saveSettings({ ...DEFAULT_SETTINGS, uiMode: 'simple', minSkipped: 8, minSkipPercent: 70, windowDays: 90, requestDelayMs: 200 });
    await repo.saveChannels([
      { channelId: 'UChighskip00000000000000', name: 'High Skip', fetchedAt: NOW, source: 'subscriptions' },
    ]);
    await repo.saveVideos({ channelId: 'UChighskip00000000000000', videos: high, fetchedAt: NOW, complete: true });
    const watched = [high[0]].map((video) => ({
      videoId: video.videoId,
      title: video.title,
      channelId: 'UChighskip00000000000000',
      channelName: 'High Skip',
      watchedAt: NOW,
      sectionLabel: 'Today',
    }));
    const discover = (name: string, id: string) =>
      [0, 1, 2].map((index) => ({
        videoId: `${id.slice(2, 6)}${index}vid`,
        title: `${name} ${index}`,
        channelId: id,
        channelName: name,
        watchedAt: NOW - index * DAY,
        sectionLabel: 'Today',
      }));
    await repo.saveHistoryEntries([
      ...watched,
      ...discover('Fresh Finds', 'UCfreshfinds000000000000'),
      ...discover('Bonus Clips', 'UCbonusclips000000000000'),
    ]);
    await repo.saveCoverageFlags({ exhausted: true, historyPaused: false, scannedCount: 20, updatedAt: NOW });
    await repo.saveCheckpoint({ phase: 'done', historyScanned: 20, uploadIndex: 1, updatedAt: NOW });

    let releaseScan: () => void = () => {};
    const scanGate = new Promise<void>((resolve) => {
      releaseScan = resolve;
    });
    let blockSubscribe = true;
    let releaseSubscribe: () => void = () => {};
    const subscribeGate = new Promise<void>((resolve) => {
      releaseSubscribe = resolve;
    });
    const subscribed: string[] = [];
    const session: YouTubeSession = {
      info: async () => ({ loggedIn: true, origin: 'https://www.youtube.com', clientName: 'WEB', clientVersion: 'test' }),
      subscriptionPage: async () => {
        await scanGate;
        return { channels: [] };
      },
      uploadsPage: async () => ({ videos: [] }),
      historyPage: async () => ({ entries: [], historyPaused: false }),
      subscribe: async (channelId) => {
        subscribed.push(channelId);
        if (blockSubscribe) await subscribeGate;
      },
      unsubscribe: async () => {},
    };
    const root = document.createElement('div');
    document.body.replaceChildren(root);
    try {
      await startYtman({ session, storage, mode: 'page', root, showLauncher: false });
      buttonNamed(root, 'Scan')?.click();
      await vi.waitFor(() => {
        expect(root.querySelector('[data-ytman-scan="status"]')?.textContent).toContain('Scanning');
      });

      expect(buttonNamed(root, 'Keep')?.disabled).toBe(false);
      const select = root.querySelector('input[aria-label="Select High Skip"]') as HTMLInputElement;
      select.click();
      const unsubscribe = buttonNamed(root, 'Unsubscribe (1)');
      expect(unsubscribe?.disabled).toBe(false);
      unsubscribe?.click();
      expect(root.textContent).not.toContain('Pause the scan');
      expect(root.textContent).toContain('Unsubscribe from 1 channel?');
      buttonNamed(root, 'Cancel')?.click();

      buttonNamed(root, 'To Subscribe (2)')?.click();
      assertTextColumn(root);
      const subscribe = buttonNamed(rowNamed(root, 'Fresh Finds'), 'Subscribe');
      const dismiss = buttonNamed(rowNamed(root, 'Fresh Finds'), 'Dismiss');
      expect(subscribe?.disabled).toBe(false);
      expect(dismiss?.disabled).toBe(false);
      subscribe?.click();
      expect(subscribed).toEqual(['UCfreshfinds000000000000']);
      expect(subscribe?.disabled).toBe(true);
      expect(subscribe?.textContent).toBe('Subscribing…');
      expect(dismiss?.disabled).toBe(false);
      releaseSubscribe();
      await vi.waitFor(() => {
        expect([...root.querySelectorAll('.ytman-row')].some((row) => row.textContent?.includes('Fresh Finds'))).toBe(false);
      });
      expect(root.textContent).not.toContain('Pause the scan');

      buttonNamed(root, 'Advanced')?.click();
      assertTextColumn(root);
      expect(buttonNamed(root, 'Keep')?.disabled).toBe(false);
      const advancedSelect = root.querySelector('input[aria-label="Select High Skip"]') as HTMLInputElement;
      advancedSelect.click();
      const batchUnsubscribe = buttonNamed(root, 'Unsubscribe selected (1)');
      expect(batchUnsubscribe?.disabled).toBe(false);
      batchUnsubscribe?.click();
      expect(root.textContent).not.toContain('Pause the scan');
      expect(root.textContent).toContain('Unsubscribe from 1 channel?');
      buttonNamed(root, 'Cancel')?.click();

      buttonNamed(root, 'Discover')?.click();
      assertTextColumn(root);
      const rowSubscribe = buttonNamed(rowNamed(root, 'Bonus Clips'), 'Subscribe');
      const rowDismiss = buttonNamed(rowNamed(root, 'Bonus Clips'), 'Dismiss');
      expect(rowSubscribe?.disabled).toBe(false);
      expect(rowDismiss?.disabled).toBe(false);
      const box = rowNamed(root, 'Bonus Clips').querySelector('input[type="checkbox"]') as HTMLInputElement;
      box.click();
      const batchSubscribe = buttonNamed(root, 'Subscribe selected (1)');
      expect(batchSubscribe?.disabled).toBe(false);
      blockSubscribe = false;
      rowSubscribe?.click();
      await vi.waitFor(() => {
        expect(subscribed).toContain('UCbonusclips000000000000');
      });
      expect(root.textContent).not.toContain('Pause the scan');
    } finally {
      releaseScan();
      releaseSubscribe();
    }
  });
});
