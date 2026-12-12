/** What the fake Discord and the fake Slack share: a test waits on them until a check passes. */
export class FakeService {
  private readonly waiters = new Set<() => void>();

  constructor(private readonly serviceName: string) {}

  /** Waits until `check` returns a value that is not undefined, null, or false. */
  async waitFor<T>(check: () => T | undefined | null | false, timeoutMs = 5000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = check();
      if (value !== undefined && value !== null && value !== false) return value;
      if (Date.now() > deadline) throw new Error(`Timed out waiting on the fake ${this.serviceName}.`);
      await new Promise<void>((resolve) => {
        const done = () => {
          this.waiters.delete(done);
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(done, 25);
        this.waiters.add(done);
      });
    }
  }

  /** Wakes every waiter, so that it runs its check again. */
  protected changed(): void {
    for (const waiter of [...this.waiters]) waiter();
  }
}
