export interface KeyValueDriver {
  get<T>(store: string, key: string): Promise<T | undefined>;
  set<T>(store: string, key: string, value: T): Promise<void>;
  getAll<T>(store: string): Promise<T[]>;
  delete(store: string, key: string): Promise<void>;
  clear(store: string): Promise<void>;
}

export class MemoryDriver implements KeyValueDriver {
  private readonly data = new Map<string, Map<string, unknown>>();

  private store(name: string): Map<string, unknown> {
    let bucket = this.data.get(name);
    if (!bucket) {
      bucket = new Map();
      this.data.set(name, bucket);
    }
    return bucket;
  }

  async get<T>(store: string, key: string): Promise<T | undefined> {
    return this.store(store).get(key) as T | undefined;
  }

  async set<T>(store: string, key: string, value: T): Promise<void> {
    this.store(store).set(key, value);
  }

  async getAll<T>(store: string): Promise<T[]> {
    return [...this.store(store).values()] as T[];
  }

  async delete(store: string, key: string): Promise<void> {
    this.store(store).delete(key);
  }

  async clear(store: string): Promise<void> {
    this.data.delete(store);
  }
}
