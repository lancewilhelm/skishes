# Compaction

When an agent's feed fills its model context, Staf writes a summary and starts the feed's next
turn in a fresh session, from the summary and the most recent messages. The feed shows an
`Earlier messages summarized` divider that opens to the summary, and every message stays. The
host owner sets the budget under Settings → Conversations. Anyone can press `Start fresh` in the
feed's ⋯ menu to compact sooner. On the fake harness, each character that a session sends or
receives counts as one token, and the summary reads `**Fake summary** of N characters of
conversation.`

## Sub-features

- `compaction-settings` shows Settings → Conversations to the host owner, with the
  `Compact long feeds` switch, the share of the window, and the token budget, and saves them.
- `compaction-auto` compacts the feed after a turn that resumed its session and passed the
  budget. A new session's first turn never compacts.
- `compaction-divider` shows `Earlier messages summarized`, which opens to the summary text.
- `compaction-next-turn` starts the next turn in a new session whose input begins with
  `[Staf: this conversation continues in a new session.` and holds `<summary>` and the recent
  messages.
- `compaction-start-fresh` compacts on request from the feed's ⋯ menu, after a confirm dialog.
  The menu item is disabled when the newest message is already a summary.

## How to get to it (user POV)

- `Owner` → `Settings` → `Conversations` (host owner only).
- Send messages in a feed until its context passes the budget.
- `More actions for <agent>'s feed` → `Start fresh` → `Start fresh` in `dialog: Start fresh?`.

## Driving it with staf-verify

Preconditions:

- Baseline state, with `$V doctor` passing and the browser open at `/`.
- Load the run's address with `. "$STAF_VERIFY_RUN/state.env"` for the second views.

- **Lower the budget.** Run `$V browser click --role button --name Owner`, then
  `$V browser click --role menuitem --name Settings`, then
  `$V browser click --role button --name Conversations`. The pane has `heading: Conversations`,
  `switch: Compact long feeds`, and two spin buttons that read `60` and `100000`. Run
  `$V browser fill --role spinbutton --name "Tokens to compact at when Staf does not know the window" --value 1000`,
  then `$V browser click --role button --name Save`, then `$V browser wait --text "Saved."`.
  Press `Escape`. Second view: `sqlite3 "$STAF_VERIFY_RUN/home/staf.db" "select value from host_settings"`
  prints `{"enabled":true,"percent":60,"fallbackTokens":1000}`.
- **Pass the budget.** Send `verify compact one` in the feed and wait for
  `verify compact one**`. The first turn starts the session and stays under 1,000 (about 860), so no
  divider shows. Send `verify compact two` and wait for `Earlier messages summarized`. Second view:
  `sqlite3 "$STAF_VERIFY_RUN/home/staf.db" "select session_id is null, memory_snapshot is null from threads where source='feed'"`
  prints `1|1`. The agent row's name still ends with the answer, not the summary.
- **Read the summary.** Run `$V browser click --role button --name "Earlier messages summarized"`
  and `$V browser wait --text "Fake summary"`. Save a screenshot.
- **Next turn.** Send `verify compact three` and wait for `verify compact three**`. The answer
  echoes `[Staf: this conversation continues in a new session. Here is Staf's summary`, then the
  summary, `<conversation>`, and the feed's context. No new divider follows, even though this
  turn is past 1,000: a new session's first turn never compacts.
- **Start fresh.** Run `$V browser click --role button --name "More actions for Staf's feed"`,
  then `$V browser click --role menuitem --name "Start fresh"`. The snapshot has
  `dialog: Start fresh?`. Run `$V browser click --role button --name "Start fresh"`. A new
  divider shows at the bottom. Open the menu again: `$V browser eval` on
  `[...document.querySelectorAll("[role=menuitem]")].map(b => b.disabled)` prints `[true]`.

## Gotchas

- The fake harness counts characters as tokens and echoes its whole input, so each feed turn adds
  about 800 to 1,800. Use a budget of 1,000, the smallest that Settings accepts, to compact within
  two turns.
- The first turn in a session never compacts. After a restart or a new agent, send two messages.
- Compaction runs after the answer finishes. Wait for the divider instead of checking at once.
- Settings → Conversations is hidden from members, and its API answers them with HTTP 403.
