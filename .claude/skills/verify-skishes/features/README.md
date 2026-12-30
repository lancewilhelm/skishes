# Skishes verification map

This folder is the maintained source for verifying Skishes' user-facing behavior. Read this index
before you drive the app. Then use the matching feature file as the recipe.

## Baseline preconditions

- Start a run with `$V up <run-id>`, and set `SKISHES_VERIFY_RUN` to the folder that it printed.
  `$V` is `.claude/skills/verify-skishes/scripts/skishes-verify.sh`.
- The run has a fresh `SKISHES_HOME`, its own port, and `SKISHES_HARNESS=fake`.
- Seed state from `up`: one person, `Owner` (`@owner`, host owner), with no password. There is
  one agent, `Skish` (id `default`, on the fake harness), which `up` writes before the host starts,
  because Skishes itself makes no first agent. Settings → Appearance → `Show open threads in the
  sidebar` is on, so the sidebar lists the agent's open threads. There are no threads and no
  memory. Opening the web app opens the agent's feed, which Skishes then keeps as a conversation
  titled `Feed`.
- `$V up --empty <run-id>` skips both: the owner has no agents and every default setting, so the
  web app opens the first-run walkthrough. Only the onboarding recipe uses it.
- `$V doctor` passes every check before the first step.
- Run `$V browser start` and `$V browser open /` before any browser step.
- Never drive an instance that this run did not start.
- The real-provider journey is the exception to this baseline. It starts with `$V up --real`,
  and its file lists its own preconditions.

## Driving conventions

- Start each recipe from the baseline state unless its preconditions say otherwise. The
  sign-in journey changes the baseline, so run it last or in its own run.
- Target elements by role and accessible name, as in `--role button --name "New thread"`. Take a
  `snapshot` to find a handle. Never use coordinates.
- Treat every command as literal. Keep quoted names exactly as written, including the straight
  quotes inside names such as `Delete "verify ping one"`.
- Use text that is unique to the run, such as `verify ping one`, so that text waits cannot match
  older content.
- Skishes' own confirm dialogs are `dialog: <question>`. Answer them with
  `--role button --name <label>`. Pass `--dialog accept` only to a click that opens a native
  confirmation, if one ever does.

## Proof and skip reporting

- Save artifacts under `$SKISHES_VERIFY_RUN/evidence/<feature-id>/`.
- UI proof is an accessibility snapshot taken before and after the step that matters, plus a
  screenshot when the visuals matter.
- CLI proof is the transcript that `$V cli` saves: the command, stdout, stderr, and exit code.
- Proof of a change includes a second, read-only view of the stored result: the other surface,
  a file in `<run>/home`, or an API read.
- Record the feature ID and entry point with each artifact.
- Report an unreachable path with the command you tried and the missing precondition. Do not
  report a skipped entry point as verified through a different path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph that describes the behavior a user
sees. It then has exactly four H2 sections, in this order:

1. `Sub-features` lists short IDs, with one line for each behavior.
2. `How to get to it (user POV)` lists every entry point a user has.
3. `Driving it with skishes-verify` starts with `Preconditions:`, then pairs each user action with
   an exact command and the result to observe.
4. `Gotchas` lists traps that can waste or invalidate a run.

Keep implementation details out of the map. Name only user paths, stable handles, required
state, commands, and observable proof.

## Features

- [Feeds](./feeds.md): open an agent's feed, send a feed turn that carries Skishes' context and
  makes no thread, switch the Feed and Threads tabs, and see a scheduled run's report card with
  Open run and Settle, and a failed card.
- [Compaction](./compaction.md): lower the budget in Settings → Defaults, see the feed
  compact after its session passes it, read the summary divider, see the next turn start a new
  session from the summary, and check the context readout with **Settings → Labs → Chat context stats** enabled.
- [Chat](./chat.md): start a thread from the Threads tab and with the CLI, and see the
  streamed answer and the new thread.
- [Reactions](./reactions.md): react to an answer from the quick row and the full picker, add a
  custom emoji with a meaning, see an agent react with it, and change and delete it.
- [Personal apps](./apps.md): make an app in the agent's workspace, open its tab, see a version
  saved after each turn, view and restore an old version from History, see the page reload and
  the tab go away with its folder, and check the phone layout.
- [Widgets](./widgets.md): attach an HTML page to an agent reply, see it inside the reply,
  check that its sandbox blocks the session cookie and Skishes' API, open it directly, download
  it, and see it after a reload.
- [Threads](./threads.md): list, open, rename, settle, search, and delete threads from the
  sidebar, the Threads tab, and the CLI.
- [Onboarding](./onboarding.md): on a host with no agents, make the first agent in the walkthrough,
  connect Google and choose what the agent may read, delete the last agent to return to the
  walkthrough, accept an invite as a member and make their first agent, and turn the sidebar's open
  threads on and off. This one needs `$V up --empty` and `$V google start`.
- [Agents](./agents.md): create an agent, see its empty feed and Threads tab, and edit and
  delete it.
- [Skills from a chat](./skills.md): an agent creates, changes, and turns on skills, for itself and for
  another agent, with the cards that its level asks for.
- [Memory](./memory.md): add an agent's memory from the CLI or the web app, and see it on both.
- [Scheduled tasks](./scheduled-tasks.md): create a script task in the web app, force its
  summary to fail, restart the host, and see one report card in the feed after the retry, with
  the script run once and the next poll quiet.
- [Sign-in](./sign-in.md): set the owner's password, then sign out and back in on the web and
  the CLI.
- [Google Calendar](./calendar.md): connect Gmail and then add Calendar against a fake Google, let
  a real ChatGPT turn read tomorrow's events and propose an event that waits for approval, and see
  that disconnecting stops Calendar. This one needs `$V up --real` and `$V google start`.
- [Discord and Slack](./messaging.md): connect an agent's Discord bot and Slack app against fake
  servers, link them with the one-time code, see a stranger ignored, stream an answer, see the
  feed's notice for each new bot thread, continue a Slack thread, and approve a Calendar change
  from the Discord card. This one needs
  `$V messaging start`, and its approval step also needs `$V up --real` and `$V google start`.
- [MCP servers](./mcp-client.md): connect a fixture server in chat, grant a tool, approve a call,
  and verify both owner switches. Start with `$V up --mcp`.
- [Skish computers](./computers.md): take control of a Skish's browser, sign in to a practice site, and check the cards for
  pressing and typing. Needs Linux with Xvfb.
- [Web search](./web-search.md): install, use, restart, and remove the SearXNG server that Skishes runs in
  Podman, and read pages, against real search engines and websites.
- [Updates](./updates.md): run an old compiled build as a disposable service, check a fake GitHub
  Releases from Settings → Updates, click Update and restart, see the page come back on the new
  build, and roll back from the CLI. This one needs `$V updates start`.
- [Backups](./backups.md): refuse a backup of a running host, back up a stopped one, reject a
  changed archive, restore into a copy that stays inactive across restarts, and activate it from
  the banner to see missed runs recorded once.
- [Real providers](./real-providers.md): verify a real model turn, native tool calls,
  and saved context in the CLI and web app using `$V up --real`.
