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

- The Staf repository is public, and an agent's commands can reach the network by
  default. An agent on Codex or Claude can likely clone the repository into its
  workspace and run `bun test` today. Nobody has tried it.
- Staf holds no Git credentials, and coding jobs plan for each person to give Staf their
  own. But Codex's sandbox does not limit reads (see [Known gaps](spec.md#known-gaps)).
  On the live host, the host user has an SSH key and a GitHub CLI sign-in. An agent on
  Codex could likely read them and push with the owner's identity. Nobody has tried it.
- Claude's sandbox limits reads and writes to the agent's workspace and its
  `writableFolders`. Antigravity limits writes to the workspace, and nobody has checked
  its reads.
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

## Can Staf's own loop use the ChatGPT sign-in?

**Why it matters.** The first slice of [Staf's own agent loop](spec.md#stafs-own-agent-loop)
depends on it. Without it, the household's ChatGPT plan reaches Staf only through Codex.

**What we know.**

- Hermes Agent and OpenClaw call OpenAI's Responses API at the endpoint that Codex uses,
  with the token from a ChatGPT sign-in.
- OpenAI staff have said that ChatGPT plans may be used from other harnesses, and they
  pointed builders to `codex app-server`.
- The endpoint is not a public API. It may expect Codex's own client details or
  instructions, and it can change without notice.

**Options.**

1. Call the endpoint directly, as Hermes does. This is the plan.
2. Keep `codex app-server` only as the connection to the model, with Codex's own tools
   turned off and Staf's tools offered as app-server dynamic tools. Nobody has checked
   whether app-server allows this.

**What settles it.** A prototype turn with one tool against the endpoint, on the
household's sign-in.

## How close can Staf's loop get to Codex's quality?

**Why it matters.** Codex and Claude Code are well-tuned loops. If Staf's loop answers
worse, the household will not switch to it.

**What we know.** Much of their quality comes from their instructions, the design of
their file-editing and shell tools, compaction of long threads, and prompt caching.
Hermes Agent reached everyday quality with its own loop.

**What settles it.** Using Staf's loop next to Codex on the same agents during slices 2
to 4, and comparing the answers with Codex's and with Hermes Agent's on the same tasks.
