// Takes the host lock on a folder in its own process, the way a second `skishes serve` would.
// `hold` prints "held" and keeps the lock until SIGTERM. `try` prints "held" or "busy" and exits.
import { HostLock, HostLockedError } from "../../src/host-lock.ts";

const [mode, home] = process.argv.slice(2) as ["hold" | "try", string];
try {
  const lock = HostLock.take(home);
  if (mode === "try") {
    process.stdout.write("held\n");
    lock.release();
    process.exit(0);
  }
  // "held" is the readiness signal, so the SIGTERM handler is in place before it is printed.
  process.on("SIGTERM", () => {
    lock.release();
    process.exit(0);
  });
  setInterval(() => {}, 60_000);
  process.stdout.write("held\n");
} catch (error) {
  if (!(error instanceof HostLockedError)) throw error;
  process.stdout.write("busy\n");
  process.exit(0);
}
