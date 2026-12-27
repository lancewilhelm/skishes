# Threads

Every conversation other than the feed is a thread under one agent. The sidebar lists the current
agent's open threads under its row, and `All threads · N` opens the agent's Threads tab, which
lists every thread, open and settled, with a search box. Each row's ⋯ menu renames, settles,
moves back to open, or deletes the thread. The CLI lists the same threads.

## Sub-features

- `threads-sidebar` lists the current agent's open threads, newest first, under its row, at most
  eight, with `All threads · N` below them.
- `threads-open` opens a thread from the sidebar and shows its messages, its title, and a way
  back to the agent.
- `threads-rename` changes a thread's title in the `Rename thread` dialog, which the CLI then lists.
- `threads-focus` puts the cursor in the message box when a feed or a thread opens, also when it
  is the one that already shows. A touch phone leaves the keyboard closed.
- `threads-settle` settles a thread, which leaves the sidebar and moves to the Threads tab's
  Settled group, and `Move back to open` reverses it.
- `threads-pin` keeps a thread under its agent's row in the sidebar and the phone's roster, from the
  `Pin thread` button in its header or its ⋯ menu. `Hide <agent>'s threads` folds them, and the
  folded row shows the count. Settling a thread unpins it. The Threads tab lists pinned threads
  under `Pinned · n`, above `Open · n`, and not again in another section.
- `threads-tab` lists the agent's threads under `Open · n` and `Settled · n`, with where each one
  started, and its search box filters them by title.
- `threads-tab-new` starts a new thread from the header's `New thread` button or the Threads
  tab's message box.
- `threads-delete` deletes a thread after Skishes' confirm dialog.
- `threads-cli` lists every thread, and each agent's feed, with `skishes threads`.
- `threads-agent-pair` keeps one shared conversation for each pair of agents, listed under
  `Other Skishes` in both agents' Threads tabs. The person can write in it, which gives it a
  row below the agents in the sidebar and the phone's roster.
- `threads-group` holds three to six agents with a lead, from **New group** in the sidebar's or
  the roster's **+** menu. Mentions, `@everyone`, the pause, and **Keep going** decide who
  answers. Its row always follows all the agents.
- `threads-time-lines` shows a centered date and time above the first message, a new day, and a
  message after a pause of more than an hour.
- `threads-temporary` starts a temporary chat from the `Temporary` button under a new thread's
  message box. It never lists, stripes the header, and is deleted
  when the person leaves it.

## How to get to it (user POV)

- The `group: <agent>'s open threads` under the current agent's row in the sidebar's
  `navigation: Agents`. Choosing another agent's row shows that agent's threads instead.
- `All threads · N` below that group, or the header's `tab: Threads`. Both open
  `/a/<agent id>/threads`. N counts every thread except the feed, settled ones included.
- The `More actions for "<title>"` button on each row, in the sidebar and in the Threads tab. It
  opens `menu: Actions for "<title>"` with `Pin thread` (or `Unpin thread`), `Rename`, `Settle` (or
  `Move back to open` on a settled thread), and `Delete`. On a touch screen, a long press on the
  row also opens it.
- The `New thread` button in the Threads header, and the search and message boxes below it.
- `skishes threads` in a terminal.

## Driving it with skishes-verify

Preconditions:

- Baseline state, with `$V doctor` passing and the browser open at `/`.
- Two threads exist. Make them with `$V cli ask "thread keep"` and `$V cli ask "thread drop"`.
  Then run `$V browser open /` to load them.

- **List.** Run `$V browser snapshot --path "$SKISHES_VERIFY_RUN/evidence/threads/before.aria.txt"`.
  Under `navigation: Agents` there is `heading: AGENTS`, the `Skish` row, and
  `group: Skishes' open threads` with `button: thread drop now` and `button: thread keep now`,
  newest first, and then `button: All threads · 2`. `$V cli threads` lists `thread drop`,
  `thread keep`, and `Feed`.
- **Open.** Run `$V browser click --role button --name "thread keep now"`, then
  `$V browser wait --text "You said: thread keep"`. The address is `/t/<thread id>`. The header
  has `button: Back to Skishes` and `heading: thread keep`.
- **Rename.** Run `$V browser click --role button --name 'More actions for "thread keep"'`, then
  `$V browser click --role menuitem --name Rename`. A `dialog: Rename thread` opens with
  `textbox: Thread title`, `Cancel`, and `Save`. Run
  `$V browser fill --role textbox --name "Thread title" --value "thread renamed"`, then
  `$V browser click --role button --name Save`. `$V cli threads` lists `thread renamed`, and the
  open thread still shows its first message. Rename it back to `thread keep` the same way.
- **Settle.** Run `$V browser click --role button --name 'More actions for "thread keep"'`, then
  `$V browser click --role menuitem --name Settle`, then
  `$V browser wait-role --role button --name "thread keep now" --gone`. The row leaves the
  sidebar, `All threads · 2` stays, and the open thread's header shows a `Settled` tag.
- **Pin.** Open a thread and run `$V browser click --role button --name "Pin thread"`. The button
  becomes `Unpin thread`, and the agent's row gets `button: Hide Skish's threads`. Turn off
  **Show open threads in the sidebar** first to see only pinned threads, in
  `group: Skish's pinned threads`. Click `Hide Skish's threads`: the group leaves, the button
  becomes `Show Skish's threads`, and a reload keeps it folded. `/api/threads` shows `pinnedAt`
  on the thread. The Threads tab shows `heading: Pinned · 1` above `Open · n`. Click `Unpin thread`
  to undo it, and the thread goes back under `Open · n`.
- **Threads tab.** Run `$V browser click --role button --name "All threads · 2"`. The address is
  `/a/default/threads`, and `tab: Threads` is selected. Take a snapshot. It has
  `searchbox: Search Skishes' threads`, `heading: Open · 1` with the `thread drop` row, and
  `heading: Settled · 1` with the `thread keep` row. Each row's name adds where it started,
  such as `thread drop Started in Skishes now`.
- **Move back to open.** Run `$V browser click --role button --name 'More actions for "thread keep"'`,
  then `$V browser click --role menuitem --name "Move back to open"`. The tab shows `Open · 2`,
  and `button: thread keep now` is back in the sidebar.
- **Search.** Run `$V browser fill --role searchbox --name "Search Skishes' threads" --value drop`.
  Only the `thread drop` row remains. Fill it with `nomatch`, and the tab reads
  `No threads match “nomatch”.` The next step does not depend on the search.
- **Start a thread from the tab.** Run
  `$V browser click --role tab --name Feed`, then `$V browser click --role tab --name Threads`.
  Check that the tabs stay in the same place. Run
  `$V browser click --role button --name "New thread"`, wait for `New thread with Skishes`, then
  run `$V browser fill --role textbox --name Message --value "thread from tab"` and
  `$V browser press Enter`, then `$V browser wait --text "You said: thread from tab"`. The
  address is `/t/<new thread id>`, and the sidebar has `button: thread from tab now` and
  `button: All threads · 3`.
- **Cancel delete.** Run `$V browser click --role button --name 'More actions for "thread drop"'`,
  then `$V browser click --role menuitem --name Delete`, then
  `$V browser wait-role --role dialog --name 'Delete "thread drop"?'`. Run
  `$V browser press Escape`. The dialog closes, and `thread drop` stays in the list.
- **Delete.** Open the same menu, choose `menuitem: Delete` again, then run
  `$V browser click --role button --name Delete`, then
  `$V browser wait-role --role button --name 'More actions for "thread drop"' --gone`.
- **Proof.** Run `$V browser snapshot --path "$SKISHES_VERIFY_RUN/evidence/threads/after.aria.txt"`
  and `$V cli threads`. Both show `thread keep` and `thread from tab`, and the CLI also lists
  `Feed`. Neither shows `thread drop`.

### Conversations between agents and time lines

- **Setup.** Create a second agent named `Nora Quinn` (see [Agents](./agents.md)), whose id is
  `nora-quinn`. Run `$V cli memory limits --agent default --nudge 0` and the same for
  `nora-quinn`.
- **Both directions share one thread.** Run
  `$V cli ask --agent default 'fake message_agent {"agentId":"nora-quinn","message":"pair one"}'`,
  then
  `$V cli ask --agent nora-quinn 'fake message_agent {"agentId":"default","message":"pair two"}'`.
  `curl -s "$SKISHES_BASE_URL/api/threads" | jq '[.[] | select(.source=="agent")]'`
  lists one thread, titled `Skish and Nora Quinn`, with `agentId` `nora-quinn` and
  `memberIds` `["default","nora-quinn"]`.
- **Open it.** Open `/a/default/threads`. Under `heading: Other Skishes` there is a `Nora Quinn`
  row, described as `Messages between Skishes`. Click it. The header reads
  `Skish and Nora Quinn`, both agents' messages show their names, the first message has a
  `Today <time>` line above it, and the message box reads `Message Skish and Nora Quinn`.
- **Write in it.** Send `plain question`, then `@Skish second question`, then
  `@Skish and @Nora Quinn third question`. Press Escape before Enter to close the mention list.
  `curl -s "$SKISHES_BASE_URL/api/threads/<id>" | jq -c '.messages[]|[.role,.fromAgentId]'`
  shows that the agent that wrote last answers the first, `default` answers the second, and
  both answer the third.
- **Its row.** The sidebar now has `button: Skish and Nora Quinn …` after a separator, below
  every agent. Its ⋯ menu has `Settle` and `Delete`, and no pin. Choose `Settle`: the row goes
  away, and it stays away when you run the first `ask` again. It comes back after you write in
  the conversation.
- **Notices open it.** In Skish's feed, `button: Open the conversation with Nora Quinn` in the
  `Message from Nora Quinn` notice opens the same thread, and the view stays under Skish.
- **Proof.** Save a screenshot of the Threads tab and of the shared thread under
  `$SKISHES_VERIFY_RUN/evidence/threads/`.

### A thread that an agent starts

- Send `fake start_thread {"title":"Trains","message":"Compare the night trains"}` in the feed.
  The answer is `The thread is ready:` with `link: Trains`. Click it. The address is `/t/<id>`, and
  the thread opens with the collapsed `button: Started by Skish · Brief` above the first answer.
  Click the button: the brief shows. Reply: the answer is an ordinary one.
- The same message in a Discord conversation answers that a thread can start only in the Skishes app.

### Group chats

- **Setup.** Create two more agents named `Atlas` and `Paper` next to `Skish`, and set
  `$V cli memory limits --agent <id> --nudge 0` for all three.
- **Start one.** Click `button: New Skish or group`, then `menuitem: New group`. The dialog
  reads `Choose at least two Skishes.` Choose two, and its button becomes
  `Open conversation`. Choose the third, and it becomes `Start group`, with `Lead, who answers when you do not @ anyone` and a name
  field. Name it `Portland trip` with `Atlas` as the lead. Its row comes after a separator,
  below every agent.
- **Who answers.** Send `plain question`: only Atlas answers. Send `@everyone hello` (press
  Escape before Enter to close the mention list): all three answer, one after another.
- **The pause.** Send `@Atlas @Paper talk it over`. After six answers the dock reads
  `Paused after 6 replies without you`, and
  `curl -s "$SKISHES_BASE_URL/api/threads/<id>" | jq .thread.pausedAgentIds` names the agent
  that is next. Run `$V restart` and open the group again: the line is still there. Click
  `button: Keep going`: six more answers arrive, and the line comes back. Send `hold on`: the
  line goes away, and only Atlas answers.
- **Work it out.** Click `button: Work it out`, send `Plan a weekend`, and wait for `Result`.
  The goal is marked `Work it out`, and Atlas's answer is marked `Result`. Turn it on again and
  send `Plan it with @Atlas @Paper`: the status row starts with `Working it out`. Run
  `$V restart` before it ends and open the group: the dock reads `Stopped before they had a
  result`. Click `button: Keep going`, and the last answer is Atlas's and marked `Result`.
- **An agent starts one.** In Atlas's feed, send `fake start_group` as the skill describes, with
  a goal that has no @mention. The reply shows `Started a group with …`, and a second message
  follows under `Result from <name>`, which opens the group. After `$V restart
  SKISHES_FAKE_FAIL="The model is unavailable."`, a goal in the group ends with that error.
- **An agent suggests one.** In Atlas's feed, send `fake suggest_group` as the skill describes. A
  card with `button: Start group` and `button: Not now` shows under the answer. Start it: the card
  becomes `Started a group with …`, and the result follows. Send it again and choose `Not now`:
  the card goes away. Send it a third time, and the answer is `… do not suggest another one yet.`
- **Its menu.** `More actions for "Portland trip"` has `Rename` (the field is `Group name`),
  `Settle`, and `Delete`. A settled group leaves the sidebar and stays in each member's
  Threads tab.
- **A deleted agent.** Delete Atlas. The group stays, and `agentId` is now the next member.

### Temporary chat (`threads-temporary`)

- **Start it.** `$V browser open /a/default/new`, then `$V browser click --role button --name
  Temporary`. The placeholder becomes `Start a temporary chat with Skish`, the header turns
  striped (`header.temporary-head`) and reads `Temporary chat with Skish`, and the composer
  stays where it was. Send a message. The header reads `Temporary chat`, and on a desktop width
  it also says `Deleted when you leave · nothing is saved`.
- **Attach a file.** The driver has no file picker, so give the composer's input a file:
  `$V browser eval 'const i = document.querySelector("input[type=file]"); const d = new
  DataTransfer(); d.items.add(new File(["note"], "note.txt")); i.files = d.files;
  i.dispatchEvent(new Event("change", {bubbles: true})); true'`, then send.
  Before you send, a file that the browser can draw as a picture shows as a preview
  (`.composer-file.picture`), and `note.txt` shows its name and size.
- **Out of sight.** The sidebar still reads `All threads · 0` for a fresh run, the search window
  finds none of its words, and `GET /api/threads` leaves it out. In
  `$SKISHES_VERIFY_RUN/home/skishes.db`, `SELECT id FROM threads WHERE temporary = 1` lists it.
- **Leave it.** Click the agent's row. The same query returns nothing, its `messages` and
  `attachments` rows are gone, `home/attachments/<id>` is gone, and so is
  `attachments-<id>-…` in the agent's workspace. Reloading the page in a temporary chat deletes it
  the same way. `$V restart` deletes any that are left, and the host log says so.
- **Phone.** After `$V browser emulate phone`, `Send` is a tap: Enter adds a new line.

## Gotchas

- Skishes' confirm dialog makes the rest of the page inert while it is open. Answer it with
  `--role button --name Delete`, `Cancel`, or Escape before you go on. Always pass
  `--role button`, because the thread menu also has a `menuitem: Delete`.
- On the Threads tab, an open thread has two rows, one in the sidebar and one in the tab, so
  `More actions for "<title>"` matches twice. Add `--nth 1` for the tab's row, or drive the menu
  from a page that is not the Threads tab, as the delete steps do.
- A row's name ends with its age, such as `now`, which becomes `1m` after a minute. While a turn
  runs, it shows a timer instead, such as `4s`. A row also adds `Waiting for you` or
  `Memory proposals to review` when it has a status dot.
- A row for a thread that started on Discord or Slack, or from a scheduled task, starts with its
  origin, such as `Started on Discord`, because its origin icon is an `image` with that name.
  Threads that started in Skishes have no icon.
- The sidebar hides scheduled runs unless they wait for the person, and settled threads. The
  Threads tab shows them all, and `All threads · N` counts them.
- The search keeps the threads whose title contains the text, ignoring case. The search box
  shows only when the agent has at least one thread. `fill` cannot clear a field, because an
  empty `--value` inserts nothing, so fill it with new text instead.
