# Scheduled tasks

A person schedules a task for an agent in the agent's Scheduled tasks section. A task with a
workspace script and a prompt runs the script on its schedule. When the script prints
something, Skishes saves that output, keeps the run as a thread, and posts the agent's summary to the
agent's feed as a report card. When the summary fails, Skishes posts no card and retries the saved
output after a delay, also across a restart, without running the script again. A run whose
script prints nothing stays quiet and posts nothing. There is no Inbox.

## Sub-features

- `tasks-create` creates a task with a schedule, a workspace script, and a prompt.
- `tasks-quiet` finishes a run whose script prints nothing, with no thread and no agent turn.
- `tasks-report` keeps one run thread and posts one report card to the feed when the script
  prints a match.
- `tasks-retry` keeps a match whose summary failed, posts no card for the failure, and delivers
  it after a restart, in the same thread, without running the script again.
- `tasks-run-now` runs a task at once. The [feed recipe](./feeds.md) drives it with a
  prompt-only task.
- `tasks-pause`, `tasks-edit`, and `tasks-delete` use the controls on each task card. Not driven
  in this recipe.

## How to get to it (user POV)

- `Edit <agent name>` in the agent's header, then `Scheduled tasks` under Agent sections,
  then `New task`.
- Each task card's `Open last run`, `Run now`, `Edit`, `Delete`, and `Pause <name>` controls.
- The report card in the agent's feed, with `Open run` and a reaction button on hover.
- The run's thread, titled `<task name> · <date>`, on the agent's Threads tab, in the task's
  collapsed row under `Scheduled runs`. A run moves to `Open`, and to the sidebar's open threads,
  once the person writes in it or while it waits for them.
- An agent can also create tasks with its scheduling tools during a chat. That path needs a real
  harness and is not driven here.

## Driving it with skishes-verify

Preconditions:

- Baseline state, with `$V doctor` passing and the browser open at `/`.
- The `default` agent has no scheduled tasks.
- Allow a few minutes. The shortest schedule is every 1 minute (this recipe uses 5 minutes), and the first retry waits
  1 minute.

- **Open the form.** Run `$V browser click --role button --name "Edit Skishes"`, then
  `$V browser click --role button --name "Scheduled tasks"`, then
  `$V browser click --role button --name "New task"`.
- **Fill it.** Run these commands:
  - `$V browser fill --role textbox --name Name --value "Mail tracker"`
  - `$V browser click --role radio --name "Every N…"`
  - `$V browser fill --role spinbutton --name "Interval count" --value 5`
  - `$V browser select --role combobox --name "Interval unit" --value minutes`
  - `$V browser fill --role textbox --name "<script field>" --value "echo run >> runs.log; if [ ! -f seen ]; then touch seen; echo 'New mail: Your flight tomorrow (<run id>)'; fi"`,
    where `<script field>` is the field's whole accessible name, which includes its note:
    `Workspace script (optional) Command that runs inside <agent name>'s workspace with access to skishes tool. Leave Prompt empty to run only the script, or include a Prompt to wake the agent only when the script prints output.`
  - `$V browser fill --role textbox --name "Prompt (optional when a script is set)" --value "Summarize the new mail."`
- **Create.** Run `$V browser click --role button --name "Create task"`, then
  `$V browser wait --text "Every 5 minutes"`. The card shows `heading: Mail tracker`, and
  `sqlite3 -readonly "$SKISHES_VERIFY_RUN/home/skishes.db" "select schedule, next_run_at from scheduled_tasks"`
  shows `{"type":"interval","everyMinutes":5}` and a time about 5 minutes away.
- **Make summaries fail.** Run
  `$V restart SKISHES_FAKE_FAIL="The fake model is unavailable (<run id>)."` The host restarts on the
  same data and port, and every fake turn now fails with that error.
- **See the failed summary.** Wait for the scheduled time, plus up to 15 seconds. Poll
  `select status, attempts, next_attempt_at, last_error from scheduled_batches` in the same
  database until it shows `pending|1|<about 1 minute later>|The fake model is unavailable …`.
  Then run `$V browser open /`, open the Scheduled tasks section again, and run
  `$V browser wait --text "will try the summary again"`. The card's error reads
  `The fake model is unavailable (<run id>). Skishes saved the script output and will try the summary again.`
  Close the window with `--role button --name "Close Skish settings"`. The feed has no report
  card, the sidebar's `group: Skishes' open threads` does not list the run, and the Threads tab
  (`--role tab --name Threads`) lists `DisclosureTriangle: Mail tracker 1 thread <time>` under
  `Scheduled runs`.
  `$SKISHES_VERIFY_RUN/home/people/default/agents/default/workspace/runs.log` has one line.
- **Restart and retry.** Before the next attempt time passes, run `$V restart` with no
  settings. Within about a minute and a quarter, the batch reads `delivered|2`. It may read
  `pending|2` first, while the attempt runs. Run `$V browser open /`. The feed has one report
  card titled `Mail tracker · <date>`, with the summary and `Open run`. Click
  `--role button --name "Open run"` and run `$V browser wait --text "You said:"`. The same
  thread shows the failed reply and then the finished summary of
  `New mail: Your flight tomorrow (<run id>)`. `$V cli threads` lists that thread and `Feed`,
  and `runs.log` still has one line.
- **Quiet poll.** Wait for the task's next scheduled time. `runs.log` gets a second line,
  because the script ran again. The batch count, the thread count, and the message count stay
  the same, the feed still has one report card, the task card shows a new `Last run:` time and
  no error text, and the task's `last_run_status` in `skishes.db` is `complete`.
- **Proof.** Save snapshots of the failed task card, the feed's report card, the delivered
  thread, and the task card afterwards in `evidence/scheduled-tasks/`. Save the rows of `scheduled_batches`, `threads`, and `messages`,
  and the content of `runs.log`, as the second view.

## Gotchas

- `restart` keeps the data folder, the port, and the browser. `down` deletes the data folder,
  so never use `down` and `up` to simulate a restart.
- `SKISHES_FAKE_FAIL` lasts only until the next `restart`. Restart without it before the next
  attempt time, or the failing host uses up another attempt. A batch gets four attempts.
- After `restart`, open the page again before you wait for text on the task card. The card can
  keep showing the state from before the restart.
- Headless Chrome cannot type into the `One time` date field or open a `<select>` menu. Use
  `Every N…` with `select` for the unit.
- The script field's accessible name includes its help note, so `--name "Workspace script (optional)"`
  does not match. The prompt field's name changes to
  `Prompt (optional when a script is set)` once the script field has text.
- The retry reuses the first thread. Its prompt appears as a second message in that thread.
- The feed itself is a thread in `skishes.db`, and each report card is a message in it with the
  role `card`. Count the run's thread and messages by the run thread's id, not across the whole
  table.
