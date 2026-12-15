# Discord and Slack

A person connects an agent to its own Discord bot, its own Slack app, or both, from the agent's
Connections section. Each card shows a one-time link code until the person sends that code to the
bot in a direct message. After that, the bot answers only that person. Each bot conversation is
its own Skishes thread, which shows a "Started on Discord" or "Started on Slack" mark. When a bot
conversation starts a new thread, the agent's feed gets a one-line notice that links to it. The
answer streams into one bot message that Skishes edits, and the last edit adds a step line. Approval
cards reach the bot with Approve and Reject buttons and also appear in the web app, and answering
in either place settles both.

## Sub-features

- `messaging-connect` saves a Discord bot token, or a Slack bot token and app-level token, and the
  card shows `Waiting for your code` with a `link-…` code.
- `messaging-stranger` ignores a message from another account and logs its user ID without the text.
- `messaging-link` links the account that sends the code. The bot answers `Linked.`, and the card
  shows `Connected`.
- `messaging-stream` answers a direct message by posting `Working on it…` and editing it, and ends
  with the full answer and a `-# ` step line on Discord.
- `messaging-thread` shows the bot's thread in the sidebar with its platform mark. On Slack, a reply
  in the Slack thread continues the same Skishes thread.
- `messaging-feed-notice` posts `You started <title> on Discord` (or `on Slack`) in the agent's feed
  once for each new bot thread, and nothing for a message that continues one.
- `messaging-approval` posts an approval card with buttons in the bot conversation and in the web
  app. Pressing Approve in the bot settles the web card, and the bot card loses its buttons.
- `messaging-memory-card` posts a memory card with Approve and Reject after an answer that proposed
  a memory change, and after a scheduled result. Approving on the bot saves the entry, rejecting in
  the web app leaves memory unchanged, and either way the bot card changes to `Saved` or `Not saved`.

## How to get to it (user POV)

- Choose `Edit Skishes` in the agent's header, then `Connections`. Both cards start closed
  and show the app name and connection status. Expand `Discord` to find `Discord bot token`
  and `Connect Discord`. Expand `Slack` to find `Slack bot token`, `Slack app-level token`,
  and `Connect Slack`. Open the setup instructions separately. An expanded connected card has the switches
  `Discord bot is on` and `Send scheduled task results to Discord` (and the Slack versions), plus
  `Replace tokens`, `Link another account`, and `Disconnect`.
- The bot's direct message in Discord or Slack. Here that is the run's fake Discord and fake Slack,
  driven with `$V messaging`.
- The sidebar thread and the thread page, which show the platform mark and the approval card.
- The notice in the agent's feed, whose title opens the thread.

## Driving it with skishes-verify

Preconditions:

- Fake mode (`$V up`) covers connect, stranger, link, stream, and thread. The approval step needs a
  real-mode run (`$V up --real <run-id>`) with the
  [real-provider journey's](real-providers.md) sign-in preconditions, plus `$V google start` and the
  Calendar connection and grants from the [Calendar recipe](calendar.md), steps "Save the OAuth
  client" through "Allow the agent".
- `$V messaging start` has started this run's fake Discord and fake Slack and restarted the host on
  them. The fakes accept the bot token `verify-discord-token`, and `xoxb-verify-bot` with
  `xapp-verify-app`. `$V messaging` acts as user `111` unless you pass `--as <id>`.
- `$V doctor` passes, including `the fake Discord answers` and `the fake Slack answers`. The browser
  is open at `/`.

- **Connect both bots.** Run `$V browser click --role button --name "Edit Skish"`, then
  `$V browser click --role button --name Connections`. Each card shows `Not connected`
  and hides its form. Click `--role DisclosureTriangle --name "Discord Not connected"`.
  The Discord form appears and the instructions stay collapsed. Fill `--role textbox --name "Discord bot token"`
  with `verify-discord-token`, click `--role button --name "Connect Discord"`, and run
  `$V browser wait --text "Waiting for your code"`. Click
  `--role DisclosureTriangle --name "Slack Not connected"`. Fill `--role textbox --name "Slack bot token"`
  with `xoxb-verify-bot` and `--role textbox --name "Slack app-level token"` with
  `xapp-verify-app`, then click `--role button --name "Connect Slack"`. Save a screenshot. Both cards
  read `Waiting for your code`. Read the two codes from `$V browser text`, or from the elements named
  `Discord link code` and `Slack link code`. Second view: `$V messaging state discord` lists the
  registered command `new`, and `<run>/home/secrets.json` holds `connection.<id>.bot_token`.
- **A stranger writes first.** Run `$V messaging dm discord "who are you?" --as 999`. The bot posts
  nothing. `<run>/logs/server.log` has `Ignored a Discord message from user 999` and does not contain
  `who are you`.
- **Link.** Run `$V messaging dm discord "<discord code>"` and `$V messaging dm slack "<slack code>"`,
  then `$V messaging wait discord --text "Linked."` and `$V messaging wait slack --text "Linked."`.
  Both cards now read `Connected`. Save a screenshot.
- **Stream an answer (Discord).** In fake mode, run `$V messaging dm discord "verify discord ping"`,
  then `$V messaging wait discord --text "-# "`. The saved message's `history` starts with
  `Working on it…` and ends with the answer and a `-# ` step line. Close the agent window with
  `--role button --name "Close Skish settings"`. In `group: Skishes' open threads`, the thread's
  row has `image: Started on Discord`, and its name starts with that label, such as
  `Started on Discord verify discord ping now`.
- **See the feed notice.** The agent's feed is open after the window closes. Run
  `$V browser wait --text "You started verify discord ping on Discord"`. Save a snapshot. The
  notice's title is `button: verify discord ping`. Click it. The address becomes `/t/<thread id>`,
  and the header has `image: Started on Discord` and `heading: verify discord ping`.
- **Continue without a notice.** Run `$V messaging dm discord "verify discord again"`, then
  `$V messaging wait discord --text "verify discord again"`. Go back to the feed with
  `--role button --name "Back to Skishes"`. The feed still has one `You started` notice, and the
  bot thread shows both turns.
- **A new conversation posts another notice.** Run `$V messaging command discord new`, then
  `$V messaging dm discord "verify discord fresh"`, then
  `$V browser wait --text "You started verify discord fresh on Discord"`. The feed now has two
  notices, and the sidebar has two `Started on Discord` rows.
- **Approve from the bot (real mode).** Run `$V messaging dm discord "real discord: what is on my
  calendar tomorrow? Then propose adding an event titled Skishes verify lunch tomorrow from 12:00 to
  13:00 my local time on my primary calendar, with no guests."`, then
  `$V messaging wait discord --text "Approval needed" --timeout 180000`. Open the thread in the web
  app and run `$V browser wait --text "Add calendar event"`. Save a screenshot of the pending card.
  Run `$V messaging press discord approve`, then `$V browser wait --text "Approved"`. Run
  `$V messaging wait discord --text "-# " --timeout 240000` for the final answer. Second views:
  `$V messaging state discord` shows the card as `Approved · Add calendar event` with no
  `components`, and `$V google calls` has one POST to `/calendar/v3/calendars/primary/events`.
- **Answer a memory card (fake mode).** Turn off the memory reminder with
  `$V cli memory limits --agent default --nudge 0`. Write a small text file, then send it with a
  memory call on its own line:
  `$V messaging dm discord $'read this receipt\nfake memory {"action":"add","block":"profile","text":"Prefers aisle seats."}' --file <file>`.
  The file counts as outside content, so the change becomes a proposal. Run
  `$V messaging wait discord --text "Memory proposal"`. The card reads
  `**Memory proposal · Add to About you**` and `> Prefers aisle seats.`, after the answer. Run
  `$V messaging press discord approve`, then `$V messaging wait discord --text "Saved · Add to About you"`.
  Second view: `$V cli memory list` shows the entry. Send a second proposal the same way, open its
  thread in the web app, and click `--role button --name Reject` on the proposal card. The bot card
  changes to `Not saved`. A `press` with `--as 999` changes nothing. After `$V restart`, a press on a
  card from before the restart still answers it. For a scheduled run, turn on
  `Send scheduled task results to Discord`, create a task in `Scheduled tasks` whose prompt is a
  `fake memory {...}` line, and click `Run now`. The card follows the result.
- **Continue a Slack thread.** Run `$V messaging dm slack "verify slack ping"`. Note the `ts` that it
  prints. Repeat `$V messaging state slack` until the bot's reply in that thread no longer reads
  `Working on it…`. Run
  `$V messaging dm slack "verify slack follow-up" --thread <ts>`. `$V messaging state slack` shows
  both answers with `thread_ts` equal to `<ts>`, the sidebar has one `Started on Slack` row, and
  the feed has one `You started verify slack ping on Slack` notice.
- **Clean up.** Delete each bot thread before `$V down`: click its
  `More actions for "<title>"` button, then `--role menuitem --name Delete`, then
  `--role button --name Delete` in Skishes' confirm dialog. `down` also stops the fakes.

## Manual checks on real Discord and Slack

The fakes cover the protocol. With a disposable Discord server and Slack workspace, also check by
hand that a memory card shows its quote and buttons on each platform, that Approve and Reject
change it to `Saved` or `Not saved`, and that answering in the web app changes it too.

## Gotchas

- While a turn runs, the thread's sidebar name includes a running timer, such as `… 12s`. A click
  by that exact name fails a second later. Take a fresh snapshot right before the click, or wait for
  the answer to finish first.
- The feed notice names the thread by its current title, so a renamed thread shows its new title.
  The notice's title is a `button`, not a `link`.
- Only a message that starts a new bot thread posts a notice. Threads made in the web app or with
  `skishes ask` post nothing to the feed.
- The link code changes after `Link another account`, and the fakes keep their state in memory. A
  restart of the host shows a new code for a connection that is not linked yet.
- A `fake memory` line must start its own line in the message, or the fake answers with the text.
- `$V messaging press` presses the newest card that still has buttons, approval or memory. Answer older cards first,
  or the press goes to the wrong one.
- On Discord, a plain message continues the latest thread. Run `$V messaging command discord new`
  before a step that must start a fresh thread.
- The fake harness answers at once, so a fake-mode `history` can hold only the placeholder and the
  final text. Use a real-mode turn to see more than one edit.
- Never point `SKISHES_DISCORD_API_BASE` or `SKISHES_SLACK_API_BASE` at a server that you do not run.
