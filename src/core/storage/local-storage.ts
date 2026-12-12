import type { KeyValueDriver } from './memory';

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

export class LocalStorageDriver implements KeyValueDriver {
  constructor(private readonly storage: StorageLike) {}

  private fullKey(store: string, key: string): string {
    return `ytman:${store}:${key}`;
  }

  async get<T>(store: string, key: string): Promise<T | undefined> {
    const raw = this.storage.getItem(this.fullKey(store, key));
    if (raw == null) return undefined;
    return JSON.parse(raw) as T;
  }

  async set<T>(store: string, key: string, value: T): Promise<void> {
    this.storage.setItem(this.fullKey(store, key), JSON.stringify(value));
  }

  async getAll<T>(store: string): Promise<T[]> {
    const prefix = `ytman:${store}:`;
    const values: T[] = [];
    for (let index = 0; index < this.storage.length; index += 1) {
      const key = this.storage.key(index);
      if (!key?.startsWith(prefix)) continue;
      const raw = this.storage.getItem(key);
      if (raw != null) values.push(JSON.parse(raw) as T);
    }
    return values;
  }

  async delete(store: string, key: string): Promise<void> {
    this.storage.removeItem(this.fullKey(store, key));
  }

  async clear(store: string): Promise<void> {
    const prefix = `ytman:${store}:`;
    const keys: string[] = [];
    for (let index = 0; index < this.storage.length; index += 1) {
      const key = this.storage.key(index);
      if (key?.startsWith(prefix)) keys.push(key);
    }
    for (const key of keys) this.storage.removeItem(key);
  }
}
