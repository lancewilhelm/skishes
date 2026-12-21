# Reliability and recovery

December 13, 2026. Research only. This report proposes no product edits, and nothing in it is
built yet.

**Question.** Can a household trust Skishes to run the apps and jobs that its people define,
tell them what happened, and come back intact after a crash, a reboot, an update, or a move to
a new machine? What should be built first so that it can?

**Short answer.** The core scheduler claims each scheduled time once, and it recovers from a
restart without flooding runs. The design is sound. The gaps are about what people can *see*
and what happens *around* the scheduler:

1. A task keeps only its last run. Quiet successes, missed times, script failures, and
   interrupted runs leave no history. Most of them send no notification.
2. Nothing stops two hosts from running on one data folder, or a restored copy from running
   beside the original. Each fresh scheduled time is claimed safely in SQLite, but restored
   copies, summary retries, and bot connections are not protected.
3. The documented backup is "stop and copy the folder." There is no command, no check that the
   copy restores, and no safe start for a restored copy.
4. Linux service behavior (systemd user units, lingering, reboot, update, rollback, uninstall)
   is covered by unit tests and a fake service manager, but not by a clean VM run.

The recommended first slice is a **run history with honest failure notices**, a
**single-host lease**, and a **backup command whose restore starts with schedules held**. Then a
repeatable VM check proves them on Linux. [Priorities](#8-prioritized-first-implementation)
lists the acceptance criteria.

## How to read the evidence

Every claim carries one of these labels:

- **Observed**: I ran it for this report and saw the result. Section 5 lists the commands.
- **Code**: I read it in the source at commit `0b1043f`, and the link points to the lines.
- **Inferred**: it follows from the code or from primary documentation, but I did not run it.
- **Untested**: nobody has checked it yet, as far as the repo shows.

Container results are **not** VM proof. A container has no systemd user manager, no lingering,
no reboot, and no bubblewrap in this setup. Section 5 keeps the two apart.

---

## 1. Audit of scheduled runs

### 1.1 How a run works today

| Step | What happens | Evidence |
|---|---|---|
| Tick | Every 15 seconds, the scheduler lists due summary retries, then due tasks. It runs them one after another in the same tick. | Code: [scheduler.ts:26](../../apps/server/src/scheduler.ts#L26), [scheduler.ts:265-282](../../apps/server/src/scheduler.ts#L265-L282) |
| Claim | Just before a task starts, an `UPDATE … WHERE next_run_at = $occurrenceAt` moves it to its next time. Only one claimer can win. | Code: [scheduler.ts:288-298](../../apps/server/src/scheduler.ts#L288-L298), [store.ts:2152-2163](../../apps/server/src/store.ts#L2152-L2163) |
| Script | The script runs in its own process group, with a 60-second limit and bounded output. | Code: [scheduler.ts:526-619](../../apps/server/src/scheduler.ts#L526-L619) |
| Quiet success | Exit code 0 with no output ends the run. Skishes overwrites the task's `lastRun*` fields and writes nothing else. | Code: [scheduler.ts:380-384](../../apps/server/src/scheduler.ts#L380-L384) |
| Saved batch | When a script prints output and the task has a prompt, Skishes saves the output before the summary starts, so that a failed summary can be retried without running the script again. | Code: [scheduler.ts:385-397](../../apps/server/src/scheduler.ts#L385-L397) |
| Summary | The agent runs in a new thread. A watcher records the final status and posts a feed card when the run reported something or failed for good. | Code: [scheduler.ts:449-524](../../apps/server/src/scheduler.ts#L449-L524) |
| Restart | At startup, `recoverInterrupted` marks running work as interrupted. Then `reconcileOnStart` moves overdue recurring tasks to their next future time and turns off overdue one-time tasks. | Code: [store.ts:1154-1170](../../apps/server/src/store.ts#L1154-L1170), [scheduler.ts:119-135](../../apps/server/src/scheduler.ts#L119-L135) |

The 76 tests in `scheduler`, `updater`, `service`, `host-log`, and `push` pass (**Observed**). They
cover overlapping ticks, edits during a tick, process-tree limits, saved batches across a
restart, and quiet reports ([scheduler.test.ts](../../apps/server/test/scheduler.test.ts)). No test
covers `reconcileOnStart`, daylight saving time, or two hosts (**Code**: no match for those names in
`apps/server/test`).

### 1.2 Findings

| # | Area | Finding | Evidence | Impact |
|---|---|---|---|---|
| S1 | Quiet successes | A quiet run only overwrites `lastRunAt` and `lastRunStatus`. Two quiet runs in a row leave no trace of the first one. No row, thread, or batch records them. | **Observed**: two Run now calls left 0 batches and 0 schedule threads, and the second `lastRunAt` replaced the first. **Code**: [scheduler.ts:380-384](../../apps/server/src/scheduler.ts#L380-L384) | A person cannot tell "checked 96 times today, nothing new" from "has not run since Tuesday." |
| S2 | Missed recurring runs | After downtime of more than 5 minutes, a recurring task moves to its next future time. Skishes records nothing about the times it skipped. | **Observed**: a 30-minute task set one hour overdue came back with its next run 30 minutes ahead, `lastRunStatus: null`, and no run. **Code**: [scheduler.ts:129-133](../../apps/server/src/scheduler.ts#L129-L133) | Skipping is the right default, because it avoids a flood of runs after a laptop wakes up. But it is invisible. A daily 05:30 briefing that was missed during a 05:00–06:00 outage simply never happens. |
| S3 | Missed one-time runs | A one-time task that is more than 5 minutes overdue is turned off, with no error and no notice. | **Observed**: `enabled: false`, `nextRunAt: null`, `lastRunStatus: null`, `lastRunError: null`. **Code**: [scheduler.ts:123-127](../../apps/server/src/scheduler.ts#L123-L127) | A reminder that was set for a time when the host was down disappears without a word. |
| S4 | Script failures | A failed or refused script records an error on the task card only. It sends no feed card, push notification, or Discord or Slack message. | **Observed**: the bubblewrap refusal and an `exit 3` script both left 0 feed cards. **Code**: feed cards come only from `finishRun` ([scheduler.ts:509-523](../../apps/server/src/scheduler.ts#L509-L523)), which a script failure never reaches ([scheduler.ts:375-377](../../apps/server/src/scheduler.ts#L375-L377)) | A watcher whose script breaks, for example after a Gmail token expires, stays silent forever. Silence also means "nothing new," so the person cannot tell the two apart. |
| S5 | Interrupted runs and orphaned scripts | Scripts start in their own process group (`detached: true`). Without a service manager, a host that is killed outright leaves the script running. In the smoke check, the script's side effect landed after the kill. After the restart, Skishes marked the run as interrupted and had saved no batch, so the output was lost. | **Observed** in a container without systemd: `marked.txt` contained `seen` and `batchesForSlow: 0`. **Code**: [scheduler.ts:552-558](../../apps/server/src/scheduler.ts#L552-L558) | This is the "lost match" case that saved batches were built to prevent. It is narrow, because it needs a hard kill, an OOM kill, or a power loss during a script. |
| S6 | Same, under a service manager | Under systemd, `KillMode=mixed` sends SIGKILL to the rest of the unit's control group when the main process exits, so orphans die. launchd kills the remaining processes "with the same process group ID as the job." A detached script has its own group, so on macOS it probably survives a crash. | **Inferred** from [systemd.kill](https://www.freedesktop.org/software/systemd/man/latest/systemd.kill.html) and [launchd.plist(5), AbandonProcessGroup](https://keith.github.io/xcode-man-pages/launchd.plist.5.html) (a mirror of Apple's man page). **Code**: [service.ts:459-461](../../apps/server/src/service.ts#L459-L461) | The behavior differs between macOS and Linux. Test it in the VM plan. |
| S7 | Stale results | The task card shows one last run, and "Open last run" points at its thread. A failed run with "Report only when needed" clears the thread link. There is no way to see earlier runs from the task. | **Code**: [ScheduledTasksPane.tsx:123-151](../../apps/web/src/components/ScheduledTasksPane.tsx#L123-L151), [scheduler.ts:496-500](../../apps/server/src/scheduler.ts#L496-L500) | The Threads tab groups visible runs by task ([spec](../spec.md#agent-feeds-and-threads)), but quiet runs and script-only runs never become threads. |
| S8 | Duplicate fresh runs | A fresh scheduled time is claimed with a compare-and-set in SQLite, so two hosts on one database still run it once. | **Observed**: two hosts on the same data folder ran one due time once (`dual.log` had 1 line). **Code**: [store.ts:2152-2163](../../apps/server/src/store.ts#L2152-L2163) | This works. Keep it. |
| S9 | No single-host guard | A second `skishes serve` on the same `SKISHES_HOME` and another port starts normally. Both run schedulers, bot connections, and push. | **Observed**: the second host started. **Code**: no lock or lease anywhere in `apps/server/src` | See S10–S12. |
| S10 | Duplicate summary retries | A due summary retry is picked up after an in-memory check (`activeRuns`) and a plain read, not a compare-and-set. Two hosts could both start the same retry and post two reports. | **Inferred**. **Code**: [scheduler.ts:301-307](../../apps/server/src/scheduler.ts#L301-L307) | This needs two hosts on one folder (S9). |
| S11 | Duplicate jobs after a restore | A restored copy runs its due tasks on its first tick. If the original host still runs, both act: two briefings, two emails marked as seen, and two bot replies. | **Observed**: the restored host ran a due job within 17 seconds. The docs only say to keep the source stopped ([deployment.md, Backups](../deployment.md#backups)). | Recovery is when a person is most likely to start a second copy "just to check." |
| S12 | Duplicate bot traffic | Two hosts with the same Slack app tokens split events, because "each payload may be sent to *any* of the connections." Two hosts with the same Discord bot probably both get direct messages and both reply. | **Inferred** from [Slack Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode). The Discord part is unconfirmed: the [Gateway docs](https://discord.com/developers/docs/events/gateway) allow several sessions with the same shard. | A restored test copy can take over or duplicate a household's bot conversations. |
| S13 | Retry coverage | Only the summary of a script that printed output is retried (4 attempts over 21 minutes). A prompt-only task that fails is not retried. A failed script is never retried. A scheduled result that fails to reach Discord or Slack is logged and not retried. | **Code**: [scheduler.ts:37-40](../../apps/server/src/scheduler.ts#L37-L40), [connections.ts:428-461](../../apps/server/src/messaging/connections.ts#L428-L461), [spec](../spec.md) ("A scheduled result that fails to reach the bot is logged and not retried") | Retrying a prompt-only task could repeat its effects, so not retrying is defensible. But the person should be told. |
| S14 | Noisy intermediate failures | With "Report: always," each failed summary attempt publishes `message.completed`. That sends a push notification ("failed") and a Discord or Slack message for every attempt, even though the feed waits for the last attempt. Four attempts could produce three failure notices followed by a success, or four failures. | **Inferred** from code: [chat.ts:1560-1567](../../apps/server/src/chat.ts#L1560-L1567), [push.ts:410-423](../../apps/server/src/push.ts#L410-L423), [connections.ts:436-449](../../apps/server/src/messaging/connections.ts#L436-L449) | The feed and the notifications disagree, and the notifications repeat. |
| S15 | Timing drift | An interval task's next time is counted from when the tick claimed it, not from its slot. So each run can drift by up to one tick (15 s), plus the time that earlier scripts in the same tick took (up to 60 s each, run one after another). | **Observed**: claimed 14 s late, the next time moved 14 s. **Code**: [schedule.ts:67-68](../../apps/server/src/schedule.ts#L67-L68), [scheduler.ts:271-280](../../apps/server/src/scheduler.ts#L271-L280) | This is minor for a household. It matters only when several slow scripts share a tick. |
| S16 | Daylight saving time | A daily 02:30 task runs at 03:30 on the spring-forward day, and a daily 01:30 task runs once on the fall-back day. | **Observed** with `TZ=America/New_York` | This is reasonable. Add a test so that it stays this way. |

### 1.3 What the scheduler already does well

- Each scheduled time runs once, with the current definition (S8, plus tests).
- Startup does not flood runs after downtime (S2 is a visibility problem, not a logic problem).
- Script output and time are bounded, and shutdown records interrupted runs before SQLite closes
  ([automations.md](../automations.md#safety-limits-for-script-runs)). A SIGTERM shutdown took 9 ms
  in the smoke check (**Observed**).
- Saved batches keep a match through a failed summary and a graceful restart (tests at
  [scheduler.test.ts:407-494](../../apps/server/test/scheduler.test.ts#L407-L494)).

---

## 2. Design: a visible run history

### 2.1 Goals

- Every scheduled time leaves exactly one record, whatever happened to it: ran, stayed quiet,
  reported, failed, was interrupted, was skipped as missed, or was refused.
- The record doubles as the idempotency key for the run, so that history and "run once" cannot
  disagree.
- Notifications follow state changes, not attempts, so that a broken job is announced once and
  its recovery is announced once.
- It stays small, stays local, and never exposes the content of a quiet run.

### 2.2 Data

Add one table, `scheduled_runs`. Write it in the same transaction as the claim.

| Column | Meaning |
|---|---|
| `id` | Run ID |
| `task_id`, `person_id`, `agent_id` | Owner. Delete the rows with the task (`ON DELETE CASCADE`). |
| `occurrence_at` | The scheduled time, or the click time for Run now. `UNIQUE (task_id, occurrence_at, trigger)` |
| `trigger` | `schedule`, `run-now`, `retry`, or `missed` |
| `status` | `running`, `quiet`, `reported`, `complete` (script only), `failed`, `interrupted`, `refused`, or `missed` |
| `started_at`, `finished_at` | Times |
| `error` | The short error that the task card shows today |
| `thread_id`, `batch_id` | Links, when the run has them and the person can see them |
| `script_exit`, `stdout_bytes` | Counts, never the output itself |
| `tokens`, `cost_usd` | Copied from the assistant message's existing usage metadata |
| `host_id` | The instance that ran it (see [the lease](#33-one-host-per-data-folder)) |

**Missed times.** `reconcileOnStart` writes one `missed` row per task, with the count and the
first and last times that it skipped. It does not write one row per skipped slot. A one-time
task that it turns off gets a `missed` row too.

**Retention.** Keep the newest 500 rows per task, or 90 days, whichever is more. Prune during the
tick. A row is about 200 bytes, so a 5-minute task costs roughly 60 KB per month of history.
(**Inferred** estimate.)

**`lastRun*` fields.** Keep them as a cache of the newest row, so that the task list stays one
query.

### 2.3 What people see

- **Task card.** A small strip of the last 20 runs as dots (green quiet, blue reported, red failed,
  grey missed), with "Last report" and "Last failure" times. **History** opens the list. A row links
  to its thread only when the person can already see that thread. A quiet row says "Quiet. Nothing
  to report" and shows no draft content.
- **Feed notice on a state change.** Post one card when a task goes from healthy to failing
  (including script failures, refusals, and missed one-time tasks), and one card when it recovers.
  Do not post again for each failed attempt. This replaces S4's silence and S14's repetition with
  one rule.
- **Push, Discord, and Slack.** Send the same two state-change notices, not every attempt's
  `message.completed`. Each task gets a **Tell me when it fails** switch, on by default.
- **Settings → Usage**, local only. Runs per task, quiet share, failures, tokens, and cost, built
  from `scheduled_runs` and the message metadata that `fleet_usage_summary` already reads
  ([skishes-tools.ts:2332](../../apps/server/src/skishes-tools.ts#L2332)). This makes the same
  numbers that the agent tool shows visible to the person, and adds script-only runs, which
  have no message today.

### 2.4 Privacy

The rows hold status, times, counts, and short errors. Script output stays in the saved batch and
the thread, as now. An error string can include stderr ([scheduler.ts:602-607](../../apps/server/src/scheduler.ts#L602-L607)),
so it is visible only to the task's person, like the task card. Nothing leaves the host.

---

## 3. Design: a safe full backup and restore drill

### 3.1 What lives where, and which side of the credential boundary it is on

From [deployment.md, Where files live](../deployment.md#where-files-live) and
[config.ts:27-40](../../apps/server/src/config.ts#L27-L40):

| Path | Class | In a default backup? | Why |
|---|---|---|---|
| `skishes.db` | Household data | Yes, through `VACUUM INTO` | Threads, tasks, saved batches, app versions and records, memories, bot connection settings, push subscriptions, and sessions. SQLite says that `VACUUM INTO` produces "a consistent snapshot" of a live database ([lang_vacuum](https://www.sqlite.org/lang_vacuum.html)). A plain copy during a transaction can be corrupt, and the `-wal` file must travel with the database ([howtocorrupt §1.2](https://www.sqlite.org/howtocorrupt.html), [wal §4](https://www.sqlite.org/wal.html)). |
| `people/*/agents/*/{agent.json,AGENTS.md,workspace/}` | Household data | Yes | Agents, scripts, check state (such as `seen-mail.json`), and app pages |
| `people/*/agents/*/home/` | Rebuildable | Optional | Packages that an agent installed. It can be large. |
| `people/*/command-access.json` | Household settings | Yes | Command grants |
| `attachments/` | Household data | Yes | Files in threads |
| `secrets.json` | **Credentials** | Only with `--include-credentials` | OAuth tokens, bot tokens, saved secrets, and the push VAPID key, all in plain JSON with mode `0600` ([secrets.ts:229-235](../../apps/server/src/secrets.ts#L229-L235)) |
| `auth/chatgpt.json`, `auth/providers.json` | **Credentials** | Only with `--include-credentials` | Provider sign-ins and API keys. Skishes saves the new refresh token that OpenAI returns each time ([spec](../spec.md#skishes-own-agent-loop)), so an older copy is likely to be stale. (**Inferred**: the provider may reject an old refresh token.) |
| `cli-session.json` | **Credential**, per machine | Never | A bearer token for this machine's CLI |
| `speech/`, `bin/`, `updates/` | Rebuildable | No | Downloaded again or recreated |
| `backups/before-*/` | Older backups | No | A backup of backups grows without bound (see R3) |
| `trash/` | Deleted data | Optional, off by default | People expect deleted data to stay deleted |
| `logs/` | Local diagnostics | Optional | Useful when diagnosing a restore. It can hold error text. |
| legacy `harness/` | Old transcripts | Optional | [deployment.md](../deployment.md#upgrading-from-the-old-runtimes) |

Treat every archive as private. Even with dedicated credential files excluded, the database,
attachments and workspaces can contain private messages, session data and secrets. A backup with credentials is equivalent to the household's sign-ins, so the command
should say so when it writes one.

### 3.2 Proposed commands

```sh
skishes backup create [--out <file>] [--include-credentials] [--include-agent-homes]
skishes backup verify <file>
skishes backup restore <file> --home <empty folder> [--port <port>]
```

`create` runs against a running host through an owner-only endpoint, or offline when no host
answers. It does the following:

1. It holds new scheduled runs and waits for running scripts to finish (up to 60 s), which only
   pauses scheduled writes. A consistent live backup also needs to coordinate interactive
   turns, services and all other writers. Start with a stopped host until that is proven.
2. It writes the database with `VACUUM INTO`, which `Store.backupTo` already does
   ([store.ts:2776-2778](../../apps/server/src/store.ts#L2776-L2778)).
3. It writes a tar file (mode `0600`) with the files from 3.1 and a `manifest.json` that holds the
   Skishes version, schema version, creation time, a list of every file with its size and
   SHA-256, and whether credentials are included. It adds no hostnames, IDs, or counts beyond
   what the restore needs.
4. It releases the hold.

`verify` checks the manifest hashes, opens the database read-only, and runs
`PRAGMA integrity_check`. `restore` refuses a folder that is not empty and refuses a schema newer
than the binary reads, like the updater does ([updater.ts:325-331](../../apps/server/src/updater.ts#L325-L331)).
It then writes a `restored.json` marker.

Bun has `tar` support through `Bun.spawn` of the system `tar`, or a small writer like the existing
[zip.ts](../../apps/server/src/zip.ts). Either way, this adds no dependency.

### 3.3 One host per data folder

Add a lease row in SQLite: `host_lease (id = 1, host_id, pid, hostname_hash, started_at,
heartbeat_at)`. On startup, a host takes the lease if it is free or if the heartbeat is more than
2 minutes old. The scheduler tick, bot connections, and push start only while the host holds the
lease, and the tick renews it. A second host on the same folder refuses to start the scheduler
and says why in the log and in **Settings**.

This proposal needs a guard against a stale host resuming after takeover. Claim retries
atomically as well. Restrict this design to local storage. Skishes enables SQLite WAL,
which [requires a shared host](https://sqlite.org/wal.html). A copied database has its own
lease and still needs the restore hold.

### 3.4 Safe start after a restore

When `restored.json` exists, the first start:

- **Holds schedules.** Tasks keep their `enabled` flag. A host-level "Schedules held after a
  restore" switch stops the tick. The owner sees a banner with **Resume schedules**. Resuming
  runs `reconcileOnStart`, so that missed times become `missed` rows and do not flood runs.
- **Keeps bots offline.** Discord and Slack connections start disabled until the owner turns
  them on. This avoids S12.
- **Turns off automatic update checks** until the owner looks at Settings.
- **Takes a new `host_id`**, so that history shows which host ran what.

This turns "keep the source host stopped" from advice into the default.

### 3.5 The drill

A repeatable script, `scripts/restore-drill.ts`, runs on the fake provider in a temporary
folder, in the same style as [baseline.ts](../../scripts/baseline.ts):

1. Seed two people, three agents, tasks of all three kinds, a saved batch, an app with
   versions and records, attachments, and a fake secret.
2. Create a backup while a turn streams and a script runs.
3. Verify the backup. Restore it to a new folder and start it on another port.
4. Check that the counts and hashes match, that a quiet row and a reported row exist in history,
   that schedules are held, that no script runs in the first 60 seconds, that bots are off, and
   that the fake secret is absent without `--include-credentials` and present with it.
5. Resume schedules and check that missed times are recorded once.

### 3.6 What the smoke check already showed

A hot `VACUUM INTO` copy plus the files restored on a new port, and every task came back
(**Observed**, section 5). The drill also showed the duplicate-job problem (S11). This drill had
no secrets, so it says nothing about credential handling.

---

## 4. A repeatable clean Linux VM test plan

### 4.1 Why a VM

The claims to prove depend on a real systemd user manager, logind lingering, a reboot, control
groups, and bubblewrap's user namespaces. A container has none of these by default. `skishes
service` drives systemd through `systemctl --user` ([service.ts:374-436](../../apps/server/src/service.ts#L374-L436)),
and the unit uses `Restart=always`, `RestartSec=5`, and `KillMode=mixed`
([service.ts:446-467](../../apps/server/src/service.ts#L446-L467)).

### 4.2 Matrix and tooling

- **Guests.** Debian 13 (the `apt` path), Ubuntu 24.04 LTS (AppArmor limits on unprivileged
  user namespaces can affect bubblewrap; **Inferred**, to check), and Arch Linux (the `pacman`
  path that [deployment.md](../deployment.md#optional-packages-for-agent-computers) names).
  Use x86-64 for parity with a home server and arm64 for parity with Apple-silicon builds.
- **Tooling.** Cloud images with cloud-init user data, run under Lima on macOS or Incus on a Linux
  box. Take a snapshot after provisioning so that each phase starts clean. None of these tools is
  installed on this machine, so choosing one is an [open decision](#10-unresolved-decisions).
- **Inputs.** Two builds of the current source (dev build 1 and dev build 2), signed with a test
  key and served by the existing fake release server, in the way that the
  [updates recipe](../../.claude/skills/verify-skishes/features/updates.md) already does on macOS.
  Use the fake provider and fake Discord and Slack servers. Real sign-in is a separate manual step
  with a disposable account.

### 4.3 Steps and pass criteria

Each step saves `systemctl --user status skishes`, `journalctl --user -u skishes`,
`logs/skishes.log`, `logs/host.jsonl`, and `skishes doctor` output into an evidence folder.

| # | Step | Pass when |
|---|---|---|
| V1 | **Fresh install.** New user, no Bun. Copy the binary to `~/.local/bin` (as `scripts/deploy.sh` does). Install `bubblewrap`. | `skishes --version` runs. `skishes doctor` says that the bubblewrap sandbox passed. |
| V2 | **Service install.** `skishes service install` with `SKISHES_UPDATE_BASE` pointing at the fake release server and `SKISHES_HARNESS=fake`. | `service status` shows the unit running and gives a PID. `/api/health` answers. The unit file matches [service.ts:452-467](../../apps/server/src/service.ts#L452-L467). |
| V3 | **Lingering.** Log out with lingering off, then turn it on with `sudo loginctl enable-linger <user>` and log out again. | With lingering off, the service stops at logout. With it on, the service keeps running. `doctor` reports each state. ([loginctl](https://www.freedesktop.org/software/systemd/man/latest/loginctl.html): a user manager "is spawned for the user at boot and kept around after logouts.") |
| V4 | **Crash.** `kill -9` the main PID while a 30-second script runs. | systemd restarts Skishes in about 5 s. The script process is gone (S6). The run shows as interrupted. |
| V5 | **Crash loop.** Make startup fail, for example with a bad `SKISHES_PORT`. | The unit keeps retrying every 5 s and does not reach the default start limit of 5 starts in 10 s ([systemd-system.conf](https://www.freedesktop.org/software/systemd/man/latest/systemd-system.conf.html)). The log shows the reason. |
| V6 | **Reboot.** Create a 5-minute script task and a one-time task due during the reboot. Reboot without logging in. | `/api/health` answers after boot. The 5-minute task runs again on schedule. The one-time task is handled as designed (today it is turned off silently, S3). |
| V7 | **Upgrade.** Publish dev build 2 to the fake server, then use **Update and restart**. | The manifest signature, size, and SHA-256 are checked. `backups/before-<version>/skishes.db` exists. The host comes back on build 2. `skishes.previous` is build 1. |
| V8 | **Rollback.** `skishes update rollback`. | The host runs build 1. Running the command again goes forward. |
| V9 | **Rollback across a schema change.** Use a build 2 that raises the schema. | Rollback refuses and names the backup. The documented steps ([deployment.md](../deployment.md#rolling-back)) restore build 1 with the old database. |
| V10 | **Backup and restore** (after section 3 lands). Take a backup on VM A and restore it on a clean VM B. | Section 3.5's checks pass on B. Schedules stay held until resumed, and VM A and VM B never both run a job. |
| V11 | **Uninstall.** `skishes service uninstall`. | The unit is gone and disabled, and nothing listens on the port. `SKISHES_HOME` is still there, and the guide says how to remove it. |
| V12 | **Headless sign-in.** Over SSH only, run `skishes login chatgpt` with a disposable account. Separately, install Claude Code and run `claude auth login` as the service account. | The device code finishes from another device. `doctor` reports both sign-ins. The spec lists the Claude part as untested on a fresh headless server ([spec, Known gaps](../spec.md#known-gaps)). |
| V13 | **Sandbox.** Run [scripts/linux-check-recipe.ts](../../scripts/linux-check-recipe.ts) inside the VM. | It passes. Then remove bubblewrap and check that scripts are refused. |

Wrap V1–V11 and V13 in one `scripts/vm-check.sh` that runs over SSH against a snapshot, so that
the owner can repeat the plan before each stable release. V12 stays manual.

---

## 5. Disposable smoke check (container evidence, not VM proof)

### 5.1 What I ran

- `bun install --frozen-lockfile` in this worktree.
- The relevant unit tests: `bun test apps/server/test/{scheduler,updater,service,host-log,push}.test.ts`.
  Result: 76 pass, 0 fail.
- A Linux arm64 binary built inside the local `oven/bun:1.4.5` image with `--network=none`
  and the worktree mounted read-only.
- A driver script (kept in the session scratchpad, not in the repo) inside `oven/bun:1.4.5` with
  `--network=none`. It started the compiled binary on fresh data folders with the fake provider
  and `SKISHES_DISABLE_UPDATES=1`. For the run-path checks, it set
  `SKISHES_ALLOW_UNSANDBOXED_SCRIPTS=1`, which is acceptable only in a throwaway container. It
  edited `next_run_at` in the disposable database to simulate downtime.
- `TZ=America/New_York bun` against `computeNextRunAt` for daylight saving time.
- `bun run baseline --skip-checks` on macOS, which builds into a temporary folder and uses the fake
  provider.

No images were pulled, no service was installed, and nothing touched `~/.skishes`, Docker
volumes, or the network. The containers ran with `--rm`.

### 5.2 Results

| Check | Result | Label |
|---|---|---|
| Startup to `/api/health`, empty folder | 110 ms | Observed (container) |
| Idle RSS, 3 s after start | 59 MiB | Observed (container) |
| Script without bubblewrap | Refused with a clear message, no feed card | Observed (container) |
| Quiet success ×2 | No rows, threads, or batches. `lastRunAt` overwritten. | Observed |
| Failing script | `lastRunError` set, 0 feed cards | Observed |
| SIGKILL during a script | The script's side effect landed after the kill. The run was marked interrupted, and no batch was saved. | Observed (no service manager) |
| Recurring task 1 h overdue | Skipped to the next slot with no record | Observed |
| One-time task 1 h overdue | Turned off with no error | Observed |
| Second host on the same folder | Started | Observed |
| One due time with two hosts | Ran once | Observed |
| Hot `VACUUM INTO` plus files, restored on a new port | All 7 tasks came back. The restored host ran a due job on its first tick. | Observed |
| 150 turns in one thread | 306 s, mostly the fake provider's 40 ms per word | Observed |
| Open a 300-message thread | p50 0.5 ms, p95 1.0 ms | Observed |
| 20 turns in parallel, separate threads | 2.1 s for all of them | Observed |
| RSS after load | 82 MiB | Observed (container) |
| Database growth for about 340 messages | 4.2 MiB (`skishes.db` plus `-wal`) | Observed. The fake echoes the whole model input, so this overstates real growth. |
| SIGTERM shutdown | 9 ms | Observed |
| Daylight saving time | 02:30 runs at 03:30 on spring-forward. 01:30 runs once on fall-back. | Observed |

### 5.3 What the container cannot prove

systemd user units, lingering, reboot, `KillMode` behavior, bubblewrap confinement, update and
rollback under a service manager, uninstall, and headless sign-in. All of these stay
**Untested** on Linux until section 4 runs.

---

## 6. Usage visibility, startup, memory, storage, history, and concurrency

### 6.1 Baseline against the footprint targets

[Footprint targets](../spec.md#footprint-targets) are under 100 MB for the binary, under 100 MB
for idle memory, and under 200 KB for the gzipped web app.

| Measure | macOS arm64 baseline (Observed) | Linux arm64 container (Observed) | Target |
|---|---|---|---|
| Binary | 88.2 MiB | 107.4 MiB (112,577,528 bytes) | < 100 MB. **The Linux build is over.** |
| Startup to health | 57 ms | 110 ms | none |
| Idle RSS | 50.6 MiB | 59 MiB | < 100 MB. Within the target, but about twice the 24 MB that the spec recorded after slice 1a. |
| Web first load, gzip | 308.9 KiB | n/a | < 200 KB. **Over by about half.** |
| RSS after turns | 76.3 MiB after 61 turns | 82 MiB after about 170 turns | none |
| Host time before the model, p50 / p95 | feed 4 / 5 ms, thread 3 / 5 ms | n/a | none |
| Host time after the model, p50 / p95 | 0.1 / 0.2 ms | n/a | none |
| Open a thread / open the feed / list threads, p50 | 0.5 ms (60 messages) / 0.4 ms (62) / 0.2 ms (52 threads) | 0.5 ms for a 300-message thread | none |

See the archived [macOS baseline](baseline-0b1043f.json).

`bun run baseline` measures empty folders and 30-turn threads. It does not cover the cases that
grow over months.

### 6.2 Storage growth

| Source | Growth | Evidence |
|---|---|---|
| `backups/before-<version>/skishes.db` | One full database copy for each update, never pruned. On the dev channel, each dev build has its own version name. | **Code**: [updater.ts:344-350](../../apps/server/src/updater.ts#L344-L350). No pruning code exists. |
| `logs/skishes.log` | Grows without bound. The service appends stdout and stderr, and `captureConsole` sends the same lines to both the console and the rotated host log. | **Code**: [service.ts:462-463](../../apps/server/src/service.ts#L462-L463), [host-log.ts:70](../../apps/server/src/host-log.ts#L70). [deployment.md](../deployment.md#mac-a-mac-mini-or-your-mac) says so. |
| `logs/host.jsonl` | Bounded at about 2 MB | **Code**: [host-log.ts:7](../../apps/server/src/host-log.ts#L7) |
| Scheduled run threads | One thread per visible run. A 15-minute task that reports often adds up to 96 threads a day. | [open-questions.md](../open-questions.md#where-do-scheduled-runs-belong) |
| Messages and model context | About 12 KiB per message with the fake, which overstates real use. Real growth is not measured. | Observed, with the caveat |
| `trash/` | Kept until deleted by hand | [deployment.md](../deployment.md#where-files-live) |
| Agent `home/` folders | Packages that agents install | [deployment.md](../deployment.md#where-files-live) |

Nothing tells the owner how big the data folder is or what is growing. **Settings → Usage**
(section 2.3) should add a storage breakdown by these categories, computed on the host.

### 6.3 Large histories and concurrency

- Opening a 300-message thread stays under 1 ms (Observed). The system review fixed the work
  that grew with thread length ([spec](../spec.md), findings 14–16). Nobody has measured a
  10,000-message feed, a database of several gigabytes, or full-text search at that size
  (**Untested**).
- SQLite runs in WAL mode with no `busy_timeout` ([store.ts:451-452](../../apps/server/src/store.ts#L451-L452)).
  One process is fine. With two processes (S9), a write that meets a lock fails at once with
  `SQLITE_BUSY` instead of waiting (**Inferred**). The lease in 3.3 removes the second process.
- The scheduler runs due tasks one after another inside a tick (S15). Twenty due scripts that
  take 30 s each would delay the last one by about 10 minutes (**Inferred**).
- Twenty parallel fake turns finished in 2.1 s (Observed). Real providers add their own rate limits.

### 6.4 Proposed additions to the baseline

Keep them opt-in so that `bun run baseline` stays fast:

- `--history`: seed 10,000 messages in a feed and 2,000 run threads, then time opening the feed,
  listing threads, and `conversation_search`, and record the database size.
- `--schedules`: 50 tasks due in the same tick (quiet, reporting, and failing), with the time to
  drain the tick and the RSS afterwards.
- `--soak <minutes>`: RSS and database size sampled every minute while a 5-minute quiet task runs,
  to catch slow leaks.
- Record the data folder size by category at the end of each run.

---

## 7. Manual Discord and Slack parity checks

The fake Discord and Slack servers cover the protocol paths
([messaging recipe](../../.claude/skills/verify-skishes/features/messaging.md)). These checks need a
real workspace and a real bot, with a disposable server and Slack workspace:

1. A direct message starts a thread, and the answer streams by editing one message at most every
   1.5 s ([agents.md](../agents.md#discord-and-slack)).
2. A long answer splits at 2,000 characters on Discord and about 3,900 on Slack.
3. An approval card answered in the bot settles in the web app, and the reverse. The same holds
   for a memory proposal card (added 2026-12-15, PR #68): it shows the text, Approve saves it, and
   the card changes to "Saved" or "Not saved".
4. **Send scheduled task results** delivers a report once. A quiet run delivers nothing.
5. With "Report: always," a summary that fails and then succeeds on retry: count the messages
   (S14). Today the expected count is one per attempt.
6. A script failure: today nothing arrives (S4). After the fix, one notice arrives.
7. Restart the host during a streamed answer. The reply ends with a stopped state, and a redelivered
   event does not start a second turn ([store.ts:789](../../apps/server/src/store.ts#L789)).
8. Pull the network for 2 minutes. The bot reconnects with backoff, and Discord resumes the
   session. The [Gateway docs](https://discord.com/developers/docs/events/gateway) say that Resume
   replays lost events. Check that a message sent during the outage gets exactly one answer.
9. Slack's Socket Mode refreshes connections every few hours ([slack.ts:128-130](../../apps/server/src/messaging/slack.ts#L128-L130)).
   Leave it running overnight and check for missed or doubled messages.
10. Two hosts with the same tokens (S12): Slack should split events, and Discord may double them.
    Run this only on test bots, and use it to confirm the lease.
11. **Crash loop.** Discord allows 1,000 `IDENTIFY` calls in 24 hours. With a restart every 5 s,
    a crash loop that reconnects the bot on each start would pass that in under 90 minutes. The
    Gateway page summary says that going over ends all sessions and resets the bot token
    (**Inferred**, not verbatim). Check whether Skishes reconnects before or after startup can
    fail, and consider delaying bot startup after repeated restarts.
12. Files from `attach_file` stay in the web app, and reactions are not mirrored. These are known
    gaps ([agents.md](../agents.md#discord-and-slack)), so confirm that the bot says so plainly.

---

## 8. Prioritized first implementation

### P0. Run history and state-change notices (sections 2.2 and 2.3)

**Build.** The `scheduled_runs` table written inside the claim transaction, `missed` rows from
`reconcileOnStart`, a history strip and list on the task card, failure and recovery notices to
the feed, push, and bots, and a per-task **Tell me when it fails** switch. Use the run row as the
key for each notice, so that retries cannot repeat one.

**Acceptance criteria.**

- Two quiet runs produce two `quiet` rows, and the card shows both.
- A recurring task that was overdue by an hour at startup produces one `missed` row with a count,
  and no extra run.
- An overdue one-time task produces a `missed` row and one feed notice.
- A failing script produces one failure notice (feed, push, and each bot that has scheduled
  delivery on). A second consecutive failure produces none. The next success produces one
  recovery notice.
- With "Report: always," a summary that fails three times and then succeeds produces no failure
  notice and one report.
- Rows are pruned to the retention limit. The task list stays one query.
- Regression tests cover `reconcileOnStart` and daylight saving time.
- `docs/automations.md` and `docs/spec.md` describe the history and the notice rule.

### P0. Single-host lease (section 3.3)

**Acceptance criteria.**

- A second host on the same folder starts the web app but no scheduler, bots, or push. It says
  why in **Settings** and in the log.
- A host whose heartbeat stopped for more than 2 minutes loses the lease to the next start.
- Summary retries are claimed with a compare-and-set on the batch (fixes S10, even without the lease).

### P1. Backup command and restore drill (sections 3.2, 3.4, and 3.5)

**Acceptance criteria.**

- `skishes backup create` works while the host runs and while a script runs. It writes a `0600`
  archive with a manifest.
- Without `--include-credentials`, the archive contains no `secrets.json`, `auth/`, or
  `cli-session.json`. With it, the command prints a warning.
- `backup verify` passes on a fresh archive and fails on a modified one.
- `backup restore` refuses a non-empty folder and a newer schema.
- The first start after a restore holds schedules and keeps bots off until the owner resumes them.
  No scheduled run happens before then.
- `scripts/restore-drill.ts` passes on macOS and in the Linux VM.
- `docs/deployment.md` replaces "stop and copy" with the commands, and keeps the manual way for
  hosts that cannot run them.

### P1. VM check (section 4)

**Acceptance criteria.** `scripts/vm-check.sh` runs V1–V11 and V13 on Debian 13 against a
snapshot and saves the evidence. V12 is done once by hand and recorded in `docs/deployment.md`.

### P2. Footprint and growth

- Prune `backups/before-*` to the last 3 (keep the one for the running build), and say so in the
  update guide.
- Bound `logs/skishes.log`. For example, stop writing duplicate console lines to stdout under a
  service, or rotate the file at startup.
- Add the storage breakdown to **Settings → Usage** and add the baseline options from 6.4.
- Decide whether the 107 MiB Linux binary and the 309 KiB web bundle should change the
  targets or the code.

---

## 9. Risks

| Risk | Mitigation |
|---|---|
| History rows become a second source of truth that disagrees with `lastRun*`. | Write both in one transaction, and treat `lastRun*` as a cache. |
| Failure notices become noise. | Notify on state changes only, with a per-task switch. Test the "fails three times, then succeeds" case. |
| Error strings in history hold private content from stderr. | Keep them person-scoped like the task card. Keep the existing length limits. Never send them off the host. |
| A backup with credentials leaks. | Leave credentials out by default, write the archive with `0600`, and warn when credentials are included. The archive is not encrypted (see decisions). |
| Holding schedules after a restore surprises someone who expected jobs to resume. | Show a banner on every page until the owner chooses. Write a feed notice in each agent. |
| A stale lease blocks a real host after a crash. | Use a 2-minute expiry and a "Take over" action for the owner. |
| Restored provider tokens are stale, or fight with the source host over refresh. | Leave credentials out by default. With them, tell the owner to sign in again if a provider fails. |
| The VM check becomes a chore that nobody runs. | Keep it to one command against a snapshot, and run it before stable releases. |
| A crash loop resets the Discord bot token (section 7, item 11). | Delay bot startup after repeated fast restarts. Verify it manually. |

## 10. Unresolved decisions

1. **Missed runs.** Is "skip and record" the right default for every task? Should a daily task
   offer "run once if missed within N hours" (catch-up), as cron's anacron variant does?
2. **Retention.** 500 rows or 90 days per task. Should old run *threads* also be pruned (the open
   question in [open-questions.md](../open-questions.md#where-do-scheduled-runs-belong))?
3. **Credentials in backups.** Encrypt the archive, which needs a passphrase flow and maybe a
   dependency, or leave encryption to the owner's disk or backup tool?
4. **Where backups go.** A local file only, or also a scheduled backup task that writes to a folder
   that the owner picks? Off-host copies are the owner's choice, and Skishes must not upload
   anything itself.
5. **The VM tool.** Lima on macOS, Incus on a Linux box, or both. None is installed on this
   machine.
6. **The footprint targets.** Raise them, or shrink the Linux binary and the web bundle.
7. **Notices for prompt-only failures.** Should a failed prompt-only run be retried once, given
   that its effects could repeat? Today it is not retried.
8. **macOS orphans.** Should Skishes kill the script's process group on startup (by recording its
   PID), since launchd does not (S6)?

## Appendix: smoke check outline

The original temporary driver is unavailable. The commands below document the environment.
They require a replacement driver and fresh output and work directories.

```sh
bun install --frozen-lockfile
bun test apps/server/test/scheduler.test.ts apps/server/test/updater.test.ts \
  apps/server/test/service.test.ts apps/server/test/host-log.test.ts apps/server/test/push.test.ts
# Build a Linux binary offline in the local Bun image
docker run --rm --pull=never --network=none -v "$PWD":/repo:ro -v "$OUT":/out \
  -e SKISHES_COMMIT=$(git rev-parse HEAD) -w /repo oven/bun:1.4.5 \
  bun scripts/build.ts --outfile /out/skishes
# Run the driver (it starts the binary on fresh folders under /work with the fake provider)
docker run --rm --pull=never --network=none -v "$PWD":/repo:ro -v "$OUT":/out:ro \
  -v "$WORK":/work -v "$DRIVER":/driver.ts:ro -w /repo oven/bun:1.4.5 bun /driver.ts
bun run baseline --skip-checks
```

The driver covers sections 1.2 and 5.2: refusal, quiet runs, failures, a host kill during a script,
missed runs, two hosts, a restore, a large thread, and parallel turns. If this work goes ahead,
it should be committed as `scripts/restore-drill.ts` or folded into `scripts/vm-check.sh`.
