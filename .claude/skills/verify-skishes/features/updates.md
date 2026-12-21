# Updates

The host owner checks for updates from the icon button beside their profile name in the
sidebar footer or from **Settings → Updates**, sees this host's version (including channel
and commit) and last-updated line directly under the heading, and sees a newer build with a
link to its release. Clicking the ready icon in the sidebar or **Update and restart** asks
for confirmation in Skishes' dialog, then shows each step, waits while the service restarts
the host, reloads, and shows "Updated to <version>". `skishes update rollback` puts the
previous build back. Nothing is fetched until the owner checks or turns on automatic checks.

## Sub-features

- `updates-panel`: the Updates pane shows the version (with channel and commit) and
  last-updated line directly under its heading, and only the owner sees it.
- `updates-no-fetch`: the release server receives no request before the owner presses Check now
  or clicks the sidebar check icon.
- `updates-check`: Check now (or the sidebar check icon) offers the channel's newer build,
  links to its release, and switches the sidebar icon to the update-ready state.
- `updates-apply`: Update and restart (or the update-ready sidebar icon) asks for
  confirmation, installs the build, and brings the page back on the new version.
- `updates-older`: switching to a channel whose build is older asks for confirmation in Skishes'
  own dialog first.
- `updates-cli`: `skishes update status` and `skishes update apply` report and install through the host.
- `updates-rollback`: `skishes update rollback` swaps `skishes.previous` back and restarts the service.
- `updates-backups`: the Updates pane shows the number and size of the `backups/before-*` folders,
  **Delete old backups** keeps the newest N, `skishes backup prune --keep N [--dry-run]` does the same,
  and a new build deletes all but the newest 5 a minute after an update.

## How to get to it (user POV)

- Web app: the update icon button beside the profile name (`Owner`) at the bottom of the
  sidebar checks for updates when idle, spins while checking or installing, and prompts to
  install when an update is ready. To open the full settings view, click the `Settings` gear at
  the bottom of the sidebar, then **Updates** (host owner only).
- CLI: `skishes update [status|check|apply|rollback] [--channel dev|stable] [--allow-older]`, run as
  the installed binary.

## Driving it with skishes-verify

Preconditions: a run from `$V up <run-id>`, then `$V updates start`. That command builds two
builds of the current source with a test release key: dev build 1, which it installs as a
disposable service (label `dev.skishes.verify-<run-id>` on macOS, `skishes-verify-<run-id>` on Linux,
with its service file in `<run>/service`), and dev build 2, which it signs with
`scripts/release-manifest.ts` and serves from a fake GitHub Releases. The person's own launchd or
systemd entries are untouched. Below, `E=$SKISHES_VERIFY_RUN/evidence/updates`.

1. `updates-no-fetch`: `$V updates requests` prints `[]`.
2. `updates-panel`: `$V browser start`, `$V browser open /`. Verify the sidebar footer shows
   the `Check for updates` icon button beside `Owner`. Then
   `$V browser click --role button --name Settings`,
   `$V browser click --role button --name Updates`,
   `$V browser wait --text "0.2.0-dev.1"`. Save `$V browser snapshot --path $E/01-before.aria.txt` and
   `$V browser screenshot --path $E/01-before.png`. Directly under the `Updates` heading, it shows
   `Version 0.2.0-dev.1+<commit>` and `Not updated yet.`, with **Check automatically** off.
3. `updates-check`: `$V browser click --role button --name "Check now"`, then
   `$V browser wait --text "is available"`. The pane names `0.2.0-dev.2+<commit>` with a
   **Release notes** link and an **Update and restart** button. The sidebar footer icon switches
   to `Update ready: 0.2.0-dev.2+<commit>` without a reload.
   `$V updates requests` now lists
   `manifest.json` and `manifest.json.sig`, each with the user agent `skishes/<version> (dev)`.
4. `updates-apply`: `$V browser click --role button --name "Update and restart"`, then
   `$V browser wait-role --role dialog --name "Update Skishes?"`, then confirm with
   `$V browser click --role button --name "Update and restart"` inside the dialog. Wait with
   `$V browser wait --text "Updated to 0.2.0-dev.2" --timeout 90000`. Save the `04-after` snapshot
   and screenshot. Second view: `ls <run>/install/bin` shows `skishes` and `skishes.previous`, and
   `<run>/home/backups/before-0.2.0-dev.2+<commit>/skishes.db` exists.
5. `updates-rollback`: `$V updates cli update rollback` prints "Rolled back to Skishes 0.2.0-dev.1…"
   and "Restarted the Skishes service". `$V updates wait-version 0.2.0-dev.1+<commit>` passes.
6. `updates-cli`: `$V updates cli update apply` prints each step and "Updated to 0.2.0-dev.2+<commit>".
7. `updates-older`: `$V updates publish stable 0.1.9`, click the Stable radio
   (`--role radio --name "Stable Releases that the owner publishes on purpose."`, because its
   name includes its description), click
   **Check now**, and wait for "0.1.9 is older than this build". Click **Switch to Stable**, then
   `$V browser wait-role --role dialog --name "Install an older build?"`. The dialog reads
   `Switch to Stable installs 0.1.9, which is older than this build (0.2.0-dev.2+<commit>).` and
   has **Cancel** and **Install**. Save a snapshot, then click `--role button --name Cancel`. The
   host keeps running dev build 2 (`$V updates cli update status`).

8. `updates-backups`: this works on a plain `$V up` run, because the pane shows backups even on a
   source build. Seed `<run>/home/backups` with many `before-<version>/skishes.db` folders whose
   copies have rising modification times (sparse files from `truncate` give realistic sizes). Open
   `/settings/updates`, check the count and size under **Backups**, click **Delete old backups**,
   confirm `Delete backups` in the dialog, and wait for `Deleted <n> backups`. Reseed and run
   `$V cli backup prune --keep 5 --dry-run`, then without `--dry-run`. For the automatic prune, run
   `$V updates start`, seed again, apply the update, and wait about 70 seconds: `backups/` then holds
   the newest 4 seeded folders plus `before-0.2.0-dev.2+<commit>`, and the host log says
   `Skishes deleted <n> old update backups and kept the newest 5.` If the settings were saved on a
   source run, the channel is Stable, so run `$V updates cli update check --channel dev` first.

## Gotchas

- `updates start` stops the source host and runs the compiled build instead, so later `restart`
  commands would start a second host. Do not use `restart` in this run. `doctor` prints the
  service's status instead of its usual checks.
- launchd waits at least 10 seconds between starts of a service, so the page can show "Waiting for
  Skishes to come back" for that long.
- The installed host has no `SKISHES_HARNESS=fake`, so the web app shows "ChatGPT isn't connected yet".
  No turn runs in this recipe.
- Run `$V down` even after a failure. It uninstalls the disposable service before it stops the
  host, because the service manager would start the host again.
- The builds take a few seconds each. Both use the current checkout, so they differ only in their
  baked versions.
