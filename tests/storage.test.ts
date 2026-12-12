import { describe, expect, it } from 'vitest';
import { MemoryDriver } from '../src/core/storage/memory';
import { LocalStorageDriver } from '../src/core/storage/local-storage';
import { YtmanRepository } from '../src/core/storage/repository';
import { UserMarks } from '../src/app/user-marks';
import { ScanService } from '../src/app/scan-service';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import type { YouTubeSession } from '../src/core/types';

describe('local marks and scan resume', () => {
  it('persists whitelist, dismiss, and would-have-watched marks', async () => {
    const repo = new YtmanRepository(new MemoryDriver());
    const marks = new UserMarks(repo);
    await marks.hydrate();
    await marks.toggleWhitelist('UCkeep');
    await marks.toggleWouldWatch('videoid123');
    await marks.dismiss('UCskip');
    const again = new UserMarks(repo);
    await again.hydrate();
    expect(again.whitelist.has('UCkeep')).toBe(true);
    expect(again.wouldWatch.has('videoid123')).toBe(true);
    expect(again.dismissed.has('UCskip')).toBe(true);
    await again.toggleWhitelist('UCkeep');
    await again.restore('UCskip');
    expect(again.whitelist.has('UCkeep')).toBe(false);
    expect(again.dismissed.has('UCskip')).toBe(false);
  });

  it('paginates subscriptions, pauses, and resumes without repeating a finished page', async () => {
    const calls: string[] = [];
    const session: YouTubeSession = {
      info: async () => ({ loggedIn: true, origin: 'https://www.youtube.com', clientName: 'WEB', clientVersion: '1' }),
      subscriptionPage: async (continuation) => {
        calls.push(continuation ?? 'start');
        if (!continuation) return { channels: [{ channelId: 'UCone', name: 'One' }], continuation: 'page-2' };
        return { channels: [{ channelId: 'UCtwo', name: 'Two' }] };
      },
      uploadsPage: async () => ({ videos: [] }),
      historyPage: async () => ({ entries: [], historyPaused: false }),
      subscribe: async () => {},
      unsubscribe: async () => {},
    };
    const repo = new YtmanRepository(new MemoryDriver());
    await repo.saveSettings({ ...DEFAULT_SETTINGS, requestDelayMs: 5, historyScanLimit: 100 });
    const scan = new ScanService({
      session,
      repo,
      getSettings: () => ({ ...DEFAULT_SETTINGS, requestDelayMs: 5, historyScanLimit: 100 }),
      sleep: async () => {},
      now: () => 1_700_000_000_000,
    });
    await scan.hydrate();
    let paused = false;
    scan.subscribe(() => {
      const snap = scan.snapshot();
      if (!paused && snap.channels.length === 1 && snap.status === 'running') {
        paused = true;
        scan.pause();
      }
    });
    const done = scan.start('fresh');
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('scan did not pause')), 2000);
      const unsub = scan.subscribe(() => {
        if (scan.snapshot().status === 'paused') {
          clearTimeout(timer);
          unsub();
          resolve();
        }
      });
    });
    expect(calls).toEqual(['start']);
    scan.resume();
    await done;
    expect(calls).toEqual(['start', 'page-2']);
    expect(scan.snapshot().status).toBe('done');
    expect(scan.snapshot().channels.map((channel) => channel.name).sort()).toEqual(['One', 'Two']);
    expect(scan.snapshot().coverage.exhausted).toBe(true);

    const resumed = new ScanService({
      session,
      repo,
      getSettings: () => ({ ...DEFAULT_SETTINGS, requestDelayMs: 5, historyScanLimit: 100 }),
      sleep: async () => {},
      now: () => 1_700_000_000_000,
    });
    await resumed.hydrate();
    expect(resumed.snapshot().channels).toHaveLength(2);
    expect(resumed.snapshot().status).toBe('done');
  });

  it('stops when a continuation token repeats', async () => {
    let calls = 0;
    const session: YouTubeSession = {
      info: async () => ({ loggedIn: true, origin: 'https://www.youtube.com', clientName: 'WEB', clientVersion: '1' }),
      subscriptionPage: async () => {
        calls += 1;
        return { channels: [{ channelId: `UC${calls}`, name: `C${calls}` }], continuation: 'loop' };
      },
      uploadsPage: async () => ({ videos: [] }),
      historyPage: async () => ({ entries: [], historyPaused: true }),
      subscribe: async () => {},
      unsubscribe: async () => {},
    };
    const scan = new ScanService({
      session,
      repo: new YtmanRepository(new MemoryDriver()),
      getSettings: () => DEFAULT_SETTINGS,
      sleep: async () => {},
    });
    await scan.start('fresh');
    expect(calls).toBe(2);
    expect(scan.snapshot().coverage.historyPaused).toBe(true);
  });

  it('round-trips scan records through localStorage', async () => {
    const memory = new Map<string, string>();
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => memory.set(key, value),
      removeItem: (key: string) => memory.delete(key),
      key: (index: number) => [...memory.keys()][index] ?? null,
      get length() {
        return memory.size;
      },
    };
    const repo = new YtmanRepository(new LocalStorageDriver(storage));
    await repo.saveChannels([{ channelId: 'UCone', name: 'One', fetchedAt: 1, source: 'subscriptions' }]);
    await repo.setIdSet('wouldWatch', ['abc']);
    const loaded = new YtmanRepository(new LocalStorageDriver(storage));
    expect(await loaded.getChannels()).toHaveLength(1);
    expect(await loaded.getIdSet('wouldWatch')).toEqual(['abc']);
  });
});
