# Memory

Each agent keeps saved memory in two blocks: "About you" (the person) and "Skish notes" (the
agent's own working notes). A person adds, edits, and deletes entries in the agent's Memory
section or with `skishes memory`. Both surfaces show the same entries.

## Sub-features

- `memory-cli-add` adds an entry with `skishes memory add <notes|profile> "<text>"`.
- `memory-cli-list` lists both blocks, with their usage against the character limits.
- `memory-web-view` shows the entries in the agent's Memory section.
- `memory-web-add` adds an entry with the `Add about you memory` or `Add agent notes memory` buttons.
- `memory-web-edit-delete` edits or deletes an entry with `Edit memory` and `Delete memory`.
- `memory-proposals` approves or rejects changes that an agent proposed. The card appears in the
  conversation that raised the proposal, and that thread's row and its agent's row in the sidebar
  show a blue dot named `Memory proposals to review`. A proposal from a message that another
  agent sent also shows under the `Message from <agent>` notice in the recipient's feed.
- `memory-limits` changes the character limits and the reminder interval. Not driven yet.

## How to get to it (user POV)

- `Edit <agent name>` in the agent's header, then `Memory` under Agent sections.
- `skishes memory`, `skishes memory add`, `skishes memory edit`, and `skishes memory rm` in a terminal.
- `skishes memory approve`, `skishes memory reject`, and `skishes memory limits` in a terminal.
- The `Pending proposals` list and the `Limits and reminders` section in the Memory section.
- A proposal card (Approve, Edit, Reject) in the thread or feed that raised it.

## Driving it with skishes-verify

Preconditions:

- Baseline state, with `$V doctor` passing and the browser open at `/`.
- The `default` agent has no memory.

- **Add from the CLI.** Run `$V cli memory add notes "Prefers metric units"`. The exit code is
  `0`, and stdout is `Saved <id> in Skish notes.`
- **List from the CLI.** Run `$V cli memory list`. The header starts with `Memory for default`
  and shows `About you 0/1375 chars` and `Skish notes 20/2200 chars`. Under
  `Skish notes` there is `<id>  Prefers metric units`, where `<id>` is the first 8 characters of
  the entry's id. An empty block prints `(empty)`.
- **View in the web app.** Run `$V browser click --role button --name "Edit Skishes"`, then
  `$V browser click --role button --name Memory`, then
  `$V browser wait --text "Prefers metric units"`. Save a snapshot to
  `evidence/memory/web.aria.txt`. Under `heading: Skish notes`, a `listitem` holds the text with
  `button: Edit memory` and `button: Delete memory`. `About you` reads `Nothing saved in About you yet.`
- **Proof.** The web snapshot and the CLI transcript show the same entry and the same counts.
  The web app writes them as `0 / 1,375 chars` and `20 / 2,200 chars`, and the CLI as
  `0/1375` and `20/2200`.

- **Proposal from another agent.** Create a second agent named `Krilla` (see
  [Agents](./agents.md)). Run `$V cli memory limits --agent default --nudge 0` and the same for
  `krilla`, then run
  `$V cli ask --agent default 'fake message_agent {"agentId":"krilla","message":"fake memory {\"action\":\"add\",\"block\":\"notes\",\"text\":\"Rowan handles health and fitness\"}"}'`.
  Open `/a/krilla` and wait for `Memory proposal`. The `Krilla` row has
  `image: Memory proposals to review`, and the card with `Approve`, `Edit`, `Reject`, and
  `Open thread` sits under the `Message from` notice with `button: Open the conversation with Skish`.
  Click `Approve`.
  The card and the dot go away, and `$V cli memory list --agent krilla` lists the note under
  `Skish notes`.

## Gotchas

- The CLI takes the block names `notes` and `profile`. The web app calls them "Skish notes" and
  "About you".
- Without `--agent`, `skishes memory` uses the `default` agent.
