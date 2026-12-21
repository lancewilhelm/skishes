# Execution environments: sandboxed agents, direct host use, and persistent services

December 13, 2026. Research only. Nothing in the product changed.

This note audits where Skishes runs an agent's work today. It then compares other agent hosts and
isolation tools, and it proposes an opt-in path for direct host use beside the isolated default.
The acceptance case is Obsidian Headless running continuous sync for one scoped vault.

**How to read the evidence.** Each claim carries one of these labels:

- **Observed (code):** read in this worktree at commit `0b1043f`.
- **Observed (run):** reproduced in a disposable check on this Mac (macOS 27.2.1, Bun 1.4.5).
- **Documented:** stated by a primary source, linked inline or in [Sources](#sources).
- **Inferred:** a conclusion drawn from the above that nobody ran.
- **Untested:** a proposal or open fact that needs a check.

## Summary

**Recommendation.** Keep the sandbox as the default for everything. Add a third kind of work,
an **owner-approved service**, beside turn commands and scheduled tasks. Skishes supervises
each service as its own child process, in the same sandbox that agent commands use, with its
own folders, its own network allowlist, logs, readiness, restart, stop, and revocation. Treat
direct host access as a separate grant that the host owner gives **to one agent or one
service**, not to every agent of a person. Do not adopt containers, microVMs, or hosted
sandboxes as a requirement. Offer them later as optional runners.

Before that work, fix three gaps that this audit found:

1. **Full host access is easy to re-enable by accident.** `fullAccess` is a per-person grant,
   and it takes effect for every agent of that person whose command network is on. An agent
   can turn its own network on through `update_my_profile`, which is enabled by default. So
   turning the network off is not a durable way to remove host access. (Observed, code.
   Not reproduced live.)
2. **On macOS, a command's processes can outlive the turn.** A child that calls `setsid()`
   leaves the process group that Skishes kills. In the check below, the child kept running
   after the turn and wrote to the workspace three seconds later. It stayed inside the
   sandbox. Linux confines commands in a PID namespace, so this does not happen there
   unless the agent has full access. (Observed, run on macOS. Linux side documented.)
3. **The app folder race has a write-side gap.** The read path refuses a symbolic link
   before it opens the page. The write path, however, treats a page that it cannot read as
   "no change" and renames into the folder anyway. A long-lived process from item 2 makes
   the timing window easier to hit. (Observed, code. Not exploited.)

The first implementation should land in this order: grant fixes, macOS process cleanup, app
folder hardening, then a sandboxed service runner proven with a fake service, then the
Obsidian check against a disposable account. Section 6 has acceptance criteria for each step.

## 1. What Skishes does today

### 1.1 Where work runs

| Kind of work | Starts from | Runner | Lifetime | Network | Folders |
| --- | --- | --- | --- | --- | --- |
| Turn command (`terminal` tool) | A chat or scheduled turn | macOS: `sandbox-exec` with `SHELL_PROFILE`. Linux: `bwrap` with all namespaces unshared. | One command. Skishes kills the process group when the command exits, times out, or is stopped. | Off, or a per-command proxy for public HTTP and HTTPS. | Workspace, agent home, the turn's temporary folder, `writableFolders`, and the person's skills (read-only). |
| Turn command with `fullAccess` | Same | `/bin/sh -c` with no sandbox | Same kill, without a PID namespace on either OS | Direct, as the host user | Everything the host user can reach. File tools stay scoped. |
| Scheduled script | A scheduled task | macOS: `sandbox-exec` with the narrower `PROFILE`. Linux: `bwrap`. | 60 seconds by default, then the group is killed | None. A Unix socket answers `skishes tool` calls. | The workspace only, plus a private temporary folder |
| Scheduled script, unsandboxed | Same, when `SKISHES_ALLOW_UNSANDBOXED_SCRIPTS=1` and no sandbox works | `/bin/sh -c` | Same | Direct | Host user |
| Agent computer (Labs) | A turn that uses the `computer` tool | Linux only: `bwrap` with its own process and network namespaces, Chromium, and a virtual display | Stops after ten minutes idle or when access is revoked. One runs at a time. | Through Skishes' public web proxy | The agent's `computer/` profile only |

Evidence: [`agent-shell.ts:52-76`](../../apps/server/src/agent-shell.ts#L52),
[`mac-script-runner.ts:55-91`](../../apps/server/src/mac-script-runner.ts#L55),
[`linux-script-runner.ts:17-25`](../../apps/server/src/linux-script-runner.ts#L17),
[`linux-script-runner.ts:69-89`](../../apps/server/src/linux-script-runner.ts#L69),
[`script-runner.ts:25-49`](../../apps/server/src/script-runner.ts#L25),
[`scheduler.ts:32`](../../apps/server/src/scheduler.ts#L32),
[`scheduler.ts:552-588`](../../apps/server/src/scheduler.ts#L552),
[`computers/service.ts:13`](../../apps/server/src/computers/service.ts#L13),
[`linux-script-runner.ts:95-114`](../../apps/server/src/linux-script-runner.ts#L95),
[spec: Agent computers](../spec.md#agent-computers-in-labs). (Observed, code.)

Nothing today runs for longer than a turn, a 60-second script, or an idle-limited computer.
Skishes' own process is the only long-lived service. It installs itself as a launchd
LaunchAgent with `KeepAlive` or a systemd user unit with `Restart=always` and
`KillMode=mixed` ([`service.ts:329-362`](../../apps/server/src/service.ts#L329),
[`service.ts:446-470`](../../apps/server/src/service.ts#L446)). (Observed, code.)

### 1.2 Host access compared with sandbox access

| | macOS sandbox | Linux sandbox | `fullAccess` on either OS |
| --- | --- | --- | --- |
| Reads outside the grants | System folders, `/opt`, `/Library`, `/private/etc`, and metadata of every path (`file-read-metadata` is allowed everywhere) | System folders, `/etc`, `/opt` (read-only) | Anything the host user can read |
| Writes | Workspace, home, turn temporary folder, `writableFolders` | Same, with the temporary folder mounted at `/tmp` | Anything the host user can write |
| Other processes | Can signal and inspect only processes in the same sandbox | Sees only its own PID namespace | All of the host user's processes |
| Environment | A fresh `env` with `HOME` set to the agent home, a fixed `PATH`, and proxy variables | Same | Same environment, but `HOME` is only a hint, because absolute paths work |
| Credentials | Host keychains and `~/.ssh` are outside the profile | Not mounted | Reachable |
| Model told | "Commands and file tools are sandboxed." | Same | "Commands have the host user's full access." |

Evidence: [`mac-script-runner.ts:55-70`](../../apps/server/src/mac-script-runner.ts#L55),
[`agent-shell.ts:84-101`](../../apps/server/src/agent-shell.ts#L84),
[`adapter.ts:1136-1152`](../../apps/server/src/harness/chatgpt/adapter.ts#L1136).
(Observed, code.) The disposable check confirmed that a sandboxed process cannot list `/Users`
while the host process can. (Observed, run.)

`sandbox-exec` is marked **DEPRECATED** in its macOS man page, which points developers to the
App Sandbox. It still works on macOS 27.2.1. (Documented, local `man sandbox-exec`; observed,
run.) Skishes depends on it for every command on macOS, so this is a long-term platform risk.

### 1.3 Grants by person and by agent

| Grant | Held by | Who can set it | Where | Takes effect |
| --- | --- | --- | --- | --- |
| `network` (Internet for commands) | Agent | A signed-in person in **Profile → Access**. **The agent itself** through `update_my_profile` (applies at once in chat, waits for approval in scheduled runs). An agent with `manage_agents` can set it on new and existing agents. | `agent.json` | Next turn |
| `writableFolders` | Agent | Host owner only, by editing `agent.json`. Agents and the API refuse it. | `agent.json` | Next turn |
| `computer` | Agent | The person, in **Tools** | `agent.json` | When the Labs runtime is ready |
| Tool switches, such as `self_profile` and `manage_agents` | Agent | The person. `manage_agents` cannot be granted by an agent. | `agent.json` | Next turn |
| `lan` (one private IP and port each) | **Person** (all of their agents) | Host owner, by editing a file | `people/<id>/command-access.json` | Next turn, when the agent's network is on |
| `fullAccess` | **Person** (all of their agents) | Host owner, by editing a file | Same file | Next turn, **only when the agent's network is on** |
| `SKISHES_ALLOW_UNSANDBOXED_SCRIPTS` | Host | Host owner, in the service environment | Process environment | Restart |

Evidence: [`agents.ts:42-44`](../../apps/server/src/agents.ts#L42),
[`agents.ts:115`](../../apps/server/src/agents.ts#L115) (network on by default),
[`agents.ts:322-326`](../../apps/server/src/agents.ts#L322),
[`http.ts:1189-1192`](../../apps/server/src/http.ts#L1189),
[`skishes-tools.ts:218-221`](../../apps/server/src/skishes-tools.ts#L218),
[`skishes-tools.ts:3102-3112`](../../apps/server/src/skishes-tools.ts#L3102),
[`skishes-tools.ts:3143-3146`](../../apps/server/src/skishes-tools.ts#L3143),
[`command-access.ts:6-19`](../../apps/server/src/command-access.ts#L6),
[`agent-shell.ts:54`](../../apps/server/src/agent-shell.ts#L54),
[`adapter.ts:302-308`](../../apps/server/src/harness/chatgpt/adapter.ts#L302),
[deployment guide](../deployment.md#command-network-access). (Observed, code.)

**Findings.**

- **G1. Full access follows the person, not the agent.** One file line gives host access to
  every current and future agent of that person. New agents start with network on, so a
  newly created agent has host access on its first turn. (Observed, code. Inferred
  consequence.)
- **G2. The network switch doubles as the host access switch.** `fullAccess` applies only
  when `network` is true. A person who turns networking off to remove host access can see it
  return when the agent sets `network: true` through `update_my_profile`. The tool describes
  that field as "Let sandboxed shell commands reach the public internet", which understates
  what it does for a person with `fullAccess`. (Observed, code. Not reproduced live.)
- **G3. Host file access and host network access cannot be granted apart.** Full command access cannot be enabled offline. An agent can still use a separately
  granted writable folder with networking off. (Observed,
  code.)
- **G4. File grants are good but owner-only and file-based.** `writableFolders` must exist,
  must be absolute, and must not overlap the Skishes data folder
  ([`agents.ts:484-500`](../../apps/server/src/agents.ts#L484)). There is no read-only grant
  for host folders beyond the person's skills, no expiry, and no record of who granted what.
  (Observed, code.)

### 1.4 Networking

- Each networked command gets its own forward proxy, which closes when the command ends. It
  accepts plain HTTP and `CONNECT` tunnels only. It resolves the name once, refuses loopback,
  reserved, and host interface addresses, and refuses private ranges unless one IP and port
  is granted. It dials the address that it checked, so a second DNS answer cannot change the
  target ([`command-proxy.ts:56-77`](../../apps/server/src/command-proxy.ts#L56),
  [`command-proxy.ts:105-190`](../../apps/server/src/command-proxy.ts#L105)). (Observed, code.)
- On macOS, the profile allows TCP only to `localhost:<proxy port>`. On Linux, the command
  has its own network namespace with loopback and a relay to the proxy socket
  ([`mac-script-runner.ts:79-81`](../../apps/server/src/mac-script-runner.ts#L79),
  [`agent-shell.ts:172-201`](../../apps/server/src/agent-shell.ts#L172)). (Observed, code.)
- A program must honor `HTTP_PROXY` or `HTTPS_PROXY`. Node does so only with
  `NODE_USE_ENV_PROXY=1` or `--use-env-proxy`, available from Node 22.21 and 24.5, and the
  Node project still calls it experimental
  ([Node enterprise network guide](https://nodejs.org/en/learn/http/enterprise-network-configuration)).
  (Documented.) Whether WebSocket clients inside a given Node program follow it is
  **untested**. This matters for Obsidian Headless, which needs Node 22 or later.
- The proxy has no allowlist of public hosts. A command with network on can reach any
  public HTTP or HTTPS host. (Observed, code.) The spec lists per-job destinations as
  **Planned** ([spec: Security](../spec.md#security)).
- **Inferred edge case.** On macOS, a process that outlives its command (see 1.6) keeps a
  sandbox rule for one fixed loopback port. If a later command's proxy happens to bind the
  same port number, the old process could use that proxy and its grants. The odds are low
  because ports are random, but the rule should not depend on that.

### 1.5 Folders

The layout keeps settings outside the agent's reach: `agent.json` and `AGENTS.md` sit beside
`workspace/`, not in it ([spec: Data on disk](../spec.md#data-on-disk),
[`agents.ts:293-330`](../../apps/server/src/agents.ts#L293)). Each turn gets a fresh
temporary folder under `/private/tmp` or `/tmp`, which Skishes deletes at the end
([`agent-shell.ts:136-166`](../../apps/server/src/agent-shell.ts#L136)). The agent home
persists for installed packages. (Observed, code.)

Two places are written by both the agent and Skishes' own unsandboxed process: the
workspace's `apps/` folder (section 1.7) and generated images. Any such shared folder needs
care, because Skishes' process can follow a symbolic link that the agent planted.

### 1.6 Process cleanup on macOS and Linux

Both runners start the command with `detached: true`, so it leads a new process group. When
the command exits, times out, or is stopped, Skishes sends `SIGKILL` to that group
([`agent-shell.ts:84-133`](../../apps/server/src/agent-shell.ts#L84),
[`agent-shell.ts:363-367`](../../apps/server/src/agent-shell.ts#L363)). Scheduled scripts do the
same ([`scheduler.ts:552-588`](../../apps/server/src/scheduler.ts#L552)). (Observed, code.)

- **Linux.** `bwrap --unshare-all` puts the command in a new PID namespace, where bwrap runs
  a small PID 1. bwrap "exits to clean up the sandbox when there are no other processes in
  the sandbox left", and the kernel kills every process in a PID namespace when its init
  exits. `--die-with-parent` ties the sandbox to Skishes. A process that calls `setsid()`
  stays in the namespace, so it dies with it. (Documented:
  [bwrap manual](https://github.com/containers/bubblewrap/blob/main/bwrap.xml),
  [pid_namespaces(7)](https://man7.org/linux/man-pages/man7/pid_namespaces.7.html).
  Not run in this pass, because this machine is a Mac.)
- **macOS.** Seatbelt has no process namespace. A process group kill reaches only processes
  that stayed in the group. (Inferred from the code. Confirmed below.)
- **Full access on either OS** has no namespace, so it behaves like macOS. (Inferred.)
- **Skishes restarts.** On Linux, the systemd unit's `KillMode=mixed` stops the whole
  service cgroup, so stragglers die when Skishes stops (per systemd.kill(5), which this pass
  did not re-read). On macOS, launchd kills only "remaining processes with the same process
  group ID as the job" (Documented, local `man launchd.plist`, `AbandonProcessGroup`).
  Commands run in their own groups, so a command that is running when Skishes crashes on
  macOS can outlive Skishes. (Inferred. Untested.)

**Disposable check (Observed, run).** The script ran Skishes' real `AgentShell` with the
`mac-sandbox` runner, a scratch workspace, and network off. It started three commands:

1. `(exec -a <tag>-plain sleep 40) &`: a plain background child.
2. A Perl child that calls `POSIX::setsid()` and then runs `sleep 40`.
3. A Perl child that calls `setsid()`, waits three seconds, and then writes `late.txt` in the
   workspace.

After each command returned and `shell.close()` ran, Skishes waited 4.5 seconds:

```text
survivors: [" 6978  6978 skishes-cleanup-8847f34d-setsid 40"]
late file: written after the turn
```

The plain child died. The `setsid` child survived, and the writer finished its write after
the turn. A second check showed that an escaped process keeps the sandbox: its attempt to
list `/Users` was denied. The survivor was killed by hand afterward. Scheduled scripts use a
narrower profile that also allows `process-fork`, so they are probably affected the same way.
(Inferred, untested for scripts.)

**What this means.** The escaped process cannot read the host's files. It can keep changing
the workspace, the agent home, and granted folders after the person thinks the turn is over.
It can also keep retrying the race in section 1.7. The model is told that "processes end with
this turn", which is not true on macOS.

### 1.7 The saved app folder race, described defensively

[Open questions](../open-questions.md#can-an-agent-swap-an-apps-folder-while-skishes-reads-or-writes-it)
already records this. The audit adds detail on both paths. This section describes
conditions and fixes only.

**Read path.** `readAppFile` checks with `lstat` that `apps/` and `apps/<slug>/` are real
folders. Then it opens `apps/<slug>/index.html` with `O_NOFOLLOW`, which protects only the
last part of the path ([`apps.ts:73-92`](../../apps/server/src/apps.ts#L73)). If a folder in
the path becomes a symbolic link between the check and the open, Skishes' process follows
it. It would read a file named `index.html` from the link's target into the app's versions,
which only the person sees. (Observed, code.)

**Write path.** `write` creates a temporary file inside `apps/<slug>/` with `flag: "wx"`,
calls `readAppFile`, and then renames the temporary file to `index.html`
([`apps.ts:336-365`](../../apps/server/src/apps.ts#L336)). Two details widen the read
path's window:

- `wx` refuses an existing file, but it follows a linked folder, so the temporary file can
  land in the link's target.
- If `readAppFile` returns `null`, which is what it does when the folder has become a link,
  `write` skips its change check and still renames. The callers check the app first
  (`open` in `restore` and `saveSource`), but the check and the write are separate steps.

The result would be a page that Skishes wrote, named `index.html`, in another folder that
the host user can write. The content is always one of that app's own versions or the
person's edit. (Observed, code. Not exploited.)

**Conditions.** The agent must control a process that changes the folder at the right
moment, while a person or a turn makes Skishes snapshot, restore, or save the app. In the
sandbox, the link target can be any path, because creating a link does not need access to
its target. Turn-scoped processes limit the window to the turn. On macOS, an escaped
process (section 1.6) can retry for as long as it likes. (Inferred.)

**Fixes, in order of cost.**

1. In `write`, refuse the rename when `readAppFile` returns `null`. Create the temporary
   file in a Skishes-owned folder, and check that the app folder's device and inode are
   the same before and after the rename. This detects the swap. It does not prevent it.
   (Untested.)
2. After every open, compare the open file's `fstat` with an `lstat` of each part of the
   path, and fail closed on any difference. (Untested.)
3. Keep the canonical page in Skishes' database, which already holds every version, and
   let the agent change it through a tool or a mirror folder that Skishes rebuilds. This
   removes the shared folder. It changes how agents edit apps, so it needs a decision.
4. Walk the path with `openat(dirfd, part, O_NOFOLLOW | O_DIRECTORY)` through `bun:ffi`.
   This is the real fix on both OSes, but it adds native code. (Untested.)
5. Fix section 1.6, so that no agent process exists outside a turn on macOS.

## 2. How other products and tools do it

| | Isolation unit | Default | Escape to the host | Who grants | Network default | Long-running work | Limits |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Skishes today** | One command in Seatbelt or bwrap | Sandboxed | `fullAccess` per person | Host owner, by file | Public HTTP and HTTPS through a proxy | None beyond a turn or 60 seconds | Timeouts and output caps only |
| **OpenClaw** | Docker, Podman, SSH, OpenShell, or Crabbox container, per agent, session, or shared | Sandboxing **off**. When on, Docker has `network: "none"`, a read-only root, and `capDrop: ["ALL"]`. | `elevated` exec, which needs the global switch, a per-agent switch, and the sender on `allowFrom`. "Elevated does **not** grant extra tools; it only affects `exec`." | Gateway config, per agent and per sender | None in the Docker sandbox | `exec` with `background: true` "starts a durable service on Linux or macOS". Sandbox containers stop after 15 idle minutes. | tmpfs sizes and ulimits. The pages read state no memory or CPU limits. |
| **Hermes Agent** | Local shell, Docker, SSH, Modal, Daytona, Vercel Sandbox, and plugins | `local`: "Commands run directly on your machine with no isolation." | Choose the `local` backend | Gateway user allowlists. Approvals are a separate layer. | Docker: on, with `docker_network: false` to air-gap | `terminal(background=true)` and a `process` tool. Unfinished children are not kept after a timeout or crash. Under systemd, cron jobs run in a transient scope so that a gateway restart does not kill them. | Docker: `container_cpu`, `container_memory`, `container_disk`, and a 256-process limit |
| **Docker Sandboxes** | One microVM per sandbox, with its own kernel and Docker Engine | Default-deny network through a host proxy | None. The workspace is a live mount at the same path. | The `sbx` user | "All outbound TCP traffic … is blocked unless an explicit rule allows the destination." | Stop keeps the VM. No exposed ports are documented. | Not stated in the pages read |
| **Rootless containers (Podman Quadlet)** | One container, run as a systemd user service | Depends on the unit | Bind mounts | Unit files | Unit sets it. `Network=none` is supported. | systemd restart, plus `Notify=healthy` for readiness | cgroup v2 limits, such as `Memory=` |
| **Apple `container`** | One lightweight VM per container (Virtualization framework) | Mount "only necessary data into each VM" | Mounts | CLI user | Not stated in the pages read | Not stated in the pages read | `--memory`. Freed guest memory is not returned to the host. |
| **Remote (SSH or hosted)** | Another machine | Varies | Whatever the remote account can do | The remote account | Varies | The remote's own service manager | The remote's own limits |

Sources: [OpenClaw sandboxing](https://docs.openclaw.ai/gateway/sandboxing),
[modes and scope](https://docs.openclaw.ai/gateway/sandboxing/modes-scope-and-backend),
[Docker backend](https://docs.openclaw.ai/gateway/sandboxing/docker-backend),
[elevated](https://docs.openclaw.ai/tools/elevated),
[sandbox vs tool policy vs elevated](https://docs.openclaw.ai/gateway/sandbox-vs-tool-policy-vs-elevated),
[exec](https://docs.openclaw.ai/tools/exec),
[exec approvals](https://docs.openclaw.ai/tools/exec-approvals);
[Hermes configuration](https://hermesagent.com/docs/user-guide/configuration),
[tools](https://hermesagent.com/docs/user-guide/features/tools),
[cron](https://hermesagent.com/docs/user-guide/features/cron),
[security](https://hermesagent.com/docs/user-guide/security);
[Docker Sandboxes](https://docs.docker.com/ai/sandboxes/),
[architecture](https://docs.docker.com/ai/sandboxes/architecture/),
[isolation](https://docs.docker.com/ai/sandboxes/security/isolation/),
[defaults](https://docs.docker.com/ai/sandboxes/security/defaults/),
[install](https://docs.docker.com/ai/sandboxes/install/),
[FAQ](https://docs.docker.com/ai/sandboxes/faq/),
[Docker blog](https://www.docker.com/blog/why-microvms-the-architecture-behind-docker-sandboxes/);
[Podman Quadlet](https://docs.podman.io/en/latest/markdown/podman-systemd.unit.5.html),
[podman run](https://docs.podman.io/en/latest/markdown/podman-run.1.html);
[Apple container](https://github.com/apple/container),
[technical overview](https://github.com/apple/container/blob/main/docs/technical-overview.md).
(Documented. Hermes's SSH and Modal details and some Podman flags came from page summaries
rather than verbatim text, so treat them as lower confidence.)

**What Skishes should take from each.**

- **OpenClaw** separates three questions: whether a session is sandboxed, which tools it may
  call, and whether one command may run on the host. Its host escape needs several
  switches to agree, including the sender. Its own docs say that approvals "are **not** a
  per-user auth boundary". Skishes should keep person checks in its own auth layer and not
  in approval cards.
- **Hermes** shows that long-running background work needs a process registry with `poll`,
  `log`, `wait`, and `kill`, and an honest statement about what survives a restart. Its
  transient systemd scope for cron is a cheap way to survive a gateway restart on Linux. It
  also skips its dangerous-command checks inside containers, which is a reminder that a
  runner choice changes the approval story.
- **Docker Sandboxes** is the strongest local boundary here, with its own kernel, default-deny
  egress through a host proxy, and credentials injected by the proxy. It also needs a Docker
  sign-in, sends telemetry by default (with an off switch), and supports only Apple silicon
  Macs and Ubuntu 24.04 or later on Linux. The telemetry default and the account conflict with
  Skishes' privacy rules, so it can only be an optional runner that the owner installs
  separately. (Documented. The conflict is inferred from [AGENTS.md](../../AGENTS.md).)
- **Containers** give cgroup limits and clean teardown on Linux. On a Mac they mean a Linux VM
  (Docker Desktop or Apple `container`, which needs macOS 26 and Apple silicon) and a memory
  cost that the host does not get back. They are worth offering for workloads that need a
  different distribution or a stronger boundary. They are too heavy for the default.
- **Remote execution** over SSH to the owner's own machine keeps data in
  the household. Hosted sandboxes (Modal, Daytona, E2B, Vercel) send files and credentials to
  a third party. Skishes should support only the first unless the owner opts in per service.

## 3. Design: direct host use beside isolated agents

### 3.1 Principles

- **Sandboxed by default, host by grant.** Every new kind of work runs in Skishes' sandbox
  unless the host owner grants more.
- **Grants attach to the narrowest holder.** That is a service, then an agent. A person-wide
  grant is a shortcut that the owner chooses on purpose.
- **Separate switches for separate powers.** Host files, host processes, direct network, LAN
  addresses, and public hosts are separate grants.
- **An agent never widens its own access.** It may propose a change. A person approves what
  is within that person's grants, and the owner approves anything that widens access on the
  machine.
- **No new daemons or dependencies.** Skishes is already kept alive by launchd or systemd. It
  supervises the work that it starts.
- **Open-ended.** A service is any command that a person wants to keep running. Skishes does
  not ship a catalog.
- **Private.** Logs, metrics, and destination lists stay on the host.

### 3.2 Three kinds of work

| | Temporary command | Scheduled work | Persistent service (new) |
| --- | --- | --- | --- |
| Example | `pip install`, `rg`, a build | A poll every 15 minutes, a nightly report | `ob sync --continuous`, a small web hook receiver, a file watcher |
| Started by | A turn | The scheduler | Skishes at boot and on approval, then its own restarts |
| Ends when | The command ends, times out, or the turn stops | The script ends or hits its timeout (60 s today) | A person or the owner stops it, revokes it, or deletes the agent, or it fails too often |
| Approved by | The agent's existing grants | The person, when they save the task | The person for a sandboxed service inside their grants, and the owner for anything wider |
| Processes | Must all end with the command | Must all end with the run | Must all end on stop. Must not multiply outside the service. |
| Restarts | Never | The next schedule | On failure, with backoff and a crash-loop limit |
| Logs | The tool result, with spill to a file | The task card | A capped, rotated log in Skishes' data folder |
| Readiness | Not needed | Not needed | Required. "Starting", "ready", "degraded", and "failed" states. |
| Resource budget | Timeout and output caps | Timeout and output caps | Memory and CPU are measured and shown. Limits are enforced where the OS allows. |

The rule that separates them: **if work should continue after the turn or run ends, it is a
service, and it needs a service record.** A temporary command that tries to stay alive is a
bug to clean up, not a service.

### 3.3 Grant model

Replace per-person `fullAccess` with grants that name their holder (Untested design):

```jsonc
// Stored in skishes.db, written only by the host owner's session. Shown in Settings → Access.
{
  "id": "grant_…",
  "holder": { "kind": "agent", "personId": "owner", "agentId": "notes" }, // or { "kind": "service", "serviceId": "…" }
  "powers": {
    "hostCommands": false,            // turn commands without the sandbox
    "folders": [{ "path": "/Users/…/Vaults/Household", "mode": "rw" }],
    "lan": ["192.168.1.20:8080"],
    "publicHosts": ["*.obsidian.md"],  // empty means any public host, as today
    "directNetwork": false             // sockets that bypass the proxy
  },
  "grantedBy": "default", "grantedAt": "2026-12-13T…", "expiresAt": null, "note": "Obsidian sync"
}
```

- **Migration.** Read `command-access.json` as a person-wide grant, as today, and show it in
  Settings with a warning, so that the owner can narrow it.
- **Decouple from `network`.** `hostCommands` applies whether or not the agent's network is
  on. The `network` switch then means only "proxy for sandboxed commands".
- **Close G2 now.** Until the new model exists, `update_my_profile` and the fleet tools should
  not be able to turn `network` on for an agent whose person has `fullAccess`. Such a change
  should become an approval card for the person.
- **Approvals.** Host commands can be "ask each time" or "standing". OpenClaw and Hermes both
  offer this choice. A standing grant still lists the agent, the powers, and the expiry.

### 3.4 The service record and its lifecycle

```jsonc
{
  "id": "svc_…", "name": "Obsidian sync", "personId": "owner", "agentId": "notes",
  "argv": ["/opt/homebrew/bin/node", "/…/obsidian-headless/bin/ob", "sync", "--continuous", "--path", "/…/vault"],
  "binarySha256": "…",                        // checked at each start, so a changed binary needs re-approval
  "runner": "sandbox",                        // "sandbox" | "host" (owner only) | later "container" | "ssh"
  "state": "/…/.skishes/people/owner/services/svc_…/state", // HOME for the service, outside every workspace
  "folders": [{ "path": "/…/vault", "mode": "rw" }],
  "agentAccess": [{ "path": "/…/vault", "mode": "ro" }], // what the agent's own commands may see
  "network": { "mode": "proxy", "publicHosts": ["…"] },
  "env": { "NODE_USE_ENV_PROXY": "1" },
  "secrets": [],                               // references into secrets.json, given as env or files, never argv
  "readiness": { "kind": "alive", "seconds": 20 }, // or "log" with a pattern, "command", "tcp", or "file"
  "restart": { "policy": "on-failure", "maxPerHour": 6 },
  "budget": { "memoryMB": 300 },
  "onRevoke": [["…/ob", "sync-unlink", "--path", "/…/vault"]]
}
```

**Permissions.** The sandbox runner reuses `macShellCommand` and `bubblewrapShellCommand`,
with the service's `state` folder as `HOME`, its folders as the writable set, and no workspace
unless granted. A service gets no `skishes tool` socket by default. A service cannot edit its
own record. An agent that edits a record creates a proposal, and the card shows the
difference. (Untested.)

**Start and supervision.** Skishes spawns the service as its own child, in a new process
group, the way the computer service does. It records the PID and start time in the record's
state folder.

- **On Linux:** bwrap's PID namespace makes stop complete. Skishes' cgroup (`KillMode=mixed`)
  takes services down with Skishes, and Skishes starts them again at boot.
- **On macOS:** launchd will not clean a service's group when Skishes exits. At startup,
  Skishes should find services from the previous run by PID and start time, stop them, and
  then start fresh copies. (Inferred. Untested.)
- **Optional on Linux:** `systemd-run --user --unit=skishes-svc-<id> -p MemoryMax=… -p
  TasksMax=…` creates a transient unit without writing unit files. This adds cgroup limits
  and `systemctl --user status` for free. The systemd docs say that many sandboxing options
  need unprivileged user namespaces in user mode, and they say little about resource
  controls in user units. So Skishes should keep bwrap for confinement and use the transient
  unit only for limits. Its effect on a real host is untested.

**Readiness.** The default check is "alive for 20 seconds". Better checks are a log line that
matches a pattern, a health command that exits with 0 (run in the same sandbox), a loopback
TCP port, or a file that changes. The service shows **Starting** until the check passes,
**Ready** after it, **Degraded** when a health command fails while the process runs, and
**Failed** after the crash-loop limit. (Untested design. systemd's `Type=notify` and Podman's
`Notify=healthy` are the documented models.)

**Restart.** The policy is `on-failure`, with a delay that doubles from 1 second up to 5
minutes. A clean exit counts as stopped. After more than `maxPerHour` restarts, the service
moves to **Failed**, and the person gets one notice. launchd's 10-second throttle and
systemd's `Restart=on-failure` with start limits are the documented models. A Skishes update
restarts every service. That is acceptable for sync, and the page should say so.

**Logs.** stdout and stderr go to `services/<id>/logs/current.log`, which rotates at 5 MB
and keeps two files. They are written by Skishes, outside every agent's workspace. The person
and the owner see the tail in the service panel. The agent reads it with a `service_logs`
tool, which removes the values of the service's secrets before it returns text. Nothing
leaves the host.

**Stop.** Skishes sends `SIGTERM` to the group, waits 10 seconds, and then sends `SIGKILL`.
On Linux, bwrap's namespace ensures that everything ends. On macOS, Skishes then runs the
straggler sweep from section 6, step 2.

**Resource cost.** Show the RSS and CPU time of the service's processes, sampled every
minute from `ps` or `/proc`. Enforce a memory limit where possible: through the transient
systemd unit on Linux, and as a stop with a clear reason when the sampled RSS stays above
the budget on macOS. The owner sets household caps on the number of services and their total
memory. An Obsidian Headless process is a Node process, so it likely costs tens of megabytes
or more. The real number is **untested**.

**Revocation.** Revoking a service, deleting its agent, removing its person, or the owner
turning off **Services** in Labs stops the process. Skishes then runs `onRevoke` commands in
the same sandbox with a 30-second timeout, deletes the service's secrets, and removes its
folder grants from the agent. It keeps the state folder until the person deletes it, because
it may hold their data. The page shows what was kept. (Untested design.)

### 3.5 Runners

1. **Sandbox (first).** Seatbelt or bwrap, as above. It is the same code as turn commands,
   and it has no cost beyond the process itself.
2. **Host (owner only).** The same supervision without the sandbox, for software that cannot
   work in it. It requires a `hostCommands` grant on the service itself. The card shows that
   the service can read the owner's files.
3. **Container or VM (later, optional).** Podman on Linux, or Apple `container` on macOS 26,
   when the owner has installed it. Skishes would not install it.
4. **SSH (later, optional).** A service on the owner's own machine, through a key that the
   owner adds. Logs stream back over the same connection.

### 3.6 Network for services

Use the same proxy with a **public host allowlist** per service. For first-time setup, offer a
**learning mode**. The proxy records the host names that a service asked for during a
disposable trial, without contents, and the owner turns that list into the allowlist. Programs
that ignore proxy variables need `directNetwork`, which only the owner can grant, and on macOS
that means the host runner. (Untested design.)

## 4. Acceptance case: Obsidian Headless with a scoped vault

### 4.1 What the primary sources say

- Obsidian Headless is "a headless client for Obsidian services", in **open beta**. It
  installs with `npm install -g obsidian-headless` and "requires Node.js 22 or later".
- `ob login` takes `--email`, `--password`, and `--mfa`, or prompts for them.
  `ob sync-setup --vault … --path … [--password <E2E password>] [--device-name] [--config-dir]`
  links a local folder. `ob sync --continuous` keeps syncing. `ob sync-status` reports
  status. `ob sync-unlink` will "Disconnect a vault from sync and remove stored credentials".
  `ob logout` clears the stored login.
- `ob sync-config` offers `--mode bidirectional | pull-only | mirror-remote`,
  `--excluded-folders`, `--file-types`, and `--configs`. Those settings can narrow what syncs.
- "Do not use *both* the desktop app Sync and Headless Sync on the same device, as it can
  cause data conflicts."
- It needs "an active Obsidian Sync subscription".
- **Not stated:** where it stores credentials and settings, the endpoints that it contacts,
  how it logs, its exit codes, how it handles signals, and any guidance for running it as a
  service.

Sources: [Obsidian Headless](https://obsidian.md/help/headless),
[Headless Sync](https://obsidian.md/help/sync/headless). (Documented. The npm page refused
automated reads.)

### 4.2 The intended flow

1. The owner turns on **Services** in Labs and installs Node 22 or later and
   `obsidian-headless` on the host. Skishes does not install them.
2. A person asks their notes agent to keep their household vault in sync. The agent calls
   `propose_service` with a record like the one in section 3.4. The vault folder is a new,
   dedicated folder under the service's state, or a host folder that the owner names. Use a device
   that does not run desktop Obsidian Sync, even for a different vault.
3. The person sees a card with the command, the binary hash, the runner, the folders, the
   hosts, the readiness check, and the memory budget. A sandboxed service inside the
   person's grants needs only the person's approval. A host folder outside Skishes needs the
   owner as well.
4. Sign-in runs as a **setup step** in the same sandbox, with `HOME` set to the service's
   state folder. The email, password, MFA code, and E2E password come from Skishes' secret
   cards. Skishes passes them on standard input or as environment variables, never on the
   command line, because other local processes can read arguments. Whether `ob` accepts
   them that way, rather than only as flags or prompts, is **untested**.
5. Skishes starts `ob sync --continuous`. Report the process as **Running** separately
   from sync health. Verify what `ob sync-status` reports when offline before relying on it.
6. The agent's own commands see the vault read-only by default. Write access is a separate
   choice, because two writers (the agent and remote devices) can conflict.
7. Revoking runs `ob sync-unlink`, stops the process, and keeps the local vault files.

### 4.3 Acceptance criteria for the case

- The service starts within its readiness period after approval and after a Skishes restart.
- Killing the `ob` process makes Skishes restart it. Ten crashes in a row move it to
  **Failed** and send one notice.
- A file that a remote device adds appears in the vault. A file that the agent writes appears
  remotely, when the agent has write access.
- The service cannot read any folder outside its state folder and vault. In the sandbox,
  the vault's parent and the owner's other vaults are invisible.
- The proxy log for the service shows only allowlisted hosts. A request to any other host is
  refused.
- No secret appears in the process list, the service log, the transcript, or the model's
  input.
- Stop leaves no `ob` or `node` processes from the service, on both OSes.
- Revoke runs `ob sync-unlink`, after which the state folder holds no Obsidian credentials.
  The vault files remain.
- Memory use after an hour is shown and is below the budget, or the service is stopped with
  that reason.

## 5. Disposable checks that touch no real vault and install nothing

| Check | What it proves | Status |
| --- | --- | --- |
| **macOS straggler** (section 1.6). Run `AgentShell` with `mac-sandbox` on a scratch workspace. Start a `setsid` child. Look for it after `close()`. | The cleanup gap, and later, its fix | Ran. The gap exists. |
| **Linux straggler.** The same script on a Linux host with bwrap, in a scratch `SKISHES_HOME`. | That the PID namespace kills `setsid` children | Not run. Needs a Linux machine. |
| **Grant toggle** (G2). Use the fake provider and a scratch home. Write `command-access.json` with `fullAccess: true`, set the agent's network to off, and have a scripted turn call `update_my_profile` with `network: true`. Then run `id` and list `$HOME/..` in a terminal call. | Whether the agent regains host access | Not run. Use `bun run demo` or the `verify-skishes` skill's disposable mode. |
| **App folder race** (section 1.7). In a unit test, replace the app folder with a link to a scratch folder between `open` and `write`, using a test hook rather than timing. | That `write` refuses the rename after the fix | Not run. A test hook, not a timing attack. |
| **Fake service.** A 30-line Bun script that writes a heartbeat line every second, exits with code 1 when a marker file appears, starts a `setsid` grandchild, and calls a local HTTPS fixture through the proxy. | Restart and backoff, crash-loop limit, readiness by log line, log rotation, stop and the sweep, the allowlist, and revoke | Not built |
| **Proxy learning.** Point the fake service at two fixture host names through the proxy in learning mode. | That the allowlist builder records names and nothing else | Not built |
| **Obsidian dry run, without an account.** Run `ob --help` and `ob sync-status` from a temporary `npx` cache, with `HOME` set to a scratch folder, inside the sandbox with network off. Then list what it wrote under the scratch `HOME`. | Where `ob` stores state, and whether it starts in the sandbox | Not run. It downloads the package into a scratch cache, so it needs the owner's approval even though it installs nothing on the host. |
| **Obsidian live check.** Use a throwaway Obsidian account, a new remote vault from `ob sync-create-remote`, and a scratch vault folder. | Section 4.3 end to end | Not run. It needs a paid Sync subscription and a test account, which only the owner can decide. |

## 6. First implementation, in priority order

**Step 1. Close the grant gaps.** (Small.)
- `update_my_profile`, `update_agent`, and `create_agent` cannot turn `network` on when the
  person has `fullAccess`. The change becomes an approval card for the person instead.
- The tool's description and the Access panel say that, for that person, networking also
  turns on host access.
- *Acceptance:* the grant toggle check in section 5 fails to regain host access. A person's
  own switch still works.

**Step 2. Clean up stragglers on macOS.** (Small to medium.)
- After each command or script, sweep for processes left by that run. One candidate is to
  give each run a unique temporary path that only its profile allows, and then ask
  `sandbox_check()` through `bun:ffi` which live processes may read that path. That API is
  semi-private, so this is **untested**. A fallback is to sweep processes whose parent is
  launchd and that started during the run, then confirm each one with the same probe before
  killing it.
- If no reliable probe exists, change the model's environment text on macOS to "background
  processes may survive", and record the gap in the spec.
- *Acceptance:* the macOS straggler check reports no survivors, and a Skishes restart during a
  long command leaves nothing behind.

**Step 3. Harden the app folder.** (Small.)
- Distinguish a new page from a failed read of an existing page. Refuse the latter. Create the temporary file outside the app
  folder. Compare the folder's device and inode before and after.
- *Acceptance:* the test-hook check refuses the write and leaves the link's target unchanged.
  Normal saves, restores, and keeps still pass.

**Step 4. Add sandboxed services behind Labs.** (Medium.)
- The service record, a `propose_service` tool, person approval, the sandbox runner,
  readiness, restart and backoff, logs with secret removal, stop, revoke, the startup cleanup
  of orphans, RSS display, and per-service public host allowlists.
- *Acceptance:* every fake-service check in section 5 passes on macOS and Linux. Deleting the
  agent stops its services. With Labs off, no service runs.

**Step 5. Grants per agent and per service, and the host runner.** (Medium.)
- Move `fullAccess` and `lan` into owner-managed grant records, and show them in Settings.
  Add the host runner for services, approved by the owner only.
- *Acceptance:* a person-wide `command-access.json` still works and shows as a person-wide
  grant. A grant on one agent does not reach that person's other agents.

**Step 6. The Obsidian acceptance case.** (Small, once step 4 exists.)
- Run the dry run, then the live check, if the owner provides a test account.
- *Acceptance:* section 4.3.

Optional runners (Podman or Apple `container`, SSH) and transient systemd units for limits
come after daily use with step 6.

## 7. Risks

- **macOS sandbox longevity.** `sandbox-exec` is deprecated. If Apple removes it, macOS loses
  every sandbox that Skishes has. A VM runner is the fallback, at a real memory cost.
- **Services widen the time window for abuse.** A process that runs all day gives prompt
  injection or a compromised package more time than a turn does. Keep services free of tool
  sockets, give them narrow folders and an allowlist, and require re-approval when the
  binary's hash changes.
- **Supply chain.** `npm install -g` runs third-party code as the host user before Skishes is
  involved. That is the owner's step. Skishes should show the binary path and hash, and it
  should not install anything.
- **Data loss.** Sync clients can overwrite local or remote files. Obsidian warns against
  running two sync methods on one device. Default the agent to read-only access, and suggest
  `pull-only` until the person chooses otherwise.
- **Proxy compatibility.** Node's proxy support is experimental, and a WebSocket library
  inside a program may ignore it. If `ob` does not work through the proxy, the case needs the
  host runner or direct network, which is a wider grant.
- **Resource creep.** Several Node services can use hundreds of megabytes on a small host.
  Household caps and visible RSS are the defense. macOS has no cgroups, so its limits are
  enforced by stopping, not by the kernel.
- **Approval fatigue.** Too many cards train people to press Approve. Limit cards to changes
  that widen access, and show the difference rather than the whole record.

## 8. Unresolved decisions

1. **Who may approve a sandboxed service?** Options are the person alone, or the person and
   then the owner. This note recommends the person alone inside household caps.
2. **Where should vaults and other service data live?** Options are under the service's state
   in `~/.skishes`, which is backed up with Skishes, or in owner-named host folders.
3. **Should the agent edit apps through the shared workspace folder at all?** Moving pages
   into the database fixes the race completely, but it changes how agents build apps.
4. **Is `sandbox_check()` through `bun:ffi` acceptable?** It adds native calls to a
   semi-private API.
5. **Should person-wide `fullAccess` remain** after per-agent grants exist, or should it be
   migrated and then removed?
6. **Do services restart on a Skishes update** (simple), or does Skishes hand them over to
   transient systemd units on Linux so that they survive (more moving parts)?
7. **Does the owner fund a test Obsidian Sync account** for the live check?
8. **Is a learning mode for the proxy allowed** under the privacy rules? It records only host
   names, locally, during a trial that the owner starts.

## Sources

**Skishes code and docs** (this worktree, commit `0b1043f`):
[`agent-shell.ts`](../../apps/server/src/agent-shell.ts),
[`mac-script-runner.ts`](../../apps/server/src/mac-script-runner.ts),
[`linux-script-runner.ts`](../../apps/server/src/linux-script-runner.ts),
[`script-runner.ts`](../../apps/server/src/script-runner.ts),
[`command-proxy.ts`](../../apps/server/src/command-proxy.ts),
[`command-relay.ts`](../../apps/server/src/command-relay.ts),
[`command-access.ts`](../../apps/server/src/command-access.ts),
[`agents.ts`](../../apps/server/src/agents.ts),
[`apps.ts`](../../apps/server/src/apps.ts),
[`scheduler.ts`](../../apps/server/src/scheduler.ts),
[`service.ts`](../../apps/server/src/service.ts),
[`computers/service.ts`](../../apps/server/src/computers/service.ts),
[`harness/chatgpt/adapter.ts`](../../apps/server/src/harness/chatgpt/adapter.ts),
[`skishes-tools.ts`](../../apps/server/src/skishes-tools.ts),
[`http.ts`](../../apps/server/src/http.ts),
[spec](../spec.md), [deployment guide](../deployment.md), [agents guide](../agents.md),
[automations guide](../automations.md), [open questions](../open-questions.md),
[agent computers research](agent-computers.md).

**Operating systems:** local `man sandbox-exec` and `man launchd.plist` (macOS 27.2.1);
[systemd.resource-control](https://www.freedesktop.org/software/systemd/man/latest/systemd.resource-control.html),
[systemd.exec](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html),
[systemd.service](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html),
[systemd-run](https://www.freedesktop.org/software/systemd/man/latest/systemd-run.html),
[loginctl](https://www.freedesktop.org/software/systemd/man/latest/loginctl.html),
[pid_namespaces(7)](https://man7.org/linux/man-pages/man7/pid_namespaces.7.html),
[bubblewrap README](https://github.com/containers/bubblewrap),
[bwrap manual](https://github.com/containers/bubblewrap/blob/main/bwrap.xml),
[Node.js enterprise network configuration](https://nodejs.org/en/learn/http/enterprise-network-configuration).

**Agent hosts and isolation tools:** the OpenClaw, Hermes Agent, Docker Sandboxes, Podman,
Apple `container`, and Docker rootless pages linked in section 2, and
[Docker rootless mode](https://docs.docker.com/engine/security/rootless/).

**Obsidian:** [Obsidian Headless](https://obsidian.md/help/headless),
[Headless Sync](https://obsidian.md/help/sync/headless).
