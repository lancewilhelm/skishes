import { AuthError } from "./auth.ts";

/** Wrong passwords for one username before each further try has to wait. */
const FREE_TRIES = 5;
/** The wait doubles with each further wrong password, up to this. */
const MAX_WAIT_MS = 60_000;
/** Wrong passwords are forgotten after this long without another try. */
const FORGET_MS = 15 * 60_000;
/** Each check takes about 64 MB of memory, so only a few run at the same time. */
const MAX_CHECKS = 4;
const MAX_NAMES = 1_000;

/**
 * The hash of a random value that nobody kept. A name with no password is checked against it, so
 * that the answer takes as long as for a real account. A test keeps its cost equal to a new hash's.
 */
export const DECOY_HASH = "$argon2id$v=19$m=65536,t=2,p=1$VvA2rYrfn2QVLW1JDfSLjd4OgOd3l3/+EheCGqBozxA$eXVJWgC3ebe7osYXT1H2WDg8X/r+P2Jo5Kn4U8THUQ4";

/**
 * Checks passwords, and slows down guessing. The wait belongs to the username, because behind a
 * proxy every visitor has the same address. It is the same for a username that does not exist, so
 * it does not show which ones do. It lives in memory, and people who are signed in do not notice it.
 */
export class PasswordGate {
  private readonly tries = new Map<string, { count: number; retryAt: number; at: number }>();
  private running = 0;

  /** Whether `password` fits `hash`. Null stands for an account that does not exist or has no password. */
  async check(username: string, password: string, hash: string | null, now = Date.now()): Promise<boolean> {
    const earlier = this.tries.get(username);
    const known = earlier && now - earlier.at < FORGET_MS ? earlier : undefined;
    if (known && known.retryAt > now) {
      const seconds = Math.ceil((known.retryAt - now) / 1000);
      throw new AuthError(429, `Too many wrong passwords. Try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`);
    }
    if (this.running >= MAX_CHECKS) throw new AuthError(429, "Skishes is busy with other sign-ins. Try again in a moment.");

    // The try counts before the check, so that many at once cannot all pass as the first one.
    const count = (known?.count ?? 0) + 1;
    const wait = count < FREE_TRIES ? 0 : Math.min(MAX_WAIT_MS, 1000 * 2 ** (count - FREE_TRIES));
    this.tries.delete(username);
    if (this.tries.size >= MAX_NAMES) this.tries.delete(this.tries.keys().next().value!);
    this.tries.set(username, { count, retryAt: now + wait, at: now });

    this.running++;
    try {
      const fits = await Bun.password.verify(password, hash ?? DECOY_HASH);
      if (!fits || hash === null) return false;
      this.tries.delete(username);
      return true;
    } finally {
      this.running--;
    }
  }
}
