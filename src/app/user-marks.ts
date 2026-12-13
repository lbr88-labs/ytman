import type { YtmanRepository } from '../core/storage/repository';
import type { MarkSetName } from '../core/storage/repository';

type Listener = () => void;

export class UserMarks {
  whitelist = new Set<string>();
  dismissed = new Set<string>();
  wouldWatch = new Set<string>();
  private readonly listeners = new Set<Listener>();

  constructor(private readonly repo: YtmanRepository) {}

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener();
  }

  async hydrate(): Promise<void> {
    const [whitelist, dismissed, wouldWatch] = await Promise.all([
      this.repo.getIdSet('whitelist'),
      this.repo.getIdSet('dismissed'),
      this.repo.getIdSet('wouldWatch'),
    ]);
    this.whitelist = new Set(whitelist);
    this.dismissed = new Set(dismissed);
    this.wouldWatch = new Set(wouldWatch);
  }

  private async toggle(set: Set<string>, name: MarkSetName, id: string): Promise<boolean> {
    if (set.has(id)) set.delete(id);
    else set.add(id);
    await this.repo.setIdSet(name, [...set]);
    this.emit();
    return set.has(id);
  }

  toggleWhitelist(channelId: string): Promise<boolean> {
    return this.toggle(this.whitelist, 'whitelist', channelId);
  }

  toggleWouldWatch(videoId: string): Promise<boolean> {
    return this.toggle(this.wouldWatch, 'wouldWatch', videoId);
  }

  async dismiss(channelId: string): Promise<void> {
    this.dismissed.add(channelId);
    await this.repo.setIdSet('dismissed', [...this.dismissed]);
    this.emit();
  }

  async restore(channelId: string): Promise<void> {
    this.dismissed.delete(channelId);
    await this.repo.setIdSet('dismissed', [...this.dismissed]);
    this.emit();
  }
}
