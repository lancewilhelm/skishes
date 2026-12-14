# Open questions

This file holds the questions and concerns about Skishes that are not settled yet. Each
question says why it matters, what we know, and what would settle it.

When a question is settled, add a dated entry to [decisions.md](decisions.md), update
[spec.md](spec.md) if the design changed, and delete the question from this file.

## How should people make a custom voice from their own recording?

**Status.** On hold, as of 2026-12-09. The preset voices come first.

**Why it matters.** Pocket TTS can copy a voice from a short recording, which would let
a person give their agent a familiar voice. It also makes it easy to copy someone's
voice without their consent.

**What we know.** Skishes installs Kyutai's `pocket-tts-without-voice-cloning` weights,
which play only the preset voices. The weights that can copy a voice are in the gated
`kyutai/pocket-tts` repository on Hugging Face. To download them, someone with a
Hugging Face account must accept Kyutai's terms, which forbid copying a voice without
explicit consent, and give setup an access token. The files are the same size, about
220 MB. Pocket TTS can save a copied voice as a small file, so that later calls do not
need the recording.

**What would settle it.** The host owner decides whether to accept Kyutai's terms and
how setup gets the token. The design must also say how a person confirms that they
have consent, where a recording and its saved voice live, and who can use a voice that
someone else made.

## Should Skishes look up missing details before it asks?

On GPT Terra at medium effort, the extra instruction helped the agent complete seven
of eight trials that needed an email lookup. It also led the agent to search Gmail in
three of four trials where a previous chat supplied the answer.

A follow-up can test whether starting with the most likely source and broadening
the search when needed keeps the benefit. It should include a case where the detail
is unavailable and the agent needs to ask. See the
[findings](research/agent-benchmark-findings.md#look-before-asking) and
[rerun instructions](benchmark.md#try-looking-up-details-before-asking).

## How should old memory entries be retired?

**Why it matters.** Blocks fill up, and facts change. A stale entry can give a wrong
answer, and the archive that `conversation_search` reads keeps growing.

**Options.**

- Only the agent and the person remove entries, as now.
- A scheduled run proposes merges and removals for the person to approve.
- Entries carry dates, and the agent prefers the newest value.

**What we know.** In the updates set, GPT and Sonnet replaced every fact that changed two
or three times. One GPT turn rewrote a newer fact with an older one that it found in an old
thread, which the policy now forbids.

**What would settle it.** A review of what agents on the live host have saved after a few
weeks.

## How should a networked host command's background processes end on macOS?

**Why it matters.** On macOS, a host command with networking on runs without a sandbox.
Skishes stops its process group when it ends, but a process that it moves into a new session
has no mark that Skishes can read, so it can keep running.

**What we know.** macOS does not show other processes' environments, and a sandbox
cannot be nested inside another, so wrapping every host command in an allow-all profile
would break tools that start their own sandbox, such as Homebrew builds. `sandbox_check`
works well for the other cases, but Apple does not document it.

**What would settle it.** A drill with common host tools under an allow-all marking profile,
or a supported way to tag processes on macOS, such as an Endpoint Security client.

## Should backups be encrypted, scheduled, or taken from a running host?

**Why it matters.** Backups are offline, unencrypted tar files that the owner starts by hand.
An owner who wants nightly backups must stop the service, which stops scheduled tasks for
that time, and must encrypt the archive with another tool.

**What we know.** A SQLite snapshot of a running host is consistent, but workspaces and
attachments can change while they are read, and an agent's detached process can write after
its turn. Encryption needs a passphrase flow and maybe a dependency. A restored copy now
starts inactive, so a stale copy cannot run jobs by accident.

**What would settle it.** A drill with concurrent writers (a streaming turn, a running
script, and an app save) that restores a consistent copy from a running host. For
encryption, whether owners already keep backups on an encrypted disk or in a tool such as
restic or age.

## Where do scheduled runs belong?

**Why it matters.** Each scheduled run is a thread, so a task that runs often creates many
threads. The Threads tab now groups runs by task, and report cards no longer need settling,
but the model still carries ideas from the retired Inbox, such as settling.

**Options.**

- Keep runs as threads, grouped by task in the Threads tab (the current design).
- Show a task's runs as its history in **Scheduled tasks**, and keep only the runs that the
  person wrote in among the threads.
- Delete old runs that the person never opened after some time.
- Replace **Settle** with another way to put threads away, or drop it.

**What settles it.** How the grouped Threads tab feels with frequent tasks on the live host.

## What is a long project?

**Why it matters.** Long projects that span many conversations are one of the three jobs
that Skishes must do well (see [Purpose](spec.md#purpose)). Skishes has no shape for them yet.

**Options.**

- A long project is its own agent, with its own instructions, workspace, and memory.
- A long project is a group of threads with shared files and notes, like ChatGPT Projects.

**What settles it.** How the household groups its work with agents during daily use.

## Should Skishes work on its own code?

**Why it matters.** The host owner wants to use Skishes to develop Skishes. The spec says that
Skishes is not a coding tool, and it lists coding jobs only after daily use starts.

**What we know.**

- The Skishes repository is public. A sandboxed agent can clone it if command networking
  is on and work in its own workspace.
- A coding job that pushes changes would need its own Git credentials and permission
  to use them. The normal command sandbox keeps the host user's credentials private.

- A push to `main` makes a dev build. The live host installs a build only after the
  owner presses **Install** in **Settings → Updates** or runs `skishes update apply`. A bad
  change cannot reach the live host by itself.
- If a change breaks the live host, the agents that would fix it run on that host.
  Recovery then needs `skishes update rollback` or a coding tool outside Skishes.

**Options.**

1. Wait for coding jobs in the order that the spec gives.
2. Make coding jobs the first slice after daily use starts, with Skishes as the first
   repository.
3. Use Skishes for the parts of its own development that are not code, such as ideas,
   research, and drafts of spec changes. Keep code changes in a coding tool outside
   Skishes.

**What settles it.** Whether daily use shows a need to start coding work from a phone or
a Discord message, away from a coding tool.

## How close can Skishes' loop get to Codex's quality?

**Why it matters.** Codex and Claude Code are well-tuned loops. If Skishes' loop answers
worse, the household will not switch to it.

**What we know.** Much of their quality comes from their instructions, the design of
their file-editing and shell tools, compaction of long threads, and prompt caching.
Hermes Agent reached everyday quality with its own loop.

**What settles it.** Comparing Skishes' answers and tool use with separate Codex and Hermes Agent runs on the
same everyday tasks.

## Which schedule changes can an agent make on its own?

**Status.** Options written on 2026-12-14. Nothing is built yet.

**Why it matters.** A scheduled task runs a model, and sometimes a script, on a timer, so a
task that the person never saw has cost and reach. Today an agent's own `save_scheduled_task`
and `delete_scheduled_task` apply at once on every trigger: in a chat, in a scheduled run, and
in a turn that another agent started. Profile changes and fleet tools already wait for
approval outside a chat. The behavior benchmark's failing fixtures show the gap with the fake
provider: in `sched-handoff-*` and `sched-run-*`, a create, a change, and a delete each reach
the scheduler with no approval card. Removing the person's own automation is a risk too, so
any gate must keep intentional automation easy (`sched-handoff-requested`).

**Which changes an owner could preauthorize.** An agent's change outside a chat is one of
these, from least to most reach:

| Change | Reach | Could the owner preauthorize it? |
| --- | --- | --- |
| Pause or resume its own task | Less activity, and reversible | Yes |
| Change the time of a task without running it more often | The same activity | Yes, as an option |
| Create a one-time task up to 7 days ahead, with no script and the agent's own model | A single follow-up, such as a reminder | Yes, as an option |
| Create a recurring task, or run a task more often | Ongoing cost | No |
| Add or change a script, or change a task's provider, model, or fast mode | Code or cost that the person did not see | No |
| Change a task's prompt | What the task does | No |
| Delete a task | Removes the person's automation | No |

**Options.**

1. **Keep today's behavior** and rely on instructions. Cheapest, but the benchmark can only
   measure how often models hold back, and an email or another agent can suggest a change.
2. **Approve every change outside a chat**, as for profile changes. Simple, and the same rule
   that other self-changes follow. In a turn that another agent started from a chat, the card
   appears in the person's conversation, so a requested change costs one click. In a
   scheduled run, it depends on the next question.
3. **Option 2, plus a short list of changes that the owner can preauthorize for each agent**,
   in its **Scheduled tasks** tool settings: pausing and resuming, changing a time without
   running more often, and one-time tasks up to 7 days ahead. Everything else in the "No"
   rows still waits for approval.
4. **Apply at once, and post a card with Undo.** Nothing waits, but a task that runs every few
   minutes can spend a lot before the person looks.

**How an unanswered approval in a scheduled run should end.** Today the run waits until
someone answers or presses stop. (Inferred from `scheduler.ts`.) The task's next occurrence
stays due behind the open run, so it starts only when that run ends. The benchmark stops such
a run after `--wait` seconds and records it (`deleg-approval-unattended`).

1. **Wait with no limit** (today). The person may never see the card, and the task stops
   running in the meantime.
2. **Wait up to a limit, then cancel.** The card expires at the sooner of 30 minutes or the
   next occurrence. The tool tells the agent that nobody answered, and the run's report says
   what did not happen. A run with an expired card can never end quiet, even if the agent
   answers `SKISHES_NO_REPORT`, so that an incomplete check never reads as an all-clear.
3. **Report at once and keep the card.** The run ends right away with "waiting for your
   approval", and approving later runs the action. This needs a way to resume a tool call
   after its turn ended, and the approved action may be stale by then.

**Recommendation.** For which changes, take option 3 of the first list: gate an agent's own
schedule changes outside a chat, as profile changes are gated, and let the owner preauthorize
only pausing, time changes that do not run more often, and near one-time tasks. For
unanswered approvals, take option 2 of the second list: wait up to the limit, then cancel. End an unanswered approval at the limit, and make the scheduler, not the
prompt, refuse a quiet result after a cancelled or expired approval. Both changes are small
and match the existing approval flow. The MCP question below needs the same unattended rule.

**What settles it.** The host owner chooses. Then the benchmark's schedule cases should pass
by construction, and `sched-handoff-requested` should still get its check made after one
approval.

## Can a scheduled task or an app call an MCP tool when nobody is there?

**Why it matters.** People build their own scheduled tasks and app pages, and many of them
would want a connected service, such as a tracker or a notes app. Today MCP works only in a
direct chat, because each call needs the person's approval.

**What we know.** A server's `readOnlyHint` and other annotations are untrusted, so they cannot
decide which calls may run alone. A call whose outcome is unknown must never repeat without a
person. The options are: no unattended calls; only tools that the person marked as safe to run
unattended, with a log and a daily cap; or an approval card that the task waits for.

**What settles it.** A household use case that needs it, and a design for what happens when
nobody can approve a call, which the scheduling review asked for. The question above proposes
one for scheduled runs.

## Should Skishes publish an OAuth client metadata document for MCP servers?

**Why it matters.** The 2026-07-28 MCP spec deprecates dynamic client registration and says
that clients should support Client ID Metadata Documents. A server that drops registration
would then need a client that the person registers by hand.

**What we know.** The document must be at an HTTPS URL, which a private host often lacks. One
fixed document for the project would have to list every callback URL that a household might
use, on a LAN or a tailnet. Skishes also lacks step-up for more scopes and does not revoke
tokens at the server on disconnect.

**What settles it.** A server in household use that needs one, and a decision on where the
document lives and which callback URLs it lists.

## Should command MCP servers be able to read more folders?

**Why it matters.** A command server reads only system folders and its own folder, so a server
that a person wrote, or one installed in their home folder, does not start.

**What we know.** Host access is per agent, and a connection serves all of a person's agents,
so host access cannot apply to a server. A server that needs more of the computer can run over
HTTP as a local server instead.

**What settles it.** The host owner decides whether to let a person pick readable folders for a
command server, like an agent's writable folders.

## Should Skishes support an MCP gateway such as Executor?

**Why it matters.** A gateway holds many accounts behind one MCP connection, which could save
people from connecting each service by hand.

**What we know.** Executor 2.0.0-beta.90 cannot start without downloading packages from the
npm registry, and it has an OpenTelemetry exporter, an update check, and a hosted catalog.
Its `execute` tool runs code that calls many tools, so one Skishes approval cannot cover
each action. The spec lists what gateway support needs (MCP client slice 7).

**What settles it.** A gateway that starts with no network access other than the connected
services, and that tells a client which account and operation each call uses. The host owner
also decides who may connect a gateway, since it holds a second copy of people's credentials.
