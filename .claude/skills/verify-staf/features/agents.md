# Agents

A person creates agents, each with a name and instructions, and edits them in the agent's
settings window. Each agent gets its own folder, and its instructions are saved in that folder's
`AGENTS.md`.

## Sub-features

- `agents-create` creates an agent from the `New agent` window.
- `agents-select` picks an agent in the sidebar so that new chats go to it.
- `agents-edit` changes an agent's name or instructions under Profile.
- `agents-sections` opens the Profile, Scheduled tasks, Memory, Tools, Connections, and Artifacts sections.
- `agents-delete` deletes an agent other than the default one, after a confirmation.

## How to get to it (user POV)

- The `New agent` button in the sidebar's Agents section.
- The `Edit <name>` button next to each agent.
- Choosing the agent's name in the sidebar.
- The `Delete` button at the bottom of an agent's Profile section. The default agent has none.

## Driving it with staf-verify

Preconditions:

- Baseline state, with `$V doctor` passing and the browser open at `/`.
- No agent is named `Verify Bot`.
- A thread is open, if the run has one, so that the recipe also covers leaving it. Click its
  button in `navigation: Threads` first.

- **Open the window.** Run `$V browser click --role button --name "New agent"`. A
  `dialog: New agent` appears, with the `Name` and `Instructions` textboxes and a
  `Create agent` button.
- **Create.** Run `$V browser fill --role textbox --name Name --value "Verify Bot"`, then
  `$V browser fill --role textbox --name Instructions --value "Answer in one line."`, then
  `$V browser click --role button --name "Create agent"`. The dialog becomes
  `dialog: Verify Bot settings`, and the sidebar has `button: Verify Bot` and
  `button: Edit Verify Bot`.
- **See the sections.** Take a snapshot. `navigation: Agent sections` lists `Profile`,
  `Scheduled tasks`, `Memory`, `Tools`, `Connections`, and `Artifacts`.
- **Close and select.** Run `$V browser click --role button --name "Close agent settings"`.
  Any thread that was open closes. The main view's heading reads `Verify Bot`, the address is
  `/`, and the thread list says `No threads with Verify Bot yet.`
- **Proof.** Save a snapshot to `evidence/agents/created.aria.txt`. Then read the second view:
  `cat "$STAF_VERIFY_RUN/home/people/default/agents/verify-bot/AGENTS.md"` prints
  `Answer in one line.`, and `agent.json` in that folder has `"name": "Verify Bot"`.
- **Delete.** Run `$V browser click --role button --name "Edit Verify Bot"`, then
  `$V browser click --role button --name Delete --dialog accept`. The output shows
  `dialog (confirm): Delete Verify Bot? Its workspace moves to Staf's trash folder.` The
  `verify-bot` folder leaves `people/default/agents/`, and a folder named
  `default-verify-bot-<time>` appears in `$STAF_VERIFY_RUN/home/trash/agents/`.

## Gotchas

- The id comes from the name, so `Verify Bot` becomes `verify-bot`. A second agent with the same
  name becomes `verify-bot-2`.
- The Default model picker shows "ChatGPT could not list its models. Not signed in." because the
  real Codex adapter has no sign-in in the run's home. That is expected under the fake harness.
- Deleting an agent opens a native confirmation. Pass `--dialog accept`.
