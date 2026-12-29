# Working on Skishes

Skishes is a personal agent host. Read [docs/spec.md](docs/spec.md) before you change
behavior, and update it when a decision changes.

## Commands

```sh
bun install            # install dependencies
bun run dev            # run the host with the web app on http://127.0.0.1:4280
bun run test           # run all tests, with test files in parallel
bun run typecheck      # type-check every package
bun run build          # compile the single binary to dist/skishes (a local dev build 0)
bun run demo           # run the web app on synthetic data at http://127.0.0.1:4290 (--reset to refill)
bun run baseline       # measure check times, sizes, startup, memory, and hot paths on the fake provider
```

## Layout

- `packages/protocol`: types shared by the server, the web app, and the CLI, plus the
  platform-neutral API client. It must not import Bun or Node modules.
- `apps/server`: the host, the agent loop, the model providers, the updater, and the CLI.
- `apps/web`: the React web app. Bun bundles it, and the binary embeds it.
- `scripts/`: `test.ts` (runs the tests in a temporary folder that it deletes afterwards), `bench/` (the tool and behavior benchmark, `bun run bench`), `memory-bench/` (the memory
  benchmarks, `bun run memory-bench`), `baseline.ts` (the numbers that an efficiency change has to
  move, `bun run baseline`), `build.ts` (every build, with its version baked in),
  `release-manifest.ts` (signs a release), `release-key.sh` (makes the signing key once), `icons.ts`
  (redraws the fixed app icons with headless Chrome), `emoji.ts` (writes the picker's list of
  standard emoji from Unicode's data), `letters/` (traces the bubble letter sheet
  into `apps/web/src/avatar/letter-glyphs.ts`), and `deploy.sh`.
- `.github/workflows/release.yml`: dev builds of `main` and stable releases.

## Rules

- Keep the footprint small. Add a dependency only when it removes real work, and say
  why in the commit message.
- The web app and the CLI only see normalized events from `packages/protocol`. Keep
  provider payloads inside the server.
- Never commit or copy credentials. Sign in separately for disposable verification.
- Never add telemetry, analytics, error-reporting SDKs, phone-home update checks, or
  third-party CDN assets (such as remote fonts). All stats and logs stay strictly on the
  host owner's machine.
- There are three exceptions. Do not add anything to their requests or add another network
  call. Network settings will be reviewed as a whole later.
  - **The update check** (`apps/server/src/updater.ts`). It stays off until the host owner
    turns on **Check automatically** or presses **Check now** in Settings → Updates. It
    sends only plain GET requests for public release files on GitHub, with the user agent
    `skishes/<version> (<channel>)` and an `If-None-Match` header. It sends no IDs, counts,
    cookies, or anything else about the household. `SKISHES_DISABLE_UPDATES=1` turns it off
    completely.
  - **Skill installs** (`apps/server/src/skill-sources.ts`). They run only when a person
    searches for a skill or reviews one to install it, in Settings → Skills. They send
    plain GET requests to GitHub, skills.sh, ClawHub, or the https address that the person
    gave, with the user agent `skishes` and no cookies, tokens, or IDs. The only text from the
    household that leaves the host is the search words or the address that the person
    typed. Every skill is scanned and shown to the person before it is installed.
  - **Website icons** (`apps/server/src/site-icons.ts`). They are on until a person turns off
    **Show website icons on links** in Settings → Appearance. When a person opens a message with
    links, the host sends a plain GET request for `/favicon.ico` to the registered domain of each
    linked site, such as `github.com`, and follows the site's own redirects. It sends the user
    agent `skishes` and no cookies, paths, subdomains, or IDs, and it keeps each icon for 30 days.
    The reader's browser never contacts the site. Links in a private Skish's chat never ask for one.
- A person's own connections are not exceptions, because Skishes never starts them on its
  own. Model providers, integrations such as Gmail, and MCP servers (`apps/server/src/mcp/`)
  are contacted only at addresses that the person configured, and only for that person's
  request, sign-in, or approved call. Do not add background traffic to them, such as polling
  or catalog lookups, and see the 2026-12-14 MCP entry in `docs/decisions.md`.
- The release workflow signs each `manifest.json` with Ed25519. Do not ship an updater path
  that skips the signature, size, or SHA-256 checks.
- Use fakes or recorded provider responses in automated tests.
- Build in slices, as described in the spec, and use each slice live before the next.
- Prove behavior changes in the running app with the `verify-skishes` skill
  (`.claude/skills/verify-skishes/`). Use its real mode when the
  change depends on provider behavior that the fake cannot exercise.

## Documentation

Docs are part of each change, not a later task:

- `docs/spec.md`: the design. Update it when the design changes.
- `docs/decisions.md`: add a dated entry, newest first, when a decision changes how Skishes
  is built or used. Say what was decided and why.
- `docs/open-questions.md`: concerns and questions that are not settled yet. When one
  is settled, record it in `docs/decisions.md` and delete it here.
- Guides (`docs/agents.md`, `docs/deployment.md`, and new ones as features land): update
  them in the same commit as the behavior they describe. Mark work that is not built yet
  as **Planned**.
- `README.md`: keep the quick start working.

## Writing

For docs, commit messages, and UI text, write plain English: keep connecting words such
as "that" and "which", break up chains of nouns, and use literal verbs for code ("returns
an error", not "swallows it").
