# Open questions

This file holds the questions and concerns about Staf that are not settled yet. Each
question says why it matters, what we know, and what would settle it.

When a question is settled, add a dated entry to [decisions.md](decisions.md), update
[spec.md](spec.md) if the design changed, and delete the question from this file.

## How should people make a custom voice from their own recording?

**Status.** On hold, as of 2026-12-09. The preset voices come first.

**Why it matters.** Pocket TTS can copy a voice from a short recording, which would let
a person give their agent a familiar voice. It also makes it easy to copy someone's
voice without their consent.

**What we know.** Staf installs Kyutai's `pocket-tts-without-voice-cloning` weights,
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

## Should Staf look up missing details before it asks?

On GPT Terra at medium effort, the extra instruction helped the agent complete seven
of eight trials that needed an email lookup. It also led the agent to search Gmail in
three of four trials where a previous chat supplied the answer.

A follow-up can test whether starting with the most likely source and broadening
the search when needed keeps the benefit. It should include a case where the detail
is unavailable and the agent needs to ask. See the
[findings](research/agent-benchmark-findings.md#look-before-asking) and
[rerun instructions](benchmark.md#try-looking-up-details-before-asking).

## How large should the default memory profile be?

**Why it matters.** The "About you" block is capped at 1,375 characters, the Hermes
default. A small cap keeps every message cheap, but it makes the agent merge or drop entries
as it learns more about a person.

**What we know.** GPT and Sonnet both recalled every probed fact from a 19,000-character
profile. In a 22-conversation growth run at the default cap, 5 or 6 saves were rejected for
lack of room. With caps of 4,000 and 20,000 characters, the agent used only about 1,600.
See [memory-benchmarks.md](memory-benchmarks.md).

**What would settle it.** Growth runs at 1,375, 4,000, and 6,000 characters that record
rejected saves, probe scores, and the input tokens that the block adds to each message.

## How should old memory entries be retired?

**Why it matters.** Blocks fill up, and facts change. A stale entry can give a wrong
answer, and the archive that `conversation_search` reads keeps growing.

**Options.**

- Only the agent and the person remove entries, as now.
- A scheduled run proposes merges and removals for the person to approve.
- Entries carry dates, and the agent prefers the newest value.

**What would settle it.** Write scenarios in which a fact changes several times, and a
review of what agents on the live host have saved after a few weeks.

## Should Staf add search results to the message automatically?

**Why it matters.** Recall from past conversations works only when the agent decides to
search. Sonnet searched on about half of the preference questions and scored 11 of 30.

**What we know.** On GPT, the search instruction and automatic recall raised preference
scores by about the same amount, but automatic recall lost two multi-session questions.
On Sonnet, automatic recall raised the score to 18 of 30. The search instruction that
shipped on 2026-12-09 has not been tested on Sonnet.

**What would settle it.** The Sonnet preference run with the shipped instruction, the
first test in [memory.md](memory.md#next-tests-in-order).

## Can an agent swap an app's folder while Staf reads or writes it?

**Why it matters.** Staf's own process reads `apps/<slug>/index.html` to save versions and
writes it to restore a version or save the source. Staf refuses a symbolic link for the
`apps` folder, the app's folder, and the page, but it checks the folders before it opens
the page. An agent's command that replaces the app's folder with a link in between could
make Staf read a file outside the workspace into the app's versions, or write a page named
`index.html` into another folder that Staf can write.

**What we know.** The window is a few milliseconds, and the agent must win a race with
Staf's process. The page that Staf writes is always an earlier version of the same app,
and the file that Staf reads goes into History, which only the person sees. Node and Bun
have no `openat` with `O_NOFOLLOW` on every part of a path.

**What would settle it.** Opening each folder in turn and checking each one's device and
inode before and after the read, or moving the app files out of the agent's workspace so
that the agent changes them only through Staf's tools.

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
