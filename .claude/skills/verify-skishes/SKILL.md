---
name: verify-skishes
description: Verify Skishes behavior with the browser and CLI on a disposable host. Use after changing apps/server, apps/web, or packages/protocol, or when asked to verify, reproduce, or screenshot Skishes.
---

# Verify Skishes

Skishes is a personal agent host. A person uses it through two surfaces, which both talk to one
host process over HTTP and server-sent events:

- **Web app** (primary): the React app that the host serves at `/`.
- **CLI**: `skishes ask`, `skishes chat`, `skishes threads`, `skishes memory`, `skishes auth`, and others.

Most journeys use the fake provider. Use [Real providers](features/real-providers.md)
when a check depends on a signed-in model. Fake Google, Discord, and Slack services let
their journeys exercise Skishes' integrations without touching real accounts.

Everything goes through one helper, `scripts/skishes-verify.sh`. Run it from anywhere. It finds the
repo from its own path. Below, `$V` means
`.claude/skills/verify-skishes/scripts/skishes-verify.sh` in your checkout or worktree. Use its
absolute path, because the shell's folder can change between commands.

## Launch

```sh
$V up [run-id]
# Skishes is ready at http://127.0.0.1:<port>
# export SKISHES_VERIFY_RUN=<tmp>/skishes-verify/<run-id>
```

`up` starts `bun apps/server/src/main.ts serve` from the current source with:

- `SKISHES_HOME=<run>/home`: a fresh, empty data folder. Your real `~/.skishes` is never touched.
- `SKISHES_PORT=<free port>` and `SKISHES_HOST=127.0.0.1`, so runs never collide.
- `SKISHES_HARNESS=fake`: every turn goes to the fake harness. It answers `You said: **<input>**`
  after one "search" step, with no model and no sign-in. A message that ends with
  `fake react <emoji>` gets only that reaction from the agent, with no text. A message that
  in a conversation that agents share gets an echo of only the newest message, without the
  conversation so far. Its @mentions are echoed too, so two agents that you mention together
  go on asking each other until the group pauses. A message that
  is only `fake message_agent {"agentId":"<id>","message":"<text>"}` (add `"deliver":"user"`
  as needed) calls `message_agent` with those arguments and shows the call as a step. A message
  that is only `fake start_group {"agentIds":["<id>","<id>"],"goal":"<text>","name":"<text>"}`
  starts a group that works out the goal. The fake lead echoes the goal, so a goal without an
  @mention gives a result at once, and a goal with two goes on until the limit.
  `fake start_thread {"title":"<text>","message":"<text>"}` starts a thread, where the fake echoes
  the message, and answers with a link to it.
  `fake check_in {"at":"<ISO time>","note":"<text>"}` plans a check-in and answers `Talk later.`.
  `fake suggest_group {...}` takes the same arguments and a `"reason"`, and shows the suggestion
  under the answer `Here is my own answer.` A message
  that ends with `fake memory {"action":"add","block":"notes","text":"<text>"}` calls the memory
  tool with those arguments and shows the call as a step, such as "Saved a memory to Skish's notes". A message that is only `fake ask_questions {"questions":[...]}`
  docks those questions on the message box and answers with the tool's result once you send
  your answers. Skishes adds a memory reminder after the person's message by
  default, which hides these commands from the fake, so first turn it off with
  `$V cli memory limits --agent <id> --nudge 0`.
- The agent `Skish` (id `default`) for the host owner, written before the host starts, and the
  sidebar's open threads turned on. Skishes makes no first agent by itself, and the recipes use this
  one. `up --empty` skips both, so the web app opens the first-run walkthrough.

It returns only when the host is usable: `/api/health` answers with the version, `/api/harnesses`
lists the `fake` harness, `/api/agents` answers, and `/` serves the web app's HTML. `/api/harnesses` needs sign-in, which is off on a fresh run. On a failure it prints the server log.

Every later command needs `SKISHES_VERIFY_RUN` set to the folder that `up` printed. Shell state does
not carry between tool calls, so put it in front of each command, for example
`SKISHES_VERIFY_RUN=/path/to/run $V doctor`.

The host runs the source as it was at launch, with no file watching. After you change code, run
`down` and `up` again, or `restart` to keep the run's data. `doctor` reports a changed repo.

### Restart

```sh
$V restart                                         # same data folder, port, and browser
$V restart SKISHES_FAKE_FAIL="The model is unavailable."
```

`restart` stops the host with SIGTERM, the way a person stops Skishes, and starts it again from the
current source on the same data folder and port. Each `NAME=VALUE` argument goes into the new
host's environment only, until the next `restart`. Use it to check behavior across a restart,
because `down` deletes the data folder. With `SKISHES_HARNESS=fake`, `SKISHES_FAKE_FAIL` makes every
fake turn fail with that error.

### Real mode

```sh
$V login chatgpt           # once per verification home, with a device code
$V up --real [run-id]
```

The seeded agent uses ChatGPT. Real mode links `<run>/home/auth` to the verification
home's `auth` directory (`~/.skishes-verify` by default, or `SKISHES_VERIFY_REAL_HOME`).
Claude Subscription uses the Claude Code sign-in on this machine. The host starts with a
clean environment. See [Real providers](features/real-providers.md) for tool and
conversation checks, and [Calendar](features/calendar.md) or
[Messaging](features/messaging.md) for checks against fake integrations.

### Fake Google

```sh
$V google start     # start this run's fake Google and restart the host on it
$V google calls     # print the Google API calls that it received, and save them to evidence/
```

`google start` runs `scripts/fake-google.ts` on a free port and restarts the host with
`SKISHES_GOOGLE_API_BASE` set to it, so Google sign-in, tokens, Gmail's profile, and Google Calendar
all go to the fake. Consent is automatic: the sign-in tab returns to Skishes at once. Later `restart`s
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
`SKISHES_DISCORD_API_BASE` and `SKISHES_SLACK_API_BASE` set to them. The fakes serve the Discord Gateway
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
`<run>/install/bin/skishes`, and installs it with `skishes service install` under the label
`dev.skishes.verify-<run-id>` (or `skishes-verify-<run-id>` on Linux), with its service file in
`<run>/service`. The person's own service is untouched. It then builds dev build 2, signs its
manifest with `scripts/release-manifest.ts`, and serves it from `scripts/fake-release.ts`, which the
host reads through `SKISHES_UPDATE_BASE`. `down` uninstalls the service first. Nothing reaches GitHub.

## Doctor

```sh
$V doctor
```

This is read-only. It checks that the host process is alive and holds the port, that
`/api/health` and `/api/harnesses` answer, that the fake provider is ready (in real mode, the auth
link and at least one ready provider), that the repo is unchanged since launch,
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
$V browser click --role tab --name Threads
$V browser click --role button --name "New thread"
$V browser fill --role textbox --name Message --value "hello"
$V browser select --role combobox --name "Interval unit" --value minutes   # pick a <select> option
$V browser hover --role link --name "Open x.html" # move the pointer there, without a click
$V browser drag --role separator --name "Resize sidebar" --dx -120   # press, move in steps, release
$V browser press Enter                             # Enter, Escape, Tab, ArrowLeft, or ArrowRight
$V browser wait --text "You said: hello"           # waits up to 10 s (--timeout ms)
$V browser wait-gone --text "Thinking"
$V browser wait-role --role button --name "Stop the answer" --gone --timeout 120000
$V browser find --role button --name "Send"        # prints the match count; exit 1 if none
$V browser emulate phone                           # restart Chrome as a 390x844 touch phone (emulate desktop undoes it)
$V browser tap --role button --name "Skish"        # tap an element with a finger (phone only)
$V browser longpress --role StaticText --name "hi" # rest a finger on an element for 800 ms (phone only)
$V browser text                                    # the page's visible text
$V browser snapshot --path "$SKISHES_VERIFY_RUN/evidence/<feature>/<step>.aria.txt"
$V browser screenshot --path "$SKISHES_VERIFY_RUN/evidence/<feature>/<step>.png"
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

`cli` runs `bun apps/server/src/main.ts <args>` with `SKISHES_URL` and `SKISHES_HOME` set to this
run. It prints stdout and stderr and returns the CLI's exit code. It also saves
`<run>/evidence/cli-<time>-<n>.{cmd,stdout,stderr,exit}`, with any `--password` value
replaced by `<redacted>`. Stdin is closed, so `skishes chat` and prompts that need a TTY do not work
here. Pass flags, such as `--username` and `--password`, instead.

### HTTP, for read-only second views

The web app and the CLI are the user paths. Use the API only to read back state after a user
action, for example `curl -s "$SKISHES_BASE_URL/api/threads" | jq`. `SKISHES_BASE_URL` is in
`<run>/state.env`. Once a password is set, the API needs a session, so read state through the CLI
(after `cli auth login`) or through files in `<run>/home` instead.

## Evidence

Save proof under `$SKISHES_VERIFY_RUN/evidence/<feature-id>/`. `down` keeps this folder.

- **Use the real user path.** Click and type in the web app, or run the CLI. Do not call
  internal setters or post directly to the API to make a change you then claim the UI made.
- **Capture the action and the result.** Take a snapshot before and after the step that
  matters, not only the final screen. Use a screenshot when layout or visuals matter.
- **Check side effects with a second view.** After a web change, read it back through the CLI,
  the API, or the files. Examples: `<run>/home/people/default/agents/<id>/AGENTS.md` for an
  agent, `cli threads` for a thread, and `cli memory list` for memory. After a CLI change, look
  for it in the web app.
- **Name the provider in your evidence.** The fake replaces the model response. The host,
  store, authorization, and event stream all run normally. Use a real provider to prove
  that its request and tool calls work end to end.
- **Report** the feature ID, the entry point, and the evidence paths for each proof. For each
  step you skipped, give the command you tried and the precondition that was missing.

## Cleanup

```sh
$V down
```

`down` stops only what this run started, using the PIDs in `<run>/server.pid` and
`<run>/chrome.pid`. It never kills by process name. It deletes `<run>/home` and
`<run>/chrome-profile` and keeps `<run>/evidence`, `<run>/logs`, and the linked
verification sign-ins. Run it after every attempt,
including failed ones. To find runs that were not cleaned up, list
`${TMPDIR:-/tmp}/skishes-verify/`. Each run that still has a `home/` folder may still be running.

## Feature map

[`features/README.md`](features/README.md) is the index. Drive each feature from its file,
through every entry point that the file lists.

## Gotchas

- In fake mode, the seeded agent uses the fake provider. Other providers may appear in
  the model picker, and all turns use the fake when `SKISHES_HARNESS=fake` is set.
- Setting a password on the You page turns on sign-in for the whole run. After that, the
  API needs a session, the CLI needs `cli auth login`, and doctor reports sign-in as on and
  cannot read `/api/harnesses`. Run sign-in journeys last, or in their own run.
- Deleting or disconnecting something opens Skishes' confirm dialog, `dialog: <question>`, such as
  `dialog: Delete "thread drop"?`. While it is open, the page behind it is inert, so
  `$V browser click --role button --name Delete` (or `Cancel`, or `press Escape`) answers it,
  even when the page behind has its own Delete button. Always pass `--role button`, because a
  thread's ⋯ menu also has a `menuitem: Delete`. A native `confirm()` no longer opens.
  If one ever does, a click without `--dialog` fails and dismisses it, so the page never gets
  stuck.
- Each agent has a feed and threads. Opening Skishes shows the default agent's feed, and a message
  typed there goes to the feed. To make a thread, choose `New thread` on the agent's
  Threads tab or run `skishes ask`. `skishes threads` lists the feed as `Feed` once the web
  app has opened it.
- The bottom of the sidebar has two buttons. The one named after the person (`Owner` on a fresh
  run) opens the You page at `/you`, and `Settings` (a gear) opens the Settings modal. The You page
  has `Settings` and, once sign-in is on, `Sign out` at the top. A Skish's settings are a page at
  `/a/<id>/settings`, opened with the `<name> settings` button in its header, and they save on
  their own.
- Passkeys need a host name, so open the run at `http://localhost:<port>` rather than
  `127.0.0.1`. Chrome's virtual authenticator (`WebAuthn.addVirtualAuthenticator` with
  `hasPrf: true`) stops answering after another DevTools session closes, so drive a passkey
  journey from one CDP connection that adds the authenticator and then clicks through the page,
  instead of across several `browser` commands.
- The shell's `grep` can be a wrapper that skips binary files. To prove that a word is in no file
  under the data folder, use `/usr/bin/grep -a -rl <word> "$SKISHES_VERIFY_RUN/home"`.
