# Feeds

Each agent has one ongoing conversation, its feed, which opens when a person opens Skishes or
chooses the agent in the sidebar. The feed is a chat, and it also collects the agent's updates as
cards: a report card for each scheduled run that reports or fails, and a one-line notice for each
new Discord or Slack thread. A message in the feed runs a turn in the feed and creates no thread.
Before the person's message, each feed turn gives the model Skishes' context: the cards since the
agent's last answer and the person's open threads with the agent. The header's `Feed` and
`Threads` tabs switch between the feed and the agent's threads.

## Sub-features

- `feed-open` shows the default agent's feed when Skishes opens, with the agent's name, the `Feed`
  and `Threads` tabs, and a `Message` box.
- `feed-send` sends a message in the feed. The answer streams into the feed, and no thread is made.
- `feed-context` puts Skishes' context block, with the open threads, before the person's message
  in each feed turn, and stores the message as the person typed it.
- `feed-tabs` switches between `tab: Feed` (`/a/<agent id>`) and `tab: Threads`
  (`/a/<agent id>/threads`).
- `feed-report-card` posts a card for a scheduled run that reports, with `Open run`. Hovering
  the card shows `Add reaction` and `Copy message`. A reaction shows as
  `button: Remove your reaction <emoji>` and reaches the feed's next turn.
- `feed-failed-card` posts a card that says `This run failed.` for a run that fails for good.
- `feed-new` shows a blue dot named `New` on the agent's row when a report or an answer arrives while
  another conversation is open. Opening the feed clears the dot and shows a `separator` such as
  `1 new since 8:02 AM` above the first new message.
- `feed-sidebar` shows the agent's row, its open threads, and `All threads · N` in the sidebar.
- `feed-bot-notice` posts `You started <title> on Discord` for a new bot thread. The
  [Discord and Slack recipe](./messaging.md) drives it.

## How to get to it (user POV)

- Open Skishes. A fresh browser lands on `/`, which shows the default agent's feed.
- Choose an agent's row in the sidebar's `navigation: Agents`, which opens `/a/<agent id>`.
- `tab: Feed` in the agent's header, or `Back to <agent>` in a thread's header.
- A scheduled task's run, which posts the report card. Choose `Edit <agent>` in the
  header, then `Scheduled tasks` and `New task`. The task card's `Run now` runs it at once.
- `skishes threads` lists each feed that was opened, titled `Feed`.

## Driving it with skishes-verify

Preconditions:

- Baseline state, with `$V doctor` passing and the browser open at `/`.
- The `default` agent has no threads other than its feed, and no scheduled tasks.
- For the API reads, load the run's address with `. "$SKISHES_VERIFY_RUN/state.env"`, which sets
  `SKISHES_BASE_URL`.

- **See the empty feed.** `$V browser eval 'location.pathname'` prints `/`. Run
  `$V browser snapshot --path "$SKISHES_VERIFY_RUN/evidence/feeds/empty.aria.txt"`. The `banner`
  has `heading: Skishes` with `button: Edit Skishes` and `tablist: Skishes` with `tab: Feed`,
  `tab: Threads`, and `tab: Apps`. The page shows `heading: Skishes` again above
  `textbox: Message`. The sidebar has `button: Search`,
  `button: New agent`, and `navigation: Agents` with the agent row
  `button: Skishes No messages yet` and
  `group: Skishes' open threads` with only `button: All threads · 0`. The You page button
  `button: Owner` and `button: Settings` are at the bottom. `$V cli threads` lists one line, titled `Feed`.
- **Send in the feed.** Run `$V browser fill --role textbox --name Message --value "verify feed one"`,
  then `$V browser press Enter`, then `$V browser wait --text "this is your feed"`, then
  `$V browser wait-role --role button --name "Stop the answer" --gone --timeout 30000`. The answer
  echoes Skishes' context, which starts with `[Skishes: this is your feed, your ongoing conversation
  with the person.`, says `The person has no other open threads with you.`, and then has
  `[The person's message follows.]` and `verify feed one`. The address is still `/`, the group
  still has only `All threads · 0`, and `$V cli threads` still lists only `Feed`. Second view:
  `curl -s "$SKISHES_BASE_URL/api/agents/default/feed" | jq -r '.messages[] | select(.role == "user") | .text'`
  prints `verify feed one`, exactly as typed.
- **See an open thread in the context.** Run
  `$V browser click --role tab --name Threads`, then
  `$V browser click --role button --name "New thread"`. Fill `Message` with
  `verify thread one`, press Enter, and run `$V browser wait --text "You said: verify thread one"`.
  The group has `button: verify thread one now` and `button: All threads · 1`. Run
  `$V browser click --role button --name "Back to Skishes"`. The address is `/a/default`, and the
  feed still shows the first turn. Send `verify feed two` in the feed the same way, and wait for
  `Stop the answer` to go away. Second view:
  `curl -s "$SKISHES_BASE_URL/api/agents/default/feed" | jq -r '.messages[-1].text'` contains
  `<open-threads>` and a line that starts with `- "verify thread one" (thread <id>), started in Skishes`.
- **Switch tabs.** Run `$V browser click --role tab --name Threads`. The address is
  `/a/default/threads`, and the tab lists `heading: Open · 1` with the `verify thread one` row.
  The feed is not listed. Run `$V browser click --role tab --name Feed`. The address is
  `/a/default`, and both feed turns show.
- **Make a report card.** Run `$V browser click --role button --name "Edit Skishes"`, then
  `$V browser click --role button --name "Scheduled tasks"`, then
  `$V browser click --role button --name "New task"`. Fill
  `--role textbox --name Name` with `Daily brief`, click `--role radio --name "Every N…"`, fill
  `--role spinbutton --name "Interval count"` with `5`, run
  `$V browser select --role combobox --name "Interval unit" --value minutes`, and fill
  `--role textbox --name Prompt` with `verify report one`. Leave `Report only when needed`
  unchecked. Click `--role button --name "Create task"`, run `$V browser wait --text "Every 5 minutes"`,
  then click `--role button --name "Run now"`. The window closes, and the run's thread opens at
  `/t/<run id>` with `image: Scheduled run` and `heading: Daily brief · <date>` in the header. Run
  `$V browser wait --text "You said: verify report one"`, then click
  `--role button --name "Back to Skishes"`.
- **See the card.** The feed ends with a card titled `Daily brief · <date>` and the summary
  `You said: verify report one`, with `button: Open run` and no `Settle`. Save a snapshot and
  a screenshot to `evidence/feeds/report-card.*`. The group does not list the run, and it reads
  `All threads · 2`.
- **Open the run.** Click `--role button --name "Open run"`. The address is `/t/<run id>`, the
  same thread as before. Click `--role button --name "Back to Skishes"`.
- **React to the card.** Run `$V browser hover --role button --name "Open run"`, click
  `--role button --name "Add reaction"`, then `--role button --name "React 👍"`. The card shows
  `button: Remove your reaction 👍`. Send a message in the feed. The feed's last answer echoes
  `the person reacted 👍 to your scheduled report "Daily brief · <date>"`. On the Threads tab,
  `region: Scheduled runs` holds a collapsed `DisclosureTriangle: Daily brief 1 thread <time>`.
- **See a failed card.** Run `$V restart SKISHES_FAKE_FAIL="The fake model is unavailable (verify feed)."`,
  then `$V browser open /`. Open `Edit Skishes` → `Scheduled tasks` again and click
  `--role button --name "Run now"`. When the run's thread opens, click
  `--role button --name "Back to Skishes"`, then run `$V browser wait --text "This run failed."`.
  The new card shows `This run failed.` and `The fake model is unavailable (verify feed).`, with
  its own `Open run`. Save a snapshot to `evidence/feeds/failed-card.aria.txt`. Then
  run `$V restart` with no settings, so later turns work again.
- **Proof.** Run `$V cli threads`. It lists `Feed`, `verify thread one`, and two
  `Daily brief · <date>` threads. Then run
  `curl -s "$SKISHES_BASE_URL/api/agents/default/feed" | jq -c '[.messages[] | select(.role == "card") | .card.outcome]'`.
  It prints `["reported","failed"]`.

## Gotchas

- On the fake harness, a feed answer echoes the whole model input, so it starts with Skishes'
  context block, not the person's words. `You said: verify feed one` never appears as one
  phrase. Wait for `this is your feed`, or for `Stop the answer` to go away. The block is long,
  and the fake waits 40 ms per word, so a feed turn takes a few seconds.
- A message typed in the feed goes to the feed. In the Threads tab, use `New thread` or send a
  message to make a thread.
- The feed is not in the sidebar's open threads, the Threads tab, or `All threads · N`. It has no
  ⋯ menu, so it cannot be renamed, settled, or deleted. `skishes threads` lists it as `Feed`, and an
  agent's delete dialog counts it as a thread.
- Each report card has its own `Open run`. Once the feed has two cards, add `--nth 1` for the
  newer one.
- With `Report only when needed` checked, `Run now` does not open the run's thread, and a run
  that has nothing to report posts no card. Leave it unchecked in this recipe.
- A scheduled run's thread is hidden from the sidebar's open threads unless it waits for the
  person. It is still on the Threads tab and in `All threads · N`.
- The agent row's name changes with the feed's latest message. It reads `Skish <time> You: verify
  feed one` while a turn runs, then the start of the answer, such as `Skish now You said: …`.
  A posted card becomes the preview too. Take a fresh snapshot before you click a row.
- `SKISHES_FAKE_FAIL` lasts until the next `restart`. Restart without it before you run other
  recipes in the same run.
