# Backups and restored copies

The host owner stops Skishes, writes a backup with `skishes backup create`, checks it with
`skishes backup verify`, and restores it into an empty folder with `skishes backup restore`.
The restored copy starts inactive: a banner says so, and no scheduled task, retry, bot, or
push runs, even after a restart, until the owner presses **Activate** or runs `skishes backup
activate`. Then missed times appear once in each task's run history.

## Sub-features

- `backup-refuse-live`: `backup create` refuses while a host runs on the folder.
- `backup-create`: a stopped folder backs up to a `0600` tar file that `tar -tvf` lists.
- `backup-reject`: `backup verify` and `backup restore` reject a changed or truncated archive,
  and the target folder stays as it was.
- `restore-inactive`: the restored copy shows the banner, `skishes doctor` says it is inactive,
  and no task runs across ticks and a restart.
- `restore-activate`: **Activate** in the banner (or `backup activate`) starts the scheduler.
  A due task runs once, and a long-overdue task shows one Missed entry.

## How to get to it (user POV)

- CLI: `skishes backup create|verify|restore|activate`, and `skishes service stop|start`.
- Web app: the banner above the page on a restored copy, with **Activate** for the owner and a
  confirm dialog, `dialog: Activate this restored copy?`.

## Driving it with skishes-verify

Preconditions: a run from `$V up <run-id>`. `R=$SKISHES_VERIFY_RUN`, `M=<repo>/apps/server/src/main.ts`,
`E=$R/evidence/backups`. Seed two script tasks (`date >> ran-<name>.txt`, every 5 minutes)
through **Scheduled tasks** or the API, and add a memory with `$V cli memory add notes "<text>"`.

1. `backup-refuse-live`: `SKISHES_HOME=$R/home bun $M backup create --out $E/live.tar` exits 1
   and names the running host. No file is written.
2. Stop the host with `kill -TERM $(cat $R/server.pid)`. To exercise missed runs, set one
   task's `next_run_at` to now and the other's to 65 minutes ago with `sqlite3 $R/home/skishes.db`.
3. `backup-create`: `SKISHES_HOME=$R/home bun $M backup create --out $E/house.tar`, then
   `bun $M backup verify $E/house.tar` and `tar -tvf $E/house.tar`. The archive is mode `0600`,
   ends with `skishes-backup.json`, and has no `host.lock`, `host.json`, or `secrets.json`.
4. `backup-reject`: flip one byte of a workspace file inside a copy of the archive, and cut
   another copy short. `verify` exits 1 for both. `restore ... --home <empty folder>` exits 1,
   and the folder stays empty (or missing).
5. `restore-inactive`: `mv $R/home $R/home.orig`, `bun $M backup restore $E/house.tar --home $R/home`,
   then `$V restart`. `$V browser open /` shows `This is a restored copy` and `button: Activate`.
   `$V cli doctor` prints `Restored copy: inactive`. After 45 seconds, `scheduled_runs` is empty
   and no `ran-*.txt` exists. `$V restart` and check again.
6. `restore-activate`: `$V browser click --role button --name Activate`, then answer the dialog
   with `$V browser click --role button --name Activate`. The banner goes away. Within a tick,
   the due task has one `complete` run, the overdue task has one `missed` run with its count,
   and `$R/home/restored.json` is gone. `$V restart` shows no banner.

## Gotchas

- `$V down` deletes `$R/home` only. Delete `$R/home.orig` and any extra restore folders yourself.
- The scheduler ticks every 15 seconds, so wait at least two ticks before you check that
  nothing ran.
- A task within five minutes of its time runs at activation. Use a time more than five minutes
  in the past to see a Missed entry.
