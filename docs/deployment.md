# Running Skishes

This guide covers where Skishes keeps its files, how to run it, and how to keep it running
as a service. Sections marked **Planned** describe work that is not built yet.

## Where files live

Skishes keeps all of its data in one folder, `~/.skishes` by default. Set `SKISHES_HOME` to use a
different folder, for example on a server's data disk.

| Path | Contents | Written by |
|---|---|---|
| `skishes.db` | People, sessions, invites, threads, messages, scheduled tasks, memories, pending requests, attachments metadata, preferences, and Discord and Slack connections (SQLite) | Skishes |
| `host.lock` and `host.json` | The lock that lets only one Skishes host use this folder at a time, and the process, start time, and address of the host that holds it. Skishes deletes `host.json` when it stops. Leave both out of backups. | Skishes |
| `restored.json` | Present while a restored copy waits for the owner to activate it. See [Restoring](#restoring). | `skishes backup restore` |
| `secrets.json` | Person-scoped credentials, OAuth tokens, and Discord and Slack bot tokens (mode `0600`) | Skishes |
| `cli-session.json` | Saved CLI bearer token when sign-in is enabled (mode `0600`) | Skishes CLI |
| `attachments/<thread-id>/` | Uploaded and agent-delivered message attachment files | Skishes |
| `people/<person-id>/agents/<id>/agent.json` | An agent's settings (`default` is the host owner; legacy `agents/` migrates automatically) | You and Skishes |
| `people/<person-id>/agents/<id>/AGENTS.md` | An agent's instructions. A private Skish has none: its instructions are in its vault. | You and Skishes |
| `people/<person-id>/agents/<id>/vault.bin` | A private Skish's conversations, memory, and instructions: a whole SQLite database, encrypted (mode `0600`). Only the passcode of the person's private space, its recovery key, or one of its passkeys opens it. See [Private Skishes](spec.md#private-skishes). | Skishes |
| `people/<person-id>/agents/<id>/workspace/` | Files that the agent creates: notes, scripts, skills, reports | The agent |
| `people/<person-id>/agents/<id>/home/` | The home folder of an agent on Skishes' own loop, where packages that it installs stay | The agent |
| `logs/skishes.log` | Output of the host when it runs as a service (`skishes service install`) | Skishes |
| `logs/host.jsonl` and `logs/host.1.jsonl` | The host log, which the owner reads under **Settings → Logs**. Skishes keeps about the last 2 MB. | Skishes |
| `speech/` | Installed local speech models, Python environment, and setup log | Skishes |
| `firecrawl/installed.json` | Which version of the Firecrawl server is installed on this computer. Podman keeps the server itself. | Skishes |
| `updates/` | A downloaded update while Skishes installs it | Skishes |
| `backups/before-<version>/skishes.db` | A copy of the database made just before updating to that version. Skishes keeps the newest 5 by default. See [Backups from before updates](#backups-from-before-updates). | Skishes |
| `bin/skishes` | Executable shim placed on `PATH` during scheduled workspace script runs | Skishes |
| `auth/chatgpt.json` | The ChatGPT sign-in of Skishes' own agent loop (mode `0600`) | Skishes |
| `auth/providers.json` | API keys and settings for Skishes' model providers and OpenAI-compatible endpoints (mode `0600`) | Skishes |
| `auth/web-search.json` | The keys, the Firecrawl server address, and the order of the web search providers (mode `0600`) | Skishes |
| `people/<person-id>/command-access.json` | Optional LAN grants for commands in Skishes' own loop | You |
| `trash/agents/` and `trash/people/` | Folders of deleted agents and removed household members. Delete them by hand when you no longer need them. | Skishes |

Skishes keeps model context in `skishes.db` and deletes it when you delete its conversation.

### Upgrading from the old runtimes

At startup, Skishes moves saved Codex and Antigravity assignments to **ChatGPT**,
and old Claude Code assignments to **Claude Subscription**. The change applies to agents,
feeds, threads, and scheduled tasks. The new provider starts with its own model settings.
Skishes keeps visible conversation history, files, and schedules. A migrated conversation
gives its next answer the recent messages that Skishes saved.

Before updating, open **Settings → Providers** and check that the provider you need is
ready. Sign in to **ChatGPT** separately from your old Codex sign-in. **Claude
Subscription** uses Claude Code 2.1.337 or newer, signed in under the account running
Skishes. If a replacement needs setup after the upgrade, connect it or choose another ready
provider in the conversation or task.

The upgrade leaves old transcripts in `harness/codex/`, `harness/antigravity/`, and
`~/.claude/projects/`. Treat these folders like private backups. To be able to revert
provider assignments in agent files as well as the database, back up the whole Skishes
data folder before installing the upgrade.

### Upgrading from Staf

Skishes was called Staf until December 2026. A host that runs a Staf build updates to
Skishes like any other update, and it keeps its data and settings:

- Each `STAF_*` setting counts as its `SKISHES_*` name, unless the new name is set too.
- When it starts, Skishes moves `~/.staf` to `~/.skishes` and renames `staf.db` to
  `skishes.db`. It leaves a link at each old name and writes a line about each move to the
  host log. With `SKISHES_HOME` or `STAF_HOME` set, the folder stays where it is, and only
  the database is renamed.
- The Staf service keeps running under its old label (`dev.staf.host` on macOS, `staf` on
  Linux), and `skishes service status` says that it was installed before the rename.

Then run `service install` once with the updated binary, such as `~/.local/bin/staf service
install`. It does three things:

1. It renames the binary to `skishes` and leaves a `staf` link, so both commands work. It
   also renames `staf.previous`, so that `skishes update rollback` still finds it.
2. It stops and removes the Staf service, and installs `dev.skishes.host` or
   `skishes.service` in its place.
3. It keeps the old service's settings, unless your terminal sets them again. The new
   service also has them under their `STAF_*` names, so a Staf build that rollback restores
   reads the same settings.

Browsers keep their sign-in, theme, and other saved settings. Apps, scripts, and messages
from before the rename keep working, because Skishes still reads the old names that they
use.

### Backups

A backup needs a stopped host, so that the database and the files in the folder match.
`skishes backup create` refuses while a host runs on the folder, and no host can start until
the backup finishes.

```sh
skishes service stop                      # or stop `skishes serve`
skishes backup create                     # writes skishes-backup-<date>-<time>.tar here
skishes service start
skishes backup verify skishes-backup-2026-12-13-210455.tar
```

`create` takes `--out <file>`, `--include-credentials`, and `--include-agent-homes`. It writes
the archive with mode `0600` and prints its SHA-256. The archive is a plain tar file, so
`tar -tvf` lists it. Its last entry, `skishes-backup.json`, lists every file with its size
and SHA-256.

| In the archive | Why |
|---|---|
| `skishes.db`, as one consistent copy | Conversations, records, memory, schedules, run history, app versions and records, people, password and session hashes, push subscriptions, and bot settings without their tokens |
| `people/` | Agents, instructions, workspaces (with scripts, check state, and app pages), skills, avatars, and command grants |
| `attachments/` | Files in conversations, except those of temporary chats |
| `secrets.json`, `auth/`, and each agent's `computer/` folder, **only with `--include-credentials`** | Integration and bot tokens, saved secrets, the push key, provider sign-ins and API keys, and the browser profiles of agent computers |
| Each agent's `home/` folder, **only with `--include-agent-homes`** | Packages that agents installed. It can be large, and tools there can keep their own sign-ins. |
| Never | `host.lock` and `host.json` (the running host's lock), `cli-session.json` (this machine's CLI sign-in), `restored.json`, logs, `updates/`, `backups/`, `speech/`, `bin/`, `trash/`, and legacy `harness/` data. Claude Code keeps its sign-in in `~/.claude`, outside the folder. |

Neither a backup nor the copy before an update holds temporary chats. Skishes removes them from
the database copy, zeroes the space that they used, and leaves out their attachment files.

Treat every archive as private, even without credentials: the database and workspaces hold
the household's messages and files. An archive with credentials equals the household's
sign-ins, and Skishes does not encrypt it. Keep it on an encrypted disk, or encrypt it with
a tool such as `age`. Without credentials, sign in to providers, Google, and bots again after
a restore. Browsers then need to allow notifications again, because the push key changes.

A restore ends every sign-in, unused invite, and reset link, because the backup may hold some that
you ended after you made it, such as those of a lost phone. It also removes the devices that got
notifications for anyone with a password. Everyone signs in again. The passwords are those from the
time of the backup, so **if somebody changed a password since then because it was known to others,
change it again** before you make the restored host reachable.

#### Restoring

```sh
skishes backup restore skishes-backup-2026-12-13-210455.tar                   # into SKISHES_HOME
skishes backup restore skishes-backup-2026-12-13-210455.tar --home /data/skishes
```

Restore checks the whole archive before it writes anything. It refuses an archive that was
cut short or changed, a database newer than this Skishes reads, and a folder that is not
empty, and then it changes nothing. It never restores `host.lock`, `host.json`, or
`cli-session.json`.

While it writes, restore holds the target folder's lock, so a host cannot start on that folder
until the restore finishes, and restore refuses a folder that a running host holds. It leaves
an empty `host.lock` behind, as any host does. If a restore was stopped partway, run it again
on the same folder: it removes the hidden `.restoring-…` folder that the stopped restore left.

**A restored copy starts inactive.** It runs no scheduled tasks, summary retries, Discord or
Slack bots, push notifications, or automatic update checks, even after a restart, so it never
does the same work as the host that it came from. **Run now** waits too. You can open it,
read it, and chat with it. A banner in Skishes, the host log, and `skishes doctor` say that
it is inactive.

1. Start the restored copy and check it.
2. Stop the host that the backup came from for good.
3. Press **Activate** in the banner, or run `skishes backup activate`. The command works
   while the copy runs, or on a stopped folder so that it starts active.

When it activates, a task that is more than five minutes overdue does not catch up. It gets
one **Missed** entry in its run history, as after downtime, and a missed one-time task turns
off. A task within five minutes of its time runs, and a saved summary retry that is due runs
once.

To copy the folder by hand instead, stop Skishes and copy the whole `SKISHES_HOME`, leaving
out `host.lock`, `host.json`, `cli-session.json`, legacy `harness/` data, `bin/`, and
`speech/`. A copy made this way has no restore marker, so it starts active. Keep the source
host stopped.

Skishes refuses to run two hosts on the same folder. A second `skishes serve` on the same
`SKISHES_HOME` waits 5 seconds, then exits and names the host that is running. This also
applies on another port, and it adds a warning under **Settings → Logs** on the running host.
A host that crashed leaves nothing to clean up, and the next start takes over at once. The
guard needs the folder on a local disk. It cannot see a **copy** of the folder in another
place, which is why a restored copy waits for you to activate it.

The [Linux VM drill](vm-drill.md) runs install, service, reboot, upgrade, rollback, backup,
restore, and uninstall on a clean Debian guest.

## Checking usage and storage

The host owner can open **Settings → Usage** to see what the household's agents use and what
fills the data folder. Pick the last 24 hours, 7 days, or 30 days.

- **Model use** shows answers, model requests, and input, cached, and output tokens by provider
  and model, person, agent, or scheduled task. Subscription plans show "Plan allowance". See
  how much of a plan is left in **Settings → Providers**. Skishes has no price list, so API
  providers show tokens, and a cost appears only when the provider reported one.
- **Top conversations** shows the ten conversations that used the most tokens. For another
  person's conversation, you see who and which agent, but not the title or what was said.
- **Scheduled tasks** shows each task's runs, quiet runs, reports, and failures, and the newest
  error for your own tasks. A task that is failing now is marked **Failing**.
- **Storage** shows the data folder by category, such as the database, attachments,
  workspaces, home folders, backups, the trash, and logs, and what fills the database. Skishes
  measures it on this machine and keeps the answer for 5 minutes. Press **Measure again** after
  you clean up. Skishes never deletes the trash by itself, so it is the usual place to free
  space. After each update, Skishes keeps only the newest backups from before updates (5 by
  default). See [Backups from before updates](#backups-from-before-updates).

Nothing on this page leaves the host. Other household members don't see it.

## Running on your Mac today

```sh
./dist/skishes serve
```

Sign Skishes in to ChatGPT under **Settings → Providers** in the web app, or with
`./dist/skishes login chatgpt`. Follow the device-code instructions in your browser.

Skishes listens on `http://127.0.0.1:4280`. While only the host owner exists with no
password set, loopback requests sign in automatically. Once you set a password in
the **You** page or add another household member in **Settings → People**, Skishes
requires sign-in for both the web app and the CLI (`skishes auth login`). It stops when you
close the terminal. To keep it running, see [An always-on server](#an-always-on-server).

The CLI remembers which host gave it a sign-in, and sends the sign-in to no other host. When you
point the CLI at another address with `SKISHES_URL`, sign in there too.

Sign out on a shared computer to end that browser session in all of its tabs.
Other browsers and devices stay signed in. A turn continues on the host even if
you close every tab or sign out everywhere. Sign back in and open the thread to
see its current progress or finished reply. A password reset link ends all of
that account’s previous sessions. So does a new password that the host owner sets for
someone with **Set password** in **Settings → People**. When you change your own password on the
**You** page, only the browser that you use for it stays signed in.

## An always-on server

Scheduled tasks run only while the host runs. Run Skishes as a service so that it starts at
login and restarts after a crash.

ChatGPT and API providers connect directly from Skishes. Install Claude Code on the host
if you want to use Claude Subscription.

### Mac (a Mac mini, or your Mac)

```sh
./dist/skishes service install     # start now, at every login, and after a crash
./dist/skishes service status      # installed, running, and the process ID
./dist/skishes service stop        # stop it until `service start` or the next login
./dist/skishes service start
./dist/skishes service uninstall   # stop it and remove the launchd file
```

`skishes service install` writes a launchd agent to
`~/Library/LaunchAgents/dev.skishes.host.plist` and loads it. The agent runs `skishes serve`
with these settings:

- **Program.** It runs the same Skishes that you ran `install` with. For `dist/skishes`, that is
  the binary's full path. From source (`bun apps/server/src/main.ts service install`), it
  is Bun with that checkout's `main.ts`, so the service keeps using that checkout. If you
  move or rebuild the binary somewhere else, run `install` again.
- **Environment.** It copies `SKISHES_HOME`, `SKISHES_HOST`, `SKISHES_PORT`, `SKISHES_PUBLIC_URL`,
  `SKISHES_ALLOWED_HOSTS`, `SKISHES_ALLOW_UNSANDBOXED_SCRIPTS`, `SKISHES_DISABLE_UPDATES`, and
  `SKISHES_UPDATE_BASE` from your terminal when they are set. To change one, set it and run
  `install` again. It also sets `SKISHES_SERVICE=launchd`, which tells Skishes that launchd starts
  it again after an update.
- **PATH.** launchd's own `PATH` cannot find tools in places such as `~/.local/bin` or
  Homebrew, so the agent gets your terminal's `PATH` plus the usual system folders.
- **Restarts.** launchd starts Skishes again when it stops for any reason. launchd waits at
  least 10 seconds between starts.
- **Log.** Output goes to `logs/skishes.log` in `SKISHES_HOME`. The file grows until you delete
  or truncate it.

Running `install` again replaces the file and restarts the service, so it is safe to
repeat. Do not also run `skishes serve` in a terminal on the same port while the service is
running.

A launchd agent runs only while the host owner is signed in to the Mac. On a Mac mini
that might restart on its own, such as after a power cut, turn on automatic login for
that account.

For testing, three variables change what `skishes service` touches: `SKISHES_SERVICE_LABEL`
(default `dev.skishes.host`), `SKISHES_LAUNCH_AGENTS_DIR` (default `~/Library/LaunchAgents`),
and `SKISHES_LAUNCHCTL` (default `/bin/launchctl`).

### Linux (a home server or desktop)

```sh
skishes service install     # start now, at boot when lingering is on, and after a crash
skishes service status      # installed, running, the process ID, and lingering
skishes service stop        # stop it until `service start` or the next boot
skishes service start
skishes service uninstall   # stop it and remove the unit file
```

`skishes service install` writes a systemd user unit to `~/.config/systemd/user/skishes.service`,
then runs `systemctl --user daemon-reload`, `enable skishes.service`, and
`restart skishes.service`. The unit runs `skishes serve` with the same program, settings, and
`PATH` rules as the Mac service above (with `SKISHES_SERVICE=systemd`), restarts it 5 seconds after it stops for any
reason (`Restart=always`), and appends its output to `logs/skishes.log` in `SKISHES_HOME`.
Running `install` again rewrites the unit and restarts the service with the new settings.

A user service stops when its owner logs out, unless lingering is on for that account.
`skishes service status` says whether it is. To turn it on, run
`sudo loginctl enable-linger $USER` once.

For testing, `SKISHES_SERVICE_LABEL` (default `skishes`), `SKISHES_SYSTEMD_USER_DIR` (default
`~/.config/systemd/user`), `SKISHES_SYSTEMCTL`, and `SKISHES_LOGINCTL` change what `skishes service`
touches.

#### Install on another machine over SSH

1. On your build machine, run `bun install --frozen-lockfile` in the checkout.
2. Run `scripts/deploy.sh user@host`. The script builds for the host's Linux
   architecture and installs the binary in `~/.local/bin/skishes`. It only copies the binary.
3. On the Linux host, install `bubblewrap` for sandboxed commands and
   [scheduled scripts](automations.md#safety-limits-for-script-runs).
4. Run `~/.local/bin/skishes service install` as the account that will run Skishes. To reach
   it through Tailscale, set a password first. Run `ssh -L 4280:127.0.0.1:4280 user@host` on your
   own computer, open `http://127.0.0.1:4280`, and set the password in the **You** page. Then run
   the install command again with `SKISHES_PUBLIC_URL` set.
5. Run `~/.local/bin/skishes login chatgpt` to sign in to ChatGPT. Follow the sign-in instructions in your browser. For Claude Subscription,
   install Claude Code 2.1.337 or newer, then sign in under **Settings → Providers** or run
   `claude auth login` as the service account.
6. Run `~/.local/bin/skishes doctor` to check the running service, owner password,
   configured URL, provider sign-in, and script sandbox. Open Skishes and try a chat
   with the provider you signed in to.

To update, use [Updating Skishes](#updating-skishes). You can also run the deploy script again
and then run `systemctl --user restart skishes.service` on the host. A binary from the deploy
script is a local build, which counts as dev build 0, so either channel replaces it with
its next build. To check the new process, run `skishes doctor`. If you change the public URL,
port, or other service settings, rerun `skishes service install` with those settings.

#### Optional packages for agent computers

On Debian and Arch Linux, open **Settings → Host features** and turn on **Skish computers**.
Choose **Download and install packages** to install bubblewrap, Chromium, Xvfb,
fonts, and certificate packages through the host's package manager. On Arch Linux,
run the regular system update first if the package database is missing or stale.

If the host needs administrator approval, open a terminal on that Linux machine and
run `skishes computer install`. Back in Labs, choose **Check packages**. Each agent can
then have Computer enabled in its [Tools settings](agents.md#agent-computers).
Turning Labs off stops the browser and keeps the agent grants, packages, and profiles
for the next time you enable it. An installation that you already requested can finish.
The first run that uses the tool starts the browser.

#### Firecrawl on this computer

A Linux host can run its own [Firecrawl](https://github.com/firecrawl/firecrawl) server for
[web search](agents.md). Install [Podman](https://podman.io/docs/installation) 5 or newer with its
`passt` package, then open **Settings → Web search**, set up **Firecrawl**, choose **This computer**, and
choose **Install**. This needs no administrator access, but the account that runs Skishes must be an
ordinary one with ranges in `/etc/subuid` and `/etc/subgid`, which most distributions add by
themselves. Docker is not used, because access to it is as good as administrator access.

The download is about 1.3 GB and takes 3.5 GB of disk space. The server uses about 1.2 GB of
memory. It runs as one Podman pod, which `podman pod ps` lists as `skishes-firecrawl-<id>`:

| Container | What it does |
| --- | --- |
| `api` | Firecrawl itself: takes the requests and turns pages into text |
| `browser` | A Chromium browser that opens pages which need one |
| `searxng` | [SearXNG](https://docs.searxng.org/), which asks Google, Bing, DuckDuckGo, Brave, Startpage, and Mojeek. Firecrawl's own search uses only DuckDuckGo, which blocked it in our trial. |
| `postgres` | Firecrawl's list of jobs |
| `rabbitmq` | Tells Firecrawl when a job is done |
| `redis` | Firecrawl's short-lived counters and locks |

- **It starts and stops with Skishes.** For about ten seconds after a start, searches go to the next
  provider, if **Search with** has one. It keeps no data between starts.
- **Only this computer can reach it,** on a new port at each start. The containers can reach the public
  internet, but not your home network or this computer, so a page that opens in the browser cannot
  either.
- **Websites and search engines see this computer's internet address.** Some block it for a while.
- **Skishes downloads only when you choose Install or Update.** It fixes the exact version of each
  container. When a newer Skishes has other versions, the installed ones go on running and
  **Update** appears in the settings.
- **Stop** keeps the files. **Remove** deletes them.

If it cannot start, the card and **Settings → Logs** show Podman's message.
`podman logs skishes-firecrawl-<id>-api` shows Firecrawl's own.

### Unraid (Planned)

- Run Skishes in a Docker container. Map an appdata share, such as `/mnt/user/appdata/skishes`,
  to `/data` and set `SKISHES_HOME=/data` so that data survives updates.
- Sign in to ChatGPT from the Unraid terminal with `docker exec -it skishes skishes login chatgpt`.
- Verify that bubblewrap can sandbox commands inside the container before supporting Unraid.

## Local voice calls

Install [uv](https://docs.astral.sh/uv/getting-started/installation/) on the Skishes
host. Make sure that the Skishes service can find `uv` on its `PATH`.

1. Sign in to Skishes as the host owner. Turn on **Local voice calls** in
   **Settings → Labs**, then select **Open voice settings**.
2. In **Settings → Host features**, select **Install** under a voice model, and wait until it
   says **Ready**. You can install both.
   - **Pocket TTS** has 21 English voices, runs on any host, and needs about 3 GB of disk space.
   - **Caramel-2** has the most natural voices: one female and one male, each in five tones. It
     needs a Mac with Apple Silicon (about 4 GB of disk space), or Linux on x86-64 with an
     NVIDIA GPU (about 7 GB), and up to 5 GB of GPU memory during calls.

   Skishes downloads the Python packages and models, and then tests transcription and playback.
   If setup fails, check `speech/setup.log` in the Skishes data folder and select **Retry setup**.
3. Open Skishes on localhost or over HTTPS. Select an agent's name in the header and
   open **Voice**. Play a sample of any voice and select the one that you want.
   Each agent has its own voice.
4. Under **During a call**, choose **Speak to interrupt** or **Tap to interrupt**.
   Tap to interrupt suits a speakerphone in a noisy room. **Spoken progress
   updates** gives short spoken updates while the agent works quietly.
5. Open the agent's feed or an existing thread and select the handset in the
   header. Allow microphone access. When the call screen says **Listening to
   you**, speak and pause to send a message. Select **Stop**, or speak when
   Speak to interrupt is on, to cut off the agent's reply.
6. Use **Mute** to silence your microphone or **Transcript** to read along.
   **Minimize** lets you review the conversation and respond to approvals.
   Select **Expand call** to return to the call screen.
7. Select **End call** to release the microphone. In the finished **Voice call** card,
   select the arrow button (**Open transcript**) in its top-right corner to read the call. From there, **Continue in chat**
   takes you to the message box.

When an update to Skishes changes the speech worker, such as adding voices, Skishes runs setup
again by itself when it starts, for each voice model that was ready before. It first tests the
new worker with the files that it already has, and downloads only if that fails. Calls wait until
setup finishes, unless another voice model is ready. If setup fails, **Settings → Host
features** shows why and offers **Retry setup**.

To remove a voice model, select **Uninstall** under it in **Settings → Host features**. Skishes
stops it and deletes its files. Uninstalling the last one deletes the whole `speech/` folder.
Agents that used its voices speak in the other model's first voice until you choose a new one.
The Python that `uv` downloaded stays, because other programs can use it.

Skishes saves the installed models and environment under `speech/` in its data
folder. It starts the worker when a call or sample needs it, stops it after 10 minutes
without use, and reuses the files after a restart.

Caramel-2 comes from [Cloudy](https://cloudy.so) under the Apache License 2.0. Skishes downloads
it from a fixed revision on [Hugging Face](https://huggingface.co/naklecha/caramel-2), checks each
file's SHA-256, and keeps its `LICENSE` and `NOTICE` with it in `speech/models/caramel-2/`. On an
NVIDIA GPU, the first test takes about a minute longer, because it compiles the GPU code.

On a Linux x86-64 host with an NVIDIA GPU, the host owner can select **NVIDIA GPU
(CUDA)** under **Playback device** in **Settings → Host features**. This downloads the CUDA packages for
Pocket TTS. Transcription uses the CPU. Select **CPU** to switch playback back.

### Use a manually managed worker

A worker that you manage yourself can only use Pocket TTS.

From a Skishes source checkout on the host, run the worker with `uv`.

```sh
uv run scripts/local-voice.py --download
uv run scripts/local-voice.py
```

The first command downloads NVIDIA's [Parakeet TDT
v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) through the
[sherpa-onnx export](https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8)
and [Pocket TTS](https://kyutai-labs.github.io/pocket-tts/). It saves the Parakeet
models and voice presets under `~/.cache/skishes-voice` or
`$XDG_CACHE_HOME/skishes-voice`. Pocket TTS stores its weights in the Hugging Face
cache during setup and reads them offline when serving calls.
Keep the second command running while you use calls. It listens at
`127.0.0.1:8763`. Start Skishes with `SKISHES_VOICE_PORT=8763`. If Skishes runs as a
service, rerun `skishes service install` with that environment variable and your
existing service settings. To use another port, pass the same number to
`--port` and `SKISHES_VOICE_PORT`.

## Command network access

Skishes' own loop gives sandboxed commands public HTTP and HTTPS access through a proxy
when **Internet for commands** is on. The proxy blocks private networks, loopback, and
addresses assigned to the Skishes host.
Commands that use `HTTP_PROXY` or `HTTPS_PROXY`, such as curl and npm, can reach public
destinations. Programs that require a direct connection need host access.

To allow an agent to reach a service on another machine in your home network, create
`people/<person-id>/command-access.json` under `~/.skishes`. Use `default` for the host
owner's agents. List each service with its private IP address and port. For example:

```json
{
  "lan": ["192.168.1.20:8080"]
}
```

The grant applies to that person's agents when **Internet for commands** is on. An agent
with networking off runs in the offline sandbox.

## Host access

In **Settings → Access**, the host owner chooses what each agent's commands can use, after signing in
with a password:

| Can use | What its commands reach |
|---|---|
| **Its own folders** | Skishes' sandbox: the workspace, its home folder, and the folders that you granted. This is the default. |
| **This computer, ask about private things** | Everything that the Skishes service account can, except private places. The agent asks you in chat before it opens one. |
| **Everything on this computer** | Everything that the service account can, without asking. That includes credentials, other apps' data, and other people's files that the account can open. |

With **Internet for commands** on, both host levels also use the host's own network, including the local
network and the Skishes web interface. With it off, commands run offline. What a command reads still
goes to the model provider.

**Private places** are:

- Every hidden file and folder in the service account's home folder, such as `~/.ssh` and `~/.config`.
  Installed tools, such as `~/.bun`, `~/.nvm`, and `~/.local/bin`, are readable but not writable.
  Commands also cannot make new hidden files there, such as a missing `~/.zshenv`. On Linux, they cannot
  make anything directly in the home folder, but they can work in the folders that it holds.
- On macOS, also `~/Library`, the Keychain, the SSH agent, and opening or controlling other apps.
- On Linux, also the sockets of systemd user services, the desktop, containers, and SSH agents.
- The sockets that tmux and similar programs keep in the temporary folder, because they reach your open
  terminals.

When an agent needs one, a card in chat shows the exact place and the agent's reason. You can approve
it for that answer, always for that agent, or always for all of your agents that ask. **Settings →
Access** lists the saved ones, each with **Remove**. An agent of another person in the household
cannot ask, because the files belong to the host owner.

An approval is for the place itself. If a link replaces it later, the approval opens nothing.

**Skishes' own data** (`~/.skishes`) stays blocked at both host levels, apart from the agent's own
folders. So do the temporary folders of other answers and scripts. For an agent that can use everything, you can turn off **Block Skishes' own data**.

Limits to know about:

- Commands with a block run in a sandbox, so `sudo` and tools that start their own sandbox, such as
  Homebrew builds on macOS, do not work. On Linux, this needs bubblewrap.
- The middle level protects against mistakes and a misled agent. It does not stop a command from changing an ordinary
  file that you run later, such as a script in a project.
- An agent that can use everything can start a program outside the sandbox through launchd or systemd.
  The block on Skishes' data stops accidents there, not a program that sets out to get around it.
- On macOS, a command can read the environment variables of the account's other programs. No sandbox rule
  stops it, and it holds for sandboxed commands too. Do not start Skishes, or other programs on the
  same account, with secrets in environment variables.
- An agent that had host access before these levels existed keeps everything, including Skishes'
  data, until you change it.

A change applies from the agent's next answer. An approved place opens at once, and a command that is
already running keeps the access under which it started. Skishes records each change in the host log.
The grant is stored as `hostAccess` in the agent's `agent.json`, and the places that are open to all
of your agents are in `~/.skishes/host-places.json`. You can also write `"hostAccess": true` by
hand, which allows everything, including Skishes' data.

An agent cannot turn on host access for itself, give it to an agent that it creates, or
pass it to a coworker, and its tools cannot turn on networking while it has host access.

Earlier versions had a `"fullAccess": true` setting for a whole person in
`command-access.json`. On its first start after the update, Skishes gives host access to
each of that person's agents whose networking was on, because only those ran commands on
the host. Then it removes `fullAccess` from the file and keeps the `lan` grants. The host
log lists the converted agents, and **Settings → Access** marks them **From full
access**.

### Processes that commands leave behind

When a command or a scheduled script ends, Skishes stops every process that it started,
including ones that it moved to the background or into a new session. If the host stops
without a chance to clean up, its next start stops what its earlier runs left. Skishes
keeps marker files for this in `runs/` under `~/.skishes`. It stops only processes that
carry the mark of one of its own runs in that folder, so services that you started
yourself keep running. On macOS, a host command with networking on and no blocks has only its process
group as a mark, so a process that it moves into a new session can keep running.

## Running a service next to Skishes

Some work should keep running all the time, such as a sync client that keeps a notes vault
up to date, a file watcher, a small local API, or an MCP server. Skishes does not start or
supervise such a service. Run it as its own launchd agent or systemd user service, next to
Skishes, and give agents access to its folders. Then:

- Stopping, restarting, or updating Skishes leaves the service running.
- Stopping a command, or the end of a run, leaves the service running. Skishes stops only
  processes that carry the mark of one of its runs, and a service that launchd or systemd
  starts carries none.
- You stop and start the service yourself, with `launchctl` or `systemctl --user`.
- A backup of Skishes does not include the service, so a restored copy never starts a
  second one. After a restore on a new machine, set the service up again there.

The steps below use Obsidian Headless Sync (`ob sync --continuous`) as the example. It is in
open beta, and it is not tested with Skishes yet. Use a device without the Obsidian desktop
app's Sync, as Obsidian asks. Install it and sign in yourself, in a terminal, before you
make the service: `npm install -g obsidian-headless`, `ob login`, and
`ob sync-setup --vault "<remote vault>" --path ~/Vaults/Household`.
The checks behind this section are in
[research/owner-managed-services.md](research/owner-managed-services.md).

### Make the service

On a Mac, save a launchd agent as `~/Library/LaunchAgents/com.example.vault-sync.plist`. Use
your own label and absolute paths. launchd does not read your shell's `PATH`, so the plist
sets one where `ob` finds Node:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>com.example.vault-sync</string>
	<key>ProgramArguments</key>
	<array>
		<string>/opt/homebrew/bin/ob</string>
		<string>sync</string>
		<string>--continuous</string>
		<string>--path</string>
		<string>/Users/you/Vaults/Household</string>
	</array>
	<key>EnvironmentVariables</key>
	<dict>
		<key>PATH</key>
		<string>/opt/homebrew/bin:/usr/bin:/bin</string>
	</dict>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<dict>
		<key>SuccessfulExit</key>
		<false/>
	</dict>
	<key>ProcessType</key>
	<string>Background</string>
	<key>StandardOutPath</key>
	<string>/Users/you/Vaults/logs/vault-sync.log</string>
	<key>StandardErrorPath</key>
	<string>/Users/you/Vaults/logs/vault-sync.log</string>
</dict>
</plist>
```

```sh
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.example.vault-sync.plist   # start
launchctl print gui/$(id -u)/com.example.vault-sync | grep -E 'state|pid|runs'          # status
launchctl kickstart -k gui/$(id -u)/com.example.vault-sync                             # restart
launchctl bootout gui/$(id -u)/com.example.vault-sync                                  # stop
```

`KeepAlive` with `SuccessfulExit` set to false starts the service again after a crash, about
10 seconds later, and leaves it stopped after a clean exit. Like Skishes, a launchd agent runs
only while you are signed in to the Mac.

On Linux, save a systemd user unit as `~/.config/systemd/user/vault-sync.service`:

```ini
[Unit]
Description=Obsidian Headless Sync for the household vault

[Service]
ExecStart=/usr/local/bin/ob sync --continuous --path %h/Vaults/Household
Restart=on-failure
RestartSec=5
StandardOutput=append:%h/Vaults/logs/vault-sync.log
StandardError=append:%h/Vaults/logs/vault-sync.log

[Install]
WantedBy=default.target
```

```sh
systemctl --user daemon-reload
systemctl --user enable --now vault-sync      # start now and at every boot
systemctl --user status vault-sync            # status
systemctl --user restart vault-sync           # restart
systemctl --user disable --now vault-sync     # stop, and do not start at boot
```

Turn on lingering once (`sudo loginctl enable-linger $USER`), as for Skishes, so that the
service runs without a login. Keep the log in a file, as above, if an agent should read it:
commands in Skishes' sandbox cannot read the systemd journal.

The service manager already runs only one copy. If your service keeps a PID file of its own,
put it in `$XDG_RUNTIME_DIR` or `/tmp`, which a reboot clears, so that a PID from before the
reboot cannot block the next start.

### Give agents the vault

The service runs with your account's access. Agents see only what you grant in their
`agent.json`, and their own tools cannot change these fields:

```json
{
  "name": "Notes",
  "readOnlyFolders": ["~/Vaults/Household", "~/Vaults/logs"]
}
```

- `readOnlyFolders` lets the agent's commands, file tools, and scheduled scripts read a folder,
  but not change it. Start a vault here.
- `writableFolders` lets the agent change a folder. Move the vault here only when you want the
  agent to edit it, because a remote device can change the same note at the same time. You can
  also grant one subfolder, such as `~/Vaults/Household/Inbox`, as writable inside a read-only
  vault. Scheduled scripts never get writable folders, so for them that subfolder stays
  read-only.
- Neither list may overlap Skishes' data folder, and a read-only folder cannot sit inside a
  writable one. Each folder must exist. An agent whose folder is missing does not load, and it
  disappears from the list until the folder is back.
- Changes apply from the agent's next answer. The agent's **Profile → Access** lists both kinds
  of folders. An agent with [host access](#host-access) can change them anyway.

Only agents with host access can stop or restart the service. A sandboxed agent cannot reach
launchd or the systemd user manager. An agent that asks
about private things needs your approval for `apps` on macOS or `services` on Linux first. On Linux, a host-access command needs
`export XDG_RUNTIME_DIR=/run/user/$(id -u)` before `systemctl --user`.

### Check that it is healthy, not only running

launchd and systemd report a service as running while its process lives, even if it stopped
syncing. Check its progress too:

- Use the service's own status command, if it has one, such as `ob sync-status`.
- Or have the service write the time of its last progress to a small file in a folder that
  the agent can read, and compare that time with how often it should change. A file that is
  older than a few intervals means the service is stuck.

A scheduled script can do this check without a model, because scripts can read the agent's
read-only folders. Suppose that the service touches `~/Vaults/logs/last-sync` each time it
makes progress. Add a scheduled task to the agent with this **Workspace script** and no
prompt, every 15 minutes:

```sh
test -n "$(find /Users/you/Vaults/logs/last-sync -mmin -30)"
```

In a script, `~` is the agent's workspace, so write the full path. The script fails when the
file is older than 30 minutes or missing, and the agent's feed shows a notice when the check
starts to fail and when it works again. A quiet check costs no AI tokens. To have the agent
look into it, add a prompt and make the script print what it found only when something is
wrong (see [Scheduled tasks](automations.md)). You can also ask an agent with the folder
granted to check the file or read the log in a chat.

## Updating Skishes

Each copy of Skishes knows its version, its channel, and the commit that it was built from.
`skishes --version` prints all three, for example
`Skishes 0.2.0-dev.57+1a2b3c4 (dev, commit 1a2b3c4d5e6f)`.

### Channels

- **Stable** is a release, such as `v0.2.0`, that the host owner publishes on purpose.
- **Dev** is a build of every push to `main` that changes more than docs. Its version looks
  like `0.2.0-dev.<build number>+<short commit>`.

A host offers the channel's current build whenever that build is not the one that it runs.
If that build is older, such as after switching from Dev to Stable, Skishes asks before it
installs it. A host that runs from source (`bun run dev`) never checks or updates.

Under the version, **Settings → Updates** links to the running build on GitHub: its
release notes for a stable build, or its commit for a dev build.

### Turning on checks

Skishes fetches nothing until the host owner asks. Open **Settings → Updates**, which only the
host owner sees, and do one of these:

- Press **Check now** to check once.
- Turn on **Check automatically**. Skishes then checks about 10 seconds after it starts, and
  every hour on Stable or every 15 minutes on Dev. After a failed check, it tries again
  after 5 minutes, then waits twice as long each time, up to the normal interval.

A check downloads `manifest.json` and `manifest.json.sig` from the channel's GitHub release.
The request carries only the user agent `skishes/<version> (<channel>)` and the last `ETag`,
and nothing about your household. Set `SKISHES_DISABLE_UPDATES=1` and rerun
`skishes service install` to turn the updater off completely.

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

After you confirm the update in Skishes' dialog, the sidebar icon spins with the current step
in its tooltip, and Skishes:

1. Reads the manifest again and checks its Ed25519 signature against the public key in the
   build. It refuses a build whose database schema is older than your database.
2. Downloads the build for this system to `updates/` and checks its size and SHA-256.
3. Copies `skishes.db` to `backups/before-<version>/` while the host runs. The copy leaves out
   temporary chats.
4. Runs the new binary with `version --json` and checks that it reports the expected
   version, channel, and commit.
5. Keeps the old binary as `skishes.previous` next to it, renames the new one into place, and
   exits. launchd or systemd starts the new build.
6. Once the new build has run for a minute, deletes old `backups/before-*` folders and keeps
   the newest 5. See [Backups from before updates](#backups-from-before-updates).

The page follows each step, waits for the host to come back, reloads, and shows "Updated to
<version>" in **Settings → Updates** when that pane was open. Clicks during an install join
the same install.

Skishes installs updates only when it runs under `skishes service`, because it relies on the
service manager to start it again. Its binary and the binary's folder must be writable by
the account that runs Skishes. **A service installed before version 0.2.0 needs
`skishes service install` once more**, so that the service sets `SKISHES_SERVICE`.

### Updating from the CLI

Sign in as the host owner (`skishes auth login`) if sign-in is on, then:

```sh
skishes update status                 # this build, the channel, and the last check
skishes update check                  # check the channel now
skishes update check --channel dev    # switch to the dev channel and check it
skishes update apply                  # install the channel's build and wait for the restart
skishes update apply --allow-older    # install it even though it is older than this build
```

`status`, `check`, and `apply` ask the running host, so they use the same updater as the
web app.

### Rolling back

Run the installed binary, such as `~/.local/bin/skishes update rollback`. It swaps
`skishes.previous` back into place, keeps the build that it replaced as the new
`skishes.previous`, and restarts the service. Running it again goes forward again.

Rollback refuses when the newer build migrated the database past what the previous build
reads. It then names the backup to restore. To go back in that case, stop Skishes
(`skishes service uninstall`, or `systemctl --user stop skishes.service`), copy
`backups/before-<version>/skishes.db` over `skishes.db`, delete `skishes.db-wal` and `skishes.db-shm`,
run `skishes update rollback`, and start the service again. Changes made after the update are
lost.

A rollback from Skishes to a Staf build works through the links that the upgrade left
behind. The Staf build reads `~/.staf` and `staf.db`, which point at the new names, and the
`STAF_*` settings that `skishes service install` wrote into the service. It runs under the
Skishes service, but its own `service` and `update` commands look for the Staf service:

- Going forward again with `update rollback` puts the Skishes build back but cannot restart
  the service. Restart it with `launchctl kickstart -k gui/$(id -u)/dev.skishes.host` or
  `systemctl --user restart skishes.service`, which keeps its settings.
- To stop it, run `launchctl bootout gui/$(id -u)/dev.skishes.host` or
  `systemctl --user disable --now skishes.service`.

Do not delete the `staf` links while a Staf build might run.

### Backups from before updates

Before each update, Skishes copies the database to `backups/before-<version>/skishes.db`.
After the update, Skishes keeps the newest 5 of these copies and deletes the rest. It
waits until the new build has started and run for a minute, so an update that fails, or a
build that does not start, keeps every backup. It prunes once for each update.

- **Newest** means the order of the updates, which is when each copy was made. It is not
  the order of the version numbers, because switching from Dev to Stable installs an older
  version.
- The copy from before the running build always stays, even when it is not among the
  newest, because a rollback may need it.
- Skishes deletes only `before-*` folders that hold a `skishes.db` copy. It never deletes
  archives from `skishes backup create`, the trash, or other files. A folder with files that
  Skishes did not write stays in place, and the host log names it.

In **Settings → Updates**, the host owner sees how many backups there are and their total
size. **Backups to keep** sets the number, from 1 to 50, or **Keep every backup**, which
turns the automatic deletion off. **Delete old backups** deletes all but the newest backups
now.

From a shell on the host, whether or not Skishes runs:

```sh
skishes backup prune --keep 5 --dry-run   # list what would go, and the space it would free
skishes backup prune --keep 5             # delete it, and print what went and the space freed
```

If a prune stops halfway, run it again. Each folder is renamed to `.deleting-before-*`
before it is deleted, and the next prune removes what is left.

### Cutting a stable release

Releases come from the **Release** workflow in GitHub Actions
(`.github/workflows/release.yml`). It signs each manifest with the private key in the
Actions secret `SKISHES_RELEASE_SIGNING_KEY`. `scripts/release-key.sh` creates that key once
and writes its public key into `apps/server/src/release-key.ts`.

1. On `main`, set `version` in `apps/server/package.json` to the release version, such as
   `0.2.0`, and push. Dev builds then carry that version, such as `0.2.0-dev.57`.
2. In GitHub, open **Actions → Release → Run workflow**, pick `main`, set **channel** to
   `stable`, and enter the version.
3. The workflow runs the tests and builds the four targets in one job, which can only read the
   repository. A second job, which installs no packages and runs no build, signs the manifest and
   publishes release `v0.2.0`, which creates the tag. Dev builds take the same path, and both
   channels release only from `main`. Hosts on Stable find it at their next check.
4. Set `apps/server/package.json` to the next version, such as `0.3.0`, and push, so that
   later dev builds sort after the release.

## Reaching Skishes from other devices

By default, Skishes listens only on `127.0.0.1` and accepts only local connections. Remote
access requires a password on the host owner's account and an allowed external hostname:

1. **Set a password locally first.** Open `http://127.0.0.1:4280` on the host machine and
   set a password in the **You** page. Until then, Skishes does not start with a non-loopback
   `SKISHES_HOST`, a `SKISHES_PUBLIC_URL`, or `SKISHES_ALLOWED_HOSTS`, and `skishes service install`
   refuses those settings. Without a password, Skishes signs in every request that looks local, and
   a proxy that removes the forwarding headers makes a remote visitor look local.
2. **Serve Skishes over HTTPS on a private network.** The recommended setup is
   [Tailscale](https://tailscale.com) with `tailscale serve`, which gives your devices a
   private HTTPS address without opening any router ports.

After five wrong passwords for a username within 15 minutes, Skishes refuses that username for a
second, and the wait doubles with each further wrong password, up to a minute. It works the same for
a username that does not exist, so the answer does not show which ones do. People who are signed in
do not notice it. Someone who keeps guessing can delay a sign-in, so sign in from a device that
is still signed in, or stop Skishes from the outside network, if that happens.

Before someone signs in, the host answers only a health check, the sign-in routes, and
invite links. The health check at `/api/health` returns the Skishes version and nothing about
the AI providers. The provider status in Settings and in `skishes status` needs sign-in, and
only the host owner sees which account a provider uses.

### Tailscale Serve (recommended)

After you set a password, keep Skishes listening on `127.0.0.1`, pass your Tailscale HTTPS address
in `SKISHES_PUBLIC_URL`, and let `tailscale serve` terminate HTTPS:

```sh
# 1. Start Skishes on loopback with your Tailscale HTTPS origin.
SKISHES_PUBLIC_URL=https://your-machine.tail12345.ts.net ./dist/skishes serve

# 2. Proxy Tailscale HTTPS traffic to Skishes in the background.
tailscale serve --bg 4280
```

Setting `SKISHES_PUBLIC_URL` automatically adds that hostname to Skishes' allowed `Host` list,
and it makes household invite links created from `127.0.0.1` use your Tailscale HTTPS
address so that family members can open them on their phones.

If another app already uses Tailscale HTTPS on port 443, you can give Skishes its own
port. For example, use `tailscale serve --bg --https=4280 http://127.0.0.1:4280`
and set `SKISHES_PUBLIC_URL=https://your-machine.tail12345.ts.net:4280`. Include the
port in the Google OAuth redirect URI if you connect Gmail or Calendar.

If you use a separate reverse proxy on your home network (such as Caddy, Nginx, or
Traefik), set `SKISHES_PUBLIC_URL` (and, if needed, a comma-separated `SKISHES_ALLOWED_HOSTS`
list) and configure the proxy to forward `Host`, `X-Forwarded-Proto`, and
`X-Forwarded-Host`. To bind Skishes directly on a non-loopback interface instead of a local
reverse proxy, set `SKISHES_HOST` after setting a password.

### Install as a phone or desktop app (PWA)

When opened over HTTPS (such as via Tailscale Serve):

- **iPhone / iPad (Safari):** open Skishes' HTTPS address, tap **Share**, and tap **Add to
  Home Screen**.
- **Android (Chrome):** open Skishes' HTTPS address and choose **Install app** from the
  browser menu.
- **Desktop (Chrome / Edge / Safari):** install Skishes from the browser's address bar or
  **Add to Dock** menu.

Skishes bundles its manifest, service worker (`/sw.js`), and icons locally inside the binary
with no third-party assets. The service worker never caches `/api/` responses or event
streams; it shows a simple offline screen if the host is unreachable and handles incoming
Web Push notifications. Attachments and workspace files tell the browser not to store
them, so the next person who signs in on a shared browser cannot open them from its cache. The
browser keeps the app's script and stylesheet for a year, because each build gives them new
names, and it checks the page itself on every load. Text is gzipped for any browser that
accepts it.

### Push notifications

Open **Notifications** on the **You** page on any device that is signed in over HTTPS (or
`localhost`) to turn on alerts for that device:

- On **iPhone and iPad**, install Skishes to your Home Screen first (**Share → Add to Home
  Screen**), open Skishes from the Home Screen icon, and then enable notifications in
  **Notifications** on the **You** page.
- Choose which events notify you: **Approvals and secret requests** (on by default),
  **Scheduled task reports** (on by default), and **Answers that finish while you are away**
  (off by default).
- Skishes generates a local P-256 VAPID keypair once and stores it in `~/.skishes/secrets.json`
  (mode `0600`). Notifications are encrypted end-to-end with RFC 8291 (`aes128gcm`) and
  sent directly from your host to each browser's standard push endpoint without any
  third-party relay or account.
- Skishes accepts only the push services of Chrome and other Chromium browsers
  (`fcm.googleapis.com`), Firefox (`push.services.mozilla.com`), Safari (`push.apple.com`),
  and Edge on Windows (`notify.windows.com`), over HTTPS on the standard port. It removes
  any other saved device the next time it sends, never follows a redirect from a push
  service, and gives up on a delivery after 10 seconds.
- A device gets notifications only while the sign-in that turned them on lasts. A password change,
  a reset link, or an expired sign-in stops them. They continue once the same person signs in on
  that device again.
- Signing out automatically unregisters that browser's push endpoint so that shared
  devices do not continue receiving alerts for the previous account.

### Using the CLI remotely

Point the CLI at your HTTPS address and sign in once:

```sh
export SKISHES_URL=https://your-machine.tail12345.ts.net
skishes auth login
skishes status
```
