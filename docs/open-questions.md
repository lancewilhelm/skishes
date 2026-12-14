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

## Can an agent swap an app's folder while Skishes reads or writes it?

**Why it matters.** Skishes' own process reads `apps/<slug>/index.html` to save versions and
writes it to restore a version or save the source. Skishes refuses a symbolic link for the
`apps` folder, the app's folder, and the page, but it checks the folders before it opens
the page. An agent's command that replaces the app's folder with a link in between could
make Skishes read a file outside the workspace into the app's versions, or write a page named
`index.html` into another folder that Skishes can write.

**What we know.** The window is a few milliseconds, and the agent must win a race with
Skishes' process. The page that Skishes writes is always an earlier version of the same app,
and the file that Skishes reads goes into History, which only the person sees. Node and Bun
have no `openat` with `O_NOFOLLOW` on every part of a path.

**What would settle it.** Opening each folder in turn and checking each one's device and
inode before and after the read, or moving the app files out of the agent's workspace so
that the agent changes them only through Skishes' tools.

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
