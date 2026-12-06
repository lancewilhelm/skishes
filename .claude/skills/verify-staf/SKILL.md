---
name: verify-staf
description: Drive a disposable, isolated Staf host (web app in headless Chrome, and the staf CLI) on the fake harness, or on real Codex and Claude Code turns, to prove that a change works the way a household member would use it. Use after changing apps/server, apps/web, or packages/protocol behavior, before calling the work done, or when asked to verify, reproduce, or screenshot Staf.
---

# Verify Staf

Staf is a personal agent host. A person uses it through two surfaces, which both talk to one
host process over HTTP and server-sent events:

- **Web app** (primary): the React app that the host serves at `/`.
- **CLI**: `staf ask`, `staf chat`, `staf threads`, `staf memory`, `staf auth`, and others.

Most journeys run on the fake harness, which needs no model. The real-harness journey runs real
Codex and Claude Code turns, which also covers the MCP bridge that harnesses call. The Google
Calendar journey runs real turns against a fake Google server, and the Discord and Slack journey
runs against a fake Discord and a fake Slack. Antigravity, `staf tool` for
scheduled scripts, Gmail's own tools, and Web Push are not covered yet.

Everything goes through one helper, `scripts/staf-verify.sh`. Run it from anywhere. It finds the
repo from its own path. Below, `$V` means
`/Users/lancewilhelm/projects/Staf/.claude/skills/verify-staf/scripts/staf-verify.sh`
(or that path relative to your checkout or worktree: `.claude/skills/verify-staf/scripts/staf-verify.sh`).

## Launch

```sh
$V up [run-id]
# Staf is ready at http://127.0.0.1:<port>
# export STAF_VERIFY_RUN=<tmp>/staf-verify/<run-id>
```

`up` starts `bun apps/server/src/main.ts serve` from the current source with:

- `STAF_HOME=<run>/home`: a fresh, empty data folder. Your real `~/.staf` is never touched.
- `STAF_PORT=<free port>` and `STAF_HOST=127.0.0.1`, so runs never collide.
- `STAF_HARNESS=fake`: every turn goes to the fake harness. It answers `You said: **<input>**`
  after one "search" step, with no model and no sign-in.
- The agent `Staf` (id `default`) for the host owner, written before the host starts, and the
  sidebar's open threads turned on. Staf makes no first agent by itself, and the recipes use this
  one. `up --empty` skips both, so the web app opens the first-run walkthrough.

It returns only when the host is usable: `/api/health` answers with the version, `/api/harnesses`
lists the `fake` harness, `/api/agents` answers, and `/` serves the web app's HTML. `/api/harnesses` needs sign-in, which is off on a fresh run. On a failure it prints the server log.

Every later command needs `STAF_VERIFY_RUN` set to the folder that `up` printed. Shell state does
not carry between tool calls, so put it in front of each command, for example
`STAF_VERIFY_RUN=/path/to/run $V doctor`.

The host runs the source as it was at launch, with no file watching. After you change code, run
`down` and `up` again, or `restart` to keep the run's data. `doctor` reports a changed repo.

### Restart

```sh
$V restart                                         # same data folder, port, and browser
$V restart STAF_FAKE_FAIL="The model is unavailable."
```

`restart` stops the host with SIGTERM, the way a person stops Staf, and starts it again from the
current source on the same data folder and port. Each `NAME=VALUE` argument goes into the new
host's environment only, until the next `restart`. Use it to check behavior across a restart,
because `down` deletes the data folder. With `STAF_HARNESS=fake`, `STAF_FAKE_FAIL` makes every
fake turn fail with that error.

### Real mode

```sh
$V login codex             # once per machine; a person finishes ChatGPT's sign-in in the browser
$V login chatgpt           # once per machine, for Staf's own agent loop; a person enters the code
$V up --real [run-id]
```

`up --real` is the same, except:

- The seeded `Staf` agent uses ChatGPT (Staf) when its sign-in is in the verification home, and
  Codex before that.
  For checks that require Codex, use the [real-harness journey's sign-in setup](features/real-harness.md#driving-it-with-staf-verify).
- `<run>/home/harness` and `<run>/home/auth` link to the verification home (`~/.staf-verify`,
  configurable with `STAF_VERIFY_REAL_HOME`). The links keep the Codex and ChatGPT (Staf)
  sign-ins between runs. `down` removes the run's links. Claude Code uses this machine's sign-in.
- The host starts with a clean environment, so variables from the agent session that runs the
  check do not reach the harnesses.

Use real mode only for [the real-harness journey](features/real-harness.md) and
[the Google Calendar journey](features/calendar.md), and the approval step of
[the Discord and Slack journey](features/messaging.md), and only when a change touches a harness
adapter, the MCP bridge, or anything else that the fake harness skips. Each turn uses a little
real model time.

### Fake Google

```sh
$V google start     # start this run's fake Google and restart the host on it
$V google calls     # print the Google API calls that it received, and save them to evidence/
```

`google start` runs `scripts/fake-google.ts` on a free port and restarts the host with
`STAF_GOOGLE_API_BASE` set to it, so Google sign-in, tokens, Gmail's profile, and Google Calendar
all go to the fake. Consent is automatic: the sign-in tab returns to Staf at once. Later `restart`s
keep the setting, and `down` stops the fake. It works in fake and real mode. Nothing reaches Google.

### Fake Discord and Slack

```sh
$V messaging start                                  # start both fakes and restart the host on them
$V messaging dm discord "<text>" [--as <id>] [--reply-to <message id>]
$V messaging dm slack "<text>" [--as <id>] [--thread <ts>]
$V messaging command discord new                    # run the /new command
$V messaging press <discord|slack> <approve|reject> # press a button on the newest approval card
$V messaging wait <discord|slack> --text "<text>"   # wait for a bot message that contains the text
$V messaging state <discord|slack>                  # print every message, with edit history
```

`messaging start` runs `scripts/fake-messaging.ts` on two free ports and restarts the host with
`STAF_DISCORD_API_BASE` and `STAF_SLACK_API_BASE` set to them. The fakes serve the Discord Gateway
and REST API, and Slack's Socket Mode and Web API. They accept the tokens `verify-discord-token`,
`xoxb-verify-bot`, and `xapp-verify-app`. The other commands act as user `111`, or as `--as <id>`
for a stranger, and save their output to `evidence/`. Later `restart`s keep the setting, and
`down` stops the fakes. It works in fake and real mode. Nothing reaches Discord or Slack.

### Updates as an installed service

```sh
$V updates start                         # old build as a disposable service, new build on a fake GitHub Releases
$V updates publish dev <number>          # build, sign, and serve another dev build
$V updates publish stable <x.y.z>        # or a stable release, which becomes the latest one
$V updates cli update rollback           # run the installed binary with the service's settings
$V updates wait-version <version>        # wait until the host answers on that version
$V updates requests                      # print the requests that the fake release server received
```

`updates start` generates a test release key, builds dev build 1 of the current source into
`<run>/install/bin/staf`, and installs it with `staf service install` under the label
`dev.staf.verify-<run-id>` (or `staf-verify-<run-id>` on Linux), with its service file in
`<run>/service`. The person's own service is untouched. It then builds dev build 2, signs its
manifest with `scripts/release-manifest.ts`, and serves it from `scripts/fake-release.ts`, which the
host reads through `STAF_UPDATE_BASE`. `down` uninstalls the service first. Nothing reaches GitHub.

## Doctor

```sh
$V doctor
```

This is read-only. It checks that the host process is alive and holds the port, that
`/api/health` and `/api/harnesses` answer, that the fake harness is ready (in real mode: that the harness folder is
the persistent link, and that Codex and Claude Code are ready), that the repo is unchanged since launch,
that sign-in is off (it turns on once you set a password, which some journeys do on purpose),
and that the data folder is this run's. It prints the mode, version, repo revision, and URL. Run it
first, and again whenever something looks wrong. If it fails, do not drive this instance. Run
`down` and `up` again.

## Drive

### Browser

`$V browser <command>` drives a headless Chrome that belongs to this run (its own profile in
`<run>/chrome-profile`). The driver is `scripts/cdp.ts`, which uses only Bun and the Chrome
DevTools Protocol. It looks for Google Chrome or Chromium, or uses `CHROME=<binary>`.

```sh
$V browser start                                   # once per run
$V browser open /                                  # a path joins the run's URL
$V browser click --role button --name "New thread with Staf"
$V browser fill --role textbox --name Message --value "hello"
$V browser select --role combobox --name "Interval unit" --value minutes   # pick a <select> option
$V browser press Enter                             # Enter, Escape, or Tab
$V browser wait --text "You said: hello"           # waits up to 10 s (--timeout ms)
$V browser wait-gone --text "Thinking"
$V browser wait-role --role button --name "Stop the answer" --gone --timeout 120000
$V browser find --role button --name "Send"        # prints the match count; exit 1 if none
$V browser text                                    # the page's visible text
$V browser snapshot --path "$STAF_VERIFY_RUN/evidence/<feature>/<step>.aria.txt"
$V browser screenshot --path "$STAF_VERIFY_RUN/evidence/<feature>/<step>.png"
$V browser eval 'location.pathname'
$V browser click --role button --name 'Delete "x"' --dialog accept   # a native confirm(), if one ever opens
$V browser dialog dismiss                          # answer a native dialog that is already open
```

Targets are accessibility roles and accessible names (an `aria-label` or the visible text),
matched exactly. When you need a handle, take a `snapshot` and read it: each line is
`role: name`. `click` and `fill` wait up to 5 seconds for the element. Use `--nth N` when
several elements match. Each command gives up after 30 seconds, or 5 seconds after its
`--timeout` when that is longer. A text wait passes as soon as the text appears anywhere,
including in your own message, so wait for text that the prompt does not contain.

### CLI

```sh
$V cli threads
$V cli ask "What's on today?"
$V cli memory add notes "Prefers metric units"
$V cli auth login --username owner --password '<password>'
```

`cli` runs `bun apps/server/src/main.ts <args>` with `STAF_URL` and `STAF_HOME` set to this
run. It prints stdout and stderr and returns the CLI's exit code. It also saves
`<run>/evidence/cli-<time>-<n>.{cmd,stdout,stderr,exit}`, with any `--password` value
replaced by `<redacted>`. Stdin is closed, so `staf chat` and prompts that need a TTY do not work
here. Pass flags, such as `--username` and `--password`, instead.

### HTTP, for read-only second views

The web app and the CLI are the user paths. Use the API only to read back state after a user
action, for example `curl -s "$STAF_BASE_URL/api/threads" | jq`. `STAF_BASE_URL` is in
`<run>/state.env`. Once a password is set, the API needs a session, so read state through the CLI
(after `cli auth login`) or through files in `<run>/home` instead.

## Evidence

Save proof under `$STAF_VERIFY_RUN/evidence/<feature-id>/`. `down` keeps this folder.

- **Use the real user path.** Click and type in the web app, or run the CLI. Do not call
  internal setters or post directly to the API to make a change you then claim the UI made.
- **Capture the action and the result.** Take a snapshot before and after the step that
  matters, not only the final screen. Use a screenshot when layout or visuals matter.
- **Check side effects with a second view.** After a web change, read it back through the CLI,
  the API, or the files. Examples: `<run>/home/people/default/agents/<id>/AGENTS.md` for an
  agent, `cli threads` for a thread, and `cli memory list` for memory. After a CLI change, look
  for it in the web app.
- **Keep the mock boundary.** The fake harness replaces only the model provider, which is a
  boundary that Staf already isolates. Everything else (the store, auth, SSE, and the agents'
  files) is real. Say so when you report a result. A change inside a harness adapter
  (`apps/server/src/harness/{codex,claude}`) or the MCP bridge is proven only by the real-harness
  journey. Antigravity (`harness/acp`) is not driven live. Use the recorded fixtures in
  `apps/server/test/` for it.
- **Report** the feature ID, the entry point, and the evidence paths for each proof. For each
  step you skipped, give the command you tried and the precondition that was missing.

## Cleanup

```sh
$V down
```

`down` stops only what this run started, using the PIDs in `<run>/server.pid` and
`<run>/chrome.pid`. It never kills by process name. It deletes `<run>/home` and
`<run>/chrome-profile` and keeps `<run>/evidence` and `<run>/logs`. In real mode, it warns when
threads remain, because their harness sessions outlive the run. Run it after every attempt,
including failed ones. To find runs that were not cleaned up, list
`${TMPDIR:-/tmp}/staf-verify/`. Each run that still has a `home/` folder may still be running.

## Feature map

[`features/README.md`](features/README.md) is the index. Drive each feature from its file,
through every entry point that the file lists.

## Gotchas

- In fake mode, the seeded `Staf` agent names the fake harness. An agent made in the web app
  names the first ready provider instead, such as Claude, so its model picker may list that
  provider's models. Turns still run on the fake harness, and the thread records
  `harness: "fake"`. Do not treat a provider notice as a failure unless the change is about it.
- In fake mode, `/api/harnesses` and the model pickers ask the real Codex, Claude, and Antigravity
  adapters for their status, using harness homes under `<run>/home/harness/`. Codex is signed out
  there, and no turn ever reaches any of them.
- Setting a password in Settings → Account turns on sign-in for the whole run. After that, the
  API needs a session, the CLI needs `cli auth login`, and doctor reports sign-in as on and
  cannot read `/api/harnesses`. Run sign-in journeys last, or in their own run.
- Deleting or disconnecting something opens Staf's confirm dialog, `dialog: <question>`, such as
  `dialog: Delete "thread drop"?`. While it is open, the page behind it is inert, so
  `$V browser click --role button --name Delete` (or `Cancel`, or `press Escape`) answers it,
  even when the page behind has its own Delete button. Always pass `--role button`, because a
  thread's ⋯ menu also has a `menuitem: Delete`. A native `confirm()` no longer opens.
  If one ever does, a click without `--dialog` fails and dismisses it, so the page never gets
  stuck.
- Each agent has a feed and threads. Opening Staf shows the default agent's feed, and a message
  typed there goes to the feed and makes no thread. To make a thread, click
  `New thread with Staf` (or use the agent's Threads tab, or `staf ask`). `staf threads` lists the
  feed as `Feed` once the web app has opened it.
- The sidebar has no Settings or Sign out button. The account button at its bottom, named after
  the person (`Owner` on a fresh run), opens a menu with `menuitem: Settings` and, once sign-in is
  on, `menuitem: Sign out`.
