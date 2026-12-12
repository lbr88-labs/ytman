import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { IdbDriver } from '../src/core/storage/idb';
import { YtmanRepository } from '../src/core/storage/repository';

describe('IndexedDB storage', () => {
  it('saves channels and keeps marks when scan data is cleared', async () => {
    const driver = await IdbDriver.open(indexedDB, `ytman-test-${Date.now()}`);
    const repo = new YtmanRepository(driver);
    await repo.saveChannels([{ channelId: 'UCone', name: 'One', fetchedAt: 5, source: 'subscriptions' }]);
    await repo.setIdSet('whitelist', ['UCone']);
    await repo.saveCheckpoint({ phase: 'uploads', historyScanned: 3, uploadIndex: 1, updatedAt: 5 });
    await repo.clearScanData();
    expect(await repo.getChannels()).toEqual([]);
    expect(await repo.getCheckpoint()).toBeUndefined();
    expect(await repo.getIdSet('whitelist')).toEqual(['UCone']);
  });
});
