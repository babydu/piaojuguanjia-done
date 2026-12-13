export class ExportThumbnailQueue {
  private active = 0;
  private waiting: Array<() => void> = [];
  constructor(private readonly limit = 2) {}
  async run<T>(valid: () => boolean, action: () => Promise<T>): Promise<T | undefined> {
    if (this.active >= this.limit) await new Promise<void>(resolve => this.waiting.push(resolve));
    else this.active += 1;
    try { return valid() ? await action() : undefined; }
    finally {
      const next = this.waiting.shift();
      if (next) next(); else this.active -= 1;
    }
  }
}
export const exportThumbnailQueue = new ExportThumbnailQueue(2);
