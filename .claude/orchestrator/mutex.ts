/**
 * A lock inside the process (plan T16): the merge of a story, and the gates when `gates.exclusive` is set, run one at a time.
 * Whoever waits is served in the order they came. A wait can end without the lock – the signal fired – and then
 * `acquire` answers null: the caller does not go on.
 *
 * Order: whoever needs both takes the merge lock first and the gates lock second (the merge runs gates itself); the gates
 * alone never wait for the merge. That is why nothing can deadlock.
 */
interface Waiter {
  grant: () => void;
}

export class Mutex {
  private held = false;
  private readonly queue: Waiter[] = [];

  /** Whether somebody holds the lock now. */
  get busy(): boolean {
    return this.held;
  }

  /** The release function, or null when `signal` fired first. */
  acquire(signal?: AbortSignal): Promise<(() => void) | null> {
    if (signal?.aborted) return Promise.resolve(null);
    return new Promise((resolve) => {
      if (!this.held) {
        this.held = true;
        resolve(this.releaser());
        return;
      }
      const waiter: Waiter = {
        grant: () => {
          signal?.removeEventListener("abort", onAbort);
          resolve(this.releaser());
        },
      };
      const onAbort = (): void => {
        const at = this.queue.indexOf(waiter);
        if (at !== -1) this.queue.splice(at, 1);
        resolve(null);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.queue.push(waiter);
    });
  }

  /** Runs `work` with the lock; null when the wait was cut short. */
  async run<T>(work: () => Promise<T> | T, signal?: AbortSignal): Promise<{ value: T } | null> {
    const release = await this.acquire(signal);
    if (!release) return null;
    try {
      return { value: await work() };
    } finally {
      release();
    }
  }

  private releaser(): () => void {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const next = this.queue.shift();
      if (next) next.grant();
      else this.held = false;
    };
  }
}
