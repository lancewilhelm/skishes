# Updates

The host owner opens **Settings → Updates**, sees this host's version, channel, and commit,
presses **Check now**, and sees a newer build with a link to its release. **Update and
restart** shows each step, waits while the service restarts the host, reloads, and shows
"Updated to <version>". `staf update rollback` puts the previous build back. Nothing is
fetched until the owner checks or turns on automatic checks.

## Sub-features

- `updates-panel`: the Updates pane shows the version, channel, and commit, and only the owner sees it.
- `updates-no-fetch`: the release server receives no request before the owner presses Check now.
- `updates-check`: Check now offers the channel's newer build and links to its release.
- `updates-apply`: Update and restart installs the build, and the page comes back on the new version.
- `updates-older`: switching to a channel whose build is older asks for confirmation in Staf's
  own dialog first.
- `updates-cli`: `staf update status` and `staf update apply` report and install through the host.
- `updates-rollback`: `staf update rollback` swaps `staf.previous` back and restarts the service.

## How to get to it (user POV)

- Web app: the account button at the bottom of the sidebar (`Owner`), then **Settings** in its
  menu, then **Updates** (host owner only). Once a newer build is found, **Update ready** above
  the account button opens the same pane.
- CLI: `staf update [status|check|apply|rollback] [--channel dev|stable] [--allow-older]`, run as
  the installed binary.

## Driving it with staf-verify

Preconditions: a run from `$V up <run-id>`, then `$V updates start`. That command builds two
builds of the current source with a test release key: dev build 1, which it installs as a
disposable service (label `dev.staf.verify-<run-id>` on macOS, `staf-verify-<run-id>` on Linux,
with its service file in `<run>/service`), and dev build 2, which it signs with
`scripts/release-manifest.ts` and serves from a fake GitHub Releases. The person's own launchd or
systemd entries are untouched. Below, `E=$STAF_VERIFY_RUN/evidence/updates`.

1. `updates-no-fetch`: `$V updates requests` prints `[]`.
2. `updates-panel`: `$V browser start`, `$V browser open /`,
   `$V browser click --role button --name Owner`, `$V browser click --role menuitem --name Settings`,
   `$V browser click --role button --name Updates`,
   `$V browser wait --text "This host"`. Save `$V browser snapshot --path $E/01-before.aria.txt` and
   `$V browser screenshot --path $E/01-before.png`. It shows `0.2.0-dev.1+<commit>`, Dev, and the
   commit, with **Check automatically** off.
3. `updates-check`: `$V browser click --role button --name "Check now"`, then
   `$V browser wait --text "is available"`. The pane names `0.2.0-dev.2+<commit>` with a
   **Release notes** link and an **Update and restart** button. The sidebar shows **Update ready**
   with that version above the account button without a reload, and clicking it opens
   Settings → Updates.
   `$V updates requests` now lists
   `manifest.json` and `manifest.json.sig`, each with the user agent `staf/<version> (dev)`.
4. `updates-apply`: `$V browser click --role button --name "Update and restart"`, then
   `$V browser wait --text "Updated to 0.2.0-dev.2" --timeout 90000`. Save the `04-after` snapshot
   and screenshot. Second view: `ls <run>/install/bin` shows `staf` and `staf.previous`, and
   `<run>/home/backups/before-0.2.0-dev.2+<commit>/staf.db` exists.
5. `updates-rollback`: `$V updates cli update rollback` prints "Rolled back to Staf 0.2.0-dev.1…"
   and "Restarted the Staf service". `$V updates wait-version 0.2.0-dev.1+<commit>` passes.
6. `updates-cli`: `$V updates cli update apply` prints each step and "Updated to 0.2.0-dev.2+<commit>".
7. `updates-older`: `$V updates publish stable 0.1.9`, click the Stable radio
   (`--role radio --name "Stable Releases that the owner publishes on purpose."`, because its
   name includes its description), click
   **Check now**, and wait for "0.1.9 is older than this build". Click **Switch to Stable**, then
   `$V browser wait-role --role dialog --name "Install an older build?"`. The dialog reads
   `Switch to Stable installs 0.1.9, which is older than this build (0.2.0-dev.2+<commit>).` and
   has **Cancel** and **Install**. Save a snapshot, then click `--role button --name Cancel`. The
   host keeps running dev build 2 (`$V updates cli update status`).

## Gotchas

- `updates start` stops the source host and runs the compiled build instead, so later `restart`
  commands would start a second host. Do not use `restart` in this run. `doctor` prints the
  service's status instead of its usual checks.
- launchd waits at least 10 seconds between starts of a service, so the page can show "Waiting for
  Staf to come back" for that long.
- The installed host has no `STAF_HARNESS=fake`, so the web app shows "ChatGPT isn't connected yet".
  No turn runs in this recipe.
- Run `$V down` even after a failure. It uninstalls the disposable service before it stops the
  host, because the service manager would start the host again.
- The builds take a few seconds each. Both use the current checkout, so they differ only in their
  baked versions.
