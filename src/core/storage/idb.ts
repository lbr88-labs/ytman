import type { KeyValueDriver } from './memory';

const STORES = ['meta', 'channels', 'videos', 'history', 'sets'] as const;

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

export class IdbDriver implements KeyValueDriver {
  private constructor(private readonly db: IDBDatabase) {}

  static open(idb: IDBFactory = indexedDB, name = 'ytman'): Promise<IdbDriver> {
    return new Promise((resolve, reject) => {
      const request = idb.open(name, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const store of STORES) {
          if (!db.objectStoreNames.contains(store)) db.createObjectStore(store);
        }
      };
      request.onsuccess = () => resolve(new IdbDriver(request.result));
      request.onerror = () => reject(request.error ?? new Error('Could not open ytman storage'));
      request.onblocked = () => reject(new Error('ytman storage is blocked by another tab'));
    });
  }

  private transaction(store: string, mode: IDBTransactionMode): { objectStore: IDBObjectStore; done: Promise<void> } {
    const transaction = this.db.transaction(store, mode);
    const done = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed'));
      transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
    });
    return { objectStore: transaction.objectStore(store), done };
  }

  async get<T>(store: string, key: string): Promise<T | undefined> {
    const { objectStore, done } = this.transaction(store, 'readonly');
    const result = await requestToPromise(objectStore.get(key));
    await done;
    return result as T | undefined;
  }

  async set<T>(store: string, key: string, value: T): Promise<void> {
    const { objectStore, done } = this.transaction(store, 'readwrite');
    objectStore.put(value as never, key);
    await done;
  }

  async getAll<T>(store: string): Promise<T[]> {
    const { objectStore, done } = this.transaction(store, 'readonly');
    const result = await requestToPromise(objectStore.getAll());
    await done;
    return (result ?? []) as T[];
  }

  async delete(store: string, key: string): Promise<void> {
    const { objectStore, done } = this.transaction(store, 'readwrite');
    objectStore.delete(key);
    await done;
  }

  async clear(store: string): Promise<void> {
    const { objectStore, done } = this.transaction(store, 'readwrite');
    objectStore.clear();
    await done;
  }
}
