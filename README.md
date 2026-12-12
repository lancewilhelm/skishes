# Skishes

Skishes is a personal agent host for a household. Each person can create agents with their
own instructions, workspace, memory, and schedule. Talk to them in the web app, the CLI,
Discord, or Slack.

Skishes runs the agent loop and tools on your own host. Connect a ChatGPT or Claude
subscription, an API provider, or an OpenAI-compatible local model. Agents can keep one
ongoing feed, work in separate threads, and use Gmail and Google Calendar with your
permission. Read the [specification](docs/spec.md) for the design and roadmap.

## Documentation

- [Agents](docs/agents.md): agent folders, settings, providers, Google Calendar, and examples
- [Automations, scripts, and integrations](docs/automations.md): scheduled scripts, `skishes tool`, Google OAuth for Gmail and Calendar, secrets, and approvals
- [Running Skishes](docs/deployment.md): where files live, backups, running Skishes as a service, and updates
- [Specification](docs/spec.md): the design and the delivery slices
- [Decisions](docs/decisions.md): what was decided, and why
- [Open questions](docs/open-questions.md): concerns and questions that are not settled yet
- [Memory](docs/memory.md): how agent memory works
- [Agent benchmark](docs/benchmark.md) for measuring tool use on synthetic household tasks

## Requirements

- macOS or Linux
- [Bun](https://bun.sh) 1.4 or later, to build from source
- One model provider, configured under **Settings → Providers**. Claude Subscription
  requires [Claude Code](https://claude.com/claude-code) on the Skishes host.

## Quick start

```sh
bun install
bun run build                 # writes dist/skishes
./dist/skishes serve             # http://127.0.0.1:4280
./dist/skishes login chatgpt       # or sign in under Settings → Providers in the web app
```

To keep Skishes running after you close the terminal, so that scheduled tasks keep firing,
install it as a service on macOS or Linux with `./dist/skishes service install`. Run
`./dist/skishes doctor` to check the host. See
[Running Skishes](docs/deployment.md#an-always-on-server).

`./dist/skishes --version` prints the version, channel, and commit. A host that runs as a
service can update itself from **Settings → Updates** or `skishes update`, once the host owner
turns on checks. See [Updating Skishes](docs/deployment.md#updating-skishes).

In another terminal:

```sh
./dist/skishes ask "Is it going to rain tomorrow?"
./dist/skishes ask --harness claude-subscription --model haiku "And the day after?"
./dist/skishes chat
```

For hands-free conversations that stay in a Skishes thread, set up
[local voice calls](docs/deployment.md#local-voice-calls).

## Development

```sh
bun run dev                          # host with live reload of the web app
SKISHES_HARNESS=fake bun run dev        # same, with a fake harness that needs no login
bun run test
bun run typecheck
```

## Data

Skishes keeps everything in `~/.skishes` (set `SKISHES_HOME` to change it). The first time you open
the web app, a short walkthrough makes your first agent. Each agent's instructions live in
`~/.skishes/people/<person-id>/agents/<agent-id>/AGENTS.md`, and the host owner's person ID is
`default`. See [Running Skishes](docs/deployment.md) for the full layout.

The host listens on 127.0.0.1 by default. Set a password in **Settings → Account** before
adding household members or exposing Skishes over a private network (slice 6 covers remote
access, the PWA, and push notifications).

## License

[MIT](LICENSE). Model providers and Claude Code have their own terms.
