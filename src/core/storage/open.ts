import { IdbDriver } from './idb';
import { LocalStorageDriver } from './local-storage';
import type { KeyValueDriver } from './memory';

export async function openStorage(idb: IDBFactory | undefined = globalThis.indexedDB): Promise<KeyValueDriver> {
  if (idb) {
    try {
      return await IdbDriver.open(idb);
    } catch (error) {
      console.error('ytman could not open IndexedDB', error);
    }
  }
  if (typeof localStorage !== 'undefined') {
    try {
      return new LocalStorageDriver(localStorage);
    } catch (error) {
      console.error('ytman could not open localStorage', error);
    }
  }
  throw new Error('ytman could not open browser storage. Allow site data for YouTube and try again.');
}
