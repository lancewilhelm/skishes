# Real harnesses

A person chats with an agent that runs on a real harness, Codex (ChatGPT) or Claude Code, from
the web app or the CLI. The answer streams back. The agent can call Staf's own tools through the
MCP bridge, for example to attach a file that it wrote. Deleting the thread also deletes the
harness's own session. This is the only journey that runs a real model. Antigravity is not
covered.

## Sub-features

- `real-cli-codex` answers a `staf ask --harness codex` question on a real Codex turn.
- `real-cli-claude` answers a `staf ask --harness claude` question on a real Claude Code turn.
- `real-mcp-attach` has each harness write a file and attach it with Staf's `attach_file` tool.
- `real-web-turn` starts a new thread with the default agent (Codex) in the web app and streams the answer.
- `real-web-attachment` shows an attached file in the thread with Open and Download links.
- `real-delete-session` deletes threads from the sidebar's thread menus, which removes Claude Code's transcripts.

## How to get to it (user POV)

- `staf ask --harness codex|claude [--model <id>] [--effort <level>] "<question>"` in a terminal.
- `New thread with Staf` at the top of the sidebar, then the composer. The button under the
  composer picks a provider, model, or reasoning level.
- The `More actions for "<title>"` button on each thread row in the sidebar, whose menu has
  `Delete`.

## Driving it with staf-verify

Preconditions:

- Codex is signed in once for verification with `$V login codex`. This opens ChatGPT's sign-in
  page and saves the login in `~/.staf-verify/harness/codex`. Only a person can finish it. If
  the sign-in is missing, report this journey as unreachable for that reason.
- Claude Code is signed in on this machine (`claude` works in a terminal).
- Use a verification home with an empty `auth` folder so the default agent runs on Codex.
  If you have already signed in to ChatGPT (Staf) for verification, link the existing Codex
  home into a temporary verification home before running `$V up --real <run-id>`.

  ```sh
  export STAF_VERIFY_REAL_HOME="$(mktemp -d "${TMPDIR:-/tmp}/staf-verify-codex.XXXXXX")"
  ln -s ~/.staf-verify/harness "$STAF_VERIFY_REAL_HOME/harness"
  ```

- `$V doctor` reports Codex and Claude ready, and ChatGPT (Staf) signed out.
- Each turn costs a little real model use. Use `--effort low`, and `--model haiku` for Claude.

- **Codex from the CLI.** Run `$V cli ask --harness codex --effort low "real codex: reply with exactly the text staf-codex-ok and nothing else."`.
  The exit code is `0`, and stdout is `staf-codex-ok`.
- **Claude from the CLI.** Run `$V cli ask --harness claude --model haiku --effort low "real claude: reply with exactly the text staf-claude-ok and nothing else."`.
  The exit code is `0`, and stdout is `staf-claude-ok`.
- **MCP tool on each harness.** For `codex --effort low`, and then for
  `claude --model haiku --effort low`, run
  `$V cli ask --harness <harness flags> "mcp <harness>: write a file named mcp-proof.txt in your working folder that contains the single line staf-mcp-ok. Then attach that file to your reply with the attach_file tool. Reply with the word done."`.
  The exit code is `0`, and stderr shows `· Attached mcp-proof.txt`. Second view: run
  `find "$STAF_VERIFY_RUN/home/attachments" -type f -exec cat {} \;`. It prints `staf-mcp-ok`
  once for each harness.
- **Web turn on Codex.** Run `$V browser start`, `$V browser open /`, and
  `$V browser click --role button --name "New thread with Staf"`. Then run
  `$V browser fill --role textbox --name Message --value "real web: what is 6 times 7? Reply with only the number."`
  and `$V browser press Enter`. Wait for the turn with
  `$V browser wait-role --role button --name "Stop the answer"`, then
  `$V browser wait-role --role button --name "Stop the answer" --gone --timeout 120000`, then
  `$V browser wait --text "42"`. Save a snapshot and a screenshot to
  `evidence/real/`. The model button under the composer names a GPT model, such as
  `GPT-6.2-Sol · Low`.
- **Attachment in the web app.** Take a snapshot and find the button for the Claude `mcp claude: …`
  thread in `group: Staf's open threads`, under `navigation: Agents`. Click it by its exact name, then run
  `$V browser wait-role --role link --name "Open mcp-proof.txt"`. Save a snapshot and a
  screenshot. They show the answer `done`, a steps button such as `Took 2 steps · 3s`, the file
  `mcp-proof.txt` (`12 B`), and the links `Open mcp-proof.txt` and `Download mcp-proof.txt`.
- **Delete the threads.** For each `More actions for "<title>"` button in a fresh snapshot, run
  `$V browser click --role button --name '<that name>'`, then
  `$V browser click --role menuitem --name Delete`, then
  `$V browser click --role button --name Delete`. Then `$V cli threads` lists only the agent's
  `Feed`.
- **Proof of session cleanup.** Run
  `ls -d ~/.claude/projects/*"$(basename "$STAF_VERIFY_RUN")"*`. It finds nothing, because Staf
  deleted Claude Code's transcripts, and the folder that held them, with the threads.

## Gotchas

- In the web app, a text wait must look for something that is not in the prompt, because the
  prompt is on the page too. Ask a question whose answer the prompt does not contain, as above.
  Do not rely on formatting rules such as "in lowercase": small models sometimes ignore them.
  On the CLI, stdout holds only the answer, so the prompt can contain the expected text.
- A thread's title is the first line of its first message. When that is longer than 60
  characters, the title is the first 59 followed by `…`. The sidebar button also adds the age,
  such as `now`. Start each prompt with a short tag, such as
  `real codex:`, and copy the exact name from a snapshot.
- Delete every thread before `$V down`. Claude Code keeps a transcript for each session in
  `~/.claude/projects/<workspace path>`. Staf deletes it only when the thread is deleted, and
  `down` warns when threads remain. The agent's feed has no delete action and counts as one
  thread, so a warning about one thread is expected when no turn ran in the feed.
- Codex keeps its sessions in `~/.staf-verify/harness/codex`, which persists between runs with the
  sign-in. Staf also deletes a thread's Codex session when the thread is deleted. Never point
  real mode at your own `~/.staf` or `~/.codex`.
- Thread deletion also removes the thread's attachments, so read
  `$STAF_VERIFY_RUN/home/attachments` before you delete the threads.
- `up --real` starts the host with a clean environment (only `HOME`, `PATH`, and a few others),
  so variables from the agent session that runs the check, such as `CLAUDECODE`, do not reach
  the harnesses.
- The real answers depend on the model. Check for the requested text, not the exact wording
  of the steps.
