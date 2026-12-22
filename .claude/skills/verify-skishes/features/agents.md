# Agents

A person creates agents, each with a name and instructions, and edits them in the agent's
settings window. Each agent has its own feed, its own threads, and its own folder, and its
instructions are saved in that folder's `AGENTS.md`. Choosing an agent in the sidebar opens its
feed.

## Sub-features

- `agents-create` creates an agent from the `New Skish` window and opens its feed and settings.
- `agents-select` chooses an agent in the sidebar, which opens its feed at `/a/<agent id>`.
- `agents-empty` shows a new agent's empty feed and its empty Threads tab.
- `agents-edit` changes an agent's name or instructions under Profile.
- `agents-sections` opens the Profile, Scheduled tasks, Memory, Tools, Connections, and Artifacts sections.
- `agents-models` changes the default model in Settings → Models (`/settings/models`), which every
  agent that follows it uses at once. The seeded `Skish` has its own model until `Move all to the
  default model`, and `Undo` returns it.
- `agents-delete` deletes any agent, after Skishes' confirm dialog, and opens the next agent's feed.
  Deleting the last agent opens the first-run walkthrough, which [Onboarding](./onboarding.md) covers.

## How to get to it (user POV)

- The `New Skish` button next to `Search` at the top of the sidebar.
- The agent's row in `navigation: Agents`. Its name joins the agent's name, the time of its
  feed's latest message, and that message, such as `Skish now You: verify ping one`.
- The agent's name and avatar in the header form the `Edit <name>` button.
- The `Delete` button at the bottom of an agent's Profile section. Every agent has one.

## Driving it with skishes-verify

Preconditions:

- Baseline state, with `$V doctor` passing and the browser open at `/`.
- No agent is named `Verify Bot`.

- **Open the window.** Run `$V browser click --role button --name "New Skish"`. A
  `dialog: New agent` appears, with the `Name` and `Instructions` textboxes and a
  `Create Skish` button.
- **Create.** Run `$V browser fill --role textbox --name Name --value "Verify Bot"`, then
  `$V browser fill --role textbox --name Instructions --value "Answer in one line."`, then
  `$V browser click --role button --name "Create Skish"`. The dialog becomes
  `dialog: Verify Bot settings`, and `$V browser eval 'location.pathname'` prints
  `/a/verify-bot`. The sidebar has a `Verify Bot` row and
  `group: Verify Bot's open threads` with `button: All threads · 0`.
- **See the sections.** Take a snapshot. `navigation: Agent sections` lists `Profile`,
  `Scheduled tasks`, `Memory`, `Tools`, `Connections`, and `Artifacts`.
- **Close.** Run `$V browser click --role button --name "Close Skish settings"`. The agent's
  empty feed stays open. The header has `heading: Verify Bot` with `button: Edit Verify Bot`
  and `tablist: Verify Bot` with `tab: Feed`, `tab: Threads`, and `tab: Pages`. The page
  shows `heading: Verify Bot` again above the `Message` box.
- **Reopen Profile.** Run `$V browser click --role button --name "Edit Verify Bot"`.
  The `dialog: Verify Bot settings` opens on `Profile`. Close the dialog.
- **Empty Threads tab.** Run `$V browser click --role tab --name Threads`, then
  `$V browser wait --text "A message below starts a thread with Verify Bot."` under the heading `No threads yet`. The
  address is `/a/verify-bot/threads`, and the header has `button: New thread`.
- **Select another agent.** Take a snapshot and read the `Skish` row's name, such as
  `Skish No messages yet` or `Skish now You said: …`. Click it with `--role button --name "<that name>"`. The address is
  `/a/default`, and the header's heading reads `Skish`.
- **Proof.** Save a snapshot to `evidence/agents/created.aria.txt`. Then read the second view:
  `cat "$SKISHES_VERIFY_RUN/home/people/default/agents/verify-bot/AGENTS.md"` prints
  `Answer in one line.`, and `agent.json` in that folder has `"name": "Verify Bot"`.
- **Delete.** Select the `Verify Bot` row in the sidebar, then run
  `$V browser click --role button --name "Edit Verify Bot"` and
  `$V browser click --role button --name Delete`. Skishes' confirm dialog opens. Its name is
  `Delete Verify Bot?`, because the agent has no threads (its feed does not count), and its text
  says `Its workspace moves to Skishes' trash folder.` Run
  `$V browser click --role button --name Delete` again to confirm. The `Verify Bot` row leaves
  the sidebar. The `verify-bot` folder leaves `people/default/agents/`, and a folder named
  `default-verify-bot-<time>` appears in `$SKISHES_VERIFY_RUN/home/trash/agents/`.

## Gotchas

- The id comes from the name, so `Verify Bot` becomes `verify-bot`. A second agent with the same
  name becomes `verify-bot-2`.
- An agent row's name changes with its feed's latest message. While the feed is empty, the row
  names the newest thread, such as `Skish now verify ping one`, or reads `<name> No messages yet`
  when there is none. After a message, it reads `<name> now You: <message>` and then the start
  of the answer. Take a fresh snapshot before you click a row.
- The delete dialog does not count the agent's feed. An agent with no other threads shows
  `Delete <name>?`, and one with threads shows `Delete <name> and its <n> threads?`.
- The Default model picker shows "ChatGPT could not list its models. Not signed in." because the
  ChatGPT provider has no sign-in in the run's home. That is expected under the fake harness.
- While the confirm dialog is open, the page behind it is inert, so the second
  `--role button --name Delete` click reaches the dialog, not the Profile section's button.
