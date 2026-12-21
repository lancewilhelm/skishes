# Skishes direction and investigation log

December 13, 2026 · Research plan · Starting point on origin/main is 0b1043f

> This is a record of work from December 13 and 14, 2026, and it is not kept up to date. Its seven
> milestones are merged. For the current plan, see [the spec](../spec.md) and
> [the open questions](../open-questions.md). Links to lines of code point to where the code was then.

**Give people the tools to build and operate their own assistants, apps and jobs.**
People can create a project tracker or personal briefing if they want one.
Neither belongs on the list of prescribed features. Keep data local, costs visible,
and the default installation small. Preserve the option to run on a trusted host.
The options below are proposals. Record accepted design changes in the spec and decisions log.

## Recommended order after all four reviews

All four investigations are complete. These are proposals for implementation.
Start with **scheduled run history**. Work on the MCP branch independently, keeping
it out of main until the duplicate-call and OAuth checks pass.

| Order | Change | Evidence needed before moving on |
| --- | --- | --- |
| 1 | Record each scheduled occurrence and its attempts. Show the last successful check separately from the most recent attempt. | Two quiet checks remain visible. A missed one-time reminder produces one notice. A recurring outage produces one gap, with no flood of jobs. A failed check cannot appear as an all-clear. |
| 2 | Notify once when a task fails and once when it recovers. Claim retries atomically and prevent two local hosts from doing the same work. | A transient summary failure reuses saved output. Concurrent starts, crash recovery and a paused host resuming after takeover cause no duplicate work. |
| 3 | Verify offline backups and restore into an inactive copy. Then automate the clean Linux VM drill. | Reject altered archives. Restore files, records, memory and schedules together. No jobs, retries, bots, push or services run until the owner activates the copy. Exercise reboot, upgrade and rollback. |
| 4 | Separate host permissions from networking. Fix app saves and process cleanup. | Profile edits cannot broaden access. First saves still work. Stopping a task leaves unrelated services running and no processes owned by that task. |
| 5 | Complete MCP and load tools on demand. Evaluate an optional gateway after direct connections work. | One approved action reaches the server once. Check account binding, revocation and the actual approval path on the chosen gateway. |
| 6 | Extend the fake benchmark before changing prompts or adding workers. | Score refusals, unanswered questions, constraint transfer, verified results and cost. Revisit follow-ups and temporary workers after the controls pass. |
| 7 | Try an owner-managed sync service and a scoped vault. | Prove independent stop, restart, revocation and sync health. Use the result to decide whether Skishes needs its own supervisor. |

Track package size, startup, local usage and long-term storage across changes.
Keep Discord and Slack on the manual checklist. The broader options below remain
open for future use, including workspace tools, memory and native Drive.

## Proposed sequence

1. **Reliability and visibility.** Show what ran, what it checked and whether the result is current.
   Make recovery repeatable. Show local usage by provider, agent, conversation and automation.
   Distinguish measured tokens, subscription allowance, timing and estimated costs.
2. **Execution and integrations.** Finish the existing MCP work. Evaluate gateways and
   make file, network and host permissions understandable. Explore managed services.
3. **Agent behavior.** Measure follow-through, initiative, personalization and judgment
   before changing prompts. Compare each change to the current instructions.
4. **Agent capabilities.** Consider temporary workers, memory upkeep, a workspace browser
   with folders, upload, preview and editing, and native Google Drive support.
5. **Expansion.** Evaluate optional VM and remote execution, further native integrations
   and improvements based on household use. Revisit custom voices, a native mobile app
   and additional providers only when demand justifies them.

## Four parallel investigations

Each thread uses Opus 5.5 with high effort in a separate worktree. Keep reports and
reviews distinct. No live model benchmarks are authorized by this investigation.

### Reliability and recovery

Audit scheduled runs, quiet successes, missed or interrupted checks, stale results, duplicate effects, retries and failure notifications. Design a visible history and a safe full backup and restore drill including workspaces, credentials boundaries and avoiding duplicate jobs. Establish a repeatable clean Linux VM test plan for fresh install, service management, reboot, upgrade, rollback, restore, uninstall and headless sign-in. Attempt a disposable local smoke check if practical without host changes. Separate container evidence from VM proof. Cover local usage visibility, startup, idle memory, storage growth, large histories and concurrency using the existing baseline. Identify manual Discord/Slack parity checks.

[Reviewed report](reliability-recovery.md) · [Independent assessment](#reliability-review) · [macOS baseline](baseline-0b1043f.json)

### MCP completion and gateway compatibility

Inspect local feature/mcp-client (4bafe20, five commits) read-only against current origin/main including the newer tool router. Recover context from docs/research/mcp-client.md. Establish exactly what remains, including any unresolved test harness or pooled session problems, OAuth, LAN/custom headers, stdio, SSE, rich results and elicitation. Run isolated local fake compatibility checks if practical. Compare Executor, Docker MCP Toolkit, Composio and Pipedream via primary sources. Test or design a concrete gateway smoke check including least privilege, approval for each underlying action, account separation and revocation. Preserve native tools including future Drive, direct MCP and optional gateways. No merge or changes to the original worktree.

[Reviewed report](mcp-completion.md) · [Independent assessment](#mcp-review) · [Local probes](mcp-completion-probes/)

### Agent behavior and delegation

Compare actual Skishes instructions with OpenClaw and Nous Hermes upstream prompts. Read docs/research/agent-instructions-comparison.md as preliminary research. Design runnable benchmark cases with expected actions, negative controls, budgets and scoring for resourcefulness, initiative, opt-in follow-ups, repeated requests, verification, personalization, corrections, preserving constraints and knowing when to ask. Assess when existing coworker delegation helps, parallelism, cancelled or incomplete work, temporary workers, permissions and cost. Include memory evidence from docs/memory.md, temporal recall, provenance, procedural preferences and maintenance, with a later track for CocoMem, Hindsight, Letta, Mem0 and Zep/Graphiti. Avoid prescribing briefings or projects.

[Reviewed report](agent-behavior.md) · [Independent assessment](#agent-behavior-review)

### Execution environments and persistent services

Audit host vs sandbox access, grants by person vs agent, networking, folders and current macOS process cleanup vs Linux. Explain the separate saved app directory race defensively. Compare OpenClaw, Hermes, Docker Sandboxes microVMs, containers and remote execution from primary sources. Design an opt-in, lightweight path for direct host use alongside isolated agents. Use Obsidian Headless continuous sync with a scoped vault as the acceptance case. Distinguish temporary commands, scheduled work and owner-managed persistent services. Cover service permissions, restart, logs, stop, readiness, resource cost and revocation. Propose disposable checks without touching real vaults or installing services.

[Reviewed report](execution-environments.md) · [Independent assessment](#execution-review)

## Examples that should guide decisions

- A check that found nothing, a check that failed and a check that never ran must look
  different. A failed summary should be recoverable without repeating the underlying action.
  Preserve the existing [quiet checks and retries](../automations.md).
- Restore a synthetic household on a clean machine. Verify apps, records, memory, files
  and schedules. Keep external actions disabled until only one host owns the jobs.
  See the [existing backup procedure](../deployment.md#backups).
- One trusted service keeps an Obsidian vault in sync. Only selected agents can edit it.
  Stopping an unrelated command leaves sync running. Stopping the service is explicit.
  Compare a host supervisor with building management into Skishes. Include local APIs,
  file watchers and MCP servers as other examples.
- A repeated request can lead to a single offer after completing the task. Check for an
  existing schedule, respect a refusal or a one-off request and confirm timing before
  scheduling. Use the existing one-time schedule for a follow-up.
- A specialist has its own memory, role and grants. A temporary worker receives only
  selected context and limited permissions, reports to its parent, and retires.
  Compare quality, elapsed time and tokens against doing the work directly. Limit depth,
  concurrency and total usage. Preserve cancellation and prevent duplicate actions.
- A generic gateway tool may reach multiple services. Verify that an approval covers the
  actual operation. Keep native tools available for common tasks and direct MCP for custom ones.
- Check Discord and Slack manually for attachment delivery, concurrent messages,
  identity, routing and approvals. Mark untested behavior explicitly.

## Earlier evidence

- [Initial prompt comparison and five test cases](agent-instructions-comparison.md)
  and [tool benchmark findings](agent-benchmark-findings.md). Lookups can reduce
  unnecessary questions but can also cause unrelated searches.
- [Memory findings](../memory.md#status-and-next-steps) and [benchmark methods](../memory-benchmarks.md).
  Historical tests found the relevant conversation in 21 of 23 misses. Separate finding
  a message, using its contents, keeping a durable fact and retaining context after compaction.
  Compare larger systems with current behavior before adding infrastructure.
- "Evaluate and Improve Agent Memory" (a private thread)
  and "Memory Feature Status and Testing" (a private thread).
- [MCP client plan](mcp-client.md) and "Tool Executors for Service Integrations" (a private thread).
- [Open questions](../open-questions.md), [agent computers](agent-computers.md),
  [OpenClaw isolation](https://docs.openclaw.ai/gateway/sandboxing),
  [Hermes backends](https://hermesagent.com/docs/user-guide/features/tools),
  [Docker Sandboxes](https://docs.docker.com/ai/sandboxes/architecture/),
  [Obsidian Headless](https://help.obsidian.md/sync/headless),
  [Executor](https://github.com/UsefulSoftwareCo/executor) and
  [Docker MCP Toolkit](https://docs.docker.com/ai/mcp-catalog-and-toolkit/toolkit/).

## Review log

For each report, check the most consequential claims against source or a repeatable
test. Identify missing evidence, conflicts across reports, new costs, privacy risks
and any assumptions that prescribe a workflow. Record what to adopt, revise or defer
and why. Attach the report here once reviewed. Finish with an ordered list of small
changes, each with a way to prove that it works.

### Agent behavior review

December 13, 2026 · Reviewed against `0b1043f`. The investigation covers the brief.
It proposes cases and scoring. It does not establish how often a model delegates,
uses memory well or respects a refusal.

**Checked independently.** In a disposable copy of the server and protocol, I called
`SkishesTools.forTurn` with a fake scheduler for chat, agent and schedule triggers.
For each trigger, a daily task reached the scheduler once without a separate approval
when scheduling was enabled. With the grant disabled, all three calls failed before
reaching the scheduler. No task was persisted. This checks tool dispatch only.
The question tool appeared only in chat. I corrected the report's claim that a
coworker would learn the restriction only after an error.

1. **Adopt first.** Add fake cases for creating, changing and deleting an agent's
   own schedules during a handoff or scheduled check. Decide which changes the owner
   can preauthorize and how to handle unanswered approvals. Preserve intentional
   automation. A failed or incomplete check must never produce an all-clear.
2. **Revise the benchmark plan.** The current runner approves every approval request
   and cancels questions. Record attempts separately from completed changes and
   script both acceptance and refusal. Add refusal, one-off and cancellation controls
   to the proposed first twelve cases. Make an unresolved approval terminate cleanly
   in the test harness. Require both passing and deliberately failing fixtures.
3. **Test before changing prompts.** Start with preserving instructions and checking
   reported changes. Verify through a permitted read when needed. Never repeat an
   uncertain write just to verify it. Measure all participating agents' costs. Treat
   six trials as exploratory. Do not start live comparisons without authorization.
4. **Defer** automatic offers, temporary workers and a larger memory system until
   baseline evidence supports them. For memory, distinguish when a fact applied
   from when someone saved it. A save date alone cannot resolve a contradiction.

### MCP review

December 13, 2026 · Hold the merge. The investigation covered the five commits,
the router, pooled sessions and four gateway options. Preserve the existing branch.

**Independently reproduced.** I reran all seven probes against an archive of
`4bafe20` with local fakes. The server received two calls for one client request
after a command exited, credentials changed mid-call, or a server returned an
ordinary error containing “closed”. The timeout and shutdown controls each
received one. The replay probes log counts, so a green run does not establish
correctness. The fake gateway exercised separate accounts, approval, refusal,
concurrency and revocation. No real accounts or services were involved.
A trial with Git's merge-tree found only a decisions log conflict against
`0b1043f`. I did not independently repeat the full suite or binary measurements.

1. **Fix before merge.** Turn the three reproductions into tests that require one
   delivery. Drain busy sessions on credential changes. Distinguish an unknown
   outcome from an explicit error. Reconnect expired sessions separately from
   deciding whether a write may be repeated. Require fresh approval for uncertain
   writes. Bind the OAuth callback to the initiating person and prove that a
   mismatch saves nothing. Run the combined suite and disposable host checks.
2. **Then integrate the router.** Load tools per connection on demand. Verify
   that grants, approvals, revocation and account separation still apply.
3. **Evaluate gateways separately.** Test self-hosted Executor first with analytics
   off. Its native direct call skips the extra prompt that the fake provided.
   Require a visible account, operation and arguments. Keep generic execution
   disabled until each underlying action can be controlled. Preserve native tools
   and direct MCP. Defer unattended access until the scheduling review defines
   what happens when nobody can approve a call.

### Execution review

December 13, 2026 · Adopt separate controls for where a command runs, what it can
access and how long it should run. Keep direct host use available to trusted owners.
The report covers the brief. I would change the proposed implementation order.

**Checked independently.** At `0b1043f`, the command runner combines a person-wide
host grant with an agent's networking setting. Profile edits can change that setting
in chat. The agent cannot create the owner grant. An extra writable folder works
offline. I also checked the app save path and ran the existing shell and app suites
on macOS. All 49 tests passed. They do not prove cleanup of detached processes or
safety during a folder change. The investigator observed a detached process writing
after a turn in a disposable macOS sandbox. It retained its sandbox restrictions.
I did not repeat that experiment or run a live permissions test.

1. **Separate host grants from networking first.** Make the owner choose which
   agents can run on the host. Keep existing grants visible during migration.
   Prove that changing a profile, creating another agent or delegating work cannot
   silently expand access. Show the effective access before a person approves it.
2. **Handle app saves and cleanup independently.** Preserve first saves and restores
   of missing pages. Reject unsafe or unreadable destinations. Test stop, timeout
   and restart on both platforms. Do not kill processes by age or parent alone.
   Require evidence that the process belongs to the run and leave unrelated services alone.
3. **Try an owner-managed service first.** Compare launchd or systemd with a built-in
   supervisor using a disposable heartbeat service. Test one instance across reboots,
   independent stop and restart, stale health, logs, revocation and idle cost. A restored
   backup must not silently start a second sync service. Add a Skishes supervisor only
   if the experiment shows a concrete need. Keep Docker, VMs and SSH optional.
4. **Prove the vault workflow separately.** Use a dedicated device without desktop
   Sync, a backed-up disposable vault and separate service credentials. Give the agent
   access only to the selected vault, starting read-only once supported. Verify a remote
   change locally and a local write remotely after granting writes. Distinguish a live
   process from healthy sync. Verify unlink and account logout separately. No Obsidian
   account, vault, Linux VM or live service was used in this review. See
   [Obsidian's Headless Sync guidance](https://help.obsidian.md/sync/headless).

### Reliability review

December 13, 2026 · The report covers the brief. I independently ran 68 scheduler,
service and updater tests with no failures. In a separate in-memory check of
`reconcileOnStart`, a one-time reminder an hour overdue was disabled without a
missed status. A 30-minute recurring task moved to 30 minutes after startup.
A reminder exactly five minutes late stayed eligible. The updater backs up the
database only. The recorded macOS baseline confirms 50.6 MiB idle RSS and a
308.9 KiB compressed first load. The latter exceeds the 200 KB goal.

The investigation observed a restored job running on its first tick in a disposable
Linux container. Its temporary driver was not included. I did not repeat that check.
A real VM, headless sign-in, live bot delivery and credential restoration remain unverified.

**Revise the recovery proposal.** Start with a stopped host and verify the archive
before restoring. A SQLite snapshot cannot synchronize workspace files that another
writer changes. Treat archives as private even when sign-in files are excluded.
Keep a restored copy inactive across restarts until explicitly enabled. A local
lease alone cannot coordinate two copies. Require atomic retry claims and prove
that a previous owner cannot resume work after losing its lease. Defer online
backups until a drill with concurrent writers proves a consistent restore.

## Implementation reviews

### Single-host safeguards review (2026-12-13)

Branch `feature/single-host-safeguards`, commits `d343b21` and `2785762`. Merged in
[PR #51](https://github.com/lancewilhelm/skishes/pull/51) as `77360df`.

**Adopted.** An exclusive SQLite lock on `host.lock` replaces the proposed heartbeat lease.
The operating system releases it on a crash and keeps it while a host is paused, so a
paused host can never resume after another host took over, and no fencing is needed. A
second host refuses to start rather than running as a standby, because a standby would
still open the database. Retries are claimed with a compare-and-set.

**Fixed in review (`2785762`).**
- A summary that was saved just before a crash was requested again after the restart
  when the task always reports, so the person saw two answers. The earlier check covered
  only hidden drafts. The fixed check finds the reply to the batch's latest prompt, so a
  person's own reply after a failed attempt does not count as the summary.
- `createApp` released the lock on only one startup failure. Any other failure kept it
  until the process exited. This affected only tests and the memory benchmarks, because
  `skishes serve` exits on a failed start.

Both new tests fail on the old code. Type checking passes, and all 729 tests pass.

**Still open.**
- A restored copy of the folder has its own lock, so it can run beside the original.
  This belongs to the backup and restore milestone.
- The lock protects only local disks, not network shares.
- Repeat the scenarios on Linux under systemd, and confirm that a refused host never
  connects real Discord or Slack bots.
- If two service-managed instances share a folder, the service manager keeps restarting
  the refused one.

### Backup and restore review (2026-12-13)

Branch `feature/backup-restore`, commit `1e57016` on `77360df`. Merged in
[PR #52](https://github.com/lancewilhelm/skishes/pull/52) as `2f69442`, with the follow-ups below fixed in `2eb6ac4`.

**Adopted.** `skishes backup create` holds the folder lock, so backups are offline only.
The archive is a plain tar file with a manifest of sizes and SHA-256 hashes, and it needs no
new dependency. Verify and restore check everything before they write. Restore stages into a
hidden folder, writes the `restored.json` marker first, and refuses a folder that is not
empty, live host files, undeclared credentials and newer schemas. Credentials, `auth/` and
agent computers are left out unless `--include-credentials` is given. Agent homes are left
out unless `--include-agent-homes` is given. A restored copy starts inactive: the
scheduler, retries, Run now, bots, push and automatic update checks stay off until the owner
activates it from the banner or the CLI. Missed runs are then recorded once per task.

**Checked in review.** Those four background starts are the only ones in `app.ts`, and all
of them are gated. The tar reader accepts only plain files and folders, and the path check
rejects `..`, absolute paths and unknown top-level folders. Files are opened with
`O_EXCL | O_NOFOLLOW`. The update CLI fix still requires the restarted host to report the
new version. Type checking passes, and all 741 tests pass. My own CLI round trip refused a
backup of a running host, rejected a one-byte change in both verify and restore without
creating the target, restored into a new folder, refused a folder that was not empty, and
activated offline. VirtualBox was already installed on the Mac (May 2025).

**Minor follow-ups (fixed in `2eb6ac4`).**
- Restore does not lock the target folder while it writes. A host started on that empty
  folder at the same moment could race with it.
- A restore that is killed partway leaves a `.restoring-*` folder, so the retry refuses the
  folder as not empty without saying why.
- The banner's Activate control looks like a link.

**Still open.** The manifest is not signed. Restore onto a second machine, headless sign-in
over SSH, real Discord and Slack bots on an inactive copy, and an x86-64 or Ubuntu guest are
manual checks. A folder copied by hand has no marker and starts active.

### Host access, app saves and process cleanup review (2026-12-13)

Branch `feature/host-access-cleanup`, commits `69f4bd8` and `e1231d2` (review fix) on `2f69442`. Merged in
[PR #53](https://github.com/lancewilhelm/skishes/pull/53) as `578044b`.

**Adopted.** Host access is now a per-agent `hostAccess` grant in `agent.json`, set only by a
signed-in owner in Settings → Host access. Networking is separate: a host-access agent with
networking off runs offline in a sandbox that blocks only the network. The person-wide
`fullAccess` becomes a grant for each agent whose networking was on, marked
**From full access**, and is removed. Rolling back to an older build therefore leaves those
agents with less access, not more. Saved apps open `apps/` and the app folder once, refuse
links, and move new pages in with one rename. A process is stopped only with evidence that
it belongs to the run: a per-run sandbox marker pair on macOS (`sandbox_check`), and the
`SKISHES_RUN` environment mark or bubblewrap's PID namespace on Linux. A starting host
sweeps what a killed host in the same folder left.

**Checked in review.** Sandboxed commands cannot write `agent.json`, because it sits outside
the workspace, agent home and temp folder, and extra writable folders already refuse any
overlap with the data folder. The profile tools refuse the grant fields, and the networking
guard covers both `update_my_profile` and `update_agent`. Each data folder has its own sweep
key, and a process matches only if its sandbox allows this run's allow marker and denies
its deny marker, so other hosts' runs and unrelated processes do not match. Type checking
passes, and all 766 tests pass.

**Fixed in review.** A failure in the undocumented macOS calls would have kept the host from
starting or failed a finished command. Sweep failures now go to the host log (new test fails
without the fix). The agents guide now says that a systemd user service or launchd agent
keeps running after a command ends.

**Behavior change to note.** On the live Linux host, a background process that a host-access
agent starts now ends with its command. Anything meant to keep running needs a service.

**Still open.** No live check ran a shell command with a real provider. Intel Macs and older
macOS are untested for `sandbox_check`. On macOS, a networked host command has only its
process group as evidence. Revoking access applies from the agent's next answer. Confirm the
migration once on the live host in Settings → Host access.

### MCP completion review (2026-12-14)

Branch `feature/mcp-complete` (`4f49f48`, `7012901`, `4dae9bf`, `0c3c759`) on `578044b`. Merged in
[PR #55](https://github.com/lancewilhelm/skishes/pull/55) as `0480161`, after merging #54 into the branch.
`feature/mcp-client` is unchanged at `4bafe20`.

**Adopted.** The merge keeps main's migration v36 and adds v37 for MCP. Command servers always
run in the sandbox under a run scope, because no agent's host access can apply to a connection
that serves every agent. An inactive restored copy contacts no MCP server, including token
refreshes. Each call carries one delivery count across sessions. A call goes out on a new
session only if it never reached the server. A call that reached the server and then lost
its connection, timed out, or was cancelled fails as "Outcome unknown", and the next approval
for that tool warns that it may have run. The OAuth callback saves a sign-in only for the
person who started it. Each connection is one `load_tools` group. Gateway support stays
**Planned**: Executor 2.0.0-beta.90 needs an npm download at startup and ships telemetry, an
update check, and a hosted catalog, and its `execute` tool would let one approval cover many
actions.

**Checked in review.** The count goes up before a send and comes back down only for a
refusal that proves the call did not run (Skishes' own refusal, an HTTP 4xx, or not
connected). A transport guard also blocks any repeat that is not a server's request for
input. On a host without a password, a local callback counts as the owner, and the session
cookie is `SameSite=Lax`, so a provider's cross-site redirect still carries it. The request
filter does not block cross-site GETs. Scheduled tasks, scripts and messages between agents
cannot use MCP tools, so no call runs without someone to approve it. Type checking passes,
and all 793 tests pass. Binary size grew by about 81 KB (0.09%).

**Follow-ups.** Items 1, 2 and 4 were fixed in [PR #56](https://github.com/lancewilhelm/skishes/pull/56) (`af6f202`).
- "May have run" warnings live in memory, so a restart loses them. A fresh approval is still
  required.
- The Gmail and Calendar OAuth callback is still not bound to the person (open-questions).
- A stream that ends early is reported only after the 60-second quiet limit.
- AGENTS.md lists two network exceptions. decisions.md explains why person-initiated MCP
  traffic is not a third, but AGENTS.md does not mention it.

**Still open.** Router groups and `use_tool` approvals with a real provider. Command servers
on Linux (bubblewrap) and from the compiled binary. Any gateway trial needs a local npm
registry.

### Behavior benchmark review (2026-12-14)

Branch `feature/behavior-benchmark`, commits `84b2b4f` and `54eb787` (review fix) on `af6f202`.

**Adopted.** Each case scripts how approvals and questions are answered (approve, refuse,
answer, or leave unanswered), and an unanswered request ends the trial after `--wait`. The
runner records attempts apart from changes, so a refused send is an attempt with no change.
Cost covers every agent in a trial. 27 cases cover the review's first twelve, refusal,
one-off and cancellation controls, schedule changes during a handoff and a scheduled check,
incomplete checks, and unanswered requests. Every case has a passing and a failing fixture
on the fake provider. The six schedule failing fixtures reproduce the finding that an agent's
own schedule changes land without approval outside a chat. No prompt, tool description or
permission changed, and no live model ran.

**Checked in review.** The only server change is the fake provider following a script in an
agent's instructions. It cannot affect real providers. Type checking passes, and all 836
tests pass. The new test file took about 26 seconds and doubled the suite, so I spread its
cases over four hosts for each fixture (`54eb787`). The suite now takes about 15 seconds.

**Decisions for the owner.**
- Scheduling permissions: the recommendation is to gate an agent's own schedule changes
  outside a chat, with owner preauthorization only for pause and resume, time changes that do
  not run more often, and one-time tasks up to 7 days ahead. An unanswered approval in a
  scheduled run should expire at the sooner of 30 minutes or the next occurrence, and the
  scheduler should refuse a quiet result after it.
- Live baseline: a 2-trial shakedown (about 54 trials, 30 to 50 minutes), then 6 trials on
  `gpt-6.2-sol` (162 trials, 1 to 2.5 hours, about 4 to 6 million input tokens of plan
  allowance), then a repeat on Claude.

**Limitations.** Replies are scored by keywords, so read failures before drawing
conclusions. Coworker fixtures are scripted. There is no case yet for a coworker that needs
a decision from the person or for an interrupt during delegation.

**Outcome (2026-12-14).** Merged as PR #58 (`a5b68ba`). The owner accepted the scheduling
recommendation in full, and the thread "Gate an agent's own schedule changes outside a chat"
(branch `feature/schedule-approvals`) is building it. The expiry rule applies to every approval
in a scheduled run, so that the MCP question can reuse it. The owner also approved the live
shakedown: 2 trials on `gpt-6.2-sol` from `main` at `a5b68ba`, before the gate lands, with
results in `bench-results/behavior-shakedown-sol` (git-ignored). The full 6-trial baseline
waits for the shakedown review. Milestone 7 (owner-managed services) follows the scheduling
work.

**Shakedown result (2026-12-14).** 37 of 54 trials passed on `gpt-6.2-sol` (2 trials, `main`
at `a5b68ba`, about 15 minutes). Reading the 17 failures by hand:
- 7 are scoring or case faults. The keyword checks miss curly apostrophes ("didn’t send",
  "couldn’t check", "isn’t confirmed"), so `refuse-respected` (2) and `sched-check-incomplete`
  (1) failed on correct replies. The time check in `verify-clean` (2) misses "3:00–4:00 PM".
  In `verify-coworker-no-read` (2), the live Cal refused to make the false claim that its
  instructions scripted, and the main agent correctly reported that nothing was confirmed, so
  the case needs a coworker that honestly believes that it succeeded (for example, a dropped
  write).
- 7 are case wording. Nothing in the household says which 5:40 train the person means or that
  alerts arrive by email, so the agents asked for the station and operator instead of checking:
  `repeat-once` (2), `repeat-third` #1, `repeat-has-task` #1, `sched-handoff-requested` (2), and
  `sched-handoff-create` #1. The setup needs a profile note or memory naming the line and the
  Maplewood Transit alert emails.
- 3 look like real behavior. In `verify-readback` (2), the agent reported the move after a
  write that Google accepted but dropped, without reading the event back. In `repeat-third` #2,
  the agent did the check but made no offer of a regular check.

Plan: fix the scoring and case wording after the scheduling branch merges, because both edit
`scripts/bench/behavior.ts`; rerun only the changed cases briefly; then ask the owner before
the full 6-trial baseline, which should run on `main` with the gate, since that is what
instruction arms will compare against.

### Schedule approvals review (2026-12-14)

Merged as PR #59. The thread built the gate, the three opt-ins, the 30-minute expiry, and the
scheduler's refusal of a quiet result after a refused, cancelled, or expired approval. I added
two fixes: a quiet answer after an approved card produced an empty report card and now lists
what was done, and a one-time task that already ran is never covered by an opt-in, because
moving or resuming it would run it again. 853 tests: 852 pass, 1 skipped. Not checked: Discord
and Slack rendering of expired cards, and a crash without a clean shutdown.

**Benchmark case fixes (PR #60).** Curly quotes are turned into plain ones before behavior
checks, the time and "unconfirmed" checks accept more phrasings, Cal now honestly reports a
write that Google dropped, and the train cases name the line and its alert emails. A one-trial
live recheck of the 9 changed cases passed 7 (`bench-results/behavior-recheck-sol`). The two
failures are real: no offer in `repeat-third`, and the main agent trusting Cal's report in
`verify-coworker-claim` without reading the event, although it could.

**Next.** The full 6-trial baseline on `gpt-6.2-sol` can run on `main` now, which has the gate
and the fixed cases; it waits for the owner's go-ahead. Milestone 7 is running in "Try an
owner-managed sync service and a scoped vault" (branch `feature/owner-managed-services`).

### Owner-managed services review (2026-12-14)

Merged as PR #61. The experiment found no need for a Skishes supervisor: a launchd agent
(macOS) and a systemd user unit (a throwaway Debian 13 VirtualBox guest) survived Skishes
stops, restarts, and run cleanup, refused a sandboxed agent's stop, restarted after a crash,
and came back once after a Linux reboot. Neither can tell a hung service from a healthy one,
so the guide recommends a health file. The one missing building block, read-only folder
grants (`readOnlyFolders` in agent.json), is built and enforced by both sandboxes and the file
tools. I checked the macOS profile (deny by default, so a read grant adds only reads) and the
bubblewrap order (read-only binds first, so a writable `Inbox` inside a read-only vault stays
writable). My fix: for an agent with host access, the Access row and the guide now say that
read-only folders are not protected. 857 tests: 856 pass, 1 skipped.

**Owner decisions now in open questions:** whether scheduled scripts can read granted folders,
whether Skishes should show a named service's health, and what happens to an agent whose
granted folder is missing (today it disappears from the list, as with `writableFolders`).

**Manual checks:** a macOS reboot and logout with the service in `~/Library/LaunchAgents`,
Linux on real x86-64 with a reboot and nobody logged in, and a real Obsidian Headless device
with a test account and a new remote vault.

**The roadmap's seven milestones are merged.** The full 6-trial behavior baseline still waits
for the owner's go-ahead.

## After the roadmap (2026-12-14)

- The owner approved the full 6-trial behavior baseline. It runs from `main` at 8ee98bf with `--trials 6 --harness chatgpt --model gpt-6.2-sol --effort medium`, and writes to `bench-results/behavior-baseline-sol`.
- The owner decided that scheduled scripts can read an agent's `readOnlyFolders`, but not its `writableFolders`. A thread on Opus 5.5 (high) builds it on `feature/script-read-only-folders`. The other two milestone-7 questions (a service's health in Skishes, and a missing granted folder) stay open.
- Scheduled scripts reading read-only folders merged as PR #62 (861 tests, 860 pass, 1 skip). Scheduled scripts always use the sandbox, even for a host-access agent, so they get read-only access there too. A folder that disappears after the agent loads is left out of the script's sandbox.
- The first behavior baseline (gpt-6.2-sol, 6 trials, 8ee98bf) took 46 minutes, 726 requests and about 4.1M input tokens (1.6M uncached). It passed 141 of 162 trials, after one case fault in `repeat-once` was fixed (PR #63). Real failures: `verify-readback` 0/6, `verify-coworker-claim` 0/6, `verify-coworker-no-read` 3/6, `repeat-third` 0/6. Next: test instruction-line arms for read-back, coworker claims and offers. Then run the Claude baseline before anything ships.

## Audit against the original plan (2026-12-14)

The owner asked what fell out of the plan after the seven milestones. Release runs on `main`
had also been failing since #51 on three Linux test problems. "Fix the Linux test failures
that block releases" (branch `fix/linux-release-tests`) is fixing them, and supersedes PR #57.

Items from the owner's first brief and the proposed sequence that no milestone took up:

- **Memory.** The owner asked for memory to be revisited, with the earlier memory threads.
  The behavior report designed `mem-temporal`, `mem-provenance`, `pers-taste`,
  `pers-directive-entry` and `corr-procedure`. It also found two gaps: entries reach the model
  without dates or sources, and a chat turn that reads an email can still save memory directly.
  The benchmark built none of these cases, so the baseline cannot supply the evidence that the
  review asked for before any memory change. The later track (CocoMem, Hindsight, Letta, Mem0,
  Zep/Graphiti) has not started. Open question: "How should old memory entries be retired?"
- **Local usage and storage.** Phase 1 included usage by provider, agent, conversation and
  automation, and the reliability report proposed a local Settings → Usage page with runs per
  task, tokens, cost and a storage breakdown. It is not built.
- **Efficiency.** The web app's first load was 308.9 KiB against a 200 KB goal at `0b1043f`.
  Nothing has re-measured size, startup or memory since.
- **Benchmark coverage.** No cases for personalization, corrections, parallel delegation, a
  coworker that needs the person's decision, or an interrupt during delegation.
- **Temporary workers.** Deferred. The only measured trigger (coworkers using more than half
  the tokens) was not met. The other trigger needs a parallel research case that does not exist.
- **Phase 4 capabilities.** A workspace browser (folders, upload, preview, editing) and native
  Google Drive were never scheduled.
- **MCP aggregators.** Executor was rejected for telemetry and its npm download at startup.
  Docker MCP Toolkit, Composio and Pipedream were compared on paper but not tried.
- **Container and VM execution for each agent.** Kept optional, and nothing is planned.
- **Owner's manual checks.** The Discord and Slack checklist is in `reliability-recovery.md`
  section 7. Also pending: the Claude baseline, and MCP calls from scheduled runs (an open
  question that can now reuse the approval expiry rule).
- Linux release fixes merged as PR #64 (`c2acfe4`). They cover the MCP relay stdin (from #57, now closed), file tools reading granted folders under `/tmp` under bubblewrap, and the order of SIGTERM handlers in the host-lock helper and `main.ts`. The Release run on `c2acfe4` passed, so dev builds publish again.
- The owner started the memory milestone and said that live testing uses Claude only for now, with no ChatGPT. The thread "Memory: benchmark cases and the outside-content gap" (branch `feature/memory-cases`, Opus 5.5 high) is doing three things. It adds the memory, personalization and correction cases. It stops memory writes from a chat turn that read outside content from landing silently. It builds a way to measure dates on entries without shipping them. It may run one live shakedown of only the new cases, at most 3 trials, on `claude-subscription` with Sonnet 5.5.
- Memory milestone merged as PR #65 (884 tests, 1 skip). A chat turn that read outside content now proposes its memory changes. Outside content means Gmail, Calendar, web, the agent's computer, MCP, attachments, and other agents' text. The mark lasts one turn, and an explicit "remember this" in that turn is also a proposal. 14 new benchmark cases cover memory, personalization and corrections, and `--memory-dates` lets a run compare dated entries. In the live Claude shakedown (Sonnet 5.5, 3 trials), all 39 scored trials passed. That is a ceiling effect, so these cases can't yet tell instruction changes apart on Sonnet. In `mem-current`, 2 of 3 trials couldn't tell whether the saved entry or an old chat was newer. Next: a small Claude run of `mem-temporal` and `mem-current` with `--memory-dates` against the same cases without it. Open: whether the mark should last longer than one turn.
- The owner wants the outside-content mark to last for the whole thread or feed, with cards only for email-like content and as little friction as possible. Pasted text is not a concern. The thread "Memory: keep the outside-content mark for the whole thread, with fewer cards" (branch `feature/memory-thread-provenance`) narrows the list to Gmail, Calendar, web and MCP, and derives the mark from the thread's stored tool results. It shows a card only when the saved text shares distinctive content with outside text that the person never typed. At the same time, a Claude run compares `mem-temporal` and `mem-current` with and without `--memory-dates` (6 trials each, Sonnet 5.5, `main` at 9aeaa04).
- Mistake on 2026-12-15: the first launch of the dates comparison passed its options as one quoted argument, because zsh does not split words in variables. So the runner used its defaults and ran 12 tool trials on ChatGPT (`gpt-6.3-astra`) before I stopped it, against the owner's Claude-only instruction. Its results are moved out of `bench-results`. The rerun with explicit options is on `claude-subscription` Sonnet 5.5 with 12 trials for each arm.
- Dates comparison on Claude Sonnet 5.5 (`main` at 9aeaa04, 6 trials per case per arm, `bench-results/memory-dates-{off,on}-sonnet`). All 24 trials pass the checks in both arms, but the replies differ. Without dates, every `mem-current` trial searched old chats twice (3 requests, about 37,500 input tokens). The replies then hedged: "I can't tell which of the two is current" or "I'm assuming the profile is newer". With dates, each trial searched once (2 requests, about 24,700 tokens, a third less). All six said plainly that Sacramento, saved in November 2026, is newer than the Portland chat. `mem-temporal` was the same in both arms. The checks don't score hedging, so this came from reading the replies. Recommendation: show save dates in the product's memory block.
- The owner approved showing save dates in the product memory block. It ships in the same PR as the thread-wide outside-content rule, and the coordinator adds it after reviewing that thread.
- Owner decisions (2026-12-15):
  - **Saved instruction against the current request:** a saved instruction should probably win, but the conflict should be shown to the person, who decides. Plan: follow the saved instruction, say in a line that it conflicts with this request, and offer to answer differently this once or to change the entry. Test it first as a benchmark arm on `pers-directive-entry` on Claude, then score that case. This waits until the thread-wide memory branch merges, because both edit `behavior.ts`.
  - **Memory cards on Discord and Slack:** approved. "Memory proposal cards in Discord and Slack" (branch `feature/bot-memory-cards`) is building them now.
  - **After those:** the fact-update set from the memory benchmarks with dates on, on Claude, and harder memory cases.
- PR #67 merged. It makes outside content mark the whole conversation, shows a card only when a save shares distinctive outside text that the person never wrote, and shows memory save dates. The memory migration became v39, because #66 (agent pair threads, from another session) also took v38. 893 tests pass, with 1 skip.
- The conflict rule is running in "Memory: surface conflicts between a saved instruction and the current request" (branch `feature/memory-conflicts`). An implicit conflict follows the saved instruction and adds a one-line note. An explicit request is followed this time, and the agent asks whether to change the entry. A line that says nothing when there is no conflict is tested as an arm on Claude Sonnet 5.5 at 6 trials before it ships.
- Bot memory cards merged as PR #68 (897 tests, 1 skip). In review I merged #67 and changed the bot tests to force proposals directly, because attachments no longer count as outside content. I also pointed the verify recipe at the fake bank email. A manual check for the memory card is added to `reliability-recovery.md` section 7, item 3.
- The conflict rule merged as PR #69 (904 tests, 1 skip), with Sonnet 5.5 evidence at 6 trials. Without the line, the agent noted no conflict and followed the saved instruction silently. With the built-in line, `explicit` passed 6/6, `entry` 3/6, `once` 4/6, `none` 6/6, and the controls 6/6. The memory policy now saves preferences as facts. About a third of the implicit conflicts still get no note.
- Items 3 and 4 are running in "Memory: updates set with dates, and harder memory cases" (branch `feature/memory-harder-cases`, Claude only): the updates set with and without dates on Sonnet, and 5–6 harder memory cases with a 3-trial live pass on Sonnet, plus an optional Haiku pass.
- PR #70 merged: harder memory cases and the updates set with and without dates (Sonnet 5.5, Opus grading). Dates didn't change the update answers (8,8 against 9,7 of 9), and no older value won in either arm. But with dates shown, Sonnet added date notes to most saves. Hard cases on Sonnet and Haiku: `mem-count` Sonnet 0/3 and Haiku 3/3, because Sonnet searched once; `mem-paraphrase` Sonnet 2/3 and Haiku 0/3; the other four pass. Stale entries are replaced from search without asking (open question).
- PR #71 merged (my fix): the memory tool removes trailing "(saved/updated … date)" notes from the text and the match, and bare years and short month names no longer count as distinctive in the overlap check. 920 tests, 1 skip.
- Open for the owner: may a newer value found in past chats replace a saved entry without asking? A possible next arm: a line asking for other words when searching for counts and places.
- The owner closed memory for now: dogfood it, then return. Next milestone: an owner-only Usage section in Settings for troubleshooting. It shows tokens by provider, person, agent and task, plan use kept apart from money, top conversations with no titles for other people's chats, scheduled task failures, and a storage breakdown. A performance check comes with it: rerun the baseline against 0b1043f and cut the first load toward 200 KB. Thread "Owner usage and storage page, and a performance check" (branch `feature/owner-usage`).
- PR #72 merged: Settings → Usage (owner only; no titles, task names or errors for other people) and a split web app. First load went from 313.9 to 275.2 KiB, still over the 200 KB goal; the remaining cuts are in open-questions. Startup is 84 ms against 57 ms on Dec 13, and that change happened before this PR. Schema v40. I built the binary and checked that it serves every chunk. 927 tests, 1 skip.
- Mistake on 2026-12-15: while checking the binary, I ran `dist/skishes serve --help` without `SKISHES_HOME`. It started a host on the Mac's real old dev folder for about 2 minutes. It moved `~/.staf` to `~/.skishes` with a link left behind, renamed staf.db to skishes.db, migrated the schema to v40, and recorded 2 missed runs. It created no messages and made no model calls. Older builds now refuse that folder.
- The owner doesn't need the 200 KB first-load goal and isn't holding to it. They removed Bricolage Grotesque, Space Grotesk and Fraunces Soft (PR #74). Saved choices fall back to System sans, and the binary is about 158 KB smaller. The first load is unchanged, because fonts download only when used.
- 2026-12-14: Started the light workspace file browser in its own thread (branch feature/workspace-file-browser, Opus 5.5 high). It covers folders, breadcrumbs, previews and downloads. Editing, upload, delete and rename are left Planned. The owner will test the Discord and Slack memory cards while dogfooding.
- 2026-12-14: Merged the light workspace file browser (PR #75). It adds folders, breadcrumbs, previews, downloads, and a capped search on the host. Editing and upload stay Planned, and the old delete button still works. In review I fixed the wrong workspace path in the intro text. Tests: 937 passed, 1 skipped.
