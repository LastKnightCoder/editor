/** 同一个存储键上的读改写按到达顺序执行，一次失败不阻塞后续操作。 */
export class KeyedQueue {
  private readonly pending = new Map<string, Promise<unknown>>();

  run<T>(key: string, action: () => Promise<T>): Promise<T> {
    const next = (this.pending.get(key) ?? Promise.resolve()).then(action, action);
    this.pending.set(key, next);
    return next.finally(() => {
      if (this.pending.get(key) === next) this.pending.delete(key);
    });
  }
}
