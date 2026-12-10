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
| `people/<person-id>/agents/<id>/home/` | The home folder of an agent on Staf's own loop, where packages that it installs stay | The agent |
| `logs/staf.log` | Output of the host when it runs as a service (`staf service install`) | Staf |
| `logs/host.jsonl` and `logs/host.1.jsonl` | The host log, which the owner reads under **Settings → Logs**. Staf keeps about the last 2 MB. | Staf |
| `speech/` | Installed local speech models, Python environment, and setup log | Staf |
| `updates/` | A downloaded update while Staf installs it | Staf |
| `backups/before-<version>/staf.db` | A copy of the database made just before updating to that version | Staf |
| `bin/staf` | Executable shim placed on `PATH` during scheduled workspace script runs | Staf |
| `auth/chatgpt.json` | The ChatGPT sign-in of Staf's own agent loop (mode `0600`) | Staf |
| `auth/providers.json` | API keys and settings for Staf's model providers (mode `0600`) | Staf |
| `people/<person-id>/command-access.json` | Optional grants for commands in Staf's own loop | You |
| `trash/agents/` and `trash/people/` | Folders of deleted agents and removed household members. Delete them by hand when you no longer need them. | Staf |

Staf keeps model context in `staf.db` and deletes it when you delete its conversation.

### Upgrading from the old runtimes

At startup, Staf moves saved Codex and Antigravity assignments to **ChatGPT**,
and old Claude Code assignments to **Claude Subscription**. The change applies to agents,
feeds, threads, and scheduled tasks. The new provider starts with its own model settings.
Staf keeps visible conversation history, files, and schedules. A migrated conversation
gives its next answer the recent messages that Staf saved.

Before updating, open **Settings → Providers** and check that the provider you need is
ready. Sign in to **ChatGPT** separately from your old Codex sign-in. **Claude
Subscription** uses Claude Code 2.1.337 or newer, signed in under the account running
Staf. If a replacement needs setup after the upgrade, connect it or choose another ready
provider in the conversation or task.

The upgrade leaves old transcripts in `harness/codex/`, `harness/antigravity/`, and
`~/.claude/projects/`. Treat these folders like private backups. To be able to revert
provider assignments in agent files as well as the database, back up the whole Staf
data folder before installing the upgrade.

### Backups

Stop Staf, then copy the whole `STAF_HOME` folder. That captures conversations, agents,
workspaces, and integration credentials. To restore on the same machine, copy it back
before starting Staf. When moving to a new machine, leave out legacy `harness/` data,
`bin/`, `speech/`, and `cli-session.json`. Sign in to the providers again on the
destination. Keep the source host stopped so that both copies do not run the same
scheduled tasks.

## Running on your Mac today

```sh
./dist/staf serve
```

Sign Staf in to ChatGPT under **Settings → Providers** in the web app, or with
`./dist/staf login chatgpt`. Follow the device-code instructions in your browser.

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

ChatGPT and API providers connect directly from Staf. Install Claude Code on the host
if you want to use Claude Subscription.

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
- **Environment.** It copies `STAF_HOME`, `STAF_HOST`, `STAF_PORT`, `STAF_PUBLIC_URL`,
  `STAF_ALLOWED_HOSTS`, `STAF_ALLOW_UNSANDBOXED_SCRIPTS`, `STAF_DISABLE_UPDATES`, and
  `STAF_UPDATE_BASE` from your terminal when they are set. To change one, set it and run
  `install` again. It also sets `STAF_SERVICE=launchd`, which tells Staf that launchd starts
  it again after an update.
- **PATH.** launchd's own `PATH` cannot find tools in places such as `~/.local/bin` or
  Homebrew, so the agent gets your terminal's `PATH` plus the usual system folders.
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
`PATH` rules as the Mac service above (with `STAF_SERVICE=systemd`), restarts it 5 seconds after it stops for any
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
3. On the Linux host, install `bubblewrap` for sandboxed commands and
   [scheduled scripts](automations.md#safety-limits-for-script-runs).
4. Run `~/.local/bin/staf service install` as the account that will run Staf. To reach
   it through Tailscale, set `STAF_PUBLIC_URL` when you run the install command.
5. Run `~/.local/bin/staf login chatgpt` to sign in to ChatGPT. Follow the sign-in instructions in your browser. For Claude Subscription,
   install Claude Code 2.1.337 or newer and run `claude auth login` as the service account.
6. Run `~/.local/bin/staf doctor` to check the running service, owner password,
   configured URL, provider sign-in, and script sandbox. Open Staf and try a chat
   with the provider you signed in to.

To update, use [Updating Staf](#updating-staf). You can also run the deploy script again
and then run `systemctl --user restart staf.service` on the host. A binary from the deploy
script is a local build, which counts as dev build 0, so either channel replaces it with
its next build. To check the new process, run `staf doctor`. If you change the public URL,
port, or other service settings, rerun `staf service install` with those settings.

#### Optional packages for agent computers

On Debian and Arch Linux, open **Settings → Labs** and turn on **Agent computers**.
Choose **Download and install packages** to install bubblewrap, Chromium, Xvfb,
fonts, and certificate packages through the host's package manager. On Arch Linux,
run the regular system update first if the package database is missing or stale.

If the host needs administrator approval, open a terminal on that Linux machine and
run `staf computer install`. Back in Labs, choose **Check packages**. Each agent can
then have Computer enabled in its [Tools settings](agents.md#agent-computers).
Turning Labs off stops the browser and keeps the agent grants, packages, and profiles
for the next time you enable it. An installation that you already requested can finish.
The first run that uses the tool starts the browser.

### Unraid (Planned)

- Run Staf in a Docker container. Map an appdata share, such as `/mnt/user/appdata/staf`,
  to `/data` and set `STAF_HOME=/data` so that data survives updates.
- Sign in to ChatGPT from the Unraid terminal with `docker exec -it staf staf login chatgpt`.
- Verify that bubblewrap can sandbox commands inside the container before supporting Unraid.

## Local voice calls

Install [uv](https://docs.astral.sh/uv/getting-started/installation/) on the Staf
host. Make sure that the Staf service can find `uv` on its `PATH`.

1. Sign in to Staf as the host owner. Turn on **Local voice calls** in
   **Settings → Labs**, then select **Open voice settings**.
2. In **Settings → Voice**, select **Install speech on this host**. Wait for
   **Local speech is ready**. Staf downloads Python packages, the Parakeet and
   Pocket TTS models, and Pocket TTS's 21 English preset voices (about 130 MB).
   It then tests both models. If setup fails, check `speech/setup.log` in the
   Staf data folder and select **Retry speech setup**.
3. Open Staf on localhost or over HTTPS. Select an agent's name in the header and
   open **Voice**. Play a sample of any voice and select the one that you want.
   Each agent has its own voice.
4. Under **During a call**, choose **Speak to interrupt** or **Tap to interrupt**.
   Tap to interrupt suits a speakerphone in a noisy room. **Progress updates**
   plays a soft tone when Staf sends your words and gives short spoken updates
   while the agent works quietly.
5. Open the agent's feed or an existing thread and select the handset in the
   header. Allow microphone access. When the call screen says **Listening to
   you**, speak and pause to send a message. Select **Stop**, or speak when
   Speak to interrupt is on, to cut off the agent's reply.
6. Use **Mute** to silence your microphone or **Transcript** to read along.
   **Minimize** lets you review the conversation and respond to approvals.
   Select **Expand call** to return to the call screen.
7. Select **End call** to release the microphone. In the finished **Voice call** card,
   select **Open transcript** to read the call. From there, **Continue in chat**
   takes you to the message box.

When an update to Staf changes the speech worker, such as adding voices, **Settings →
Voice** asks the host owner to run setup again. Staf reuses the files that it already
downloaded and fetches only what is new.

Staf saves the installed models and environment under `speech/` in its data
folder. It starts the worker when a call or sample needs it and reuses the files
after a restart.

On a Linux x86-64 host with an NVIDIA GPU, the host owner can select **NVIDIA GPU
(CUDA)** under **Playback device** in **Settings → Voice**. This downloads the CUDA packages for
Pocket TTS. Transcription uses the CPU. Select **CPU** to switch playback back.

### Use a manually managed worker

From a Staf source checkout on the host, run the worker with `uv`.

```sh
uv run scripts/local-voice.py --download
uv run scripts/local-voice.py
```

The first command downloads NVIDIA's [Parakeet TDT
v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) through the
[sherpa-onnx export](https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8)
and [Pocket TTS](https://kyutai-labs.github.io/pocket-tts/). It saves the Parakeet
models and voice presets under `~/.cache/staf-voice` or
`$XDG_CACHE_HOME/staf-voice`. Pocket TTS stores its weights in the Hugging Face
cache during setup and reads them offline when serving calls.
Keep the second command running while you use calls. It listens at
`127.0.0.1:8763`. Start Staf with `STAF_VOICE_PORT=8763`. If Staf runs as a
service, rerun `staf service install` with that environment variable and your
existing service settings. To use another port, pass the same number to
`--port` and `STAF_VOICE_PORT`.

## Command network access

Staf's own loop gives sandboxed commands public HTTP and HTTPS access through a proxy
when **Internet for commands** is on. The proxy blocks private networks, loopback, and
addresses assigned to the Staf host.
Commands that use `HTTP_PROXY` or `HTTPS_PROXY`, such as curl and npm, can reach public
destinations. Programs that require a direct connection need full command access.

To allow an agent to reach a service on another machine in your home network, create
`people/<person-id>/command-access.json` under `~/.staf`. Use `default` for the host
owner's agents. List each service with its private IP address and port. For example:

```json
{
  "lan": ["192.168.1.20:8080"]
}
```

The grant applies to that person's agents when **Internet for commands** is on. An agent
with networking off runs in the offline sandbox.

**Full command access gives the person's agents the same file and network access as
the Staf service account.** Those commands can read or change the host's files and
credentials, including Staf data. If you want to grant that access, set `"fullAccess": true`
in the person's `command-access.json`. The grant takes effect on the next turn. Existing
shell commands keep the access under which they started.

## Updating Staf

Each copy of Staf knows its version, its channel, and the commit that it was built from.
`staf --version` prints all three, for example
`Staf 0.2.0-dev.57+1a2b3c4 (dev, commit 1a2b3c4d5e6f)`.

### Channels

- **Stable** is a release, such as `v0.2.0`, that the host owner publishes on purpose.
- **Dev** is a build of every push to `main` that changes more than docs. Its version looks
  like `0.2.0-dev.<build number>+<short commit>`.

A host offers the channel's current build whenever that build is not the one that it runs.
If that build is older, such as after switching from Dev to Stable, Staf asks before it
installs it. A host that runs from source (`bun run dev`) never checks or updates.

Under the version, **Settings → Updates** links to the running build on GitHub: its
release notes for a stable build, or its commit for a dev build.

### Turning on checks

Staf fetches nothing until the host owner asks. Open **Settings → Updates**, which only the
host owner sees, and do one of these:

- Press **Check now** to check once.
- Turn on **Check automatically**. Staf then checks about 10 seconds after it starts, and
  every hour on Stable or every 15 minutes on Dev. After a failed check, it tries again
  after 5 minutes, then waits twice as long each time, up to the normal interval.

A check downloads `manifest.json` and `manifest.json.sig` from the channel's GitHub release.
The request carries only the user agent `staf/<version> (<channel>)` and the last `ETag`,
and nothing about your household. Set `STAF_DISABLE_UPDATES=1` and rerun
`staf service install` to turn the updater off completely.

### Updating from the app

On a host with updates enabled, the host owner sees an update icon on the right side of the
sidebar footer beside their profile name. Other people in the household never see it.

- When idle, clicking the icon checks for updates and shows a spinner while the check runs.
- When a check finds another build, the icon switches to an update-ready mark in every open
  tab, and its tooltip names the version. Clicking it opens a confirmation dialog to install
  that build and restart the host (or opens **Settings → Updates** when the host cannot
  install updates directly).
- You can also open **Settings → Updates** to see the running version, when the host was
  last updated, the release notes link, and the **Update and restart** button.

After you confirm the update in Staf's dialog, the sidebar icon spins with the current step
in its tooltip, and Staf:

1. Reads the manifest again and checks its Ed25519 signature against the public key in the
   build. It refuses a build whose database schema is older than your database.
2. Downloads the build for this system to `updates/` and checks its size and SHA-256.
3. Copies `staf.db` to `backups/before-<version>/` while the host runs.
4. Runs the new binary with `version --json` and checks that it reports the expected
   version, channel, and commit.
5. Keeps the old binary as `staf.previous` next to it, renames the new one into place, and
   exits. launchd or systemd starts the new build.

The page follows each step, waits for the host to come back, reloads, and shows "Updated to
<version>" in **Settings → Updates** when that pane was open. Clicks during an install join
the same install.

Staf installs updates only when it runs under `staf service`, because it relies on the
service manager to start it again. Its binary and the binary's folder must be writable by
the account that runs Staf. **A service installed before version 0.2.0 needs
`staf service install` once more**, so that the service sets `STAF_SERVICE`.

### Updating from the CLI

Sign in as the host owner (`staf auth login`) if sign-in is on, then:

```sh
staf update status                 # this build, the channel, and the last check
staf update check                  # check the channel now
staf update check --channel dev    # switch to the dev channel and check it
staf update apply                  # install the channel's build and wait for the restart
staf update apply --allow-older    # install it even though it is older than this build
```

`status`, `check`, and `apply` ask the running host, so they use the same updater as the
web app.

### Rolling back

Run the installed binary, such as `~/.local/bin/staf update rollback`. It swaps
`staf.previous` back into place, keeps the build that it replaced as the new
`staf.previous`, and restarts the service. Running it again goes forward again.

Rollback refuses when the newer build migrated the database past what the previous build
reads. It then names the backup to restore. To go back in that case, stop Staf
(`staf service uninstall`, or `systemctl --user stop staf.service`), copy
`backups/before-<version>/staf.db` over `staf.db`, delete `staf.db-wal` and `staf.db-shm`,
run `staf update rollback`, and start the service again. Changes made after the update are
lost.

### Cutting a stable release

Releases come from the **Release** workflow in GitHub Actions
(`.github/workflows/release.yml`). It signs each manifest with the private key in the
Actions secret `STAF_RELEASE_SIGNING_KEY`. `scripts/release-key.sh` creates that key once
and writes its public key into `apps/server/src/release-key.ts`.

1. On `main`, set `version` in `apps/server/package.json` to the release version, such as
   `0.2.0`, and push. Dev builds then carry that version, such as `0.2.0-dev.57`.
2. In GitHub, open **Actions → Release → Run workflow**, pick `main`, set **channel** to
   `stable`, and enter the version.
3. The workflow runs the tests, builds the four targets, signs the manifest, and publishes
   release `v0.2.0`, which creates the tag. Hosts on Stable find it at their next check.
4. Set `apps/server/package.json` to the next version, such as `0.3.0`, and push, so that
   later dev builds sort after the release.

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
only the host owner sees which account a provider uses.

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
