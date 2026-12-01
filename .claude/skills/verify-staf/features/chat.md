# Chat

A person types a question to an agent in the web app or the CLI. The answer streams back, with
the agent's steps shown above it. The first message creates a thread, named after that message,
that both surfaces list.

## Sub-features

- `chat-web-send` sends a message from the web composer and shows the streamed answer.
- `chat-web-steps` shows the agent's steps (a "Searched" step on the fake harness) above the answer.
- `chat-web-followup` continues the same thread from the composer.
- `chat-cli-ask` asks one question with `staf ask` and prints the answer and the thread ID.
- `chat-cli-continue` continues a thread with `staf ask --thread <id>`.

## How to get to it (user POV)

- Open Staf. The empty main view has a `Message` box. Type and choose `Send`, or press Enter.
- Choose `New chat` (in the sidebar or the top bar) to start another conversation.
- Run `staf ask "<question>"` in a terminal. Add `--thread <id>` to continue a conversation.
  `staf ask` also reads the question from stdin when stdin is not a terminal.
- Choose `Stop the answer` in the composer while an answer streams. Not driven yet.
- Run `staf chat [<thread-id>]` for a conversation in the terminal. It needs a terminal, so
  `$V cli` cannot drive it. Not driven yet.

## Driving it with staf-verify

Preconditions:

- Baseline state, with `$V doctor` passing and the browser open at `/`.
- No thread is titled `verify ping one` or `cli ping two`.

- **Send from the web.** Type a message and send it. Run
  `$V browser fill --role textbox --name Message --value "verify ping one"` and
  `$V browser click --role button --name Send`. Then run
  `$V browser wait --text "You said: verify ping one"`. The answer appears below the message.
- **See the steps.** Run `$V browser snapshot --path "$STAF_VERIFY_RUN/evidence/chat/web-answer.aria.txt"`.
  The snapshot has `button: Searched the web · 1 step` in `main`, and the sidebar's
  `navigation: Threads` has `button: verify ping one now`.
- **Follow up.** Run `$V browser fill --role textbox --name Message --value "verify ping three"`,
  then `$V browser press Enter`, then `$V browser wait --text "You said: verify ping three"`.
  The sidebar still has one thread, titled `verify ping one`.
- **Ask from the CLI.** Run `$V cli ask "cli ping two"`. The exit code is `0`. Stdout has
  `You said: **cli ping two**`. Stderr has a `· Searched: cli ping two` line and
  `Continue with: staf chat <thread-id>`. Read the ID from stderr, or from the transcript's
  `.stderr` file, because it is not on stdout.
- **Continue from the CLI.** Run `$V cli ask --thread <thread-id> "cli ping four"`. The exit
  code is `0`, and the answer echoes `cli ping four`.
- **Proof.** Run `$V cli threads`. Each line is `<id>  <date>  <title>`. It lists
  `verify ping one` and `cli ping two`, and nothing else. (With no threads, it prints
  `No conversations yet.`) Then run `$V browser open /`, then `$V browser click --role button --name "cli ping two now"`,
  then `$V browser wait --text "You said: cli ping four"`. Take a snapshot and a screenshot into
  `evidence/chat/`. The thread that the CLI made shows both CLI turns in the web app.

## Gotchas

- "ChatGPT isn't connected yet" shows above an empty chat because the default agent names
  ChatGPT. Turns still run on the fake harness. The notice goes away once the thread has run.
- The model button under the composer reads `ChatGPT` before the first turn and `Fake Small`
  after it.
- A thread's sidebar button name includes its age, such as `verify ping one now`. After a
  minute it becomes `1m`. Use `wait --text` or `find` when the exact age is not known.
- `staf ask --thread ""` (an empty ID, for example from a failed capture) exits `1` with
  `--thread needs a thread ID. Run staf threads to list them.` and starts no turn.
- Under the fake harness, `--harness` is ignored, so an unknown name such as `--harness nope`
  still runs a turn. In real mode Staf refuses it with `Staf does not have the harness "nope".`
- The fake harness waits 40 ms per word, so long inputs take a moment. Wait for the text. Do not
  sleep.
