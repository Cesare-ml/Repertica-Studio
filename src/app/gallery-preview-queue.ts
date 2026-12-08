export interface GalleryPreviewItem { id: string; path: string; }

/** Load every gallery thumbnail with bounded concurrency; discard work from closed editors. */
export class GalleryPreviewQueue {
  private generation = 0;
  private pending = new Map<string, { item: GalleryPreviewItem; generation: number }>();
  private active = new Set<string>();
  private readonly load: (item: GalleryPreviewItem) => Promise<string>;
  private readonly publish: (item: GalleryPreviewItem, image: string) => void;
  private readonly failed: (item: GalleryPreviewItem, error: unknown) => void;
  private readonly concurrency: number;

  constructor(
    load: (item: GalleryPreviewItem) => Promise<string>,
    publish: (item: GalleryPreviewItem, image: string) => void,
    failed: (item: GalleryPreviewItem, error: unknown) => void,
    concurrency = 3
  ) { this.load = load; this.publish = publish; this.failed = failed; this.concurrency = concurrency; }

  reset(): void {
    this.generation++;
    this.pending.clear();
  }

  enqueue(items: GalleryPreviewItem[]): void {
    for (const item of items) {
      const key = JSON.stringify([this.generation, item.id, item.path]);
      if (!this.pending.has(key) && !this.active.has(key)) {
        this.pending.set(key, { item, generation: this.generation });
      }
    }
    this.pump();
  }

  private pump(): void {
    while (this.active.size < this.concurrency && this.pending.size) {
      const [key, task] = this.pending.entries().next().value as [string, { item: GalleryPreviewItem; generation: number }];
      this.pending.delete(key);
      this.active.add(key);
      void this.load(task.item).then(image => {
        if (task.generation === this.generation) this.publish(task.item, image);
      }).catch(error => {
        if (task.generation === this.generation) this.failed(task.item, error);
      }).finally(() => {
        this.active.delete(key);
        this.pump();
      });
    }
  }
}
