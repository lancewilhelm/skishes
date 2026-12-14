# Owner-managed services next to Skishes

December 14, 2026 · Milestone 7 of the reliability roadmap · Starting point `0358980`

**Question.** Can a service that the host owner runs with launchd or systemd keep something
like an Obsidian vault in sync next to Skishes, with only selected agents able to edit the
vault? Or does Skishes need its own supervisor?

**Answer.** An owner-managed service covers the case. The experiment found no gap that only a
Skishes supervisor could close. It found a few small gaps that building blocks close better:
read-only folder grants (built in this change), a guide (written in this change), and three
smaller items that the host owner should decide on (see [Recommendation](#recommendation)).

## How the experiment ran

The stand-in for a sync client is a 100-line Node script, `heartbeat.mjs`. Every 3 seconds it
appends a timestamp to `vault/heartbeat.log`, and it writes `state/health.json` with its PID,
its start time, and the time of its last progress. `heartbeat.mjs health` prints `healthy`,
`stale` (alive, but no progress for three beats), or `stopped`. While a `stall` file exists,
the process stays alive and makes no progress, as a hung sync client would. A second copy
refuses to start while the first one is alive. The script is reproduced at the end of this
note.

- **macOS 27.2.1 on Apple silicon.** A launchd user agent with the label
  `dev.skishes.test.heartbeat`, loaded with `launchctl bootstrap gui/$UID <plist>` from a scratch
  folder (not `~/Library/LaunchAgents`, so it could not start again at login). Skishes itself ran
  as a disposable launchd service, `dev.skishes.test.host`, installed with
  `SKISHES_SERVICE_LABEL` and `SKISHES_LAUNCH_AGENTS_DIR` and a scratch `SKISHES_HOME`.
- **Debian 13 (systemd 257) in a throwaway VirtualBox guest**, made with
  `scripts/vm-drill/virtualbox.sh`. A systemd user unit, `skishes-test-heartbeat.service`, with
  lingering on. Skishes ran as the `skishes` user unit from a Linux build of this branch.
- Agent commands ran through Skishes' real `AgentShell` and `RunScopes`, in every mode: the
  sandbox with networking off and on, and host access with networking on and off.

Everything was removed afterwards: both launchd jobs, the guest, and the scratch folders.

## Results

| Check | macOS (launchd) | Linux (systemd user unit) |
| --- | --- | --- |
| One instance | A second `bootstrap` fails (`5: Input/output error`). `kickstart` without `-k` leaves the running copy alone. A copy started by hand exits with code 3. | `systemctl --user start` on a running unit does nothing. A copy started by hand exits with code 3. |
| Skishes stops, restarts, or updates | `skishes service stop` and `start`, and `SIGTERM` to the host (what an in-place update does before the service manager starts the new build). The heartbeat kept its PID and missed no beat. | The same, with `NRestarts=1` on the Skishes unit. The heartbeat kept PID 1167 and `NRestarts=0`. |
| Run cleanup | Commands in all four modes started a `setsid` child. Skishes stopped it in three modes. In the fourth, host access with networking on, it outlived the command, which is the known macOS gap. The service kept its PID each time. `sweepHost` stopped 0 processes. | All four modes stopped the `setsid` child, and the service kept its PID. `sweepHost` stopped 0 processes. |
| An agent controls the service | Sandboxed: `launchctl kickstart`, `bootstrap`, and `submit` are refused, but `launchctl print` works. Host access: `kickstart -k` restarts it, and the new process outlives the command's cleanup. | Sandboxed: no user bus, so `systemctl --user` fails. Host access: works, but only after the command sets `XDG_RUNTIME_DIR=/run/user/$(id -u)`, because Skishes gives commands a clean environment. |
| Explicit stop and start | `launchctl bootout` stops and unloads it, and `bootstrap` loads it again. `launchctl kill SIGTERM` stops it with exit code 0, and `KeepAlive = { SuccessfulExit = false }` leaves it stopped until `kickstart`. | `systemctl --user stop` and `start`. |
| Crash | `kill -9`: launchd started it again after 10 seconds (its throttle). | `kill -9`: systemd started it again after 2 seconds (`RestartSec=2`). |
| Stale health | launchd says `state = running` while `health` says `stale: pid 72733 is alive, but the last progress was 16 s ago` (exit code 1). It recovered when the stall ended. | `ActiveState=active SubState=running` while `health` says stale (exit code 1). |
| Logs | Go to the `StandardOutPath` file. A sandboxed agent cannot read them without a grant, and can with a read-only grant. | Go to the `append:` file in the unit. The same results. The journal is invisible from the sandbox. A host-access agent can read both. |
| Revoking folder access | The vault: none (no read or write), read-only (read, no write), writable (both), and none again. Each change applied to the next command. | The same, under bubblewrap. |
| Idle cost | 47 MB RSS (14 MB footprint in `top`), and 0.12 s of CPU in 178 s (under 0.1%). | 11 MB in the unit's cgroup (14.6 MB peak, 49 MB RSS by `ps`), and 16 ms of CPU in 120 s. |
| Restored backup | The archive holds no service file, plist, or vault. A host on the restored copy started inactive, and one heartbeat job and process stayed. | The same. |
| Reboot | Not run. The rules for this change forbid rebooting the Mac. | Rebooted the guest. With lingering on, both units started again, one heartbeat process, healthy. |

The evidence logs lived in scratch folders that were removed afterwards, so this table records
their results.

## What the experiment showed

1. **The service manager already keeps the service separate from Skishes.** A launchd job or a
   systemd unit is not a child of Skishes, so stopping, restarting, or updating Skishes never
   touches it. Run cleanup stops a process only with evidence that it belongs to a run. A
   service that launchd or systemd starts carries none, even when a host-access agent asked
   for the start. Nothing in Skishes needed to change for this.
2. **"Running" is not "healthy".** Both service managers reported a hung process as running.
   Restart policies cover crashes and not hangs. Only something that reads the service's own
   progress marker can tell the difference. For a sync client, that marker would be its own
   status command or a file that changes when it syncs.
3. **Agents can read the vault without being able to change it, today, in the sandbox.** The
   sandbox already supported read-only folders for the person's skills, on both systems
   (Seatbelt `file-read*` rules and bubblewrap `--ro-bind`). What was missing was a way for the
   host owner to grant one. This change adds `readOnlyFolders` to `agent.json`.
4. **Who can stop the service follows host access.** A sandboxed agent cannot stop, start, or
   load any launchd job or systemd unit. An agent with host access can, which matches what
   host access already means. On macOS, a sandboxed agent can still read job status with
   `launchctl print`, which lists the user's launchd jobs. That reveals names, not data.
5. **Logs are files that the owner places.** A service that logs to a file in a folder that
   the owner grants read-only gives the agent its logs. The systemd journal is not visible
   from the sandbox.
6. **A restored copy cannot start a second service, because Skishes never had the service.**
   The other side of this is that a restore on a new machine does not bring the service back.
   The owner sets it up again by hand. For Obsidian, that new machine counts as a new device,
   and the old one should be unlinked first (`ob sync-unlink`).
7. **Idle cost is the process itself.** Neither service manager adds a process of its own. A
   real sync client will cost more than this stand-in, which did no network work.
8. **Problems found along the way.**
   - On macOS, the known gap reproduced: a `setsid` child of a networked host command outlived
     its command and had to be stopped by hand. See the open question about networked host
     commands.
   - An agent whose granted folder is missing (a restored copy on another machine, or an
     unmounted disk) disappears from the agent list, and `skishes ask` says "Create an agent
     first." This was already true of `writableFolders`.
   - A PID file in the service's state folder survives a reboot, and its PID can belong to
     another process after the reboot. The service manager already keeps one instance, so a
     service should rely on it, or keep a PID file in `$XDG_RUNTIME_DIR` or `/tmp`, which a
     reboot clears.

## What a Skishes supervisor would add, and why it is not needed now

The execution research (section 3.4 of `execution-environments.md`) designs a full service
record: Skishes starts the service in its own sandbox, with a proxy allowlist, readiness,
restarts, logs with secrets removed, resource limits, and revocation that runs
`ob sync-unlink`. Against the acceptance case, that design adds:

- **A sandbox for the service itself.** An owner-managed service runs with the owner's full
  access. The owner can narrow it with the service manager (`ProtectHome=`,
  `ReadWritePaths=`, and `PrivateTmp=` in a systemd unit, though a user manager supports only
  some of them), but Skishes does not enforce it. The acceptance case asks that only selected
  agents can edit the vault, and the agents' grants cover that. It does not ask Skishes to
  confine the sync client, which the owner installs and trusts.
- **One place to see and stop services.** The owner uses `launchctl` or `systemctl --user`
  instead of a Skishes page. That is the explicit stop that the acceptance case asks for.
- **Approval by a household member.** A person who is not the host owner cannot start a
  service. In a household where the owner runs the host, that is a feature.

None of these is a concrete gap in the acceptance case. Each one costs a supervisor's worth
of new code: start-up order, crash loops, orphan handling after a Skishes crash, log
rotation, and secrets. A supervisor also makes a Skishes update restart every service, which
an owner-managed service avoids.

## Recommendation

**Owner-managed services, plus small Skishes building blocks.** No Skishes supervisor.

1. **Read-only folder grants. Built in this change.** `readOnlyFolders` in `agent.json`, set
   only by the host owner, checked like `writableFolders` (an existing folder, no overlap
   with the data folder), refused when it sits inside one of the agent's writable folders,
   shown as **Read-only folders** in the agent's **Access** rows and in the Tools tab, and
   enforced by the sandbox and the file tools. A vault starts read-only. Writing is a
   separate choice: move it to `writableFolders`, or grant one subfolder, such as an inbox,
   as writable inside the read-only vault.
2. **A guide. Written in this change.** [Running a service next to
   Skishes](../deployment.md#running-a-service-next-to-skishes) gives a launchd plist and a
   systemd unit, the grants, the health file convention, and the checks above as steps.
3. **A health file convention, before any new tool.** A service writes a small file with the
   time of its last progress into a folder that the agent can read. An agent, or a person,
   compares that time with the expected interval. This works today, with no new code.
4. **For the host owner to decide** (see [open questions](../open-questions.md)):
   - whether scheduled scripts should read an agent's read-only folders, so that a quiet
     check of a sync's health can run without a model (today a script sees only its
     workspace);
   - whether Skishes should show a service's health itself, from a health file that the owner
     names, instead of leaving it to the agent;
   - whether an agent with a missing granted folder should still load, with a warning, instead
     of disappearing.

## Not checked

- A real Obsidian Headless device, account, or vault. Nothing here installed `obsidian-headless`
  or contacted Obsidian. Its credential storage, its behavior on `SIGTERM`, and what
  `ob sync-status` reports while offline are still unknown.
- A reboot or a logout on macOS. launchd starts a plist from `~/Library/LaunchAgents` at login,
  and a user agent stops at logout. The test plist lived in a scratch folder on purpose.
- Linux on real hardware, x86-64, and logging out of an SSH session without lingering.
- A live model run. The agent commands ran through `AgentShell` directly, and the web app
  check used the fake provider.

## Manual checks that remain

**macOS, on the always-on Mac:**

1. Save the plist from the guide as `~/Library/LaunchAgents/<label>.plist` and run
   `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/<label>.plist`.
2. Restart the Mac and log in. `launchctl print gui/$(id -u)/<label>` shows `state = running`
   and `runs = 1`. The health file is fresh.
3. Log out. Confirm that the service stops, because a launchd user agent lives in the login
   session. An always-on Mac needs automatic login for a user agent, as Skishes itself does.

**Linux, on the host:**

1. `loginctl show-user $USER -p Linger` says `Linger=yes`.
2. `sudo systemctl reboot`. Without logging in, `systemctl --user -M $USER@ status <unit>` (or
   over SSH) shows it running, once.
3. `systemctl --user show <unit> -p MemoryCurrent -p CPUUsageNSec` after an hour.

**Obsidian Headless, on a dedicated device without desktop Sync:**

1. Use a test account and a new remote vault, never a real one. Sign in with `ob login` from a
   terminal, not from an agent, and link a scratch folder with `ob sync-setup`.
2. Run `ob sync --continuous` as a user service. Grant the folder to one agent with
   `readOnlyFolders`.
3. Add a note on another device. The agent can read it. Its `write_file` and a shell write
   both fail.
4. Move the folder to `writableFolders` (or grant an `Inbox` subfolder). A note that the agent
   writes appears on the other device.
5. Stop Skishes, restart it, and run an unrelated command that starts a background process.
   Sync keeps running, and the background process ends.
6. Turn the network off. Record what `ob sync-status` says, and whether the process exits.
7. `ob sync-unlink`, then `ob logout`. List what remains under the service's `HOME`.

## The heartbeat script

```js
// node heartbeat.mjs          append a timestamp to $HEARTBEAT_DIR/heartbeat.log every
//                             $HEARTBEAT_INTERVAL_MS, and write $HEARTBEAT_STATE/health.json
// node heartbeat.mjs health   report healthy, stale, or stopped (exit 0, 1, 2)
// While $HEARTBEAT_STATE/stall exists, the process stays alive but makes no progress.
import { closeSync, existsSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.HEARTBEAT_DIR;
const state = process.env.HEARTBEAT_STATE;
const intervalMs = Number(process.env.HEARTBEAT_INTERVAL_MS || 3000);
const healthFile = join(state, "health.json");
const pidFile = join(state, "heartbeat.pid");
const log = (message) => console.log(`${new Date().toISOString()} [${process.pid}] ${message}`);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

if (process.argv[2] === "health") {
  if (!existsSync(healthFile)) { console.log("stopped: no health file"); process.exit(2); }
  const health = JSON.parse(readFileSync(healthFile, "utf8"));
  const age = Date.now() - Date.parse(health.lastProgressAt);
  if (!alive(health.pid)) { console.log(`stopped: pid ${health.pid} is gone`); process.exit(2); }
  if (age > 3 * health.intervalMs) { console.log(`stale: pid ${health.pid} is alive, but the last progress was ${Math.round(age / 1000)} s ago`); process.exit(1); }
  console.log(`healthy: pid ${health.pid}, ${health.beats} beats`);
  process.exit(0);
}

try { closeSync(openSync(pidFile, "wx")); } catch {
  const holder = Number(readFileSync(pidFile, "utf8"));
  if (holder && holder !== process.pid && alive(holder)) { log(`another copy is running as pid ${holder}; exiting`); process.exit(3); }
}
writeFileSync(pidFile, String(process.pid));

const startedAt = new Date().toISOString();
let beats = 0, lastProgressAt = startedAt, stalled = false;
function beat() {
  if (existsSync(join(state, "stall"))) { if (!stalled) log("stalled"); stalled = true; return; }
  if (stalled) log("resumed");
  stalled = false;
  lastProgressAt = new Date().toISOString();
  appendFileSync(join(dir, "heartbeat.log"), `${lastProgressAt} ${process.pid}\n`);
  beats++;
  const staged = `${healthFile}.${process.pid}.tmp`;
  writeFileSync(staged, JSON.stringify({ pid: process.pid, startedAt, lastProgressAt, beats, intervalMs }) + "\n");
  renameSync(staged, healthFile);
}
const stop = (signal) => {
  log(`received ${signal}; stopping after ${beats} beats`);
  if (Number(readFileSync(pidFile, "utf8")) === process.pid) rmSync(pidFile, { force: true });
  process.exit(0);
};
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
log(`started; writing to ${dir} every ${intervalMs} ms`);
beat();
setInterval(beat, intervalMs);
```
