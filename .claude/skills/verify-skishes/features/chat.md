# Chat

A person starts a thread with an agent in the web app or the CLI. In the web app, the
`New thread` button in the Threads tab opens an empty page. The first message there creates a
thread that is named after that message. The answer streams back, with the agent's steps shown
above it. Both surfaces list the new thread. Messages in the agent's feed do not create threads.
The [feed recipe](./feeds.md) covers them.

## Sub-features

- `chat-web-new` opens the new thread page from the Threads tab and creates the thread on the first send.
- `chat-web-steps` shows the agent's steps (a "Searched" step on the fake harness) above the answer.
- `chat-web-followup` continues the same thread from the composer.
- `chat-web-retry` retries an answer that failed, from the button in its error.
- `chat-cli-ask` asks one question with `skishes ask`, which starts a new thread, and prints the
  answer and the thread ID.
- `chat-cli-continue` continues a thread with `skishes ask --thread <id>`.
- `chat-cli-requests` answers questions, approvals, and secret requests in `skishes ask` and
  `skishes chat`.

## How to get to it (user POV)

- The `New thread` button in the Threads tab. It opens `/a/<agent id>/new`,
  which shows `heading: New thread with <agent>` in the header and a `Message` box. Type and
  choose `Send`, or press Enter.
- The message box on the agent's Threads tab, which also starts a new thread. The
  [threads recipe](./threads.md) drives it.
- Run `skishes ask "<question>"` in a terminal. Add `--thread <id>` to continue a conversation.
  `skishes ask` also reads the question from stdin when stdin is not a terminal.
- Choose `Stop the answer` in the composer while an answer streams. Not driven yet.
- Run `skishes chat [<thread-id>]` for a conversation in the terminal. It needs a terminal, so
  `$V cli` cannot drive it. Run it under a pseudo-terminal, such as Python's `pty` module, with
  `SKISHES_URL` and `SKISHES_HOME` set to the run. Send `fake ask_questions {...}` to see a question.

## Driving it with skishes-verify

Preconditions:

- Baseline state, with `$V doctor` passing and the browser open at `/`.
- No thread is titled `verify ping one` or `cli ping two`.

- **Open the new thread page.** Run `$V browser click --role tab --name Threads`, then
  `$V browser click --role button --name "New thread"`.
  `$V browser eval 'location.pathname'` prints `/a/default/new`. The header has
  `button: Back to Skishes` and `heading: New thread with Skishes`.
- **Send the first message.** Run
  `$V browser fill --role textbox --name Message --value "verify ping one"` and
  `$V browser click --role button --name Send`. Then run
  `$V browser wait --text "You said: verify ping one"`. The answer appears below the message.
  The address is now `/t/<thread id>`, and the header's heading reads `verify ping one`.
- **See the steps.** Run `$V browser snapshot --path "$SKISHES_VERIFY_RUN/evidence/chat/web-answer.aria.txt"`.
  The snapshot has `button: Searched the web · 1 step` in `main`. In `navigation: Agents`, the
  group `group: Skishes' open threads` has `button: verify ping one now` and `button: All threads · 1`.
- **Follow up.** Run `$V browser fill --role textbox --name Message --value "verify ping three"`,
  then `$V browser press Enter`, then `$V browser wait --text "You said: verify ping three"`.
  The group still has one thread, titled `verify ping one`.
- **Retry a failed answer.** Run `$V restart SKISHES_FAKE_FAIL="The model is unavailable."`, open the thread,
  and send `verify retry`. The error has `button: Retry`. Click it: a second error appears, and only that
  one has the button. Run `$V restart` without the setting, open the thread again, and click `Retry`. The new
  answer appears below both errors, with no new message from you and no `Retry`. The fake
  echoes Skishes' note to the agent, which starts with `[Skishes: your last answer stopped`.
- **Ask from the CLI.** Run `$V cli ask "cli ping two"`. The exit code is `0`. Stdout has
  `You said: **cli ping two**`. Stderr has a `· Searched: cli ping two` line and
  `Continue with: skishes chat <thread-id>`. Read the ID from stderr, or from the transcript's
  `.stderr` file, because it is not on stdout.
- **Continue from the CLI.** Run `$V cli ask --thread <thread-id> "cli ping four"`. The exit
  code is `0`, and the answer echoes `cli ping four`.
- **Proof.** Run `$V cli threads`. Each line is `<id>  <date>  <title>`. It lists
  `verify ping one`, `cli ping two`, and the agent's `Feed`, and nothing else. Then run
  `$V browser open /`, then `$V browser click --role button --name "cli ping two now"`,
  then `$V browser wait --text "You said: cli ping four"`. Take a snapshot and a screenshot into
  `evidence/chat/`. The thread that the CLI made shows both CLI turns in the web app.

### Names and places

- **Setup.** Create a second agent named `Theo (L1D)`, whose id is `theo-l1d`, and run
  `$V cli memory limits --agent default --nudge 0`.
- **Names.** In the feed, send `Ask @Theo, or see [Skills](/settings/skills) and
  https://example.com/a.` (press Escape before Enter to close the mention list). The message and
  the answer both have `link: Theo (L1D)`. Click it: the address is `/a/theo-l1d`.
- **Places.** Go back, then click `link: Skills` in the answer. Wait for `dialog: Settings`, which
  is open on Skills while the address stays the same. `$V browser open /settings/system-prompt`
  opens the window on System prompt, over the page at `/`. Check this on a fresh run too, as the
  first page that its browser opens, because that browser remembers no agent yet.

### Website icons on links

This contacts the real sites that the message links to.

- Turn off `switch: Color the cursor in the message box` in Settings → Appearance, which starts on.
  The `caret-color` of the message box (`.composer-editor`) changes from the accent to the color of
  the text, and it stays that way after a reload.
- Turn off `switch: Show website icons on links` in Settings → Appearance, which starts on. Send
  `See [Bun](https://bun.sh/docs) and [a repo](https://github.com/a/b).` No link has an icon, and
  `<run>/home/site-icons` does not exist.
- Turn it on and open the feed again. Both links have an icon, and the folder holds `bun.sh` and
  `github.com`. Check dark mode too.

## Gotchas

- "ChatGPT isn't connected yet" can show above an empty new thread, because the default agent
  names ChatGPT. Turns still run on the fake harness. The notice goes away once the thread has run.
- The model button under the composer reads `ChatGPT` before the first turn and `Fake Small`
  after it.
- A thread row's name ends with its age, such as `verify ping one now`. After a minute it
  becomes `1m`, and while a turn runs it shows a timer instead, such as `3s`. Use `wait --text`,
  `find`, or a fresh snapshot when the exact name is not known.
- `skishes threads` lists the agent's feed as `Feed` once the web app has opened it. Opening `/`
  opens the default agent's feed, so a run that opened the browser always has it. With no
  threads and no feed, the CLI prints `No conversations yet.`
- Typing in the feed's `Message` box sends to the feed. Use the Threads tab to start a thread.
- `skishes ask --thread ""` (an empty ID, for example from a failed capture) exits `1` with
  `--thread needs a thread ID. Run skishes threads to list them.` and starts no turn.
- Under the fake harness, `--harness` is ignored, so an unknown name such as `--harness nope`
  still runs a turn. In real mode Skishes refuses it with `Skishes does not have the harness "nope".`
- The fake harness waits 40 ms per word, so long inputs take a moment. Wait for the text. Do not
  sleep.
