# Staf

Staf is a personal agent host for a household. It runs existing agent harnesses (ChatGPT
through Codex, Gemini through Antigravity, and Claude through Claude Code) and gives them
a simple chat interface in the browser and the terminal. Read the [specification](docs/spec.md) for the design and the delivery plan.

Status: slices 1 through 8 are done. Chat works in the web app and the CLI on all three
harnesses. Households can add multiple people with Argon2id password sign-in, `HttpOnly`
session cookies, CLI authentication (`staf auth`), one-time invite and password-reset
links, and strict per-person isolation across agents, threads, scheduled tasks, memory,
secrets, SSE streams, and Gmail (while optionally sharing the host owner's Google Cloud
OAuth app client). Agents are managed from the sidebar in their own settings window
(Profile, Scheduled tasks, Memory, Tools, and Artifacts), appearance
preferences sync on the host per person, each agent has a feed with report cards
and its threads under it, threads support message attachments, each thread can switch provider, model,
reasoning level, and fast mode, and every harness connects to Staf's local MCP server
through `staf mcp-bridge` with scoped run tokens (`attach_file`, agent-scoped scheduled
tasks with optional workspace scripts and `staf tool`, FTS5 `conversation_search`,
per-agent `memory` with scheduled-run proposals and `staf memory`, person-scoped secrets
via `request_secret`, one direct PKCE Google connection per person, and opt-in Gmail and
Google Calendar read/write tools with inline approvals).

## Documentation

- [Agents](docs/agents.md): agent folders, settings, harness apps, Google Calendar, and examples
- [Automations, scripts, and integrations](docs/automations.md): scheduled scripts, `staf tool`, Google OAuth for Gmail and Calendar, secrets, and approvals
- [Running Staf](docs/deployment.md): where files live, backups, running Staf as a service, and updates
- [Specification](docs/spec.md): the design and the delivery slices
- [Decisions](docs/decisions.md): what was decided, and why
- [Open questions](docs/open-questions.md): concerns and questions that are not settled yet
- [Memory](docs/memory.md): the planned design for agent memory

## Requirements

- macOS or Linux
- [Bun](https://bun.sh) 1.4 or later, to build from source
- At least one harness: the [Codex CLI](https://github.com/openai/codex) with a ChatGPT
  account, Antigravity's `agy` command, or [Claude Code](https://claude.com/claude-code)

## Quick start

```sh
bun install
bun run build                 # writes dist/staf
./dist/staf serve             # http://127.0.0.1:4280
./dist/staf login codex       # or sign in under Settings → Providers in the web app
```

To keep Staf running after you close the terminal, so that scheduled tasks keep firing,
install it as a service on macOS or Linux with `./dist/staf service install`. Run
`./dist/staf doctor` to check the host. See
[Running Staf](docs/deployment.md#an-always-on-server).

`./dist/staf --version` prints the version, channel, and commit. A host that runs as a
service can update itself from **Settings → Updates** or `staf update`, once the host owner
turns on checks. See [Updating Staf](docs/deployment.md#updating-staf).

In another terminal:

```sh
./dist/staf ask "Is it going to rain tomorrow?"
./dist/staf ask --harness claude --model haiku "And the day after?"
./dist/staf chat
./dist/staf apps              # list ChatGPT apps that an agent may be given
```

`staf login codex` keeps its login in `~/.staf/harness/codex`. Your everyday Codex setup
(its MCP servers, hooks, and instructions) does not affect Staf runs.

## Development

```sh
bun run dev                          # host with live reload of the web app
STAF_HARNESS=fake bun run dev        # same, with a fake harness that needs no login
bun test
bun run typecheck
```

## Data

Staf keeps everything in `~/.staf` (set `STAF_HOME` to change it). The first time you open
the web app, a short walkthrough makes your first agent. Each agent's instructions live in
`~/.staf/people/<person-id>/agents/<agent-id>/AGENTS.md`, and the host owner's person ID is
`default`. See [Running Staf](docs/deployment.md) for the full layout.

The host listens on 127.0.0.1 by default. Set a password in **Settings → Account** before
adding household members or exposing Staf over a private network (slice 6 covers remote
access, the PWA, and push notifications).

## License

[MIT](LICENSE). Staf runs Codex, Claude Code, and Antigravity, which you install and sign
in to yourself. Their own licenses and terms apply to them.
