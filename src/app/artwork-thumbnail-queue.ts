/** Load small artwork previews in the background without flooding memory or IPC. */
export class ArtworkThumbnailQueue {
  private pending = new Map<string, string>();
  private active = new Map<string, string>();
  private idleWaiters: Array<() => void> = [];
  private readonly load: (id: string, path: string) => Promise<string | null>;
  private readonly publish: (id: string, path: string, thumbnail: string) => void;
  private readonly concurrency: number;

  constructor(
    load: (id: string, path: string) => Promise<string | null>,
    publish: (id: string, path: string, thumbnail: string) => void,
    concurrency = 3
  ) { this.load = load; this.publish = publish; this.concurrency = concurrency; }

  enqueue(items: Array<{ id: string; path: string }>, priority = false): void {
    const urgent = new Map<string, string>();
    for (const { id, path } of items) {
      if (this.active.get(id) === path) continue;
      if (priority) { this.pending.delete(id); urgent.set(id, path); }
      else this.pending.set(id, path);
    }
    if (priority) this.pending = new Map([...urgent, ...this.pending]);
    this.pump();
  }

  whenIdle(): Promise<void> {
    if (!this.pending.size && !this.active.size) return Promise.resolve();
    return new Promise(resolve => this.idleWaiters.push(resolve));
  }

  private pump(): void {
    while (this.active.size < this.concurrency && this.pending.size) {
      const [id, path] = this.pending.entries().next().value as [string, string];
      if (this.active.has(id)) break;
      this.pending.delete(id); this.active.set(id, path);
      void this.load(id, path).then(image => {
        if (image) this.publish(id, path, image);
      }).catch(() => { /* A missing picture must not hide the archive. */ }).finally(() => {
        this.active.delete(id);
        if (!this.pending.size && !this.active.size) this.idleWaiters.splice(0).forEach(resolve => resolve());
        else this.pump();
      });
    }
  }
}
