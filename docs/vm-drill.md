# Linux VM drill

The drill checks, on a clean Linux guest, the parts of Skishes that unit tests and a
container cannot: a real systemd user manager, lingering, a reboot, an update and a rollback
under the service manager, a backup and a restore, and uninstalling. Run it before a stable
release, and after changes to the service, the updater, or backups.

Its scheduled tasks are scripts, which need no model, and it serves releases from a local
server inside the guest, so it needs no sign-in and reaches no GitHub service. The guest
downloads Debian packages.

## Run it

You need a clean Debian 13 or Ubuntu 24.04 guest with a user that has passwordless sudo, SSH
access, and no Skishes or Bun. Use a fresh guest or a snapshot for each run.

```sh
scripts/vm-drill/run.sh <user@host> <evidence folder> [ssh options...]
```

On a Mac with VirtualBox 7.1 or newer, `virtualbox.sh` makes a throwaway Debian 13 guest
from the official cloud image. It keeps the guest's files in the folder that you give it,
forwards only SSH on `127.0.0.1:2222`, and installs nothing on the Mac. `down` deletes the guest.

```sh
W=/tmp/skishes-vm
scripts/vm-drill/virtualbox.sh up "$W"      # prints: drill@127.0.0.1 -p 2222 -i $W/id_ed25519
scripts/vm-drill/run.sh drill@127.0.0.1 "$W/evidence" -p 2222 -i "$W/id_ed25519"
scripts/vm-drill/virtualbox.sh down "$W"
```

`run.sh` builds dev build 1 and dev build 2 for the guest's architecture with a throwaway
release key (`prepare.sh`), signs build 2's manifest, copies them into `~/drill` on the guest,
and runs `guest.sh` before and after one reboot. Each step prints `PASS` or `FAIL`, and the
evidence folder receives `steps.log`, the command output, the unit file, `doctor` output,
the journal, and the host logs.

## Steps

| Step | What it does | Passes when |
|---|---|---|
| V1 Fresh install | Installs bubblewrap, sqlite3, curl, and python3, and copies the binary to `~/.local/bin` | `skishes --version` runs, and Bun is absent |
| V2 Service | `skishes service install` with the local release server | `/api/health` answers, and `doctor` reports the bubblewrap sandbox |
| V3 Lingering | `sudo loginctl enable-linger` | `service status` reports lingering on |
| V4 Crash | `kill -9` of the main process | systemd starts a new process, and the host answers |
| Backup | `backup create` on the running host, then `service stop`, `backup create`, and `service start` | The first is refused and names the host. The archive is mode `0600` and verifies. An altered copy is refused and leaves nothing behind |
| Restore | `backup restore` into `~/.skishes-copy`, installed as a second service on port 4281. One task is 65 minutes overdue | The copy says that it is inactive and runs nothing for 35 seconds |
| V6 Reboot | `sudo systemctl reboot`, then SSH again | Both services answer. The main service started before the SSH session did (lingering) |
| Inactive across reboot | Reads the copy after the reboot, then `backup activate` | The copy is still inactive and ran nothing. After activation, the overdue task has exactly one Missed entry |
| V7 Upgrade | `update check --channel dev` and `update apply` against the local release server | The host runs dev build 2, `backups/before-*/skishes.db` exists, and `skishes.previous` is kept |
| V8 Rollback | `update rollback` | The host runs dev build 1 again |
| V11 Uninstall | `service uninstall` | The unit file is gone, nothing listens, and the data folder is kept |

## Not covered

- **Headless sign-in (V12).** Signing in to ChatGPT or Claude Code over SSH needs a real,
  disposable account. Do it by hand.
- **A restore on a second machine.** The drill restores into a second folder on the same
  guest. That exercises the same code, but not a move between machines.
- **Crash loops, logout without lingering, and a rollback across a schema change** (V3's first
  half, V5, and V9 in the [reliability research](research/reliability-recovery.md#43-steps-and-pass-criteria)).
- **Discord, Slack, and push** in a restored copy. Unit tests cover that they stay off.
- **Other distributions and x86-64.** `virtualbox.sh` makes a guest for the Mac's own
  architecture. `run.sh` works with any guest that you give it.

A Linux container is not a substitute: it has no systemd user manager, lingering, or reboot.
Keep container results separate from drill results.
