/** Serialize per-account work so a shared official grant is rotated only once. */
export class AccountQueue {
  private readonly queues = new Map<string, Promise<unknown>>()
  /** Run `work` after every earlier operation for the same account has settled. */
  run<T>(id: string, work: () => Promise<T>): Promise<T> {
    const result = (this.queues.get(id) ?? Promise.resolve()).catch(() => undefined).then(work)
    this.queues.set(id, result)
    void result.finally(() => { if (this.queues.get(id) === result) this.queues.delete(id) }).catch(() => undefined)
    return result
  }
  async drain(): Promise<void> { await Promise.allSettled([...this.queues.values()]) }
}
