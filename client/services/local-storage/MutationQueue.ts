/**
 * 写队列与公共读屏障。
 * 全局只有一条串行写队列：公共写方法一律入队，队列内部只调用显式 Internal 方法，
 * 避免独占操作期间其他功能提交的写请求绕过队列。
 * 独占操作通过登记屏障阻塞新的公共读取，并等待已经开始的读取全部结束。
 */

export class MutationQueue {
  private tail: Promise<void> = Promise.resolve();
  private activeReadCount = 0;
  private readIdle: Promise<void> = Promise.resolve();
  private releaseReadIdle: (() => void) | null = null;
  private exclusiveBarrier: Promise<void> | null = null;

  /** 当前队列尾；等待它即可让已入队的写操作全部结算。 */
  get currentTail(): Promise<void> {
    return this.tail;
  }

  withMutation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  async acquirePublicRead(): Promise<() => void> {
    while (this.exclusiveBarrier) {
      await this.exclusiveBarrier;
    }
    this.activeReadCount += 1;
    if (this.activeReadCount === 1) {
      this.readIdle = new Promise<void>(resolve => {
        this.releaseReadIdle = resolve;
      });
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeReadCount -= 1;
      if (this.activeReadCount === 0) {
        const release = this.releaseReadIdle;
        this.releaseReadIdle = null;
        this.readIdle = Promise.resolve();
        release?.();
      }
    };
  }

  /** 进入独占区：登记屏障阻塞新的公共读取，返回的函数撤销本次登记。 */
  enterExclusive(): () => void {
    const previousBarrier = this.exclusiveBarrier;
    let releaseCurrentBarrier!: () => void;
    const currentBarrier = new Promise<void>(resolve => {
      releaseCurrentBarrier = resolve;
    });
    const combinedBarrier = previousBarrier
      ? Promise.all([previousBarrier, currentBarrier]).then(() => undefined)
      : currentBarrier;
    this.exclusiveBarrier = combinedBarrier;
    return () => {
      releaseCurrentBarrier();
      if (this.exclusiveBarrier === combinedBarrier) this.exclusiveBarrier = null;
    };
  }

  /** 等待当前已经开始的公共读取全部释放。 */
  async waitForReadIdle(): Promise<void> {
    await this.readIdle;
  }
}
