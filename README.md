# Staf

Staf is a personal agent host for a household. Each person can create agents with their
own instructions, workspace, memory, and schedule. Talk to them in the web app, the CLI,
Discord, or Slack.

Staf runs the agent loop and tools on your own host. Connect a ChatGPT or Claude
subscription, an API provider, or an OpenAI-compatible local model. Agents can keep one
ongoing feed, work in separate threads, and use Gmail and Google Calendar with your
permission. Read the [specification](docs/spec.md) for the design and roadmap.

## Documentation

- [Agents](docs/agents.md): agent folders, settings, providers, Google Calendar, and examples
- [Automations, scripts, and integrations](docs/automations.md): scheduled scripts, `staf tool`, Google OAuth for Gmail and Calendar, secrets, and approvals
- [Running Staf](docs/deployment.md): where files live, backups, running Staf as a service, and updates
- [Specification](docs/spec.md): the design and the delivery slices
- [Decisions](docs/decisions.md): what was decided, and why
- [Open questions](docs/open-questions.md): concerns and questions that are not settled yet
- [Memory](docs/memory.md): how agent memory works
- [Agent benchmark](docs/benchmark.md) for measuring tool use on synthetic household tasks

## Requirements

- macOS or Linux
- [Bun](https://bun.sh) 1.4 or later, to build from source
- One model provider, configured under **Settings → Providers**. Claude Subscription
  requires [Claude Code](https://claude.com/claude-code) on the Staf host.

## Quick start

```sh
bun install
bun run build                 # writes dist/staf
./dist/staf serve             # http://127.0.0.1:4280
./dist/staf login chatgpt       # or sign in under Settings → Providers in the web app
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
./dist/staf ask --harness claude-subscription --model haiku "And the day after?"
./dist/staf chat
```

For hands-free conversations that stay in a Staf thread, set up
[local voice calls](docs/deployment.md#local-voice-calls).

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

[MIT](LICENSE). Model providers and Claude Code have their own terms.
