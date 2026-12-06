# Threads

A person sees their conversations in the sidebar, grouped by day, and can open, rename, or delete one.
The CLI lists the same conversations.

## Sub-features

- `threads-list` lists threads in the sidebar under a day heading, and with `staf threads`.
- `threads-open` opens a thread from the sidebar and shows its messages.
- `threads-rename` changes a thread's title in the sidebar and the CLI.
- `threads-all-agents` toggles between one agent's threads and every agent's threads.
- `threads-delete` deletes a thread after a confirmation.
- `threads-inbox` settles a thread and moves it back to the Inbox, in Inbox mode.

## How to get to it (user POV)

- The sidebar's `Threads` section (or `Inbox`, in Inbox mode).
- The `All agents` toggle in that section, shown when there is more than one agent. Choose it
  again to return to the selected agent's threads.
- Settings → Appearance → `Sidebar mode`, which switches between Thread list and Inbox.
- In Inbox mode, the `Settle "<title>"` button on each thread, the `Settled <n>` section, and
  `Move "<title>" to Inbox` inside it.
- The `Rename "<title>"` and `Delete "<title>"` buttons next to each thread.
- `staf threads` in a terminal.

## Driving it with staf-verify

Preconditions:

- Baseline state, with `$V doctor` passing and the browser open at `/`.
- Two threads exist. Make them with `$V cli ask "thread keep"` and `$V cli ask "thread drop"`.
  Then run `$V browser open /` to load them.

- **List.** Run `$V browser snapshot --path "$STAF_VERIFY_RUN/evidence/threads/before.aria.txt"`.
  Under `navigation: Threads` there is `heading: Today`, then `button: thread drop now` and
  `button: thread keep now`, newest first. `$V cli threads` lists the same two titles.
- **Open.** Run `$V browser click --role button --name "thread keep now"`, then
  `$V browser wait --text "You said: thread keep"`. The top bar title reads `thread keep`.
- **Rename.** Click `Rename "thread keep"`, fill the `Thread title` field with
  `thread renamed`, and choose **Save**. Check that `$V cli threads` lists the new title
  and that the open conversation still contains its original messages. Rename it back
  to `thread keep` before the remaining steps.
- **Cancel delete.** Run `$V browser click --role button --name 'Delete "thread drop"'`, then
  `$V browser wait-role --role dialog --name 'Delete "thread drop"?'`. Run
  `$V browser press Escape`. The dialog closes, and `thread drop` stays in the list.
- **Delete.** Run `$V browser click --role button --name 'Delete "thread drop"'`, then
  `$V browser click --role button --name Delete`, then
  `$V browser wait-role --role button --name 'Delete "thread drop"' --gone`.
- **Proof.** Run `$V browser snapshot --path "$STAF_VERIFY_RUN/evidence/threads/after.aria.txt"`
  and `$V cli threads`. Both show only `thread keep`.
- **Inbox mode.** Run `$V browser click --role button --name Settings`, then
  `$V browser click --role button --name Appearance`, then
  `$V browser click --role radio --name "Inbox Unaddressed threads stay up top in your Inbox; Working and Settled sit at the bottom"`,
  then `$V browser click --role button --name "Close settings"`. The sidebar section becomes
  `navigation: Inbox`, and the row has `button: Settle "thread keep"`.
- **Settle.** Run `$V browser click --role button --name 'Settle "thread keep"'`, then
  `$V browser wait-role --role button --name "Settled 1"`. The thread leaves the Inbox, which
  reads `Inbox is clear.` when no other thread is waiting. Run
  `$V browser click --role button --name "Settled 1"`. The row has
  `button: Move "thread keep" to Inbox`. Choose it, and `Settle "thread keep"` is back.

## Gotchas

- A confirm dialog that is left open makes the rest of the page inert for every later command.
  Answer it with **Delete**, **Cancel**, or Escape before you go on.
- When there is more than one agent, the list shows only the selected agent's threads, with
  "No threads with <name> yet." when it has none. Choose `All agents` to see the rest. In that
  view, each row's name also includes the agent's name, such as `seed thread Staf now`.
- A row's name ends with its age, such as `now`, which becomes `1m` after a minute.
- A fresh home starts in Thread list mode. Inbox mode has no day headings, and its heading reads
  `INBOX` instead of `THREADS`. The sidebar mode is saved on the host, so it lasts for the rest of
  the run and affects later journeys.
