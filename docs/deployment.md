# Running Staf

This guide covers where Staf keeps its files, how to run it, and how to keep it running
as a service. Sections marked **Planned** describe work that is not built yet.

## Where files live

Staf keeps all of its data in one folder, `~/.staf` by default. Set `STAF_HOME` to use a
different folder, for example on a server's data disk.

| Path | Contents | Written by |
|---|---|---|
| `staf.db` | People, sessions, invites, threads, messages, scheduled tasks, memories, pending requests, attachments metadata, preferences, and Discord and Slack connections (SQLite) | Staf |
| `secrets.json` | Person-scoped credentials, OAuth tokens, and Discord and Slack bot tokens (mode `0600`) | Staf |
| `cli-session.json` | Saved CLI bearer token when sign-in is enabled (mode `0600`) | Staf CLI |
| `attachments/<thread-id>/` | Uploaded and agent-delivered message attachment files | Staf |
| `people/<person-id>/agents/<id>/agent.json` | An agent's settings (`default` is the host owner; legacy `agents/` migrates automatically) | You and Staf |
| `people/<person-id>/agents/<id>/AGENTS.md` | An agent's instructions | You and Staf |
| `people/<person-id>/agents/<id>/workspace/` | Files that the agent creates: notes, scripts, skills, reports | The agent |
| `logs/staf.log` | Output of the host when it runs as a service (`staf service install`) | Staf |
| `bin/staf` | Executable shim placed on `PATH` during scheduled workspace script runs | Staf |
| `harness/codex/` | Staf's own Codex sign-in, Codex's session logs, and the cached list of apps | Codex and Staf |
| `harness/antigravity/` | Antigravity's settings and conversations for Staf runs, and Staf's cached list of its models | Antigravity and Staf |
| `trash/agents/` and `trash/people/` | Folders of deleted agents and removed household members. Delete them by hand when you no longer need them. | Staf |

The harnesses keep their own transcript of each conversation. Treat these folders as
private, like `staf.db`:

- Codex: `harness/codex/sessions/`
- Antigravity: `harness/antigravity/`
- Claude: **outside `STAF_HOME`**, in `~/.claude/projects/`, in a folder named after the
  agent's workspace path. Claude runs use your own Claude Code sign-in, which lives with
  your Claude Code settings.

Deleting a conversation in Staf deletes the harness's copy too. If a harness cannot delete
its copy, for example because Codex is signed out, Staf keeps the conversation and says
why, so that you can try again.

Apart from Claude's transcripts, nothing outside `STAF_HOME` is written, except folders
that you list in an agent's `writableFolders` and the temporary folder that the harness
sandboxes allow.

### Backups

Stop Staf, then copy the whole `STAF_HOME` folder. That captures conversations, agents,
workspaces, and integration credentials. To restore on the same machine, copy it back
before starting Staf. When moving to a new machine, leave out `harness/`, `bin/`, and
`cli-session.json`. Sign in to the providers again on the destination. Keep the source
host stopped so that both copies do not run the same scheduled tasks.

## Running on your Mac today

```sh
./dist/staf serve
```

Sign Staf in to ChatGPT under **Settings → Providers** in the web app, or with
`./dist/staf login codex`. The browser sign-in sends its answer to Codex on this computer,
so do it in a browser on the same machine.

Staf listens on `http://127.0.0.1:4280`. While only the host owner exists with no
password set, loopback requests sign in automatically. Once you set a password in
**Settings → Account** or add another household member in **Settings → People**, Staf
requires sign-in for both the web app and the CLI (`staf auth login`). It stops when you
close the terminal. To keep it running, see [An always-on server](#an-always-on-server).

Sign out on a shared computer to end that browser session in all of its tabs.
Other browsers and devices stay signed in. A turn continues on the host even if
you close every tab or sign out everywhere. Sign back in and open the thread to
see its current progress or finished reply. A password reset link ends all of
that account’s previous sessions.

## An always-on server

Scheduled tasks run only while the host runs. Run Staf as a service so that it starts at
login and restarts after a crash.

The harnesses run on the same machine as Staf, because Staf starts them as child
processes. That machine therefore needs Staf, the harness command-line tools (`codex`,
`agy`, and `claude`), and each harness's sign-in. On macOS, Antigravity and Claude keep
their sign-ins in the system keychain; how they sign in on a headless Linux server needs
testing.

### Mac (a Mac mini, or your Mac)

```sh
./dist/staf service install     # start now, at every login, and after a crash
./dist/staf service status      # installed, running, and the process ID
./dist/staf service uninstall   # stop it and remove the launchd file
```

`staf service install` writes a launchd agent to
`~/Library/LaunchAgents/dev.staf.host.plist` and loads it. The agent runs `staf serve`
with these settings:

- **Program.** It runs the same Staf that you ran `install` with. For `dist/staf`, that is
  the binary's full path. From source (`bun apps/server/src/main.ts service install`), it
  is Bun with that checkout's `main.ts`, so the service keeps using that checkout. If you
  move or rebuild the binary somewhere else, run `install` again.
- **Environment.** It copies `STAF_HOME`, `STAF_HOST`, `STAF_PORT`, `STAF_PUBLIC_URL`, and
  `STAF_ALLOWED_HOSTS` from your terminal when they are set. To change one, set it and
  run `install` again.
- **PATH.** launchd's own `PATH` cannot find tools in places such as `~/.local/bin` or
  Homebrew, so the agent gets your terminal's `PATH` plus the usual system folders.
  `install` names any of `codex`, `claude`, or `agy` that it cannot find on that `PATH`.
- **Restarts.** launchd starts Staf again when it stops for any reason. launchd waits at
  least 10 seconds between starts.
- **Log.** Output goes to `logs/staf.log` in `STAF_HOME`. The file grows until you delete
  or truncate it.

Running `install` again replaces the file and restarts the service, so it is safe to
repeat. Do not also run `staf serve` in a terminal on the same port while the service is
running.

A launchd agent runs only while the host owner is signed in to the Mac. On a Mac mini
that might restart on its own, such as after a power cut, turn on automatic login for
that account.

For testing, three variables change what `staf service` touches: `STAF_SERVICE_LABEL`
(default `dev.staf.host`), `STAF_LAUNCH_AGENTS_DIR` (default `~/Library/LaunchAgents`),
and `STAF_LAUNCHCTL` (default `/bin/launchctl`).

### Linux (a home server or desktop)

```sh
staf service install     # start now, at boot when lingering is on, and after a crash
staf service status      # installed, running, the process ID, and lingering
staf service uninstall   # stop it and remove the unit file
```

`staf service install` writes a systemd user unit to `~/.config/systemd/user/staf.service`,
then runs `systemctl --user daemon-reload`, `enable staf.service`, and
`restart staf.service`. The unit runs `staf serve` with the same program, settings, and
`PATH` rules as the Mac service above, restarts it 5 seconds after it stops for any
reason (`Restart=always`), and appends its output to `logs/staf.log` in `STAF_HOME`.
Running `install` again rewrites the unit and restarts the service with the new settings.

A user service stops when its owner logs out, unless lingering is on for that account.
`staf service status` says whether it is. To turn it on, run
`sudo loginctl enable-linger $USER` once.

For testing, `STAF_SERVICE_LABEL` (default `staf`), `STAF_SYSTEMD_USER_DIR` (default
`~/.config/systemd/user`), `STAF_SYSTEMCTL`, and `STAF_LOGINCTL` change what `staf service`
touches.

#### Install on another machine over SSH

1. On your build machine, run `bun install --frozen-lockfile` in the checkout.
2. Run `scripts/deploy.sh user@host`. The script builds for the host's Linux
   architecture and installs the binary in `~/.local/bin/staf`. It only copies the binary.
3. On the Linux host, install the provider command you want to use. Install
   `bubblewrap` if you run [scheduled scripts](automations.md#safety-limits-for-script-runs).
4. Run `~/.local/bin/staf service install` as the account that will run Staf. To reach
   it through Tailscale, set `STAF_PUBLIC_URL` when you run the install command.
5. Run `~/.local/bin/staf login codex --device-auth` to sign in to Staf's own Codex
   profile. Follow the sign-in instructions in your browser. Claude uses the service
   account's Claude Code sign-in.
6. Run `~/.local/bin/staf doctor` to check the running service, owner password,
   configured URL, provider commands, and script sandbox. Open Staf and try a chat
   with the provider you signed in to.

To update, run the deploy script again, then run `systemctl --user restart staf.service`
on the host. To check the new process, run `staf doctor`. If you change the public URL,
port, or other service settings, rerun `staf service install` with those settings.

### Unraid (Planned)

- Run Staf in a Docker container. The image would contain the `staf` binary and the
  harness command-line tools.
- Map an appdata share, such as `/mnt/user/appdata/staf`, to `/data` in the container,
  and set `STAF_HOME=/data`. All data, including harness sign-ins, then survives
  container updates.
- Sign in from the Unraid terminal: `docker exec -it staf staf login codex --device-auth`.
- **Open question:** the Codex sandbox on Linux uses kernel features that may need extra
  container privileges. This needs testing before Unraid is a supported target.

## Reaching Staf from other devices

By default, Staf listens only on `127.0.0.1` and accepts only local connections. Remote
access requires a password on the host owner's account and an allowed external hostname:

1. **Set a password locally first.** Open `http://127.0.0.1:4280` on the host machine and
   set a password in **Settings → Account**. Staf refuses to bind a non-loopback
   `STAF_HOST` until a password is set, and it rejects remote or proxied requests until a
   password exists.
2. **Serve Staf over HTTPS on a private network.** The recommended setup is
   [Tailscale](https://tailscale.com) with `tailscale serve`, which gives your devices a
   private HTTPS address without opening any router ports.

Before someone signs in, the host answers only a health check, the sign-in routes, and
invite links. The health check at `/api/health` returns the Staf version and nothing about
the AI providers. The provider status in Settings and in `staf status` needs sign-in, and
only the host owner sees which provider account each harness uses.

### Tailscale Serve (recommended)

Keep Staf listening on `127.0.0.1`, pass your Tailscale HTTPS address in
`STAF_PUBLIC_URL`, and let `tailscale serve` terminate HTTPS:

```sh
# 1. Start Staf on loopback with your Tailscale HTTPS origin.
STAF_PUBLIC_URL=https://your-machine.tail12345.ts.net ./dist/staf serve

# 2. Proxy Tailscale HTTPS traffic to Staf in the background.
tailscale serve --bg 4280
```

Setting `STAF_PUBLIC_URL` automatically adds that hostname to Staf's allowed `Host` list,
and it makes household invite links created from `127.0.0.1` use your Tailscale HTTPS
address so that family members can open them on their phones.

If another app already uses Tailscale HTTPS on port 443, you can give Staf its own
port. For example, use `tailscale serve --bg --https=4280 http://127.0.0.1:4280`
and set `STAF_PUBLIC_URL=https://your-machine.tail12345.ts.net:4280`. Include the
port in the Google OAuth redirect URI if you connect Gmail or Calendar.

If you use a separate reverse proxy on your home network (such as Caddy, Nginx, or
Traefik), set `STAF_PUBLIC_URL` (and, if needed, a comma-separated `STAF_ALLOWED_HOSTS`
list) and configure the proxy to forward `Host`, `X-Forwarded-Proto`, and
`X-Forwarded-Host`. To bind Staf directly on a non-loopback interface instead of a local
reverse proxy, set `STAF_HOST` after setting a password.

### Install as a phone or desktop app (PWA)

When opened over HTTPS (such as via Tailscale Serve):

- **iPhone / iPad (Safari):** open Staf's HTTPS address, tap **Share**, and tap **Add to
  Home Screen**.
- **Android (Chrome):** open Staf's HTTPS address and choose **Install app** from the
  browser menu.
- **Desktop (Chrome / Edge / Safari):** install Staf from the browser's address bar or
  **Add to Dock** menu.

Staf bundles its manifest, service worker (`/sw.js`), and icons locally inside the binary
with no third-party assets. The service worker never caches `/api/` responses or event
streams; it shows a simple offline screen if the host is unreachable and handles incoming
Web Push notifications. Attachments and workspace files tell the browser not to store
them, so the next person who signs in on a shared browser cannot open them from its cache.

### Push notifications

Open **Settings → Notifications** on any device that is signed in over HTTPS (or
`localhost`) to turn on alerts for that device:

- On **iPhone and iPad**, install Staf to your Home Screen first (**Share → Add to Home
  Screen**), open Staf from the Home Screen icon, and then enable notifications in
  **Settings → Notifications**.
- Choose which events notify you: **Approvals and secret requests** (on by default),
  **Scheduled runs** (on by default), and **Completed replies** (off by default).
- Staf generates a local P-256 VAPID keypair once and stores it in `~/.staf/secrets.json`
  (mode `0600`). Notifications are encrypted end-to-end with RFC 8291 (`aes128gcm`) and
  sent directly from your host to each browser's standard push endpoint without any
  third-party relay or account.
- Staf accepts only the push services of Chrome and other Chromium browsers
  (`fcm.googleapis.com`), Firefox (`push.services.mozilla.com`), Safari (`push.apple.com`),
  and Edge on Windows (`notify.windows.com`), over HTTPS on the standard port. It removes
  any other saved device the next time it sends, never follows a redirect from a push
  service, and gives up on a delivery after 10 seconds.
- Signing out automatically unregisters that browser's push endpoint so that shared
  devices do not continue receiving alerts for the previous account.

### Using the CLI remotely

Point the CLI at your HTTPS address and sign in once:

```sh
export STAF_URL=https://your-machine.tail12345.ts.net
staf auth login
staf status
```
