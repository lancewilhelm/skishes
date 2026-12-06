# Open questions

This file holds the questions and concerns about Staf that are not settled yet. Each
question says why it matters, what we know, and what would settle it.

When a question is settled, add a dated entry to [decisions.md](decisions.md), update
[spec.md](spec.md) if the design changed, and delete the question from this file.

## What is a long project?

**Why it matters.** Long projects that span many conversations are one of the three jobs
that Staf must do well (see [Purpose](spec.md#purpose)). Staf has no shape for them yet.

**Options.**

- A long project is its own agent, with its own instructions, workspace, and memory.
- A long project is a group of threads with shared files and notes, like ChatGPT Projects.

**What settles it.** How the household groups its work with agents during daily use.

## Should Staf work on its own code?

**Why it matters.** The host owner wants to use Staf to develop Staf. The spec says that
Staf is not a coding tool, and it lists coding jobs only after daily use starts.

**What we know.**

- The Staf repository is public. A sandboxed agent can clone it if command networking
  is on and work in its own workspace.
- A coding job that pushes changes would need its own Git credentials and permission
  to use them. The normal command sandbox keeps the host user's credentials private.

- A push to `main` makes a dev build. The live host installs a build only after the
  owner presses **Install** in **Settings → Updates** or runs `staf update apply`. A bad
  change cannot reach the live host by itself.
- If a change breaks the live host, the agents that would fix it run on that host.
  Recovery then needs `staf update rollback` or a coding tool outside Staf.

**Options.**

1. Wait for coding jobs in the order that the spec gives.
2. Make coding jobs the first slice after daily use starts, with Staf as the first
   repository.
3. Use Staf for the parts of its own development that are not code, such as ideas,
   research, and drafts of spec changes. Keep code changes in a coding tool outside
   Staf.

**What settles it.** Whether daily use shows a need to start coding work from a phone or
a Discord message, away from a coding tool.

## How close can Staf's loop get to Codex's quality?

**Why it matters.** Codex and Claude Code are well-tuned loops. If Staf's loop answers
worse, the household will not switch to it.

**What we know.** Much of their quality comes from their instructions, the design of
their file-editing and shell tools, compaction of long threads, and prompt caching.
Hermes Agent reached everyday quality with its own loop.

**What settles it.** Comparing Staf's answers and tool use with separate Codex and Hermes Agent runs on the
same everyday tasks.
