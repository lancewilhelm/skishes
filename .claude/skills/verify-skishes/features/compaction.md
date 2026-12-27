# Compaction

When an agent's feed fills its model context, Skishes writes a summary and starts the feed's next
turn in a fresh session, from the summary and the most recent messages. The feed shows an
`Earlier messages summarized` divider that opens to the summary, and every message stays. The
host owner sets the budget under Settings → Defaults. With chat context stats enabled,
the **Context** control shows the last reply's context usage. On the fake harness, each
character that a session sends or receives counts as one token, and the summary reads
`**Fake summary** of N characters of conversation.`

## Sub-features

- `compaction-settings` shows Settings → Defaults to the host owner, with the
  `Summarize older messages for the model` switch, the share of the window, and the token budget, and saves them.
- `compaction-auto` compacts the feed after a turn that resumed its session and passed the
  budget. A new session's first turn never compacts.
- `compaction-divider` shows `Earlier messages summarized`, which opens to the summary text.
- `compaction-next-turn` starts the next turn in a new session whose input begins with
  `[Skishes: this conversation continues in a new session.` and holds `<summary>` and the recent
  messages.
- `compaction-context-usage` shows the last reply's context count in the feed
  and clears it when compaction starts a new session.
- `context-composition` shows what filled the last request as a bar and a table, with a `Summary`
  row after compaction.

## How to get to it (user POV)

- `Settings` (the gear at the bottom of the sidebar) → `Defaults`. Its feed options show to the host owner only.
- Send messages in a feed until its context passes the budget.
- Turn on **Chat context stats** in **Settings → Labs**, then open **Context** below the feed's message box.

## Driving it with skishes-verify

Preconditions:

- Baseline state, with `$V doctor` passing and the browser open at `/`.
- Load the run's address with `. "$SKISHES_VERIFY_RUN/state.env"` for the second views.

- **Lower the budget.** Run `$V browser click --role button --name Settings`, then
  `$V browser click --role button --name Defaults`. The pane has `heading: Conversations`,
  `switch: Summarize older messages for the model`, and two spin buttons that read `60` and `100000`. Run
  `$V browser fill --role spinbutton --name "Summarize at this many tokens if the window is unknown" --value 1000`,
  then `$V browser click --role button --name Save`, then `$V browser wait --text "Saved."`.
  Press `Escape`. Second view: `sqlite3 "$SKISHES_VERIFY_RUN/home/skishes.db" "select value from host_settings"`
  prints `{"enabled":true,"percent":60,"fallbackTokens":1000}`.
- **Pass the budget.** Turn on **Chat context stats** in **Settings → Labs**. Send
  `verify compact one` in the feed and wait for `verify compact one**`. The first turn
  starts the session, so no divider shows. Open **Context** and check that it shows the
  first reply's context count. Close it with Escape. Send `verify compact two` and wait
  for `Earlier messages summarized`. Open **Context** and check that the old count is gone.
  Second view:
  `sqlite3 "$SKISHES_VERIFY_RUN/home/skishes.db" "select session_id is null, memory_snapshot is null from threads where source='feed'"`
  prints `1|1`. The agent row's name still ends with the answer, not the summary.
- **Read the summary.** Run `$V browser click --role button --name "Earlier messages summarized"`
  and `$V browser wait --text "Fake summary"`. Save a screenshot.
- **Next turn.** Send `verify compact three` and wait for `verify compact three**`. The answer
  echoes `[Skishes: this conversation continues in a new session. Here is Skishes' summary`, then the
  summary, `<conversation>`, and the feed's context. No new divider follows, even though this
  turn is past 1,000: a new session's first turn never compacts.
- **See what filled the request.** Open **Context**. Under `What filled the request`, the table has
  the row headers `Instructions`, `Tool definitions`, `Conversation`, `Summary`, and
  `New message`. The four groups add up to **Input tokens**. The fake reports one input token for
  each character of its input and calls no tools, so use real mode to see `Loaded on request` and
  `Tool calls and results` with real counts.

## Gotchas

- The fake harness counts characters as tokens and echoes its whole input, so each feed turn adds
  about 800 to 1,800. Use a budget of 1,000, the smallest that Settings accepts, to compact within
  two turns.
- The first turn in a session never compacts. After a restart or a new agent, send two messages.
- Compaction runs after the answer finishes. Wait for the divider instead of checking at once.
- Settings → Defaults hides the feed options from members, and their API answers members with HTTP 403.
