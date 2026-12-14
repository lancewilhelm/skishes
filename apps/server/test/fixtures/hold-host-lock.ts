// Takes the host lock on a folder in its own process, the way a second `skishes serve` would.
// `hold` prints "held" and keeps the lock until SIGTERM. `try` prints "held" or "busy" and exits.
import { HostLock, HostLockedError } from "../../src/host-lock.ts";

const [mode, home] = process.argv.slice(2) as ["hold" | "try", string];
try {
  const lock = HostLock.take(home);
  process.stdout.write("held\n");
  if (mode === "try") {
    lock.release();
    process.exit(0);
  }
  process.on("SIGTERM", () => {
    lock.release();
    process.exit(0);
  });
  setInterval(() => {}, 60_000);
} catch (error) {
  if (!(error instanceof HostLockedError)) throw error;
  process.stdout.write("busy\n");
  process.exit(0);
}
