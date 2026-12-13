// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { startYtman } from '../src/app/start';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { MemoryDriver } from '../src/core/storage/memory';
import { YtmanRepository } from '../src/core/storage/repository';
import type { VideoItem, YouTubeSession, YtmanSettings } from '../src/core/types';

const NOW = Date.UTC(2026, 11, 13, 12, 0, 0);
const DAY = 86_400_000;

function channelId(label: string): string {
  return `UC${label}000000000000000000`.slice(0, 24);
}

function videosFor(prefix: string, count: number): VideoItem[] {
  return Array.from({ length: count }, (_, index) => ({
    videoId: `${prefix}${index}`.padEnd(11, 'x').slice(0, 11),
    title: `${prefix} ${index}`,
    publishedText: `${index + 1} days ago`,
    publishedAt: NOW - (index + 1) * DAY,
    percentWatched: null,
  }));
}

function session(upload: YouTubeSession['uploadsPage']): YouTubeSession {
  return {
    info: async () => ({ loggedIn: true, origin: 'https://www.youtube.com', clientName: 'WEB', clientVersion: 'test' }),
    subscriptionPage: async () => ({ channels: [] }),
    uploadsPage: upload,
    historyPage: async () => ({ entries: [], historyPaused: false }),
    subscribe: async () => {},
    unsubscribe: async () => {},
  };
}

async function mount(options: {
  uiMode: YtmanSettings['uiMode'];
  quickFilter?: YtmanSettings['quickFilter'];
  uploadsPage: YouTubeSession['uploadsPage'];
  unscannedName?: string;
}): Promise<HTMLElement> {
  const storage = new MemoryDriver();
  const repo = new YtmanRepository(storage);
  await repo.saveSettings({
    ...DEFAULT_SETTINGS,
    uiMode: options.uiMode,
    quickFilter: options.quickFilter ?? 'suggested',
    minSkipPercent: 70,
    minSkipped: 8,
    windowDays: 90,
    minRecentVideos: 3,
    requestDelayMs: 200,
  });

  const cached = ['HighA', 'HighB', 'HighC', 'HighD'].map((label) => ({
    channelId: channelId(label.toLowerCase()),
    name: `High ${label.slice(-1)}`,
  }));
  const lateId = channelId('latenight');
  await repo.saveChannels([
    ...cached.map((channel) => ({ channelId: channel.channelId, name: channel.name, fetchedAt: NOW, source: 'subscriptions' as const })),
    { channelId: lateId, name: options.unscannedName ?? 'Late Night', fetchedAt: NOW, source: 'subscriptions' as const },
  ]);
  for (const channel of cached) {
    await repo.saveVideos({
      channelId: channel.channelId,
      videos: videosFor(channel.channelId.slice(2, 8), 10),
      fetchedAt: NOW,
      complete: true,
    });
  }

  const discover = ['Alpha', 'Beta', 'Gamma'].flatMap((name, channelIndex) =>
    [0, 1, 2].map((videoIndex) => ({
      videoId: `d${channelIndex}${videoIndex}`.padEnd(11, 'v'),
      title: `${name} ${videoIndex}`,
      channelId: channelId(`fresh${name.toLowerCase()}`),
      channelName: `${name} Fresh`,
      watchedAt: NOW - (videoIndex + channelIndex) * DAY,
      sectionLabel: 'Today',
    })),
  );
  await repo.saveHistoryEntries(discover);
  await repo.saveCoverageFlags({ exhausted: true, historyPaused: false, scannedCount: discover.length, updatedAt: NOW });
  await repo.saveCheckpoint({ phase: 'uploads', historyScanned: discover.length, uploadIndex: 0, updatedAt: NOW });

  const root = document.createElement('div');
  document.body.replaceChildren(root);
  await startYtman({ session: session(options.uploadsPage), storage, mode: 'page', root, showLauncher: false });
  return root;
}

function button(root: ParentNode, label: string): HTMLButtonElement {
  const match = [...root.querySelectorAll('button')].find((node) => node.textContent === label || node.textContent?.startsWith(label));
  if (!(match instanceof HTMLButtonElement)) throw new Error(`missing button ${label}`);
  return match;
}

async function waitForText(root: ParentNode, pattern: RegExp, timeout = 5000): Promise<void> {
  const start = Date.now();
  while (!pattern.test(root.textContent ?? '')) {
    if (Date.now() - start > timeout) {
      throw new Error(`timed out waiting for ${pattern}. Saw: ${(root.textContent ?? '').slice(0, 400)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/**
 * Mobile browsers clamp scrollTop to 0 if a scroll container is emptied before
 * the next nodes are attached, and they do that clamp on a later task. An
 * atomic replace still resets scrollTop, so the UI has to write it back.
 */
function installScrollClamp(): { emptied: () => boolean; restore: () => void } {
  let emptied = false;
  const original = Element.prototype.replaceChildren;
  Element.prototype.replaceChildren = function (this: Element, ...nodes: Array<Node | string>) {
    const hadList = this.classList.contains('ytman-list') || Boolean(this.querySelector('.ytman-list'));
    if (nodes.length === 0 && hadList) {
      emptied = true;
      queueMicrotask(() => {
        document.querySelectorAll('.ytman-list').forEach((node) => {
          if (node instanceof HTMLElement) node.scrollTop = 0;
        });
      });
    }
    const result = original.apply(this, nodes);
    if (this.classList.contains('ytman-list')) this.scrollTop = 0;
    return result;
  } as typeof Element.prototype.replaceChildren;
  return {
    emptied: () => emptied,
    restore() {
      Element.prototype.replaceChildren = original;
    },
  };
}

describe('list scroll during scan progress', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('keeps Discover rows and the scan status node through channel-upload ticks in simple mode', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const root = await mount({
      uiMode: 'simple',
      uploadsPage: async () => {
        await gate;
        return { videos: videosFor('latevid', 10) };
      },
    });
    try {
      button(root, 'To Subscribe').click();
      const list = root.querySelector('.ytman-list');
      expect(list?.querySelectorAll('article')).toHaveLength(3);
      button(root, 'Resume').click();
      await waitForText(root, /Channel uploads/);

      const status = root.querySelector('.ytman-scan-status');
      const rows = [...(list?.querySelectorAll('article') ?? [])];
      expect(rows).toHaveLength(3);
      expect(status?.textContent).toMatch(/Channel uploads/);

      root.querySelector('#ytman-tool')?.dispatchEvent(new Event('ytman-render'));

      expect(root.querySelector('.ytman-scan-status')).toBe(status);
      expect(status?.isConnected).toBe(true);
      expect(status?.textContent).toMatch(/Channel uploads/);
      expect([...root.querySelectorAll('.ytman-list article')]).toEqual(rows);
      for (const row of rows) expect(row.isConnected).toBe(true);
    } finally {
      release();
      await waitForText(root, /Scan complete/).catch(() => undefined);
    }
  });

  it('keeps Discover rows and the scan status node through channel-upload ticks in advanced mode', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const root = await mount({
      uiMode: 'advanced',
      uploadsPage: async () => {
        await gate;
        return { videos: videosFor('latevid', 10) };
      },
    });
    try {
      button(root, 'Discover').click();
      const list = root.querySelector('.ytman-list');
      expect(list?.textContent).toContain('Alpha Fresh');
      expect(list?.querySelectorAll('article').length).toBeGreaterThan(0);
      button(root, 'Resume').click();
      await waitForText(root, /Channel uploads/);

      const status = root.querySelector('.ytman-scan-status');
      const rows = [...(list?.querySelectorAll('article') ?? [])];
      expect(status?.textContent).toMatch(/Channel uploads/);

      root.querySelector('#ytman-tool')?.dispatchEvent(new Event('ytman-render'));

      expect(root.querySelector('.ytman-list')).toBe(list);
      expect(root.querySelector('.ytman-scan-status')).toBe(status);
      expect([...root.querySelectorAll('.ytman-list article')]).toEqual(rows);
      for (const row of rows) expect(row.isConnected).toBe(true);
    } finally {
      release();
      await waitForText(root, /Scan complete/).catch(() => undefined);
    }
  });

  it('preserves scrollTop across refresh when simple-mode unsubscribe rows update', async () => {
    const root = await mount({
      uiMode: 'simple',
      uploadsPage: async () => ({ videos: videosFor('latevid', 10) }),
    });
    const list = root.querySelector('.ytman-list');
    if (!(list instanceof HTMLElement)) throw new Error('missing list');
    expect(list.textContent).not.toContain('Late Night');
    list.scrollTop = 320;
    const clamp = installScrollClamp();
    try {
      button(root, 'Resume').click();
      await waitForText(root, /Late Night/);
      await waitForText(root, /Scan complete/);
      await Promise.resolve();
      expect(clamp.emptied()).toBe(false);
      expect(root.querySelector('.ytman-list')).toBe(list);
      expect(list.isConnected).toBe(true);
      expect(list.scrollTop).toBe(320);
      expect(list.textContent).toContain('Late Night');
    } finally {
      clamp.restore();
    }
  });

  it('preserves scrollTop across refresh when advanced-mode subscription rows update', async () => {
    const root = await mount({
      uiMode: 'advanced',
      quickFilter: 'all',
      uploadsPage: async () => ({ videos: videosFor('latevid', 10) }),
    });
    const list = root.querySelector('.ytman-list');
    if (!(list instanceof HTMLElement)) throw new Error('missing list');
    expect(list.textContent).toContain('Recent videos not scanned yet');
    list.scrollTop = 320;
    const clamp = installScrollClamp();
    try {
      button(root, 'Resume').click();
      await waitForText(root, /Scan complete/);
      await Promise.resolve();
      expect(list.textContent).not.toContain('Recent videos not scanned yet');
      expect(clamp.emptied()).toBe(false);
      expect(root.querySelector('.ytman-list')).toBe(list);
      expect(list.isConnected).toBe(true);
      expect(list.scrollTop).toBe(320);
      expect(list.textContent).toContain('Late Night');
    } finally {
      clamp.restore();
    }
  });
});
