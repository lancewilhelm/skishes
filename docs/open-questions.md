# Open questions

This file holds the questions and concerns about Skishes that are not settled yet. Each
question says why it matters, what we know, and what would settle it.

When a question is settled, add a dated entry to [decisions.md](decisions.md), update
[spec.md](spec.md) if the design changed, and delete the question from this file.

## Should the composer and Markdown load after the first screen?

After the split on 2026-12-15, the first load was about 275 KiB gzipped, against a 200 KB target. On
2026-12-20 it was 317 KiB. The sizes below are from 2026-12-15.
Most of the rest is on the first screen: React DOM (about 63 KiB), the composer's ProseMirror
editor (about 60 KiB), marked and DOMPurify for Markdown (about 30 KiB), the stylesheet (about
23 KiB), and the avatar drawing code (about 10 KiB). Possible next cuts, each with a risk:

- Show a plain text box first and load ProseMirror right after, then swap it in. The risk is a
  visible swap and lost keystrokes, mentions, or focus during it.
- Render messages as plain text until marked and DOMPurify load. The risk is a flash of
  unformatted text on every load.
- Move the styles for Settings and the settings pages into the chunks that load them. The risk is a
  flash of unstyled content the first time they open.
- Draw a plain circle until the avatar code loads.

The other choice is to change the target. One React app with a rich editor may not fit in 200 KB
without one of these trade-offs.

## Should Settings → Usage estimate costs for API providers?

Settings → Usage shows API providers (OpenAI, Anthropic, and OpenRouter) in tokens, because
Skishes has no price list and the page must not fetch one. A cost appears only where a provider
reported it. An estimate would need prices that the owner types in, or a list that ships with
each build and goes stale. Neither is settled. OpenRouter can report each request's cost in its
answer, which would need no price list.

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
- Entries carry dates, and the agent prefers the newest value. Entries show their save dates
  since 2026-12-15, which helped Sonnet tell a saved fact from an older chat. Dates alone do
  not remove anything.

**What we know.** In the updates set, GPT and Sonnet replaced every fact that changed two
or three times. One GPT turn rewrote a newer fact with an older one that it found in an old
thread, which the policy now forbids. The opposite case is open too. When a saved entry is older
than the chats that changed it (`mem-stale-entry`, 2026-12-15), Sonnet and Haiku replaced the entry
with the newest value from search in five of six trials and told the person, without asking first.
The policy says to save facts from older threads only when the person confirms them, and it does
not say whether "my swim day has changed" counts.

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

## Should Skishes say more about what host access exposes?

**Status.** Deferred by the host owner on 2026-12-17. Nothing has changed yet.

**Why it matters.** On 2026-12-17, the owner asked an agent about connecting a fitness service.
The agent reported that it had searched the host user's files, found another agent app's plugin
in `~/.hermes`, and checked that app's configuration for an API key, without showing the key.
The owner had turned on host access and was fine with this. Other owners may not expect it.

**What we know.**

- The search was within the grant. A sandboxed agent cannot see the host user's home folder.
- The confirmation in Settings → Access says that commands can read and change every file that
  the host user can. It does not name other apps' credentials, Skishes' own secrets, or the data
  of other people in the household. The [deployment guide](deployment.md#host-access) names
  credentials and Skishes' data, but not other people.
- The agent's environment instructions say that it has the host user's access to files. They do
  not say when to look outside its own folders, or when to ask first.
- Turning off **Internet for commands** does not keep what a command reads on the host. The
  output goes to the model provider, and web search and page reading still work.

**Possible changes.**

- Name credentials, Skishes' data, and other people's data in the confirmation, and say what
  turning off networking does not cover.
- Tell an agent with host access to stay in its own folders unless the request needs more, and
  to ask before it opens another app's configuration or credentials. This only guides the
  model. The sandbox is still the only enforced limit.

**What settles it.** The host owner decides whether to make either change, at the latest before
people outside this household run Skishes.

## Should Skishes show a service's health itself?

**Why it matters.** launchd and systemd report a hung service as running. Only the service's
own progress marker tells healthy from stuck, and today an agent, a person, or a scheduled
script has to read it.

**What we know.** A service can write the time of its last progress to a file in a granted
folder (see [Running a service next to Skishes](deployment.md#running-a-service-next-to-skishes)).
A small read-only tool, or a line in the agent's **Access**, could compare that time with an
expected interval. It needs somewhere for the host owner to name the file and the interval,
such as `agent.json`, and it should never start, stop, or contact the service.

**What would settle it.** A few weeks of a real sync service on the host, to see whether
reading the file with a scheduled script or an agent is enough.

## Should an agent with a missing granted folder still load?

**Why it matters.** When a folder in `writableFolders` or `readOnlyFolders` is missing, such
as an unmounted disk or a restored copy on another machine, the agent does not load. It
disappears from the list, and `skishes ask` says "Create an agent first."

**What we know.** Refusing to load is the safe choice for a typo. Dropping the folder with a
visible warning would keep the agent usable with less access.

**What would settle it.** The host owner decides between a visible warning that keeps the
agent and the current refusal, which then needs a clear message in the agent list.

## When should the schema migrations become one baseline?

The store opens a new database with `createV1` and then runs every migration after it, and there
are 54 schema versions as of 2026-12-21. They are cheap to run: a fresh database takes about 10 ms,
and the migration code is about 830 of the 5,500 lines in `apps/server/src/store.ts`. The real
cost is that no one place shows the current schema. The schema also still changes most days, so a
baseline made now would soon have many migrations on top of it again.

Consolidating has two parts with different risks:

- **A baseline for new databases.** A `createCurrent()` makes today's schema directly when
  `user_version` is 0, and the old migrations stay for existing databases. Nothing breaks. A test
  must build one database each way and compare their tables, columns, and indexes, so that the
  two paths cannot drift apart.
- **A floor for old databases.** Removing the old migrations means that a database or a backup
  below the floor no longer opens. Skishes must refuse it with a clear message, such as "Update to
  release X first," as it already refuses a backup or an update whose schema is newer than the
  build. Today the only databases are the host owner's own, so a floor costs almost nothing. Once
  other households install Skishes, each floor needs a release that they update through first.

The plan is to do both parts once, just before the first stable release that someone else
installs, with the floor at that release's schema. Before that, check that no backup older than
the floor still needs to be restored. After that, each stable release may remove the migrations
from before the previous stable release, so a household can skip at most one stable release.

What would settle it: the first outside install, or the migration code getting in the way of a
change before then.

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

## How should a feed handle many similar reports from one task?

**Status.** Tabled on 2026-12-14.

**Why it matters.** On 2026-12-14, the live "Important unread Gmail" task posted four "Skishes
release failed" cards to one feed within about five hours. Each card was full size, so the feed
read as a wall of near-identical reports. It is not clear that the cards themselves are the
problem.

**What we know.**

- Each scheduled run starts fresh. It sees the task prompt and the script output, but not the
  reports that the task already posted or the person's reactions and replies to them. A reply
  in the feed reaches later runs only if the agent saves it to memory.
- Collapsing a run of cards into a stack that shows only the newest one is the wrong fix. Each
  report can be about a different email that matters just as much.
- Each card header repeats the time, and the run's title repeats the date, even though the time
  line above the card already shows both.

**Options.**

- Give a "Report only when needed" run the headlines of the task's recent reports, and the
  person's reactions or replies to them, so that it can skip repeats or say that something
  happened again.
- Let the person tune the task's prompt, such as telling it to skip CI failure emails, and
  leave the feed as it is.
- Trim the repeated date and time from report cards.

**What settles it.** Living with frequent report-only tasks on the live host for a while, to see
whether the problem is the number of reports, what the agent chooses to report, or how the
cards look.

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

## Can a scheduled task or an app call an MCP tool when nobody is there?

**Why it matters.** People build their own scheduled tasks and app pages, and many of them
would want a connected service, such as a tracker or a notes app. Today MCP works only in a
direct chat, because each call needs the person's approval.

**What we know.** A server's `readOnlyHint` and other annotations are untrusted, so they cannot
decide which calls may run alone. A call whose outcome is unknown must never repeat without a
person. The options are: no unattended calls; only tools that the person marked as safe to run
unattended, with a log and a daily cap; or an approval card that the task waits for.

**What settles it.** A household use case that needs it, and a design for what happens when
nobody can approve a call, which the scheduling review asked for. Scheduled runs now have one:
an approval there expires at the sooner of 30 minutes or the task's next occurrence, and the
run's report says what did not happen (see the 2026-12-14 decision
[on schedule changes](decisions.md#2026-12-14-gate-an-agents-own-schedule-changes-outside-a-chat)).
An unattended MCP call would follow the same rule.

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
HTTP as a local server instead. A server that an agent writes is copied into the server's own
folder (MCP client slice 8), so it does not need this.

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

## Should Skishes have a native iOS app?

**Status.** On hold, as of 2026-12-17. The installed web app stays the iPhone client for now.

**Why it matters.** The owner wants each Skish's avatar on its iPhone notifications. Web Push
on iOS ignores the `icon` and `badge` fields that the service worker sets in
`apps/server/src/pwa.ts`, and it always shows the icon that was saved when the app was added
to the Home Screen. The title already starts with the Skish's name, which is as far as the web
app can go.

**What we know.** iOS communication notifications, which Messages uses, put the sender's
picture in place of the app icon, with a small app icon in the corner. They need a native
app with a notification service extension, and the host would send pushes to Apple's push
service (APNs) with a signing key instead of through Web Push. The Apple Developer Program
costs $99 a year. A free Apple account can install a build from Xcode, but the build expires
after 7 days, and free accounts can't use push notifications, so the free route can't deliver
this. A native app is also a second client to keep in step with the web app.

The same membership would unlock other features that the web app can't offer:

- Live Activities, which would show a running turn on the Lock Screen and in the Dynamic Island.
- A share sheet target, which would send links, photos, and files to a Skish from any app.
- Home Screen widgets and Siri shortcuts.
- Voice calls through the system call screen (CallKit), which would keep running more
  reliably in the background.

Bark, a free push app, can set an icon on each notification. It isn't a good substitute,
because a tap opens Bark instead of Skishes, and the pushes go through Bark's relay.

**What would settle it.** Revisit this when enough of the native features above matter to
the owner to justify $99 a year. Avatars on notifications alone don't justify it.
