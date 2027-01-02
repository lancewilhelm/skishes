# Skishes specification

Slices 1–8 and the [post-Slice 6 repair plan](#post-slice-6-repair-plan) are complete.
[Road to daily use](#road-to-daily-use) lists the next slices, and the
[product backlog](#product-backlog) records features for later.

## Purpose

Skishes is a private assistant staff for a household of two people. It has a few named
agents, and each has its own job, memory, and schedule. You reach them in the Skishes app,
by voice in the app, or in Discord and Slack, where an agent can be its own bot. Skishes runs
on your own machine (a MacBook or a Linux box now, Docker on Unraid later) and uses the AI
subscriptions that you already pay for.

Skishes replaces the general assistants that a household uses today, such as ChatGPT
(including its always-on "dots"), a Grok-style bot, and Hermes Agent. The jobs it must do
well are quick questions on the go, briefings and alerts, and long projects that span many
conversations.

The app calls each agent a Skish, and several of them Skishes, the same as the app itself.
People can use whichever name they like. The API, the code, and these docs say "agent". Until
December 2026 Skishes was called Staf, and it still reads the old names where hosts, browsers,
and scripts saved them (see [Running Skishes](deployment.md#upgrading-from-staf)).

Agents are quiet by default. An agent watches things or reaches out first only after a
person asks it to, and each agent has a setting for how proactive it is. Riskier or newer
options sit behind a **Labs** toggle with a clear warning.

Skishes is not a coding tool. Any person can still ask an agent to clone a repository into
its workspace and have Codex or Claude Code work on it in the background. The agent then
reports back with a summary and a pull request.

Skishes' own [agent loop](#skishes-own-agent-loop) sends the conversation to the selected
model provider. Skishes owns the conversation, schedules, integrations, and approvals, and
runs commands in its sandbox.

## Principles

1. **Simple on the surface.** Every screen shows the result first. Technical details,
   such as tool calls, sources, token use, and the choice of model/provider, stay collapsed
   until someone opens them.
2. **Provider-agnostic.** Any supported model provider can run any agent or job. Skishes owns
   memory, approvals, schedules, and identity.
3. **Small and light.** One compiled binary and one SQLite file. The host should idle
   at well under 100 MB of memory. Provider subprocesses start only when work needs them.
4. **Live use before hardening.** Each slice ships as something that we use daily
   before the next slice starts. A feature that only exists as an offline preview is
   not finished.
5. **Mac and Linux.** Windows is out of scope. A Docker image for Unraid comes later.
6. **Quiet by default, proactive on request.** Nothing watches a person's data or
   messages them first unless that person turned it on for that agent.
7. **Opt-in reach.** Every channel beyond the Skishes app, such as a Discord or Slack bot, is
   off until a person connects it, one agent at a time.

## Concepts

| Concept | Meaning |
|---|---|
| **Person** | A member of the household. Each person owns their own threads, agents, scheduled tasks, preferences, and integrations, and an About you memory block that all of their agents share ([memory.md](memory.md#who-sees-which-memory)). |
| **Agent** | A folder with settings (`agent.json`), instructions (`AGENTS.md`), and a `workspace/` that the agent works in. Settings choose its default provider and model, network access, and extra writable folders. Each agent owns its own scheduled tasks and Skish notes, and reads its person's shared About you block ([memory.md](memory.md)). See [agents.md](agents.md). |
| **Feed** | Each agent's one ongoing conversation. It is a chat that also collects the agent's scheduled reports and notices about new bot threads. See [Agent feeds and threads](#agent-feeds-and-threads). |
| **Thread** | One conversation or scheduled task run with an agent. It starts on the agent's default provider and model, and the person can change them during the thread. A thread can hold message attachments (such as a PDF) and can be settled once handled. |
| **Scheduled task** | A recurring or triggered run attached to one agent, such as "every day at 05:30" or "a new email arrived". Runs that produce a reply create a thread marked with a schedule icon. A quiet script check can finish without starting an agent. A task with a prompt can also let the agent finish without publishing a report. |
| **Inbox** | Retired. Agent feeds replaced it. The earlier slices below describe it as it was. |
| **Check-in** | A moment when an agent comes back to a conversation on its own, because the person left something open. It writes an ordinary message or stays silent. See [Check-ins](automations.md#check-ins). |
| **Plugin** | An integration, such as Gmail or Google Calendar. A plugin adds Skishes tools and a setup flow. A scheduled task can run a plugin's check as a script. |
| **Model provider** | A subscription, API service, or local model server that supplies responses to Skishes' agent loop. |
| **Connection** | An optional link between one agent and a messaging app, such as a Discord or Slack bot. Each connection belongs to one agent and has its own bot identity and token. A message in a connection maps to a Skishes thread. |
| **Proactivity** | An agent setting for how much it may act without being asked: answer only, run the tasks a person scheduled, suggest new watches for approval, or watch and reach out on its own. The default is to run only scheduled tasks. **Planned**, except for check-ins, which are on by default. |
| **Labs** | A settings page for experimental options that start off. Each person can enable **Chat context stats**, **Local voice calls**, and **Thank-you confetti**. Turning on local voice calls adds a **Voice** card to each agent's settings page. Only the host owner can make **Skish computers** available, in **Settings → Host features**, and each person grants access to their own agents. |
| **Coding job** | A background run in which an agent works on a repository that it cloned into its workspace, then reports a summary and a pull request. **Planned.** |

## Architecture

```
            ┌──────────── Web app (React PWA) ─────────────┐
            │  Sidebar (Agents · Threads) · Feed · Chat    │
            │  Skish settings page · You page · Settings   │
            └──────────────────────┬───────────────────────┘
                                   │ HTTP + server-sent events
   skishes (one binary, Bun + TypeScript, Mac or Linux, always on)
   ├─ HTTP API and the embedded web app
   ├─ CLI client (`skishes ask`, `skishes chat`) that talks to the running host
   ├─ Store: SQLite in ~/.skishes/skishes.db
   ├─ Threads, attachments, scheduled tasks, preferences, people
   ├─ Integrations and Skishes tools
   └─ Skishes agent loop: model requests, tool calls, and saved context
        ├─ ChatGPT subscription via HTTPS
        ├─ Claude subscription via the signed-in Claude Code CLI
        └─ OpenAI and Anthropic APIs, OpenRouter, and the owner's OpenAI-compatible endpoints
```

### Repository layout

```
skishes/
├─ packages/protocol   shared types and the platform-neutral API client
├─ apps/server         host, model providers, and CLI (compiled to one binary)
├─ apps/web            React web app, bundled by Bun and embedded in the binary
└─ apps/mobile         (later) Expo app that reuses packages/protocol
```

### Serving the web app

In dev mode (`bun run dev`), the host hands the web app's HTML bundle to Bun, which builds it
on each request and reloads the page when the code changes. The compiled binary embeds the
built files, and the host serves them itself (`apps/server/src/web-assets.ts`):

- The page answers every path that no other route takes. It is sent with
  `Cache-Control: no-cache`, so the browser checks its ETag on each load and picks up a new
  build at once.
- The script, the stylesheet, the manifest, and the icons have a content hash in their
  names. They are sent with `Cache-Control: public, max-age=31536000, immutable`, so a
  browser that has them makes no request for them again. A new build gives them new names.
- Text files are gzipped when the browser accepts gzip. The host compresses each file once,
  on its first request, and keeps the result in memory. Images are sent as they are.
- API responses and private files keep their own headers.

The build splits the web app (`--splitting` in `scripts/build.ts`). Views that the first screen
does not need load the first time they open: Settings (with the Usage section in its own
file), the agent settings panel, the first-run walkthrough, the voice call controls (only for
people who turned on local voice calls), and the `/avatars` gallery. `lazyView` in
`apps/web/src/components/Deferred.tsx` loads them. If a page from an older build asks for a file
that an updated host no longer serves, the page reloads once to get the new build. If loading
still fails, the view shows a short notice with **Reload**. The service worker caches no
scripts, so the split does not change offline behavior.

### Data on disk

```
~/.skishes/                    (override with SKISHES_HOME)
├─ skishes.db                  SQLite: threads, messages, jobs, inbox, bot connections
├─ host.lock, host.json     the lock that keeps one host per folder, and who holds it
├─ restored.json            present while a restored copy waits for the owner to activate it
├─ secrets.json             each person's credentials, OAuth tokens, and bot tokens (mode 0600)
├─ attachments/<thread-id>/ files attached to messages
├─ bin/skishes                 the `skishes` command on PATH during scheduled script runs
├─ updates/                 a downloaded update while it installs
├─ backups/before-<version>/ the database as it was before each update; the newest 5 stay by default
├─ auth/                    ChatGPT sign-in and API provider settings
├─ logs/                    the host log (host.jsonl) and the service's output (skishes.log)
├─ runs/                    marker files that tie each running command to its processes
└─ people/<person-id>/
   ├─ skills/<name>/        the person's skill library; agents read it, and change it with skill_manage
   └─ agents/<agent-id>/
      ├─ agent.json         settings, including the owner's host access grant; outside the sandbox
      ├─ AGENTS.md          instructions; outside the sandbox, edited via Skishes or `update_my_profile`
      ├─ avatar.<ext>       the agent's uploaded picture, if it has one
      ├─ vault.bin          a private Skish's encrypted conversations, memory, and instructions
      └─ workspace/         the agent's working folder: notes, scripts, outputs
```

[deployment.md](deployment.md) describes every file, backups, remote access, and the plan for an
always-on server.

## Model providers

Skishes runs turns in one loop. A provider supplies model discovery, authentication, and
responses. The loop saves model context in SQLite and decides which tools to offer.

| Provider | Transport |
|---|---|
| ChatGPT | ChatGPT's Codex Responses endpoint with a separate device-code sign-in |
| Claude Subscription | Signed-in Claude Code in stream-JSON mode, one process per request |
| API providers | OpenAI Responses, Anthropic Messages, or OpenRouter's Chat Completions |
| OpenAI-compatible endpoints | Chat Completions at the base URL that the host owner gave |

The web app and CLI see normalized events for text, tool activity, and turn outcomes.

### OpenAI-compatible endpoints

The host owner can add any number of named OpenAI-compatible Chat Completions endpoints under
**Settings → Providers**. llama-swap, vLLM, Ollama, LM Studio, Groq, and Together are examples.
Each endpoint has a name, a base URL, an optional API key, an optional default model ID,
**Supports tool calls** and **Supports images** switches, and two optional **Advanced** settings:
a context window and extra request parameters. Each endpoint is its own provider: it has its own
harness ID, it shows under its name in every model picker and in agent settings, and usage stats
label its answers with that name. The owner can add, edit, and remove endpoints while Skishes runs.

- **IDs.** The "Local model" setting from before named endpoints keeps the ID `local` and the
  name "Local model" until the owner renames it, so its agents and sessions keep working. A new
  endpoint gets a stable ID such as `endpoint-3f9a1c0b2e`. Each endpoint is one record in
  `auth/providers.json`, keyed by its ID.
- **Network.** Skishes contacts an endpoint only at its base URL, and only for a request: opening
  the model list (`GET {base}/models`, with a 10-second limit) or running a turn
  (`POST {base}/chat/completions`). It does not poll endpoints or look up catalogs. A turn's
  request has no time limit before the first byte, because a server such as llama-swap can take
  minutes to load a model.
- **Models.** The model list comes from `GET {base}/models`. When the list fails and a default
  model ID is set, Skishes offers that model alone. Images are sent only when **Supports images**
  is on.
- **Tools.** The switch applies to every model on the endpoint. With it off, Skishes sends no
  tool definitions and the model only chats.
- **Context window.** The owner can give the size in tokens (1,000 to 10,000,000) for every model
  on the endpoint. It wins over the size that the server reports, because a server can load a
  model with less context than the model allows. With neither, compaction uses its fallback budget.
  A person can also set a window on a Skish (`contextWindow` in `agent.json`), for conversations that
  use the Skish's model. It wins over both. The field shows only for a Skish that uses an endpoint,
  and other providers ignore the number.
- **Extra request parameters.** The owner can give one JSON object, such as
  `{"temperature": 0.6}`, which Skishes adds to every model request to the endpoint, including the
  ones that write titles and summaries. It cannot set `model`, `messages`, `stream`,
  `stream_options`, `tools`, or `tool_choice`. Skishes does not check whether the server accepts a
  parameter. The other providers have no such setting.
- **Changes.** A new base URL forgets the saved key and starts new sessions for the endpoint's
  conversations. A new name shows at once.
- **Removal.** Agents, scheduled tasks, and conversations that used a removed endpoint move to the
  default provider (ChatGPT when Skishes has it) with its default model, as when a provider
  retires. Their next message starts a new session with the recent conversation. A turn that is
  running finishes first. The web app names the affected Skishes before it removes the endpoint.
  At startup, an assignment to an endpoint that no longer exists, such as a "Local model" that
  was never set up, moves the same way. If `auth/providers.json` cannot be read, Skishes starts
  with no endpoints and leaves their assignments alone.

## Skishes tools and approvals

The loop calls tools for files, attachments, reactions, image generation, schedules,
conversation search, memory, skills, secret requests, Gmail, and Calendar. Skishes identifies the
person and agent from the turn and enforces that agent's current permissions. An action
that needs approval, such as sending an email, waits until the person answers its card.
An agent's changes to its own profile and to its own scheduled tasks apply at once in a chat
with the person and wait for approval on every other trigger: a scheduled run, a turn that
another agent started, or a scheduled script, which cannot ask and so fails. In a turn that
another agent started, the card appears in the conversation where the request began.

Two kinds of change wait for a card in a chat too, for the agent's own profile and for the agents
and tasks that it manages:

- **More reach.** Turning on a tool, or Internet for commands, that is off now.
- **New work after outside content.** New instructions, a new agent, a new task, or a changed task prompt or
  script, once the conversation has read outside content (see
  [memory.md](memory.md#outside-content)). An email could have written it, and it would act later
  with nobody there. The card shows the whole text and what the conversation read. For a task's prompt or
  instructions of *another* agent, the card also offers **Always allow** (`newWorkAllowed` in `agent.json`),
  which ends these cards in chats for the agent that asked. Scripts, more reach, new agents, the
  agent's own tasks and instructions, and turns outside a chat still ask.

For its own scheduled tasks, the person can turn on three opt-ins per agent, in its
**Scheduled tasks** tool settings (`taskPreauthorization` in `agent.json`): pausing or
resuming, moving a task's time without running it more often, and creating a one-time task at
most 7 days ahead with no script on the agent's own provider, model, and fast mode. All three
start off, and the agent's own tools cannot change them. A change counts only when it changes
that one thing, and `apps/server/src/schedule-approval.ts` decides conservatively what "more
often" means for each kind of schedule. Everything else waits for approval outside a chat.
[automations.md](automations.md#when-an-agent-changes-its-own-tasks) has the details.

The loop's own tools come in three groups that the person can turn off per agent, under
**Built-in tools** in its **Tools** settings (`builtInTools` in `agent.json`): web search and page
reading (`web_search`, `web_fetch`), shell commands (`terminal`), and workspace files
(`read_file`, `write_file`, `patch`, `search_files`). All three start on. This matters most for
models with weaker safeguards, such as a local model. Only a signed-in person changes them, the
agent's own tools cannot, and a typo in `agent.json` stops the agent instead of turning a tool
back on. The loop leaves a tool that is off out of the request, refuses a call to it even when the
model names it anyway or through `use_tool`, and leaves the matching notes out of the "Your
computer" instructions. A scheduled task's workspace script still runs in the sandbox with the
shell off. Turning off **Scheduled tasks** stops the agent from scheduling one.

An approval inside a scheduled run, directly or in a coworker's turn that the run started,
expires at the sooner of 30 minutes or the task's next occurrence. The tool tells the agent
that nobody answered, and the card shows **Expired**. The scheduler, not the prompt, refuses a
quiet result for a run that had a rejected, cancelled, or expired approval, and adds a
**Not done in this run** list to the report. A quiet answer after an approved card, which
already made the run visible, becomes a **Done in this run** list instead of an empty report.
A one-time task that already ran is never covered by an opt-in. A restart cancels an open card, and the run is
recorded as interrupted.

### Questions from an agent

During an interactive chat or the feed, an agent can call `ask_questions` with one to four
questions. Each question has a short header, such as "Time", and two to six options, each
with an optional one-line description, and it can allow several choices. The turn waits until
the person answers, so a feed pauses with it. Scheduled runs and contacted agents cannot ask.

The questions dock on top of the web app's message box, one at a time, under a progress bar.
The person chooses with a click or a number key, types their own answer in the message box,
or skips a question. Enter and **Next** move on, the arrow keys move between questions while
the box is empty, and the last question sends every answer at once. The dock can be tucked
into one line so that the person can read the conversation. The tool receives each answer as
the chosen labels, the typed words, or skipped. The conversation keeps the answers in one
bubble on the person's side, inside the reply where the agent asked: after the steps that came
before the question and before the steps and text that came after it. Every provider reports
its steps with start times, so the web app places the answers by the time of the question. Stopping the turn or a restart cancels the questions. While the
agent waits, the agent and its thread carry the amber waiting dot, the status row says
"Waiting for your answers", and push notifications name the question. Discord and Slack
list the questions and point to the web app.

Scheduled workspace scripts use `skishes tool` with a run token that expires when the
script ends. Sandboxed scripts reach the tools through a private socket.

### MCP connections for agents

Skishes also acts as an MCP client for tools that people connect. The host owner enables
MCP in **Settings → Access** and allows each person in **Settings → People**.
Both controls start off. An allowed person can connect a public HTTPS MCP server in
**Integrations** or ask an agent with **Integration setup** to open a private setup
card in chat. The agent can also write a small server for a service that has no ready
connection and ask the person to install it (MCP client slice 8). Skishes tests the
connection before saving it to the person's account.

The person grants individual tools to each agent. Agents can propose grants in a
direct chat. Skishes waits for the person to approve the grant and each subsequent tool
call, unless the person allowed that tool to run without asking (MCP client slice 9).
Both the host and person settings apply before discovery and each call.
Pausing access preserves that person's connections and grants. A refresh revokes
grants for tools that were removed or whose definitions changed.

The outbound client uses Streamable HTTP and supports public, bearer-token, and OAuth
connections. For OAuth, Skishes uses the official SDK's flow (discovery, dynamic client
registration or a client that the person enters, PKCE, and refresh) and returns to
`/api/integrations/mcp/oauth/callback`. Sign-in requests follow no redirects.
Every request goes to a public HTTPS address, unless the host owner turns on **Allow local
MCP servers**, which also admits HTTP or HTTPS on loopback, private networks, and
Tailscale's CGNAT range. A connection may send up to eight custom headers, whose values are
stored with its other credentials.

Skishes keeps one client session for each person's connection and closes it after five idle
minutes. A call may run for a minute
without progress and for up to 10 minutes while the server reports progress. When a server
with an open session says that its tools changed, Skishes refreshes the connection. Images,
audio, and binary resources in a result (up to eight files and 20 MB) become attachments on
the reply, and text resources and resource links reach the model as text. A server that
answers the first Streamable HTTP request with 400, 404, or 405 is tried over the 2024
HTTP+SSE transport, whose message URL must share the server's origin, and Skishes remembers
the transport that worked. Skishes uses the host secret store for tokens and keeps
them outside the model, agent workspace, and command environment. Setting up connections and
granting tools stays in direct chats in Skishes. Once granted, MCP tools work in direct chats,
the person's Discord and Slack bot threads, and scheduled runs (where tools marked **Always allow**
run without asking, and other calls ask with an expiring approval card). An inactive restored copy contacts no MCP server: no calls, refreshes, sign-ins,
or token refreshes, because the host that it was copied from may still use the same
connections, and a token refresh could use up a refresh token that the other host still
needs. Its saved connections and grants work once the owner activates it. See
[Connecting MCP servers](mcp-servers.md) for setup.

**Each approved call reaches the server at most once.**

- **Delivery is counted on the call.** Skishes counts each time a `tools/call` may have
  reached the server, across every session that the call tries. A request that Skishes
  stopped before it left, or that the server refused with an HTTP 4xx status such as a 404
  for an expired session or a 401, does not count.
- **Reconnecting is separate from repeating.** A reused session that turns out to be gone
  (an HTTP 404 for its session, or a connection that is closed or not connected) gets a new
  session, once. A tool call goes out on it only if it never reached the server. Listing
  tools has no side effects, so it may always try once more.
- **An unknown outcome is not an error from the server.** A call that reached the server and
  then lost its connection, timed out, or was cancelled fails with "the outcome is unknown".
  The agent is told that the call may have run and not to retry on its own. The next approval
  card for that tool in the same conversation—or in any later run of the same scheduled task—says
  that an earlier attempt may have run
  (Skishes saves the 200 newest of these in its host settings, so a restart keeps them). A JSON-RPC error from the
  server is the server's answer: the agent sees the server's message, and Skishes does not
  repeat the call.
- **New credentials drain the old session.** When a connection's token or headers change,
  such as after an OAuth refresh, new requests open a new session, and the old one closes when
  its last request ends. Turning MCP, local servers, or command servers off, and disconnecting,
  still close sessions at once, which can leave a running call's outcome unknown.
- **OAuth retries only refused calls.** When the server answers a call with 401, Skishes
  refreshes the token and sends the call once more, because a 401 means that the server did
  not run it.

**What leaves the host.** Skishes connects only to MCP servers that a person in the household
configured, and to the authorization servers that those servers name for OAuth, and only after
a person acts: adding, refreshing, or signing in to a connection, approving a call, or
answering a server's request for input. A server's notice that its tools changed starts a
refresh only on a session that a person's request opened, and at most once in five minutes. A server
may list up to 512 tools, a tool's definition may take 64 KB, all of a server's definitions 2 MB, and
a text result 256 KB. Calls that do not show an approval card may send up to 128 KB of arguments,
while reviewed calls keep a 4,000-character argument limit so the person can read the card. Command servers reach the network
through the host's proxy, with the person's local-network grants.

## Interface

- **Chat** works like a search-engine chat. A new thread shows the current agent's name
  above one large input. Answers stream in as Markdown. A single collapsed line, such as
  "Searched the web · 4 steps", opens to show the activity. During a reply, a row above
  the message box shows the current conversation's status beside the agent's avatar.
  The row also shows when the agent needs you to answer a request. It slides open when it
  appears, and it clears as soon as the reply ends. While there is more of the conversation
  below the view, the messages fade out over their last 56px above this row, instead of
  ending at a hard edge. If a reply fails, the error appears in the conversation.
  The web app keeps words readable in Markdown tables. A wide table scrolls inside
  the answer. On a narrow touch screen, a hint below the table explains how to see
  the rest of it.
- **Agent mentions.** Type `@` in the web composer to open a list of your other agents
  above the message box. The list matches names as you type, even when you skip letters.
  Choose an agent with the arrow keys and Enter, or click or tap its row. The composer
  shows the agent's avatar and name at the cursor, in line with the rest of the message.
  The mention is one editable unit. The current conversation's agent receives it as
  `@Name` in the message text. After the message is sent, its bubble shows each `@Name`
  of a current agent with the same avatar and name, so the conversation matches the
  composer. The web app finds these by name, so a renamed agent's old mentions stay plain
  text. An agent's answer can name another agent in the same way, in any conversation. Outside
  a conversation that agents share, this only shows the name and sends nothing. A model often
  leaves out the part of a name in parentheses, so `@Theo` also finds `Theo (L1D)` while no
  other agent has that short name.
- **An agent's name is a link in its own color.** In a message, and above a message in a
  conversation that agents share, an agent's name opens its feed. It takes the accent of the
  agent's avatar, made darker or lighter until it has a contrast of at least 4.5:1 with every
  background that it can sit on, in both themes. An avatar that is a picture leaves the color
  of links.
- **Links to places in Skishes.** Skishes' guidance gives agents the addresses of their own
  pages and of the Settings sections (`packages/protocol/src/places.ts`), so an answer can link
  to `/settings/skills` or `/a/<id>/settings/memory`. Such a link opens in the same tab. An
  address under `/settings` opens the Settings window over the current page, and it also works
  when it is opened in a new tab. Discord and Slack messages keep only the words of these
  links, because the addresses have no host.
- **Shared looks for the same job.** Skishes keeps one look for each kind of control:
  - **Dates and times** come from `apps/web/src/dates.ts` in three formats: a time
    ("6:17 PM"), a day with a time ("Today 6:17 PM", "Yesterday 5:28 AM", "Tomorrow 9:00 AM",
    or "Mon, Dec 7 8:31 AM"), and a date ("Dec 7"). Each adds the year for another year. In
    the middle of a sentence, the day with a time reads "today at 6:17 PM" or "on Mon, Dec 7
    at 8:31 AM". The log adds seconds.
  - **Errors** use `field-note error`: 12.5 px in the error color, with `role="alert"` when
    they appear after an action.
  - **On and off:** a switch (`Switch.tsx`) for a setting that takes effect at once, and a
    checkbox in a form that saves with a button or in a list of items.
  - **Buttons that add something,** such as **New task** or **Add secret**, are plain. The
    accent marks the step that finishes a form.
  - **Text fields** in a `.field` or `.secret-field` label share one style.
- **Web addresses in the person's messages** are links. Skishes links only addresses that start
  with `http://` or `https://`, and shows the rest of the message as it was typed.
- **Website icons on links.** **Settings → Appearance → Show website icons on links** puts a
  site's icon in front of each link to it, in answers, reports, and the person's messages. It is
  on by default and saved per person. The browser loads the icon from
  `/api/site-icons/<domain>` on this host, which asks the site for `/favicon.ico` once and keeps
  the result in `site-icons/` in the data folder for 30 days, or for 7 days when the site has no
  icon. A backup leaves this folder out. The host asks only for the registered domain
  (`packages/protocol/src/sites.ts`), so a link cannot carry private text out in a subdomain. It
  connects only to public addresses over HTTPS and accepts only PNG, ICO, JPEG, GIF, and WebP
  files of at most 256 KB. A site without an icon gets a plain globe.
- **The return key.** On a device without a precise pointer, such as a phone, the return key
  in the web composer starts a new line, and only the send button sends. Elsewhere, Enter
  sends and Shift+Enter starts a new line. ⌘+Enter or Ctrl+Enter always sends.
- **Steering and queuing.** The web app can send a message while the agent is still
  answering (`POST /api/threads/:id/messages` with `followUp: "steer" | "queue"`). An idle
  thread starts a turn at once. A running one keeps the message as a pending follow-up, and
  `thread.followups` events and `ThreadDetail.followUps` show it. Each person chooses the
  mode in **Settings → Defaults**, and **Steer** is the default.
  - **Steer.** The agent loop asks for steering messages after each round's tool calls and
    before it ends the turn. When it takes any, Skishes closes the answer so far as a complete
    message, saves the person's messages, and opens a new streaming answer after them. The
    same turn goes on with the person's messages as new user input. The closed part keeps its
    own steps and timing, and the last part carries the turn's usage. Only a turn that
    answers the person's own typed message takes steering. During a scheduled run, a
    delegated message, or a voice call, steering messages wait like queued ones.
  - **Queue.** After a turn ends, Skishes sends the oldest pending follow-up as its own turn,
    after any feed summary that the turn started. This includes a steering message that the
    turn ended before taking. Stopping an answer therefore sends the next waiting message.
  - The person can switch a pending follow-up's mode (`PATCH
    /api/threads/:id/follow-ups/:followUpId`) or take it back (`DELETE`). A thread holds at
    most 10. Uploads that go with a follow-up stay reserved for it. Pending follow-ups live
    only in memory, like the turn that they wait for, so a host restart drops them. Deleting
    the thread drops them too. Clients that send no `followUp`, such as the CLI and the bots,
    still get 409 while an answer runs.
- **Retry.** When the newest answer in a feed, a thread, or a bot's conversation failed, its error has a **Retry** button (`POST
  /api/threads/:id/messages/:messageId/retry`). It starts a new answer below the failed one and adds no
  message from the person. The session already holds the person's message and the steps that
  ran, so the agent gets only a note from Skishes that asks it to go on and not repeat steps that send,
  change, or delete something. Groups, scheduled runs, and conversations between agents have no Retry,
  because their own rules decide who goes next. Voice calls have none either.
- **Check-ins.** An answer to the person can plan one with the `check_in` tool, which saves it on that answer
  (`checkIn`, schema 59). The scheduler's tick starts the ones that are due as a turn with the
  `check-in` trigger in the same session. That turn gets only read-only Skishes tools, no commands or file tools, and no approvals. Its
  answer is saved as hidden and is shown, with its events and notification, only when the agent writes something.
  The person cancels one, or brings it back, with `POST
  /api/threads/:id/messages/:messageId/check-in`. While one waits, the person's next message tells the
  agent about it, so that the agent can drop it. [automations.md](automations.md#check-ins) has the details.
- **Feeds and threads:** each agent opens to its feed, and every other conversation is a
  thread under the agent, as described in [Agent feeds and
  threads](#agent-feeds-and-threads). Scheduled task runs carry a small schedule icon
  (such as a clock) so that they stand apart from threads that a person started.
- **Long conversations** load one page at a time, because a feed never ends and compaction
  keeps every message. Opening a feed or thread (`GET /api/threads/:id` or
  `GET /api/agents/:id/feed`) returns its newest 50 messages, oldest first, with
  `hasEarlier`. A streaming answer is part of that page, with the text that it has so far.
  `GET /api/threads/:id/messages?before=<messageId>&limit=<n>` returns the page before a
  message, up to 200 messages, with the same `hasEarlier`. When the reader scrolls within
  600 pixels of the top, or the messages do not fill the view, the web app loads the page
  before its oldest message and keeps the reader's place. A quiet **Loading earlier
  messages…** row shows while it loads. When the app fetches the newest page again, such as
  after an event, it keeps the older pages that the reader loaded if the new page overlaps
  them. A page that does not overlap them, such as a cleared feed, replaces them. The app
  renders every loaded message, with no virtualization.
- **Request cards load with their page.** Each page carries the approval and secret
  requests that its messages raised. A card that waits for the person sits under the answer
  that raised it. Once it is answered, it sits between the answer's steps and its text,
  because the agent wrote that text after the person answered. A request that arrived after
  the answer was complete stays below it.
  The newest page also carries every pending request and every request that no message
  raised, such as one from a scheduled script. When such a request's answer is not loaded,
  its card sits below the newest message, so that nothing that waits for the person is
  hidden. An answered request on an older page arrives when the reader scrolls to it, as
  its answer does. The `requests.changed` event carries each changed request, so a card
  updates in place wherever it is.
- **First run:** Skishes makes no agent by itself. A person with no agents sees a short
  walkthrough instead of the app: a check that a model provider is ready (the host owner
  can open Settings → Providers from it, and a member is asked to have the owner connect
  one), a form for the first agent with a name and "What should it help with?" (which
  becomes its instructions), and an optional Google step. Once Google is connected, the
  person chooses whether the new agent may read Gmail and the calendar. The agent uses the
  person's default model (see below), or the first ready provider,
  preferring ChatGPT, with the provider's default model. Every agent can be deleted, and
  deleting the last one brings the walkthrough back.
- **Default model.** In **Settings → Models**, each person picks one provider, model, reasoning
  level, and fast mode for all of their agents. An agent follows this default model or has its own.
  New agents follow it, from the walkthrough, the **New Skish** window, `create_agent`, and
  `POST /api/agents` without any model fields. A list under the default shows every agent's
  choice, with its own picker, and **Move all to the default model** moves the rest, with **Undo**.
  A private Skish has a **Private** tag there. While the model that it uses, its own or the default, runs on
  Claude Subscription, its row has a warning triangle that says what leaves the vault.
  - The default is saved with the person's preferences as `newAgentModel`, and `agent.json` records
    `followsDefaultModel`. An agent that follows it reads the default each time, so a change
    applies at once to all of them. Their feeds and new threads switch from the next message. Open
    threads keep their model, and so do scheduled tasks with their own.
  - A change to any one of an agent's four model fields gives it its own model, which starts from
    the default. A request that asks for both returns an error.
  - While no default is saved, the picker shows the first ready provider, preferring ChatGPT, with
    its default model. Skishes saves that choice when the first agent follows it.
  - The default stays in place while its provider is not ready, and the page says so. When its
    provider is removed, the default moves to the replacement, like an agent's own model does.
  - Agents from before this setting follow the default only if their model already equals it.
    Every other one keeps its own, so an update changes no agent's model.
  - An agent's tools can make an agent follow the default or stop, but cannot change the default.
    `list_agents` returns it as `newAgentDefault`.
- **Sidebar layout.** The top of the sidebar has a search icon and a `+` button that opens
  the **New Skish** window. The agent list sits directly below them.
  The bottom of the sidebar shows the signed-in person's initial and name, which open the
  **You page**, and a gear icon, which opens **Settings**. The initial uses a neutral color,
  so that the accent appears only on controls and on the agents. **Sign out** (when sign-in
  is on) is at the top of the You page. On desktop, **Collapse sidebar**
  leaves one avatar button per agent and a control to expand the sidebar. The current
  agent stays highlighted. The person can drag the sidebar's right edge to set its width,
  from 220px to 440px (264px by default). Dragging it below about 150px collapses it, and
  dragging a collapsed sidebar out past that point expands it again. A collapse by drag
  keeps the width from before the drag. The edge also takes the arrow keys, and a double
  click restores the default width. The browser saves the width and the collapsed state.
  Phones have no sidebar. They use the roster, described in the next item.
- **Ready to type.** With a mouse or trackpad, opening a feed, a thread, or a group puts the
  cursor in the message box, from anywhere in the app, even when that conversation already
  shows. On a touch screen it does not, because the keyboard would cover the conversation.
- **Search.** The sidebar's search icon, or ⌘K (Ctrl+K), opens a search window over the
  page, and ⌘K or Escape closes it. It finds agents by name and latest message, pages by name
  and address, and thread titles in the tab. Every word must match, in any order, and a word can
  also match the name of a page's agent. It does not look at what a page contains. Results come in
  that order, with messages last, so that a long list of messages does not push a page out of
  sight. It asks the host for messages with
  `GET /api/search/messages`. The host searches every message in the signed-in person's
  threads with the same full-text index as `conversation_search`, newest first, at most 20.
  Every word must match, and the last word matches as it is being typed: the index stores word
  stems, so the host also tries that word with up to three letters taken off its end. Cards,
  unfinished answers, and draft reports are left out. Until the host answers, the window
  shows the matching messages that the tab has loaded. The arrow keys move through the
  results, and Enter or a click opens one. A message opens its thread, or the agent's feed,
  scrolled to the message, which lights up for a moment. When the message is older than the
  loaded pages, the web app asks for `GET /api/threads/:id/messages?before=…&through=<message>`,
  which returns every message back to that one, plus 10 before it, in one page. The view draws only
  a stretch of about 75 messages around the result, and more as the person scrolls either way.
  Until the stretch reaches the end, **Newest messages** above the message box goes there, and so
  does sending a message.
- **Phone layout.** On a screen 760px wide or narrower, Skishes opens to the **roster**, a
  list of every agent with its live avatar, the time of its latest activity, and either
  the thread that it is working on or its latest message. Each row has the same status dot
  as the sidebar, and an amber badge on the avatar shows that the agent waits for the
  person. The top bar holds the account menu behind a Settings icon (the person's name, which
  opens the You page, then Settings, a ready update, and Sign out), a **Search** icon, **All pages**, which is a
  grid of every agent's pages with the newest first, the private space's lock, and `+` for **New Skish**.
  Nothing sits at the bottom of the screen, because that is the place of the message box in a chat.
  Search opens a field across the top bar and finds the same results as
  the desktop search window, described above. In the private space, the lock stays beside the field. The roster, All pages, and Search share the root address `/`, so the
  browser's back gesture from an agent returns to them.
  - **An agent's page** has a floating header. **Back to Skishes** shows how many other
    agents have a status dot or a running thread. The agent's avatar and name, and the
    **Skish menu** button, open the agent sheet. The sheet switches between **Feed**,
    **Threads**, and **Apps**, and opens the agent's settings page and its Memory,
    Schedules, and Artifacts pages. A thread's header has **Back to threads**,
    the title, and the ⋯ menu, and one opened from its row on the roster has **Back to
    Skishes** instead. An app's header has a way back, its name, and **Chat**,
    **Source**, and **History**. An app opened from All pages or Search goes back there.
  - **The message box** floats over the conversation, with `+` to attach a file. A picture
    that is attached, pasted, or dropped shows as a small preview in the box until it is sent,
    and any other file shows its name and size. In a
    thread, the model picker sits under the message box, as it does on a computer, so the
    box keeps its full width for typing. The feed has no model picker. On a phone, every
    model picker opens its choices in a sheet from the bottom of the screen instead of a menu.
    Messages fade under the header and the message box. As on the desktop, the
    person's messages sit in bubbles and the agent's answers sit on the canvas with no
    background. Wide tables and code scroll sideways inside the answer.
  - **Colors.** Dark mode uses a black canvas, which turns off the pixels of an OLED
    screen, with dark grey bubbles for the person's messages. Light mode uses a white
    canvas with light grey bubbles. The message box and agent sheet use solid fills and thin
    borders, and the search field looks like the other text fields. Navigation uses the same flat icon buttons as the
    desktop layout.
- **Time on threads:** each sidebar row shows a compact time. A running thread shows how
  long it has been working (such as "3m"), and an idle thread shows how long ago it last
  changed (such as "2h"). In a conversation, the status row shows the elapsed time of the
  answer while it runs, and the step summary shows it once the answer ends. The marks of a
  working agent take the accent: the time on its rows, its line on the roster, the live step
  summary of a voice call, and a scheduled task's **Running…**. The time on a row and the line on
  the roster take the accent of the agent that is working, not the accent of the agent on
  screen. In a shared conversation, that is the agent that is answering. An agent with a picture
  for its avatar keeps the page's accent. The time is also bolder, and screen readers hear
  "Working for", so color is never the only sign.
- **Steps in a conversation:** while an answer runs, the status row names the running step, and
  the line above the answer names the last finished action and how many steps have finished,
  such as "Edited sidebar.ts · 5 steps". The line appears when the first step finishes. Once the
  answer ends, the line sums up the steps, such as "Took 6 steps · 26s". It opens to show every
  step, with the time of each one that took a second or more. A live voice call has no status
  row, so its transcript names the running step in the line instead.
- **Turn stats:** Skishes records foundational stats for each answer in `skishes.db`: duration,
  time to first token, time to first activity, step count, session action (`new`,
  `resumed`, `handoff`, or `recovered`), model-call turns, reasoning effort, fast mode,
  the resolved model, the stop reason, and token usage and cost when the provider reports
  them. The raw usage payload from each provider is kept only in the database for later
  analysis. Clients receive the normalized stats on each message. The host owner sees
  them added up in [Settings → Usage](#usage).
- **Thank-you confetti.** Turn on **Settings → Labs → Thank-you confetti**, as in Hermes, and a
  message that thanks or praises the agent (such as "thanks!", "ty", "you're the best", or
  "Cool! Next…") throws confetti from the send button. The web app decides this from the
  message text alone, before it sends the message, and nothing about it reaches the host or
  the agent. Thanks in the first 80 characters, or praise that opens the message, counts at
  any length. Thanks later on counts only in a message of 160 characters or fewer, so a long
  request that ends with "thanks" does not. "No thanks" and "thanks in advance" never
  count. When the lab is on, its card shows an intensity bar of 20 steps, from Subtle to
  Chaos, and a **Celebrate** button to try it. Each person's choice is saved with their
  preferences. A little throws a handful from the button, more adds cannons from the sides
  of the window, and the top of the bar adds a shower from above. With reduced motion, the
  pieces appear where they would land and fade.
- **Chat context stats.** Turn on **Settings → Labs → Chat context stats** to see a
  **Context** button below the composer, opposite the model picker in a thread. The button shows
  the last completed reply's context use, with a percentage when the model's limit is
  known. Open it to see the last model request's input, cache reads and writes, cache
  hit rate, output, reasoning, and total tokens, when reported. The cache hit rate is
  the share of input tokens read from cache. Older replies can show their available turn totals.
  **What filled the request** splits the last request's input into four groups, as a bar and a
  table with each part's tokens and share of the request:
  - **Instructions**: Skishes' and the agent's own text, the memory block, and the skills list.
  - **Tool definitions**: the ones that every request sends, and the groups that the model loaded
    with `load_tools`, which stay in the conversation as tool results.
  - **Conversation**: Skishes' summary, messages and reasoning, and tool calls with their
    results. The tool calls of the current turn count here too. When a new session or a group
    chat puts earlier messages into its first message, those count here.
  - **New message**: what Skishes sent for this turn, which is the person's words and any context
    that Skishes added, such as a feed's updates.

  The counts are estimates. Skishes measures each part's bytes, at about four bytes a token and
  1,000 tokens an image, and scales the parts so that they add up to the input tokens that the
  provider reported. Anything that a provider adds on its own is spread across the parts.
  Clients get the parts as `lastModelRequest.composition`, and the benchmark reads the plain
  JSON sizes in `lastModelRequest.bodyBytes`.

  The panel estimates prompt cache warmth from reported reads or writes for the
  current model settings. A blue dot means that the latest reply reported cache
  activity and started less than five minutes ago. An orange-red dot means there is
  no recent evidence of a warm cache. The estimate updates while the panel is open.
  Skishes saves these counts on the host even when the control is off. The setting syncs
  across the person's devices and is off by default.
- **Prompt order.** The instructions hold nothing that changes from one conversation to the
  next, so a provider can reuse its cache of them across an agent's conversations. The time
  that the person sent each message goes with that message, as a separate line after its text.
  Guidance that matters only with saved memory, such as how to settle a conflict with a saved
  preference ([memory.md](memory.md#when-a-message-conflicts-with-a-saved-preference)), appears
  only in conversations whose memory snapshot has entries, so it changes no more often than the
  snapshot itself.
  Each Claude Subscription request marks its newest message as a cache breakpoint, because
  Skishes' messages replace the ones that Claude Code would mark.
  The chat loop sends the enabled tools that most turns use with their full definitions. See the [agent benchmark findings](research/agent-benchmark-findings.md).
- **Tools on request.** Rarely used tools stay out of each request's definitions, in groups:
  `profile`, `coworkers`, `images`, `secrets`, `connections`, `skill_editing`, and
  `manage_agents`. A guide, `html_widget`, holds the rules for widgets in a reply, and
  `attach_file` points to it. Another guide, `page_design`, holds the design guidance for
  saved pages, and the system prompt points to it. The model calls `load_tools` with group names, and Skishes returns
  the full definitions or the guide as the call's result. The model then runs a loaded tool
  with `use_tool`, which Skishes runs, shows, and approves as the tool that it names. A direct
  call by the tool's own name also works.
  - **Why a result and not new definitions.** The definitions come first in each request. A
    tool added to them partway through a conversation would make the provider read the whole
    conversation again instead of from its cache. A result is added at the end, like any other.
  - **What stays out.** The groups apply only to the chat loop's definitions. Scripts that run
    `skishes tool`, and other clients of Skishes' MCP server, see every enabled tool with its
    full description.
  - **A group for each MCP connection.** The tools that an agent was granted from one of the
    person's connections form one group, `mcp_<connection name>`, such as `mcp_work_tracker`.
    Its summary names the connection as the person named it, never with the server's text, so
    many integrations cost one line each until the model loads one. Loading returns the
    server's descriptions and schemas, marked as untrusted. The group holds only granted tools
    and is built again each round, so a revoked grant drops the tool at once. `use_tool` runs
    an MCP tool through the same path as a direct call: the grant, connection, and person
    checks, and the approval card. Other clients of Skishes' MCP server get plain definitions.
- **Agent avatars:** each agent has an avatar in the sidebar, the bar above its feed, and
  its settings. The default is an animated bot whose shape and color are picked at random
  when the agent is made, and which moves with what the agent is doing: thinking, working,
  speaking, waiting on a request, done, and so on. Select the avatar in the agent's
  **Profile** to choose a shape, a style, or a color, add a smile, or use a Little Skish,
  letters, or a picture. A bot is flat by default, with eyes and a smile in the color behind it. A bot
  can wear one accessory in each of four places (head, eyes, face, and neck), such as a top hat and
  a bow tie. Each one matches the bot or has its own color. Flat and Gummy share the same 3D shape, turns, and bounce. Flat draws a solid
  silhouette, using the middle color of a glow. Gummy adds shading, a rim, and a highlight.
  Disk has a smooth, flat face. Drop has a spherical base that stays round as it turns.
  Saved Bubble avatars use Gummy. A Little Skish is a flat rounded body in one color with two
  small dark eyes. A person picks its body shape, face, and color, and it shows six looks
  (idle, thinking, working, your turn, happy, and sleeping) with small CSS animations.
  Letters are Bubble, glossy sticker capitals traced from
  an artist's sheet and painted in any avatar color, or Plain, the app font on a color tile.
  A person can change the finish of bubble letters and how two letters overlap, turn, and
  size.
  Bots turn toward each other when one messages another, nod after a saved memory edit,
  and stretch when a scheduled task starts. A working bot scans and nods with open eyes, and
  after 30 seconds on one step it tilts its head now and then and returns to center. A bot
  holds the tilt while it waits for an answer. Approvals and secret requests keep their
  separate attention cue.
  An idle bot or Little Skish turns its face toward a mouse pointer that comes close.
  Reduced motion turns off the extra bounce and that turn. The gallery at `/avatars`
  shows every state. [avatars.md](avatars.md) has the details.
- **Skish settings page** (`/a/:id/settings`). The avatar and name in an agent's header open
  a full page, not a modal, so that it does not compete with the **Feed**, **Threads**, and
  **Pages** tabs. The page has no tabs of its own. It scrolls as two columns, which stack
  below 900px:
  - **Setup** on the left: the model and instructions, **Tools**, **Connections**, **Voice**
    (when local voice calls are on), and **Access** (internet access, plus a summary of what
    the host allows, which links to Settings → Access). **Tools** has a row for each group:
    Skishes tools, Integrations, Built-in tools, and each MCP connection. Every group starts
    collapsed. Its row shows how many of its tools are on, and for an MCP connection, whether
    the granted tools ask before each call. **Voice** has a collapsed row for each installed
    voice model, which shows the chosen voice.
  - **What the Skish keeps** on the right: summaries of **Memory** (the first notes and any
    waiting proposals), **Scheduled tasks**, and **Artifacts**, each with a link to its full
    page (`/a/:id/settings/memory`, `tasks`, or `artifacts`), and a **Danger zone** with
    **Clear feed** and **Delete**. The form for a scheduled task is a page of its own under
    Scheduled tasks (`/a/:id/settings/tasks/new`, or the task's ID), so that the page's one top
    row, and a phone's back gesture, return to the list of tasks.
  The hero at the top holds the avatar, the name, and the harness, model, and thread count.
  Changes save on their own: text saves 700 ms after the person stops typing, and other
  changes save at once. A status beside the name says **Saving…**, **Saved**, or the error.
  A pencil appears when you hover over the avatar or focus it with the keyboard. The
  pencil stays visible on touchscreens. Selecting the avatar opens the editor in a dialog.
  **New Skish** stays a small dialog with the avatar, name, model, and instructions.
- **You page** (`/you`). The person's name in the sidebar opens it. It uses the same
  two-column layout. **Your account** on the left holds the name and username, the
  password, all of **Notifications** (what to send, the devices that get them, and a test),
  and the shared **About you** block. **What you have** on the right summarizes the
  person's Skishes, connections, and skills, with links to their pages. **Settings** and
  **Sign out** sit at the top.
- **Search fields** look the same everywhere (`SearchField.tsx`). Each is a text field like the
  app's others, with a search icon inside on the left and a round **Clear search** button that
  appears once there is text. The clear button empties the field and leaves the cursor in it.
  The field comes in two sizes: **page**, which fills its row (Threads, Settings → Skills, the
  phone list, and phone Settings), and **compact**, for a sidebar or a toolbar (the Settings
  sidebar, the Artifacts filter, and the emoji picker). On a touch screen its text is 16 px, so that
  Safari does not zoom in. Skills keeps its own **Search** button, because it searches outside the
  host. The other fields filter as the person types. The search dialog (⌘K) keeps its own large
  input, because that input is the head of the dialog.
- **Settings** is a modal about 980×720 with a search box and a **Your profile** row at the
  top of its navigation, which opens the You page. Its sections are in four groups:
  - **App**: Appearance and Voice.
  - **Your Skishes**: Defaults (the model for new Skishes and the conversation options),
    Skills, Emoji, and Labs.
  - **Connections**: Google, MCP servers, and Secrets.
  - **Host** (the owner only): Providers, People, Access, System prompt, Host features (Skish
    computers and local speech), Updates, Usage, and Logs.
  A member opens Settings on Appearance, and the owner opens it on Providers.
  On a phone, Settings opens on a list of these groups instead, with the search box and the
  **Your profile** row above them. A section opens as a page of its own with a way back. Some rows
  show a few words on their state, such as "2 ready" for Providers, from what the app has already
  loaded. An amber dot marks Providers when none is ready, and Updates when one is ready to install.
  Each step adds an entry to the browser's history, so the back gesture returns to the list, and
  then to the page below Settings. A link to a section still opens that section directly.
- **Every Settings section starts the same way** (`SettingsHead.tsx`): its name as it appears in the
  navigation, with no introduction under it. A section's main action, such as **Add
  secret**, **Add emoji**, or **Refresh** in Usage and Logs, sits on the right of the name. On a
  phone, the page header already shows the name, so the section leaves it out. Inside a section there are two heading styles: a
  group heading, such as Theme or Thread titles, and the title of a card, such as a provider.
- **Labels explain settings, not descriptions.** A title, label, option, or button says what it does, and most
  controls have no text under them. A note is one short sentence, and it is there only for a risk or
  a cost that the label cannot show (privacy, security, or lost data), for something that blocks the setting and how to
  fix it, or for a value that a person could not guess. It never repeats the label, describes the section, or says
  where else to look. Longer explanations belong in the guides.
- **Settings → System prompt** (the owner only) lists the sections of Skishes' built-in
  guidance in prompt order, each with when Skishes adds it (always, or when a tool is on). The
  owner can change any section, empty it to leave it out, or press **Use default**. Changes
  are saved in the host settings and apply to every agent from its next message. A section
  whose saved text matches the default is stored as no change, so it follows later defaults. **Preview the whole prompt** shows the
  saved prompt for one of the owner's own agents, with its instructions and skills but without
  conversation memory. The provider's notes about folders and network access, and Skishes'
  short notes for scheduled reports, reactions, messages between agents, and page chats, are
  not editable here.
- **Settings → People** (the owner only) adds a person with a one-time invite link. For each
  other person, the owner can make a one-time reset link, or use **Set password** to type a
  new password for them, for example when they forgot theirs and are at home. Either way,
  the new password signs that person out of every browser and CLI session. **Set password**
  also cancels any invite or reset link that has not been used. Each person changes their own
  password on the You page. That signs them out everywhere apart from the browser that made
  the change, and cancels their unused reset link.
- **Workspace browser** (Artifacts → Workspace): the agent's `workspace/` as folders and
  files, so that a person can see what their Skish has made.
  - It shows one folder at a time, with breadcrumbs, **Up one folder**, folders before
    files, and each entry's name, size (files only), and last change. Dotfiles stay hidden
    until the person ticks **Show hidden**. One listing returns at most 1,000 entries and
    says how many the folder has.
  - The search box searches names in the whole workspace, not only the open folder, because
    a person rarely knows which folder the agent chose. The search reads folders level by
    level and stops after 200 matches or 10,000 entries. It reads at most 8 folders below
    the root, skips tool folders such as `.git` and `node_modules`, and says when it
    stopped early.
  - Opening a file shows a preview. Plain text, code, JSON, and YAML show in a monospace
    view, and Markdown uses the reply renderer, with relative images loaded from the
    workspace. Images show inline, and PDFs use the browser's viewer. HTML runs in the same
    sandboxed page as a widget. Text over 512 KB, and any other kind of file, gets a
    **Download** button instead. Every file has **Download** and **Delete**.
  - The server checks each path twice. As text, it refuses absolute paths and any `..`
    segment. On disk, it resolves symbolic links and refuses a target outside the
    workspace. It then opens the resolved path without following any link, so a link that
    appears after the check leads nowhere. A link that points outside is never listed, and a search never enters a
    linked folder. The routes use the agent's own access rule, so only the agent's person
    can browse, search, or read the workspace. File responses send
    `Cache-Control: private, no-store`.
  - Editing, uploading, renaming, and moving files are **Planned**.
- **Synced preferences** (slice 2): Appearance preferences (theme, color, font,
  whether the cursor in the message box takes the accent, whether avatars fall asleep, where
  resting avatars look,
  whether the sidebar lists open threads, and which agents are pinned) are stored on the host per person and synced
  across all devices and sessions.
- **App icon and color palettes:** the app icon is a glossy bubble "S" in a white sticker
  border. **Settings → Appearance → Color** picks one of seven palettes: Bubblegum (the
  default), Lagoon, Marigold, Grape, Lime, Aurora, and Mono. The palette colors the icon in
  the browser tab, on the sign-in and welcome screens, and in the picker itself. It also
  sets the accent of the interface (primary buttons, selected tabs and options, and
  switches), with a deeper accent in light mode and a brighter one in dark mode, each at a
  contrast of at least 4.5:1 with its text. It also colors the cursor in the message box, unless the person
  turns off **Color the cursor in the message box** below the palettes, and,
  in a tone that keeps 4.5:1 as small text on every row, the marks of a working agent. Each
  palette is also an avatar glow of the same
  name. Links and the other status colors keep their own colors. **Match the Skish's avatar**, a switch
  below the palettes that is on by default, makes the accent follow the open agent's avatar instead. A glow uses
  its palette's accent, ink uses Mono's, a custom glow uses its top-left color, and a solid
  or custom color keeps its hue but is
  made deeper for light mode and brighter for dark mode until it reaches the same 4.5:1
  contrast. The palette still colors the app icon, and it sets the accent when no agent is
  open or the avatar is a picture. The New Skish window and its avatar editor always use the
  accent of the avatar that the person is making, whatever the switch says, and the page
  behind them keeps its own. The setting syncs like the others, and each browser caches
  the last accent so that a reload draws it before the agents load. The installed app, Home Screen, and
  notification icons are fixed files in Bubblegum, which `bun scripts/icons.ts` redraws
  from the same code (`apps/web/src/brand.ts`).
- **Empty and loading messages** share one component (`apps/web/src/components/EmptyState.tsx`) in
  two sizes. When the message is the only content of a page or tab, such as Pages, Threads, or
  Scheduled tasks with nothing in them, it is centered under an icon, with a short title, one
  sentence, and sometimes a button. Inside a card, list, popup, or pane that has other content, it
  is one line of muted text. A loading message uses the smaller size with a spinner, which stays
  still when the device asks for reduced motion.
- **Notifications for each Skish.** A switch on the Skish's settings page (`notifications` in
  `agent.json`) turns off everything that the Skish sends to the person's devices: answers,
  approvals, questions, and scheduled tasks. Without a choice, it is on, and off for a private Skish.
  The kinds and the devices on the You page apply on top. The Skish's own tools cannot change it.
- The web app is an installable PWA with per-device push notifications. A native
  Expo app can follow later and reuse `packages/protocol`.
- The CLI covers the same chat: `skishes ask "question"` prints one answer, and `skishes chat`
  opens an interactive conversation. Both ask for the approvals, answers, and private values that
  a running answer waits for (`apps/server/src/cli/requests.ts`). An approval has no default, so
  Enter alone decides nothing. Secrets are typed at a hidden prompt. Control characters are removed
  from text on a terminal, so that a request cannot rewrite what the person reads. Without a
  terminal, such as in a script, the CLI says where to answer and keeps waiting. `skishes chat
  <thread-id>` shows the last six messages, applies the model options, and follows an answer that
  still runs.
- **Messaging connections**: an agent can have a Discord bot, a Slack bot, or both. Each
  bot is a separate app that a person creates in the Discord or Slack developer portal,
  and the agent's **Connections** settings show each app and its status in a collapsed
  card. Opening a card shows setup or management controls. The setup instructions are
  collapsed within the card. A person talks to the agent in a direct message, and each
  conversation maps to one Skishes thread.
  Approvals arrive there as well as in the web app, and a connection can also receive the
  agent's scheduled task results. [agents.md](agents.md#discord-and-slack) has the setup.

## Security

Skishes protects its data directory and grants file access to the agent's workspace, home,
and explicitly configured folders. Skishes stages uploaded files in a host-owned directory
and binds them to the user message once the full batch reaches the workspace.

Signing out revokes the current browser session across its tabs. Other sessions
for the same person keep receiving updates. An open stream ends when its session
expires or is revoked. Tabs share a stream only within the same session. The
host runs turns independently of those connections. Reopening a thread loads
its current state, including progress from a turn that is still running.

- **Scheduled scripts.** Skishes uses the native sandbox on macOS and bubblewrap on
  Linux. Scripts can use system tools, keep state in the agent's workspace, and use
  a private temporary directory. They can read the agent's `readOnlyFolders`, but they get
  none of its `writableFolders`, so a writable folder inside a read-only one stays read-only
  for them. An agent's host access does not apply to its scripts. Direct network access is
  blocked. A private socket lets each script call its agent's enabled integrations. A quiet poll finishes
  without calling a model. A sandbox setup failure records a failed task.
- **Planned.** A person can approve a public network destination for a job. The
  host owner chooses which home-network services people can grant. Grants survive
  edits within the approved destination and operation.
- The host listens on loopback by default. Remote access requires a password and
  an allowed host, and the host does not start when remote access is configured without a
  password. After five wrong passwords for a username, each further try waits longer, up to a
  minute. See the [deployment guide](deployment.md) for private HTTPS access.
- **Process cleanup.** When a command or a scheduled script finishes, times out, or is
  stopped, Skishes stops every process that belongs to that run, including ones that
  left its process group or session. It stops a process only with evidence that the
  process belongs to the run: on Linux, bubblewrap's process namespace for sandboxed
  commands and a run-scoped `SKISHES_RUN` environment mark for host commands; on macOS, a
  run-scoped pair of marker files in the run's sandbox profile, which Skishes reads with
  `sandbox_check`. At startup and at shutdown, the host stops what its earlier runs left
  behind, using the same evidence for its own folder. It leaves every other process
  alone. On macOS, a host command with networking on runs without a sandbox, so only its
  process group ties its processes to the run.
- **Folder grants.** The host owner can give an agent extra folders in `agent.json`:
  `writableFolders`, which its commands and file tools can change, and `readOnlyFolders`,
  which they can only read. Both refuse any overlap with the data folder, and a read-only
  folder cannot sit inside a writable one. The sandbox enforces them (Seatbelt rules on macOS,
  bind mounts on Linux), and the agent's **Access** rows show them. Scheduled scripts get the
  read-only folders only.
- **Persistent services run beside Skishes, not inside it.** Work that should keep running,
  such as a sync client for a notes vault, runs as the host owner's own launchd agent or
  systemd user service. Skishes does not start, supervise, or back it up, and run cleanup
  leaves it alone because it carries no run's mark. Agents reach its folders through folder
  grants, and only an agent with host access can stop it. A scheduled script can check the
  service's health file in a read-only folder without calling a model. The milestone 7
  experiment found no need for a Skishes supervisor; see
  [research/owner-managed-services.md](research/owner-managed-services.md) and the
  [deployment guide](deployment.md#running-a-service-next-to-skishes).
- Commands run in Skishes' sandbox unless the host owner gave the agent host access. The agent's settings and instructions sit outside
  the workspace so that shell commands and file tools cannot alter `agent.json` (which
  holds `writableFolders` and `readOnlyFolders`) or corrupt settings. An agent with `self_profile` enabled can
  change its own profile fields through Skishes' validated `update_my_profile` tool;
  interactive chat applies most edits immediately (see
  [Skishes tools and approvals](#skishes-tools-and-approvals)), scheduled runs wait for approval, and
  background scripts cannot call it.
- Secrets for integrations live in the Skishes store. Skishes handles tool calls itself and
  only passes their permitted results to the model.
- Email and web content can contain prompt injection. Tools that act on the outside
  world require approval unless a person has granted a standing rule. An agent's own
  schedule changes outside a chat also require approval, except the narrow kinds that the
  person allowed for that agent, so that an email or another agent cannot set up recurring
  work that nobody saw.
- **Made-up web addresses.** Once a conversation has read outside content, `web_fetch` opens an
  address at once only when the person wrote it or when it stood in something that the agent read,
  such as search results. Any other address could carry private data to the site that it names, so it
  shows an approval card with the whole address, and a scheduled run gets a refusal. The conversation's
  record of outside content decides this, and that record follows reports, group results, and messages
  between agents into other conversations (see [memory.md](memory.md#outside-content)).
  **Always allow** on the card lets that agent open any address from then on, also in scheduled runs, and
  **Allow for all Skishes** does so for every agent. Either one also approves the cards that already wait
  for the agents that it covers. An agent's own choice is `webPermission` (`"ask"` or `"allow"`) in its
  `agent.json`, and it wins over the one in the person's preferences, which is `"ask"` by default. The
  **Web search and page reading** card in an agent's **Tools** and **Settings → Defaults** show them. Agent
  tools cannot change them.
- **Skill installs.** The host contacts GitHub, skills.sh, ClawHub, or an address that a
  person gave only when that person searches for a skill or reviews one to install, and
  then sends only `skishes` as its user agent. A public address may not redirect to a private
  network. See [Skills](#skills).
- **Updates.** The host contacts GitHub only after the host owner turns on update checks
  or presses Check now, and then sends only `skishes/<version> (<channel>)` as its user
  agent. Each release manifest is signed with Ed25519, and a download must match the
  signed size and SHA-256. The job that holds the signing key never runs a build, and releases
  come only from `main`. See [Updates](#updates).

## Updates

Each build carries its version, channel, and commit, which `scripts/build.ts` bakes in.
Dev builds (`0.2.0-dev.<number>+<short commit>`) come from each push to `main` that changes
more than docs, and stable builds (`0.2.0`) from a Release workflow run that the owner
starts. Both publish four builds, `manifest.json`, and its Ed25519 signature to a GitHub
release. A host reads the dev manifest from `releases/download/dev/` and the stable one
from `releases/latest/download/`.

- **Check.** Off by default. The host owner turns on **Check automatically** (10 seconds
  after start, then hourly on Stable and every 15 minutes on Dev, with backoff after a
  failure), presses **Check now** in **Settings → Updates**, or clicks the update icon
  beside their profile name in the sidebar footer. That sidebar icon shows a check button
  when idle, a spinner while checking or installing, and an update-ready icon when a build
  is available. A check sends `If-None-Match` and treats 304 as no change. It offers the
  channel's build whenever that build is not the running one. `SKISHES_DISABLE_UPDATES=1` and
  source runs turn the updater off.
- **Install.** Installing from either the sidebar icon or **Settings → Updates** asks for
  confirmation in Skishes' dialog first, with an explicit warning when the target build is
  older. Installs run only under `skishes service` (`SKISHES_SERVICE` is set), with a writable
  binary, and never to a build whose schema is older than the database. Skishes downloads to
  `updates/`, checks size and SHA-256, backs up `skishes.db` without temporary chats to `backups/before-<version>/`,
  checks the new binary's `version --json`, keeps the old binary as `skishes.previous`,
  renames the new one into place, and exits so that the service manager starts it.
- **Backups from before updates.** After an update, the new build waits until it has run for
  a minute, then keeps the newest `backups/before-*` folders (5 by default) and deletes the
  rest, once per update. A build that fails to start never prunes, so a failed update keeps
  every backup. "Newest" is the order of the updates, which is the modification time of each
  `skishes.db` copy, with the version (compared by its parts) as a tie-break. Version order
  alone is wrong, because a switch from Dev to Stable installs an older version. The backup
  named for the running build always stays, because `update rollback` names it. Pruning
  deletes only `before-*` folders that hold a `skishes.db` copy and nothing that the updater
  did not write. It renames each folder to `.deleting-before-*` before it deletes it, so a
  rerun after a crash finishes the job. A folder that cannot be deleted is logged and left.
  **Settings → Updates** shows the number and total size of these backups, the number to keep
  (from 1 to 50 in the menu, or **Keep every backup**, which is 0), and **Delete old backups**.
  `skishes backup prune --keep <n> [--dry-run]` does the same on the folder directly, whether
  or not the host runs.
- **Running build.** **Settings → Updates** shows the running version with a link to its
  GitHub release for a stable build, or to its commit for a dev build, because each new dev
  build replaces the dev release. The link opens in the owner's browser, so the host makes
  no request for it.
- **CLI.** `skishes update status|check|apply` go through the host. `skishes update rollback`
  runs on the installed binary, swaps `skishes.previous` back, and restarts the service. It
  refuses when the database is newer than the previous build reads, and names the backup.

The updater is `apps/server/src/updater.ts`, and the release format is
`apps/server/src/release.ts`. [deployment.md](deployment.md#updating-skishes) has the steps.

## One host per data folder

Only one Skishes process may run on a data folder. Before it opens `skishes.db`, a host
takes an exclusive SQLite lock on `host.lock` and keeps that connection open until it
stops. The operating system holds the lock for the life of the process, so:

- **A second host stops at once.** It does not open the database, recover interrupted
  work, run the scheduler or summary retries, connect bots, or send push. `skishes serve`
  waits up to 5 seconds, in case the other host is still stopping, and then exits with
  code 1. Its message names the folder, and it names the other host's process, start
  time, and address from `host.json`. It also adds one warning to the host log, which
  the owner sees under **Settings → Logs** on the running host. A second host on another
  port is refused the same way.
- **A crash frees the folder.** `kill -9`, an out-of-memory kill, or a power loss releases
  the lock, so the next start needs no cleanup or timeout. The stale `host.json` is only
  read for messages, and the next host replaces it. A clean stop releases the lock last,
  after SQLite closes, and deletes `host.json`.
- **No takeover from a live host.** A paused host (`SIGSTOP`, or a stopped container) keeps
  the lock and resumes as the only host. Because there is no lease to expire, a host
  that resumes can never find that another host took its work.
- **Saved retries are claimed atomically** as a second guard. A tick claims a due summary
  retry with a compare-and-set that moves its next attempt forward, the same way as each
  fresh scheduled time. A claimer that read the retry earlier gets nothing.

The lock is a POSIX record lock, so it protects a folder on a local disk only, as SQLite's
WAL mode needs anyway. Closing another handle on `host.lock` inside the host would release
it, so only `apps/server/src/host-lock.ts` opens that file. The lock does not protect a
**copy** of the folder, such as a restored backup on another machine or in another folder.
A copy has its own lock. A copy that `skishes backup restore` wrote therefore starts
inactive (see [Backups](#backups)). A folder that someone copies by hand has no such guard.

## Backups

Backups are offline. `skishes backup create` takes the folder's host lock for as long as it
reads, so it refuses while a host runs and no host can start until it finishes. A SQLite
snapshot of a running host would be consistent, but the files beside it would not be.

- **Archive.** A plain tar file, mode `0600`, that any `tar` can read
  (`apps/server/src/tar.ts`). It holds one snapshot of `skishes.db` (from `VACUUM INTO`,
  with no `-wal` or `-shm`), `people/`, and `attachments/`. `--include-credentials` adds
  `secrets.json`, `auth/`, and each agent's browser profile (`computer/`), and
  `--include-agent-homes` adds the agents' home folders. It never holds temporary chats: the
  snapshot drops their rows and rebuilds the search index, with freed pages zeroed, and their
  `attachments/<thread id>` folders stay out. It never holds `host.lock`,
  `host.json`, `cli-session.json`, `restored.json`, logs, updates, older backups, speech
  models, or trash. Symbolic links and other special files are left out and listed.
- **Manifest.** The last entry, `skishes-backup.json`, records the format, the creation time,
  the build, the database schema, what the archive includes, and every folder and file in
  order, with each file's size, mode, and SHA-256. It names no host, person, or count beyond
  what a restore needs.
- **Verify and restore.** `backup verify` reads the whole archive, compares every entry with
  the manifest, and runs SQLite's integrity check on the database in a private temporary
  folder. `backup restore` does the same check before it writes anything. It refuses a folder
  that is not empty, a database schema newer than the build reads, a path outside the
  allowed set, and credentials that the manifest does not declare. It then takes the target
  folder's host lock, so no host can start there until it finishes, and removes any hidden
  staging folder that a stopped restore left. It writes into a new hidden folder inside the
  target, checking each file's hash again, checks the database, writes `restored.json`, and
  moves everything into place. A rejected archive changes nothing.
- **A restored copy starts inactive.** While `restored.json` exists, the host starts no
  scheduler, summary retries, Discord or Slack bots, push notifications, or automatic update
  checks, and it contacts no MCP server. Run now, test notifications, and turning a bot on all wait. The host log, `skishes
  doctor`, and a banner in the web app say so. People can open and use the copy.
- **Activation.** The host owner presses **Activate** in the banner, or runs `skishes backup
  activate`, which removes the marker of a stopped folder or asks the running host to
  activate. Activation deletes the marker first, then starts push, bots, the scheduler, and
  update checks, in that order. The scheduler's start records missed times as after
  downtime: one Missed entry per recurring task, and a missed one-time task turns off. A
  task within the five-minute grace period runs. Saved summary retries that are due run once
  each. Activation lasts across restarts.

The code is `apps/server/src/backup.ts`, `apps/server/src/restored.ts`, and
`apps/server/src/cli/backup.ts`. [deployment.md](deployment.md#backups) has the steps, and
[the VM drill](vm-drill.md) checks the whole path on Linux.

## Host log

The host owner reads the host log under **Settings → Logs**, newest first, with a choice
between **Problems** (warnings and errors) and **Everything**. Each entry can be copied as
text. Other household members cannot read it.

- **What it records.** Each failed answer, with the error and labels for the agent, person,
  thread, message, trigger, harness, model, effort, session action, and duration. It never
  records what anyone wrote, and it leaves out the details of a [private
  Skish](#other-places-that-could-show-its-content). It also records the host's start and stop, and everything that
  the host prints with `console.log`, `console.warn`, or `console.error` while it serves.
- **Errors from providers.** A provider's own reason reaches the person and the log. For
  example, Claude Subscription shows Claude Code's API error text, such as
  `API Error: 400 ...`, instead of a generic message.
- **Storage.** `logs/host.jsonl` in `SKISHES_HOME`, one JSON entry per line. At 1 MB, Skishes
  renames it to `host.1.jsonl` and starts a new file, so the log keeps at most about 2 MB.
  The log never leaves the host.

The log is `apps/server/src/host-log.ts`, and the pane is
`apps/web/src/components/LogsPane.tsx`.

## Usage

The host owner troubleshoots the household's agents under **Settings → Usage**: what costs
what, what keeps failing, and what fills the disk. Other household members do not see the
section, and its API (`GET /api/usage?period=24h|7d|30d` and `GET /api/usage/storage`) answers
them with 403. It follows the same owner rule as Logs. The host computes every number from its
own database and data folder, and nothing leaves the host.

- **Model use** over the last 24 hours, 7 days, or 30 days, grouped by provider and model, by
  person, by agent, or by scheduled task. Each row shows answers (with failures), model
  requests, input tokens (which include cached input), cached input, and output tokens, as each
  answer's saved stats report them.
- **Money.** ChatGPT and Claude Subscription use a plan's allowance, not money, so their rows say
  "Plan allowance" and point to the plan-usage bars in **Settings → Providers**. Skishes has no
  price list and never fetches one, so API providers show tokens only. A cost appears only where
  the provider reported one in the answer's stats.
- **Top conversations**: the ten conversations that used the most tokens, so that a runaway
  thread stands out. The owner's own conversations show their titles and open on a click. Other
  people's show the person, the agent, the kind (feed, thread, scheduled run, a conversation
  between agents, or Discord or Slack), and the numbers, but never the title or content.
- **Scheduled tasks**, from the run history (`scheduled_runs`): runs, quiet runs (including
  script-only runs that finish without waking the agent), reports, failures, missed times,
  tokens, and the newest failure's time and error. A task that is failing now is listed even if
  it did not run in the period. The owner's own tasks show their names and errors and open the
  agent's Scheduled tasks. Other people's tasks show the person, the agent, and the counts only,
  because an error can include a script's output. Since schema 40, each failed run keeps its
  short error. Older runs fall back to the task's latest error.
- **Storage**: the data folder's size by category (the database, its write-ahead log,
  attachments, agent workspaces, agent home folders, skill libraries, other agent files,
  backups, the trash, the host log, the service's output log, local speech, downloaded updates,
  and everything else), and what fills the database file by table group, measured with SQLite's
  `dbstat` (messages, saved model context, outside reads and their full-text index, memories,
  scheduled tasks and runs, pages and widgets, other tables, and free pages). The walk awaits
  each folder and measures one table at a time, so it does not hold up the server. It stops
  after 250,000 files or 15 seconds and then says that its sizes are a lower bound. A
  measurement stays fresh for 5 minutes, and **Measure again** takes a new one. The page shows
  when it was measured.

The report reads assistant answers through the `messages_answers_by_time` index (schema 40), so
it touches only the answers in its period. The code is `apps/server/src/usage.ts`, and the pane
is `apps/web/src/components/UsagePane.tsx`.

## Delivery slices

These slices describe the features as they shipped. The newer sections cover agent feeds
and the move to Skishes' own loop.

Each slice is used live before the next one starts.

1. **Chat.**
   - 1a: web chat and CLI on Codex, with streaming answers and collapsible activity. Done.
   - 1b: Antigravity through a generic ACP adapter. Done.
   - 1c: Claude through stream-JSON mode. Done.
   - 1d: agents, settings, and cleanup. Done.
     - **Agents are profiles.** An agent is a named assistant with its own
       instructions, workspace, and memory, and a default provider and model. For
       example, "Skishes" for everyday questions and "Paper" for the newspaper.
     - **The pill.** A small pill next to the composer shows the model or provider, and
       the reasoning level and fast mode when they are set, for example "Opus 5.5 ·
       High". It adds the agent's name once there is more than one agent. Its menu picks
       the agent for a new conversation, and the provider, model, reasoning level, and
       fast mode for this conversation. A new conversation starts with the agent's
       defaults.
     - **Reasoning levels and fast mode.** Each model lists the levels it offers, and
       whether it has a fast mode. Skishes sends a level or fast mode only when the chosen
       model offers it. ChatGPT takes `reasoning.effort` and the `priority` service tier.
       Claude Subscription lists a fixed set of full Claude model IDs, named by
       number, and passes the level to Claude Code as `--effort`, which Claude Code
       sends as `output_config.effort`; it has no fast mode, because Claude Code
       turns fast mode off in print mode. The Anthropic API reads each model's levels
       and adaptive thinking support from `capabilities` in `/v1/models`, and sends
       `output_config.effort` and `thinking: { type: "adaptive" }`. Its fast mode sends
       `speed: "fast"` on the models that Skishes knows take it, because the model list
       does not report fast mode. The OpenAI API, OpenRouter, and local models offer no
       levels yet. Fast mode is off by default, because it costs more (see
       [agents.md](agents.md)).
     - **Plan usage.** ChatGPT and Claude Subscription report how much of the plan's
       allowance is used in each window, such as Claude's 5-hour and weekly windows.
       ChatGPT reads it from `https://chatgpt.com/backend-api/wham/usage`, the request that
       Codex makes. Claude Subscription sends Claude Code the Agent SDK's `get_usage`
       control request, which runs no model. The host keeps a reading for a minute and
       drops it after each turn. `GET /api/harnesses/:id/usage` returns it, and
       `?fresh=1` asks the provider again. Only the host owner sees the plan's name. The
       model picker and **Settings → Providers** show each window as a bar, with a mark
       where steady use would be by now.
     - **Changing the model or provider during a conversation.**
       - Another model, level, or fast setting on the same provider applies from the next
         message, in the same harness session.
       - Another provider starts a new harness session, because a session cannot move
         between harnesses. Skishes gives the new session the earlier conversation as text,
         and the thread shows a divider such as "Switched to Claude". The new provider
         sees the earlier questions and answers, but not the details of earlier steps,
         such as command output.
       - A conversation remembers its own provider and model, so reopening it continues
         where it left off.
     - **Settings window.** A popup with two sections:
       - **Agents:** create, edit, and delete agents. Each has a name, instructions,
         default provider, model, reasoning level, and fast mode. When signed in, a person
         can also change command networking for their own agents. The host owner edits
         extra writable folders and account apps in `agent.json`. Each provider's models come from the harness
         (Codex `model/list`, ACP `session/new`, and Claude Code's `initialize` request).
         Memory limits are added here in slice 3.
       - **Providers:** sign-in status, signing in to Codex, and how to sign in to
         Claude and Antigravity, which use the machine's own sign-in.
     - **Provider notes.** Choosing a provider, for an agent or in the pill, shows one
       short line about how it differs, such as "Gemini: commands can't reach the internet, and Google may
       suspend accounts that use it for automation." Gemini is marked experimental.
     - **Clean up the test agents.** The `claude` and `gemini` agents from slice 1 only
       differ by provider. They are removed, and their conversations move to the default
       agent. The agent chips on the new-chat screen are replaced by the pill.
     - **Deleting a conversation deletes both copies:** Skishes', and the harness's own
       transcript (Codex and Antigravity in `~/.skishes/harness/`, Claude in
       `~/.claude/projects/`).
     - **Harness memory off,** as listed in [memory.md](memory.md).
     - **Light and dark themes.** Settings → Appearance picks System, Light, or Dark,
       saved in each browser. Colors are CSS variables that `data-theme` on `<html>`
       selects. The dark palette uses a near-black page with lighter panels and message bubbles.
   - 1e: agents in the sidebar. Done.
     - The left sidebar lists the agents above the conversations, with a `+` button to
       create an agent. Picking an agent starts a new chat with it and marks it as the
       current agent.
     - Conversations in the sidebar filter to the current agent by default, so that
       clicking an agent shows its conversations at once. When there is more than one
       agent, an "All agents" toggle shows conversations across all agents with the
       owning agent's name under each title.
     - The pill under the composer keeps only the provider, model, reasoning level, and
       fast mode. On a new chat, the hero shows the current agent's name instead of a
       generic prompt.
     - **Settings → Appearance** sets one font for the whole app: the sidebar, chats,
       settings, and the hero. The choices are System sans (the default), Allo,
       Katagami Text, Paper Mono, and System serif. The hero uses the chosen font with that font's own weight and
       tracking, and each choice's preview card shows its own font. Code, commands, and
       activity details always use Paper Mono, with system monospace fonts as fallbacks.
       The fonts are bundled OFL webfonts with the weights that the app uses (see
       `apps/web/public/fonts/LICENSES.txt`). The host serves them at `/fonts/`, and the
       browser downloads only the fonts that a page uses.
     - On phones, the agents sat in the same slide-out sidebar above the conversations.
       The roster replaced it (see [Interface](#interface)).
2. **Scheduled tasks, unified Inbox, and agent settings.**
   - 2a: host-synced user preferences and the dedicated agent settings panel. Done.
     - **User-scoped preferences:** Store theme, color palette, font, and sidebar mode in
       `skishes.db` (`GET` and `PATCH /api/preferences`, plus `preferences.changed` live
       events) so that appearance settings sync across every browser and device, using
       `localStorage` only as a pre-paint cache and migrating older browser-local settings
       once on first connect. The one exception is **Installed app → Extra top
       padding**, which each device keeps in `localStorage`. It adds space above the top
       bars only in the installed app (`display-mode: standalone`), because recent iOS
       versions blur a band below the status bar in Home Screen web apps.
     - **Agent settings panel:** Move agent creation, editing, and deletion out of global
       Settings into a dedicated slide-over panel with a section nav (**Profile** now,
       ready for **Scheduled tasks** and **Memory**). Keep
       global Settings focused on **Providers**, **Appearance**, and (later) **People**.
   - 2b: unified Inbox, settle/unsettle state, sidebar modes, and message attachments. Done.
     - **Unified Inbox and sidebar modes:** Add `source` (`"chat"` or `"schedule"`) and
       `settledAt` state to threads (`PATCH /api/threads/:id` with `settled`, automatic
       unsettle on reply, schedule clock icon on scheduled runs), and add the **Sidebar**
       mode selector in **Settings → Appearance** to switch between **Inbox mode**
       (the **Inbox** up top for idle threads that are not settled, with **Working** and a
       collapsible **Settled** section anchored at the bottom) and **Thread list mode** (one
       chronological list of every thread).
     - **Working time and turn stats:** Show working time and thread age on sidebar
       rows and elapsed time on answers, and store per-answer stats and raw harness usage
       in `skishes.db` (see **Interface**).
     - **Message attachments:** Store and serve files attached to messages in
       `~/.skishes/attachments/` (`POST /api/threads/:id/attachments`,
       `POST /api/threads/:id/messages/:messageId/attachments`, `GET /api/attachments/:id`,
       and live `message.attachment` events), attach files from the composer (copied into
       the agent workspace so the harness can read them), and display inline images,
       expandable PDF previews, and file download cards right in the thread.
   - 2c: per-agent scheduled tasks. Done (code); `morning-intel` runs on it.
     - **Scheduled tasks:** Define, pause, edit, delete, and run scheduled tasks per agent
       inside the **Scheduled tasks** tab of that agent's panel (`daily` with optional
       weekdays, `interval`, or `once`, stored in `scheduled_tasks` in `skishes.db`). Each run
       creates a thread titled `<Task> · <Date>` marked with a schedule clock icon so that
       a person can inspect it and reply to it directly. Scheduled tasks run on Codex or
       Claude; Skishes refuses to schedule a task on Antigravity for now (see
       [decisions.md](decisions.md)), and fast mode stays off unless turned on explicitly.
     - **First live scheduled task:** Port the `morning-intel` skill from Hermes into a
       local agent workspace and run it live.
3. **The Skishes MCP server and memory v1.** Done.
   - 3a: run tokens, local `/api/mcp` server, `skishes mcp-bridge`, adapter wiring across
     Codex, Claude (using `--setting-sources ""` + `--strict-mcp-config` because
     `--safe-mode` ignores `--mcp-config`), and ACP, plus the first Skishes tools
     (`attach_file` for workspace-to-reply attachment delivery, agent-scoped scheduled
     task tools `list_scheduled_tasks`, `create_scheduled_task`, `update_scheduled_task`,
     and `delete_scheduled_task`, and SQLite FTS5 `conversation_search`). Done. Create and
     update were later merged into `save_scheduled_task`.
   - 3b: per-agent memory v1 as designed in [memory.md](memory.md), with `notes` and
     `profile` blocks in `skishes.db`, per-agent character limits and reminder intervals
     (`nudgeInterval`), prompt-injection scanning at both write time and prompt rendering,
     frozen per-thread memory snapshots, the `memory` MCP tool (forcing scheduled runs to
     propose changes), inline proposal review cards in threads and the Inbox, the
     **Memory** tab in each agent's panel, and the `skishes memory` CLI. Done. On 2026-12-15 the
     `profile` block (About you) became the person's, shared by all of their agents, with one
     limit per person; `notes` stay per agent. **About you** on the **You** page manages the shared block,
     and each agent's **Memory** section links there.
4. **Gmail and approvals.**
   - 4a: Person-scoped host secret store (`~/.skishes/secrets.json`, mode `0600`), private
     `request_secret` cards (plus `list_secrets` metadata-only lookup), generic blocking
     MCP approvals with inline thread cards and sidebar badges, and **Settings → Secrets**.
     Done.
   - 4b: Direct Gmail OAuth setup (conversational via `request_secret` +
     `gmail_setup_status` + `gmail_start_connect`, or directly in **Settings →
     Integrations**, shared across all of a person's agents) and opt-in Gmail MCP tools
     (`gmail_read`: search/read/labels; `gmail_write`: draft plus approval-gated send and
     label updates). Done.
   - 4c: Script-backed and script-gated scheduled tasks (`script` on `scheduled_tasks`,
     running inside the agent's workspace with `skishes tool` on `PATH` and a short-lived
     scoped run token that enforces per-agent tool grants and blocks interactive/write
     tools; quiet skip when stdout is empty), quick per-agent Gmail access toggles (now under each agent's **Tools**), and automatic idle session resets when an agent's
     enabled tools change. See [automations.md](automations.md). Done.
5. **People.** Multi-person household accounts with password sign-in (Argon2id + `HttpOnly`
   session cookies and CLI bearer tokens via `skishes auth`), zero-friction loopback access
   while only the host owner exists without a password, uniform on-disk folders under
   `~/.skishes/people/<personId>/agents/<agentId>/` (migrating legacy `~/.skishes/agents/` on
   startup), strict per-person scoping across SQLite, SSE streams, MCP run tokens,
   scheduled scripts, secrets, and Gmail tokens (with optional inheritance of the host
   owner's Google Cloud OAuth client), owner-only **Settings → People** and one-time
   invite/reset links, the **You** page, and enforcement that only the host owner's
   agents may allow `harnessApps`. Done.
6. **Reach.**
   - 6a: Remote access and reverse-proxy hardening (`SKISHES_HOST`, `SKISHES_PUBLIC_URL`,
     `SKISHES_ALLOWED_HOSTS`, `X-Forwarded-Host`/`X-Forwarded-Proto` and cross-site `Origin`
     checks, refusal to expose non-loopback or remote requests before a password is set,
     and `SKISHES_PUBLIC_URL`-aware invite links), plus the installable PWA
     (`manifest.webmanifest`, locally bundled PNG and SVG icons, lightweight `/sw.js`
     service worker that never caches `/api/`, and mobile safe-area layout polish). Done.
   - 6b: Self-hosted Web Push notifications (host-generated P-256 VAPID keypair stored in
     `secrets.json`, RFC 8291 `aes128gcm` + RFC 8292 VAPID delivery directly from Skishes with
     zero external dependencies or third-party push relays, per-person push subscriptions
     and preferences in SQLite v15, **Notifications** on the **You** page with per-device toggles
     and test push, and service-worker click routing into the matching thread). Done.

### Post-Slice 6 repair plan

The [system review](reviews/2026-11-29-system-review.md) found 16 problems. Fifteen
are fixed, each with a regression test and a check in the running app. The review
records the commit and the check for each one. In short:

- **Scheduled alerts are reliable (findings 11–13).** Each scheduled time runs once
  with the current task definition. A script's whole process tree is bounded in time
  and output. A detected batch is saved until its summary reaches the Inbox, and a
  failed summary is retried without running the script again.
- **Household privacy (findings 4 and 6–10).** Push goes only to browser push
  services, and only while the sign-in that added the device lasts. Private files stay out of the browser cache. Gmail disconnect and one-time
  links hold under concurrent requests. Provider details need sign-in. External images
  in a reply load only when the reader asks.
- **Long threads (findings 14–16).** Dividers, startup loading, and sending a message
  no longer repeat work in proportion to the thread's length.
- **The host stays running as a service.** `skishes service install` uses launchd on macOS
  and a systemd user unit on Linux. Both restart Skishes after a crash. On Linux,
  enable lingering to start at boot and keep running after logout.
- **Scheduled scripts on Linux.** Bubblewrap gives a script its own filesystem and
  network namespaces. It can write to its workspace, read the agent's read-only folders, and
  use a temporary folder.
  Skishes exposes its allowed tools through a socket for that run. Skishes otherwise blocks
  scheduled scripts unless the host owner explicitly allows unsandboxed scripts.

**Planned network permissions for jobs.** A person can approve a public
destination and operation for one job. For a home-network service, the host
owner first makes the service available. An agent can request access, and a
change that expands access requires a new approval. The existing Gmail
integration continues to use its agent grant. [Automation guide](automations.md)

### Quiet reports from scheduled agents

A task that uses a prompt can hold its report until the agent finishes. The host
keeps the draft out of the Inbox and notification channels while the agent decides
what needs attention. A successful quiet result completes the task without a report, unless an approval in the
run was rejected, cancelled, or expired. Then the scheduler publishes a report that lists
what did not happen. Requests and proposals for the person can make the work visible before
completion.
Saved script output and retries follow the same reporting decision.

### Scheduled run history

Skishes records each claimed occurrence in the same SQLite transaction that advances
its schedule. Manual runs get their own entries. Summary retries update the original
entry, even after a restart. Each task shows its latest 500 entries, including quiet
and interrupted runs. Pending summaries keep their entries until resolved. History
holds no script output or draft text and links only to visible threads.

At startup, missed recurring times form one entry per task. A missed one-time task
turns off and can send a notice. The five-minute grace period still applies.
By default a terminal failure and the next success each produce one feed update,
subject to the task's notice setting. Intermediate attempts send no failure alerts.
Scheduled delivery preferences apply to push and bots. See [the guide](automations.md#check-whether-a-task-ran).

### Road to daily use

Both people in the household start using Skishes every day after slices 7 and 8. At that
point the host runs as a service on the owner's MacBook or Linux box.

7. **Google Calendar.** Agents can read a person's calendar and propose changes, which
   wait for approval like a Gmail send. It reuses the person's Google OAuth client from
   Gmail and is off for each agent until a person allows it. Done:
   - Each person has one Google connection. What they granted is a set of Google services
     (Gmail, Google Calendar), which Skishes derives from the token's scopes. Adding a service
     uses incremental consent (`include_granted_scopes`), so the person keeps what they
     granted before. **Settings → Google** shows one Google card with each service,
     whether it is granted, and its agent checkboxes.
   - `calendar_read` lists calendars, lists events in a time range with an optional text
     search, and reads one event. Event text carries the untrusted-content notice.
     `calendar_write` creates, changes, and deletes events. Each change waits for an
     approval card with the event's title, time, calendar, and guests. Skishes sends
     `sendUpdates=none` unless the approved request says to notify the guests.
   - Scheduled scripts can read Calendar through the agent's grant and cannot change it.
     Disconnecting Google or deleting a person removes Calendar with Gmail.
   - `SKISHES_GOOGLE_API_BASE` points a host at a fake Google. The verify-skishes skill's
     [Calendar recipe](../.claude/skills/verify-skishes/features/calendar.md) uses it for a
     real Codex turn that reads events and proposes one that waits for approval.
8. **Discord and Slack connections.** A person can connect any agent to its own Discord
   bot, Slack bot, or both, as described under **Messaging connections**. Nothing is
   connected by default. Done:
   - A connection belongs to one person, one agent, and one platform. The `connections`
     table holds its settings, `connection_conversations` maps each platform conversation
     to a Skishes thread, and `connection_events` records handled event IDs for seven days.
     The bot tokens live in `secrets.json` under the person, never in the database.
   - Skishes opens its own connections, so the host needs no public address. Discord uses the
     Gateway WebSocket with only the `DIRECT_MESSAGES` intent, plus REST through `fetch`.
     Slack uses Socket Mode with an app-level token, plus the Web API with the bot token.
     There is no Discord or Slack SDK. Both sit behind one `MessagingAdapter` interface
     (`apps/server/src/messaging/`), and one `ConnectionService` turns their events into
     turns.
   - Only the linked account can use a bot. A new connection shows a one-time code, and
     the account that sends the code in a direct message becomes the linked one. Skishes
     ignores everyone else and logs their user ID without the text.
   - On Slack, a new direct message starts a thread, and replies in its Slack thread
     continue it. On Discord, a plain message continues the latest thread, `/new` starts a
     fresh one, and a reply to an older answer continues that answer's thread. Threads that
     start in a bot show a Discord or Slack mark in the web app.
   - Answers stream into one message that Skishes edits at most every 1.5 seconds. The last
     edit has the full answer and a one-line step summary, and long answers split at the
     platform's limit. Inbound images and files become attachments.
   - Approval cards in a bot conversation have **Approve** and **Reject** buttons and also
     appear in the web app. Answering in either place settles both. A card shows all of its
     text. When that does not fit in one message (2,000 characters on Discord, 3,900 on Slack), the
     card is cut, has no buttons, and says to open Skishes to read all of it and answer.
   - Bot messages show no link previews, because a preview makes the platform fetch the address.
     The bot's Slack token goes only to files on Slack's own HTTPS addresses.
   - Memory proposals from a bot's answer, or from a scheduled run whose result goes to the
     bot, follow it as cards with **Approve** and **Reject**: one card for each proposal, at
     most five for one answer. A card names the block and the action and quotes the text.
     Answering in either place settles both, and the card
     changes to "Saved" or "Not saved". Editing the text before saving needs the web app.
   - **Send scheduled task results** delivers the agent's finished scheduled tasks to the
     bot's direct message. It is off by default. If a reply arrives before the platform
     confirms the post, Skishes waits for the message ID so the reply continues the run.
   - Skishes ignores events that it already handled, reconnects with backoff, and resumes the
     Discord session. Turning a connection off, removing it, deleting its agent, or
     deleting its person closes its socket.
   - `SKISHES_DISCORD_API_BASE` and `SKISHES_SLACK_API_BASE` point a host at fake servers. The
     tests use them, and so does the verify-skishes skill's
     [messaging recipe](../.claude/skills/verify-skishes/features/messaging.md), which ran a
     real Codex turn with a streamed reply and an approval answered from the bot.
   - **Planned:** files that the agent sends with `attach_file` stay in the web app and do
     not reach Discord or Slack. A message that arrives while the agent is still answering
     gets a note to wait instead of joining a queue. A scheduled result that fails to
     reach the bot is logged and not retried.

After daily use starts, real use decides the order of the following work:

- **Pages.** Widgets, saved pages, and page data are built. See
  [Widgets and saved pages](#widgets-and-saved-pages) for follow-up work.
- **Agent profile and fleet management.** Self-editing, opt-in management of other
  agents, and fleet audits are built. See
  [Agent profile and fleet management](#agent-profile-and-fleet-management).
- **Inter-agent messaging and group chats.** Agent-to-agent messaging is built (including
  one shared conversation for each pair of agents, quiet replies, parallel fan-out, surfaced
  approvals, and clickable inline avatar notices), and so are group chats of two to six
  agents, which can also work something out without the person. See
  [Inter-agent messaging and group chats](#inter-agent-messaging-and-group-chats).
- **Proactivity setting** for each agent (see **Proactivity** under Concepts).
- **Coding jobs.** Any person can ask an agent to clone a repository that they can pull
  and push into its workspace and work on it in the background. Each person gives Skishes
  their own Git credentials. Skishes shows no coding interface. The agent reports a summary
  and a pull request in the thread.
- **Shared provider sign-in in Labs**, which would let other people in the household use the owner's
  Antigravity sign-in. Google's terms forbid sharing one entitlement across people, so the
  warning says plainly that the owner's account could be suspended.
- **Per-person provider accounts.** The household mixes accounts: a shared family plan
  where one exists, and each person's own sign-in otherwise.
- **Voice in the app** (see the product backlog).
- **Failover when a plan hits its limit.** Skishes already switches providers during a
  thread. It should do so on its own when a provider reports a usage limit, and say so in
  the thread.
- **Importing memory** from ChatGPT and Hermes Agent.
- **More hosts.** A Docker image for Unraid.

[Open questions](open-questions.md) lists the questions that daily use should settle,
such as what a long project is.

### Skishes' own agent loop

Skishes runs every agent through its own loop. See [decisions.md](decisions.md).

1. **Sign-in and plain chat.** Done:
   - The `chatgpt` provider is labeled "ChatGPT". It signs in with
     a device code under **Settings → Providers** or with `skishes login chatgpt`. The tokens
     live in `auth/chatgpt.json` (mode `0600`), outside `secrets.json`, so that no agent
     can list or use them. Skishes refreshes them itself, with one refresh at a time, and
     saves the new refresh token that OpenAI returns each time.
   - The sign-in, the endpoint, and the request shape follow Hermes Agent's ChatGPT
     backend, with `originator: skishes`. A turn sends the current context with `store: false`
     and streams the answer and the reasoning summary. The model, the reasoning level,
     fast mode, and interruption work.
   - Each session's items, including the model's encrypted reasoning, are rows in the
     `loop_items` table of `skishes.db`. Deleting the conversation deletes these items.
     A session whose items are gone starts over with the conversation as text.
2. **Commands and files.** Done:
   - The loop offers Hermes Agent's core tools by their names: `terminal`, `read_file`,
     `write_file`, `patch`, and `search_files`. Each call is a step in the answer, and the
     text that the model writes before a call becomes a note step. A turn makes at most 60
     requests, with reminders when 5 rounds and 1 round remain so that the model can wrap up
     cleanly. When a provider stops at its output limit, the loop drops any incomplete tool
     calls and asks the model to continue, up to three times in a row. Transient HTTP
     errors, network drops before output starts, and empty replies retry with bounded
     backoff. When every reply was empty, the error says whether the model sent only thinking, and
     gives the number of tries, the finish reason, and the output tokens when the provider reports them. So does a ChatGPT 429 for a burst of requests ("Rate limit exceeded" with no
     code), while a 429 for the plan's usage limit fails the turn at once. Rejected image or reasoning items in history are stripped and healed in
     SQLite once the retried request succeeds. When a feed reaches 80% of its compaction
     budget (or 75% of its context window, whichever is lower) or a thread reaches 75% of
     its context window, the loop appends a one-line `[Skishes: context ...]` cue to the latest
     user or post-tool item (never to the system prompt) so that the agent can save durable
     facts to `memory` before compaction. If a turn hits a context-length overflow (`413`,
     `context_length_exceeded`, or a pre-output stream overflow error), the loop compacts
     older turns and tool steps in-loop while keeping the active request, opaque checkpoints,
     and recent tool-call pairs intact, verifies that the summary shrinks estimated tokens,
     and persists the compacted history in SQLite once the retry succeeds. The summary reads
     the older turns in parts of up to half the model's context window (200,000 characters
     when the window is unknown), oldest first, and merges each part into the summary so far,
     so that facts from the start of the conversation survive. Past eight parts, the oldest
     turns are left out, and a failed part leaves the turn uncompacted. Switching between
     native-loop providers carries over the session's structured `loop_items` with
     provider-specific reasoning items stripped, falling back to plain-text handoff when an
     opaque provider compaction checkpoint or a newer summary card is present.
   - `terminal` runs each command in a fresh shell in Skishes' sandbox: Seatbelt on macOS
     and bubblewrap on Linux, as for scheduled scripts. The command sees system folders,
     Homebrew, and `/etc` read-only. It can read and write the agent's workspace, its home
     folder (`agents/<id>/home/`, which is `$HOME`), the folders that it was granted, and a
     temporary folder for the turn. The host user's files, Skishes' data, and other agents
     are absent. A `cd` or an exported variable does not carry over to the next command.
     Anything that a command leaves running is stopped when the command ends. When a
     command's output exceeds the inline head-and-tail window, Skishes spills up to 10 MiB of
     the full output into a file in the turn's temporary folder and prints its path so that
     `read_file` and `search_files` can inspect the omitted lines during that turn. `read_file` and
     `patch` refuse a file over 20 MB, because the host reads a file into memory at once.
   - With the agent's network off, sandboxed commands have no network. With it on,
     the sandbox routes HTTP requests and HTTPS tunnels through Skishes' proxy.
   - Packages that the agent installs (`python3 -m venv ~/venv`, `pip install --user`,
     `npm install`) stay in its home folder or workspace between turns.
   - The file tools run in Skishes' process, within the workspace, the home folder (`~/`),
     the turn's temporary folder, and the granted folders. They resolve symbolic links first,
     so a link cannot lead outside. They then open that real path without following any link, so a
     folder that a running command swaps for a link in between cannot lead outside either. On Linux, the commands see the turn's temporary folder as
     `/tmp`, so the file tools read a `/tmp/...` path in that folder too. A path inside the
     workspace, the home folder, or a granted folder is the exception, because bubblewrap
     mounts those at their host paths on top of `/tmp`. A folder granted at `/tmp/vault`
     therefore means the same folder to the commands and to the file tools. `patch` replaces
     exact text that must be unique unless `replace_all` is set.
   - If the host has no sandbox (Linux without a working bubblewrap), `terminal` refuses
     each command and says why. The file tools still work.
3. **Skishes' tools in the loop.** Done. The loop offers attachments, scheduled tasks,
   conversation search, memory, private secret requests, Gmail, and Google Calendar as
   native tools. The host passes the current turn directly to the tool service, which
   enforces permissions and approvals. A tool that asks
   for approval or a secret pauses the answer until the person responds or stops the turn.
4. **Web, images, and long threads.** Done. Web search and page reading use the
   host owner's providers in Settings → Web search: this computer, Exa, which has a free service without a key,
   and Firecrawl, with a key or on the owner's own server. This computer searches with a SearXNG server that Skishes
   installs and runs in Podman on a Linux host. It reads a page with a plain request first, and in a headless Chromium
   inside bubblewrap when the page needs its scripts to run. Both reach public addresses and any
   local-network or Tailscale `IP:port` addresses that the person explicitly granted in
   `command-access.json` (all non-public IP URLs stay on this computer and never go to Exa or
   Firecrawl, granted local pages skip the shared page cache, and Chromium receives only the single
   `IP:port` grant of a directly requested granted URL). Skishes asks providers in the owner's order
   and passes on only what the one before could not answer. It never contacts a provider that is
   not in the order. This works independently of the command sandbox's network setting.
   A page that shows only a short stub or script-required shell without its scripts, such as "Loading…" or a prompt to enable JavaScript, opens in Chromium (and still counts as not read if Chromium cannot fill it in), so the next
   provider tries it. When none reads more, the agent gets the stub, marked as only a stub. PDFs and Office files say
   what they are and go to the next provider too. When a normal search loses results to blocked sites and finishes short of the requested count, Skishes asks the next configured provider to top up deduplicated results; searches that lose nothing to blocked sites still stop at the first provider that answered. The owner's own Firecrawl server follows redirects inside the home
   network, so Skishes refuses its text when the address that it reports for the page is not public.
   `web_fetch` shows 3,000 characters of each page by default and up to 20,000, within the 40,000 of one call. A cut
   page ends with a line such as `[Showing characters 0–3000 of 52140. To read on, call web_fetch with start=3000.]`,
   and `start` reads on. The host keeps the text of the pages that agents read in memory for 15 minutes, up to 10 MB,
   so that reading on or reading again does not fetch a page or open Chromium once more. A private Skish's pages
   never go into this cache or come from it, so that no trace of them stays in memory once its space locks. Exa
   reads each page with a call of its own, so that each one can be cached and continued apart.
   The page reader asks once more for a web page only (`Accept: text/html,application/xhtml+xml`) after a 4xx other
   than 429, waits for a Retry-After of up to 3 seconds, tries a failed connection once more after 250 ms, and opens a
   site that did not answer within 12 seconds in Chromium. It reads the character set from a page's meta tag when the
   reply does not name one, unpacks gzip and deflate, reads feeds and JSON as text, and finds web pages that are sent as
   plain text or with no type. In the Markdown, a picture becomes its description, links to places on the same page
   become plain words, and a page with real prose loses link-heavy menus and copyright lines at its start and end.
   `web_search` takes `published_within`, which is `day`, `week`, or `month`. SearXNG then asks only DuckDuckGo and Yahoo
   with its `time_range`, Exa gets a first day (`startPublishedDate`, through its `web_search_advanced_exa` tool), and
   Firecrawl gets `tbs`. Engines apply it roughly, so an old page can still appear.
   When the owner turns on **Ask all of them for recent news** (`combineNews`), a search with `published_within` goes to
   every provider in the order at the same time. Each one gives up to `num_results` results, so the joined list can be
   longer than that. A page that several found comes first, once, and the others take turns. One that fails does not stop
   the rest, and the answer then starts with a note that names the failure, so that the agent does not take a thin answer
   for a lack of news. A search that found nothing carries the same note whenever a provider failed. Searches without a
   time limit, and page reading, still ask one provider after the other.
   Each search result shows the day that it was published, such as `Published: 2026-12-29`, when the provider gives one,
   and `web_fetch` shows a page's published day and author under its address, from defuddle's metadata or Firecrawl's.
   Skishes leaves results on AI-written tracker and copy sites out of every provider's results: a short list that it
   ships, from sites seen in the 2026-12-30 search benchmark, and the owner's own list in Settings → Web search, where the
   owner can also allow a shipped site. A site matches with its subdomains, and Skishes leaves it out before it cuts the
   results to the number that the agent asked for. When that leaves fewer results than the agent asked for, the result says how many were
   left out.
   Image uploads go to the model as image input. The host makes a smaller WebP copy of an image
   that is too large for the provider, for that request only: over 5 MiB, or over 350 KB on Claude
   Subscription. When the host is signed in to ChatGPT,
   agents also get `image_generate` (controlled by the `image_generation` toggle in each
   agent's **Tools** tab), which generates and edits images through ChatGPT's native Codex
   `images/generations` and `images/edits` endpoints with `gpt-image-2`, saves each result
   into the agent's workspace, and attaches it to the reply automatically across any model
   provider. The loop stores references to the files
   in the conversation's attachment store. A model can request several tools at once.
   Skishes runs up to four consecutive read-only calls in parallel. Commands, writes, and
   requests for approval or private input run one at a time. Near the model's context
   limit, ChatGPT returns an encrypted summary that the loop reuses on later requests.
   The visible conversation and its attachments stay available in Skishes.
5. **Access and network.** Done. New agents have command networking on by default. Skishes
   routes their commands through a proxy that allows public internet access and
   blocks private, loopback, and host interface addresses. A signed-in person can take
   their agent's commands offline in **Profile → Access**. The host owner can grant a
   private address and port through `command-access.json` in a person's folder. In
   **Settings → Access**, the host owner can let a chosen agent run commands
   on the host as the host user, at one of two levels. At the `ask` level, a sandbox allows
   everything except private places (hidden files and folders in the host user's home folder,
   and the places that `host-places.ts` names) and Skishes' own data. It also cannot make hidden files
   in the home folder. On Linux, that folder itself is read-only, and the visible files and folders in it are
   writable. The agent calls
   `request_host_access` to open one, and the host owner approves it for that answer, for the
   agent, or for all of their agents. Skishes works out the limits before each command, so an
   approval counts at once. An approved place that a link has replaced opens nothing. At the `full` level, commands reach everything that the host user can,
   except Skishes' own data unless the owner allows that too. A grant from before the
   levels keeps full access with Skishes' data. A command whose limits cannot be applied does
   not run. Host access and networking are separate: with networking off, the sandbox also
   blocks the network. Only a signed-in host owner can change host access. An agent
   cannot change it in chat, give it to an agent that it creates, or pass it to a
   coworker, and a scheduled run uses the agent's access at the time of the run. The
   agent's **Access** section and approval cards that change networking show the
   effective access: where commands run, what network they reach, and which folders they
   can change.
6. **More providers.** Done. The host owner can configure OpenAI, Anthropic, and OpenRouter
   API keys and any number of OpenAI-compatible endpoints under **Settings → Providers** (see
   [OpenAI-compatible endpoints](#openai-compatible-endpoints)).
   They use the same Skishes loop for streaming, history, and tool calls. Skishes sends keys to
   the configured provider from the host process and stores them separately from agent
   secrets. The **Claude Subscription** provider also uses this loop. It starts
   the official Claude Code CLI with its own sign-in, which the host owner can start under
   **Settings → Providers**, and sends the conversation and tool
   definitions on each request. Skishes executes the calls and saves their results. Claude Code
   runs without its built-in tools or session persistence and with fast mode off.
   Claude Code takes the conversation in a settings file of at most 2 MiB. When a request is larger,
   Skishes leaves out the oldest images, and then summarizes earlier messages as for a full context
   window. An image that Claude Code cannot read is removed from the history, as for other providers.
7. **Retire the old runtimes.** Done. Skishes removed the Codex, Antigravity, and Claude
   Code agent adapters and their MCP bridge. The Claude Subscription model client still
   uses Claude Code. At startup, Codex and Antigravity assignments move to ChatGPT,
   and Claude Code assignments move to Claude Subscription. Skishes resets model choices and
   starts a new session with recent conversation history. It keeps saved conversations,
   workspaces, scheduled tasks, and legacy transcript files. See the
   [upgrade guide](deployment.md#upgrading-from-the-old-runtimes) for sign-in and backups.

### Daily-use conversations

Start by using Skishes' own loop on the live host for regular chats and quiet checks.
Check that routine email polls stay quiet and actionable reports reach the Inbox.
Thread renaming makes it easier to find conversations that are worth keeping.

The next conversation slice gives each agent a feed, as described in
[Agent feeds and threads](#agent-feeds-and-threads).

### Agent feeds and threads

Stage 1 is done, and stage 2 is **Planned**. Each agent has one ongoing conversation, its
feed, and every other conversation is a thread under that agent. There is no mode to switch. This replaces the
Inbox and the two sidebar modes.

- **Feed.** Choosing an agent opens its feed. The feed is a chat, and it also collects the
  agent's updates as cards, so it reads like an interactive feed. The feed is never
  settled. When it grows long, Skishes compacts it (see **Compaction** below) and keeps its
  visible history.
- **Feed model.** The feed answers with the agent's model settings: the provider, model,
  reasoning level, and fast mode under **Model** in the agent's **Profile**. Its message
  box has no model picker. Saving the profile moves the feed to those settings, or after
  the current answer when one is running. The feed of an agent that follows the default model
  moves when the default changes. Threads keep their own model picker.
- **Clear feed.** In the agent's **Profile**, **Clear feed** asks for confirmation before
  removing the feed's messages, cards, attachments, pending proposals, and its record of the
  outside content that it read. The next message
  starts a fresh model session with the feed's current model settings. A person can clear
  the feed once the current answer or summary finishes.
- **Threads.** A thread records where it started: fresh in Skishes, from a Discord or Slack
  conversation, from a scheduled task, or from a message in another conversation. A
  thread that started from a message links back to that message, and the message links
  to the thread.
- **Sidebar.** The sidebar lists the agents, each with the latest message in its feed
  ("You: …" when the person wrote it) and a dot when something is new or waits for the person
  (see **New messages** below). The preview is darker while the row has a dot. An agent
  whose feed is still empty shows its newest thread's title instead. The agents that are
  not pinned are listed by their latest activity, newest first. Activity is the person
  sending a message, or the agent finishing a turn, in any of the agent's threads. A
  scheduled run or a message from another agent counts when the agent's answer ends, not
  when it starts, and a new card does not count. Each row's time shows the same moment.
  Agents with no activity come last, by name. The header's
  **Threads** tab lists the agent's threads. With **Settings → Appearance → Show open
  threads in the sidebar** on (it is off by default), the current agent's open threads
  also sit under it (at most eight), and **All threads** opens the Threads tab. Group
  chats, and the conversations between two agents that the person joined, come last, after
  a line. What happens in one counts for its own row, and not for its agents' rows. The
  **+** button above the list makes a **New Skish** or a **New group**.
- **New messages.** Each thread keeps the time up to which the person has read it (`readAt`,
  schema 58). Answers that finished or failed, scheduled reports, task notices, and memory
  proposals that came later are new, and they put a blue dot on the thread and its agent. The dot
  is amber instead while an answer waits for the person, until they respond. The collapsed sidebar
  shows the dot on the avatar, and the **Threads** tab shows one when the news is in a thread.
  Opening a conversation reads it on every device. If it had new messages, it opens at a line
  above the first one, such as "2 new since 8:02 AM", which stays until the person opens another
  conversation. A message that arrives while the person is at the bottom of an open, visible
  conversation is read at once. If they are further up, a button above the message box says
  "1 new message" and leads to the end. Coming back to the browser tab works like opening the
  conversation. Writing in a thread from any app also reads it, and so does an answer that the
  CLI prints. A scheduled run or a thread between agents has no unread messages until the
  person writes in it, because its card in the feed stands for it, and reading the feed also sees
  its memory proposals. Discord and Slack threads have none, because their answers arrive there.
  A temporary chat has none, and a group that works something out has none until it ends.
- **Pinned agents.** Hovering an agent row in the sidebar shows a ⋯ button in place of the
  time. Its menu holds **Pin to top** (or **Unpin**), **All threads**, and **Skish
  settings**, and a pinned agent also gets **Move up** and **Move down**. A Skish with a
  passcode also gets **Lock**, which closes it at once, or **Unlock**, which opens its lock screen. Pinned agents
  sit at the top with no label, in the order that the person chose, and a line separates
  them from the other agents, which stay in order of latest activity. Dragging a pinned row up or
  down with the mouse reorders the pinned agents. The collapsed sidebar keeps the same
  order, the line, and the drag. On a phone, the roster uses the same order and line, and a
  long press on a row opens the same menu. The pins are a synced preference
  (`pinnedAgents`), so they follow the person to every device.
- **Pinned threads.** The pin button in a thread's header, or **Pin thread** in its ⋯ menu,
  keeps the thread under its agent's row in the sidebar, in the order that the threads were
  pinned. Pinned threads show under every agent, not only the current one. A thin line runs
  down from the agent's avatar and branches to each thread listed under it. An arrow on the
  agent's row folds them away, and a folded row shows how many are pinned. A folded agent's
  dot still shows when one of its threads needs the person. When **Show open threads in the
  sidebar** is on, the current agent's pinned threads come first, up to eight other open ones
  follow, and the arrow folds them all. The roster on a phone shows the same pinned threads
  and arrow. A thread stays pinned until the person unpins or settles it, and pinning a
  settled thread moves it back to open. The feed, a group, and a conversation between two agents cannot be pinned. The
  host keeps the pin on the thread (`pinnedAt`), so it follows the person to every device,
  and each browser keeps which agents are folded.
- **Thread rows.** Each row shows the thread's title, its origin icon, one status dot, and
  its time. The dot is amber when the thread waits for the person and blue when something in it
  is new. A ⋯ menu holds **Pin thread** (or **Unpin thread**), **Rename**,
  **Settle**, and **Delete**. Settling stays
  for now as the way to put a finished thread away, and report cards no longer offer it. On a
  touch screen, the ⋯ button always shows, and a long press also opens the menu.
- **Closing a menu.** Escape or a press outside closes a row's menu or another popup menu.
  The press outside only closes it. It does not open the row or follow the link under it,
  so the person needs a second press for that.
- **Thread titles.** A new thread is named after the start of its first message, up to 60
  characters. A conversation between two agents is named after both, such as "Skish and
  Nora Quinn", and a thread list under one of them shows only the other's name. A title
  model does not rename it. In **Settings → Defaults → Thread titles**, the host owner can turn on
  **Write titles with a model** and pick the model in the usual model picker: a provider that can make a one-off request (`writesTitles` on the provider's
  status) and one of its models. After a thread's first answer, Skishes sends that model the
  first message and the start of the answer (up to 2,000 characters each), and uses the
  answer's first line as the title. Skishes keeps the first-message title when no model is set,
  when the request fails or takes longer than 30 seconds, or when the person renamed the
  thread meanwhile. Scheduled runs keep their `<Task> · <Date>` titles. The setting is
  stored in `host_settings` under `titles`, and it is off by default.
- **Time lines.** Every chat, including the feed and conversations between agents, shows a
  centered line with the date and time above a message when one of these is true:
  - it is the first message shown;
  - it was sent on a different local day than the message before it;
  - it came more than one hour after the message before it (`TIME_GAP_MS`).

  The line uses the app's day with a time ("Today 6:17 PM", "Yesterday 5:28 AM", or
  "Mon, Dec 7 8:31 AM", with the year for a message from another year). The web app works the lines out from the messages'
  times in the person's time zone, and nothing is stored.
- **Agent header.** On desktop, the avatar and name align with the left edge of the chat,
  and the **Feed**, **Threads**, and **Apps** tabs align with the right edge. On phones,
  the agent sheet holds these pages instead of tabs (see **Phone layout** under
  [Interface](#interface)). On desktop, click the avatar or name to open the agent's
  **Profile**. With a mouse, the cursor changes to a pointer when you hover over either one.
- **Threads tab.** The Threads tab lists every thread for the agent, with where each one
  started, in five sections. A section with no threads does not show:
  - **Pinned**: the threads that the person pinned, in the same order as in the sidebar. A
    pinned thread, or a pinned scheduled run, shows only here.
  - **Open**: the person's other conversations. A scheduled run or a message from another agent
    joins them once the person writes in it (Skishes records the first time as `repliedAt` on
    the thread) or while it waits for the person.
  - **Scheduled runs**: the other runs, with one collapsed row per task. The row shows the
    task's name, how many runs it has, and the newest run's time. Opening it lists the runs,
    newest first.
  - **Other Skishes**: the groups that the agent is in, and one row for each agent that this
    agent talks with, which opens their shared conversation (see
    [Inter-agent messaging and group chats](#inter-agent-messaging-and-group-chats)). The row
    shows the other agent's avatar and current name, and the conversation appears under both
    agents. Their notices still appear in the feed.

  A conversation between two agents shows the other agent's avatar in place of the origin
  icon in every thread list, and both avatars and both names in its header, such as "Skish
  and Nora Quinn". Skishes records the writer of each message in it (`fromAgentId`), and the
  person's own messages there have none. Each agent's messages show its avatar, name, and time.
  - **Settled**: threads that the person settled.

  It has a search box when there are threads to search. A search opens the collapsed rows
  that match.
- **Starting a thread.** Choose **New thread** above the Threads list. Sending a message
  from the Threads list also starts a thread. A new thread starts empty and leaves nothing
  in the feed.
- **Temporary chat.** The **Temporary** switch under the message box of a new thread makes the
  thread a temporary chat (`temporary` on the thread). Skishes keeps nothing from it once the
  person leaves it. Model providers may still log requests on their side. The header of a
  temporary chat, and of a new thread whose **Temporary** switch is on, has soft diagonal stripes
  in the Skish's accent and the title **Temporary chat**. On wider screens it also says
  **Deleted when you leave · nothing is saved**. The header keeps its height, so the message box
  does not move when the switch changes.
  - **Memory.** The Skish reads its memory as usual, so it still knows the person, but a
    temporary chat saves nothing to memory. Skishes hides the `memory` tool there, refuses a call
    to it, leaves out the memory reminder and the memory guidance, and tells the agent that the
    chat is temporary. Skishes has no other memory writer: no extraction after a turn and no
    summary of a temporary chat.
  - **Nothing outside the chat.** The tools that would keep something after the chat ends are
    hidden and refused there: `save_scheduled_task`, `fleet_save_task`, `message_agent`,
    `start_thread`, `start_group`, and `suggest_group`. So a temporary chat starts no
    conversation between agents, no delegated thread, no group, and no scheduled task. The agent
    says that those need a normal chat. Listing and deleting scheduled tasks still work. Files that
    the Skish writes in its workspace stay there. Skishes' own copies of the chat's uploads in the
    workspace (`attachments-<thread id>-…`) go with the chat.
  - **Out of sight.** It is never listed: not in the sidebar, the phone roster, the Threads
    tab, `GET /api/threads`, message search, the agent's open threads in its feed, or the fleet
    tools. Other conversations cannot read it with `read_thread`. It does not move its agent up in
    the sidebar, it gets no title from the title model (its title stays "Temporary chat"), and it
    cannot be pinned. Skishes posts no feed card about it.
  - **Leaving.** The web app deletes the chat when the person opens anything else, starts a new
    chat, or closes or reloads the page (a request with `keepalive`). Deleting stops a running
    answer first, then removes the rows, the harness copies, and the attachment files, as
    **Delete** does. Another tab or device that has the chat open goes to the agent's feed when
    the chat is deleted.
  - **Sweep.** The host deletes every temporary chat when it starts, because no page can still be
    in one. Every hour it deletes those without activity for 24 hours, but never one with a
    running answer.
  - **Backups.** Neither the copy of the database before an update nor `skishes backup create`
    holds temporary chats or their attachment files (see **Backups** below).
- **An agent starts a thread.** When the person asks for a new thread, or to move something
  into one, the agent calls `start_thread` with a title and a brief, and answers with a link to
  the thread (`/t/<id>`).
  - The agent writes the first message there at once, in a turn of its own, while the first chat
    goes on. The brief is all that it knows from that chat, so it holds where things stand. It
    shows as one line above the first message, `Started by <agent> · Brief`, which opens it.
  - The thread is an ordinary one: it is listed under **Open**, it has a model picker, and the
    person answers in it. It keeps the title that the agent chose, which the link shows, so the
    title model does not rename it.
  - The agent wrote the brief, not the person, so the first turn follows the rules of a message
    between agents. For example, a change to a scheduled task waits for approval, and the turn
    cannot start another thread. Its end sends the person a notification. Every later turn
    follows the rules of a chat.
  - Only a turn that answers the person in the app can start a thread. A scheduled run, a message
    from another agent, and a Discord or Slack conversation cannot. An agent starts threads only
    with itself. The **Start threads** tool (`threads`) is on by default for every agent.
- **Scheduled reports.** A run that reports posts a card to the feed with an **Open run** arrow in its
  top-right corner. The
  person tells the agent that they saw it by reacting to the card or by replying in the
  feed's message box, and the agent learns either one on its next feed turn. The run is
  still kept as a thread that the card opens, under **Scheduled runs** in the Threads tab.
  Quiet runs post no report. A quiet success after a failure can send a recovery notice.
- **Approvals and memory proposals** appear in the conversation that raised them. Once a
  conversation has read outside content, such as an email, a calendar event, a web page, or an
  MCP result, a memory save in any later turn that repeats it, such as an account number or a
  link that the person never typed, becomes a proposal too, and its card appears under that
  answer. Saves that share nothing with it save at once (see
  [memory.md](memory.md#outside-content)). A
  thread that waits for the person shows the amber dot, and so does its agent. A scheduled
  run or a message from another agent runs in a thread that the person may never
  open, so the memory proposals from that thread also show under its card in the feed. The
  blue dot on the agent goes away once the person opens the feed, and the proposals wait there.
- **Discord and Slack.** Each bot conversation stays its own thread, because the bot's
  direct message shows only the messages that were sent there. When a bot conversation
  starts a new thread, the feed gets a one-line notice that links to it. Only bot threads
  get a notice. The notice is part of the feed's history, so the agent sees it too.
- **Thread awareness.** The feed can learn about the agent's threads without loading
  them:
  - Before the person's message, each feed turn shows the cards since the agent's last
    answer (the newest 20, each cut at 2,000 characters) and up to 15 open threads: the
    title, where it started, its last activity, and whether it waits for the person. A
    scheduled run counts as open only after the person wrote in it, or while it waits for
    them. The stored message stays as the person typed it.
  - `conversation_search` finds messages across the agent's threads, and a new
    `read_thread` tool pages through one thread's messages. Both see only the person's
    own threads with that agent, and the **Conversation search** setting in the agent's
    **Tools** tab turns both on or off. When conversation search is on, Skishes tells the
    agent to look up past preferences before it gives advice that depends on the
    person's tastes. It also tells the agent to read the threads that search found before
    it answers with details such as a count, a date, or the latest value, and to keep
    searching for a count until no new items turn up.
- **Existing threads** stay threads under their agent, and each feed starts empty. The
  Inbox and Thread list preference is retired.
- **Compaction.** Skishes keeps a feed going as it approaches the model's context limit.
  - Skishes' own loop reports how full the context is after each turn: the last request's
    input and output tokens, and the model's context window when the provider says it
    (ChatGPT's catalog, or a model list's `context_length`, `max_input_tokens`,
    `max_model_len`, `max_context_length`, or llama.cpp's `meta.n_ctx`). A window that the person set
    on the Skish or the endpoint comes first (see **Context window** under the endpoints).
  - After a feed turn that resumed its session, Skishes compares that count with the budget:
    a share of the window (60% by default), or a token count (100,000 by default) when the
    window is unknown. A new session's first turn never compacts, because it already
    carries the summary and the recent messages.
  - Past the budget, Skishes writes a summary in the background with the feed's own model,
    without tools. The summary merges the previous summary with the messages since it. A
    request reads up to half the context window, and at most 200,000 characters of messages, so
    Skishes summarizes a longer stretch in parts, oldest first, and each request merges its part into the summary so far. Past
    eight parts, the oldest messages are left out. The instructions ask the model to keep
    lasting facts about the person, such as names, health limits, allergies, and standing
    preferences, even when they came up in passing. Skishes posts it as a summary card, which the feed shows as an **Earlier messages
    summarized** divider that opens to the text. Summary cards stay out of the sidebar
    preview, the feed's updates, and the earlier conversation that a new session receives.
  - Then the feed's next turn starts a new session with a fresh memory block. Its first
    message holds the summary, then the most recent messages (up to 40,000 characters, or
    about a quarter of the budget when that is smaller, and always the newest one, cut to
    fit), then the new message. The old session's copy is deleted. A summary that finishes
    while a turn runs takes effect after that turn.
  - When a summary request fails, times out, or returns nothing, Skishes posts no card and keeps
    the current session so active context is not lost; the next turn that ends over budget tries
    again, and a manual compact request returns an error. When the provider cannot write summaries
    at all, the card is empty, the divider reads **Started fresh from the recent
    messages**, and the new session starts from the recent messages alone.
  - The feed's **Context** button shows the context tokens that the last reply used and the
    model's context limit when the provider reports it. After compaction, the button waits
    for a new reply before showing a count.
  - The host owner sets the budget under **Settings → Defaults**: on or off, the share
    of the window, and the token count. Rolling summaries currently apply to feeds.

Build it in two stages:

1. The feed, threads under agents, the Threads tab, report cards and bot notices, thread
   awareness, and the new thread rows. Done.
2. **Start a thread from here** on any message, which seeds the new thread with that
   message and the recent messages before it.

### Widgets and saved pages

A person asks an agent for a chart, a filterable table, or a task board, and uses it in
Skishes. Skishes builds this in two stages. A widget lives inside one reply. A saved page belongs to an agent and can keep its own data.

| | Widget | Saved page |
|---|---|---|
| Where it lives | Inside one reply | On its agent, in the **Pages** tab |
| Its data | Written into the HTML when the agent makes it | Records that Skishes stores, which the page and the agent both read and change |
| How it changes | The agent sends a new widget | The person uses the page, or asks the agent to change it |
| Example | "Chart my spending this month" | A task board |

#### Widgets

A widget is an HTML attachment on a reply. The agent writes one
self-contained HTML file in its workspace and attaches it with `attach_file`, and the web
app shows the page inside the reply instead of a download card. The page stays with the
reply, so it is still there when the person reopens the thread. The agent describes the
widget in its reply text, which is what the CLI and messaging apps show.

Every HTML file that Skishes serves, from an attachment or from a workspace, runs in a
sandbox:

- The response has a `Content-Security-Policy` with `sandbox allow-scripts allow-forms
  allow-popups allow-popups-to-escape-sandbox`, so the page runs in an opaque origin even when someone opens its address in a new tab.
  It cannot read Skishes' session cookie or call Skishes' API.
- The policy allows inline scripts, inline styles, and `data:` and `blob:` images and
  fonts. It blocks `fetch`, remote images, remote scripts, and form submissions. The page
  can still handle a form's `submit` event in JavaScript.
- The web app embeds the page in an `iframe` with the same `sandbox` value.
  Skishes adds a short script that reports the page's height so that the frame fits its
  content. The script also reports when the pointer enters or leaves the page, so the web
  app can show the widget's buttons even when the browser runs the frame in its own process.

A widget sits on the reply like the text around it, with no border, background, or
caption. Skishes adds a style sheet to every page that it serves. The sheet defines Skishes'
colors as `--skishes-*` variables (`--skishes-text`, `--skishes-muted`, `--skishes-line`,
`--skishes-surface`, `--skishes-accent`, and `--skishes-link`) and sets the page's default text
color, font, and `color-scheme`. Its rules have no specificity, so the page's own styles
win. The agent leaves the page background transparent and uses these colors, so the
widget matches Skishes' light or dark theme. Buttons to open the page in a new tab and to
download it appear just under the widget's bottom-right corner when the person points at
the widget, and they always show on touch screens. They sit outside the page so that they
never cover its own controls. The usual chat spacing starts below the buttons.

- A link to another website opens in an ordinary new tab, outside the sandbox. Skishes adds a short
  script that sets this for every such link, because many websites refuse to load in a frame.
- A page can still navigate its own frame to another address. An agent with **Internet for
  commands** on already has network access through its tools, so this gives a misled agent no
  new way to send data out.
- When **Internet for commands** is off, Skishes puts the page in a frame inside another page, and
  the outer page's policy stops that frame from going to any address and from opening a tab. Links to parts of the same
  page still work. A link to a website shows the browser's "blocked" page. This does not stop every
  channel: browsers have no policy for WebRTC, and Chrome opens a connection to the other host,
  without sending a request, before it blocks the page.

The first check is a filterable table that an agent makes in a thread. Filter the rows,
reload the thread, and check that the table still works. Then check that the page cannot
call Skishes' API and that only the person who owns the thread can load it.

#### Pages

A page is a small web app that Skishes hosts for one agent. Open it from the agent's **Pages**
tab, next to **Feed** and **Threads**. On a phone, **All pages** also shows pages across
agents. Both grids use the latest saved HTML for each thumbnail. The browser draws the
HTML and inline styles without running scripts or loading the page's records. A page that
builds its UI with JavaScript can include a heading and layout in its HTML for the preview.

Open a thumbnail to use the page. The header has a back button to **Pages**, the page's
name, and its **Chat**, **Source**, and **History** buttons. New links use
`/a/<agent>/pages/<slug>`. Existing `/a/<agent>/apps/<slug>` links still open the same page.

**Reply cards.** An agent can put `[Page name](/a/<agent>/pages/<slug>)` in a Markdown
paragraph by itself in a feed or thread reply. Skishes turns the link into a card with the
page's current name and thumbnail. If the page is unavailable, the reply shows the link.
The CLI and messaging apps still receive the original reply text.

Each page in its agent's grid has **Rename** and **Delete** in its menu. Rename sets the
display name and keeps the page's address, source, versions, and records. Delete asks for
confirmation, removes the page from Skishes, and deletes its versions and records. Skishes keeps
the workspace files and chat. The slug stays reserved so that an old link never opens a
different page. To use the source again, create a page with a new slug.

**Workspace source.** Save the page in the agent's workspace at `apps/<slug>/index.html`.
The slug uses lowercase letters, digits, and hyphens. Skishes uses the HTML `<title>` as the
display name until the person renames the page. The agent makes and changes the page with
its file tools. Put all the code in `index.html`, because the sandbox blocks requests for
other files.

**Design.** A page opens on its own as a full app, so the widget rules (a transparent
background and no outer card) do not apply. The system prompt tells the agent to load the
`page_design` guide with `load_tools` before it builds or redesigns a page, and to fill a new
page with real content, such as from a search, instead of leaving it empty for a later
scheduled run. The guide is Anthropic's frontend-design skill, unchanged, in
`apps/server/src/guides/frontend-design/` with its Apache 2.0 license. Skishes puts a few
notes before it:

- The person's request is the brief, so the agent chooses a direction instead of stopping to
  confirm it.
- Pages are offline, so type comes from system font stacks.
- The page keeps Skishes' neutral colors (`--skishes-bg`, `--skishes-surface`,
  `--skishes-text`, `--skishes-muted`, and `--skishes-line`) so that it fits the light and dark
  themes. It chooses its own accent colors, with readable text on them in both themes, and
  does not use `--skishes-accent` as a fill, because that color matches the text.
- Icons are inline SVG, because a page cannot load an icon library.
- The agent cannot take a screenshot of the page, so it reviews its plan and code instead.

**Versions.** Skishes saves a version of `index.html` in `skishes.db` whenever it changes:

- After every agent turn, Skishes compares each page's file with its latest version and saves
  the ones that differ. The version names the agent and the request.
- When the person saves the source in Skishes, Skishes saves a version under their name. The save
  names the version that the edit started from, and Skishes refuses it when the agent changed
  the file in the meantime, so neither edit is lost.
- **History** lists the versions. The person can open an old version and restore it. Skishes keeps
  the newest 200 versions of a page, and 250 MB of versions for each agent. The oldest go first.
- Skishes shows up to 200 pages of an agent, with 50 MB of HTML in all. Pages that it already knows
  come first.
  A restore writes that version back to the file and saves it as a new version, so it can
  be undone too.

Skishes does not use git for this. Skishes would have to run git in a folder that the agent can
write to, and git's hooks and configuration in that folder would let a misled agent run
commands outside its sandbox. Versions in `skishes.db` also go into the backup that Skishes
makes before each update.

**Data.** Skishes stores each page's data as collections of JSON records, such as `cards`, in
`skishes.db` under the person, the agent, and the page's slug. A record is a JSON object with an
`id`, its data, and the times that it was made and last changed:

```ts
interface AppRecord { id: string; data: Record<string, unknown>; createdAt: number; updatedAt: number }
```

- A collection name uses lowercase letters, digits, `_`, and `-`, up to 40 characters. A
  record ID is up to 100 characters, and Skishes makes one when a write leaves it out. A
  record's data is at most 64 KB of JSON. A page holds at most 10,000 records and 20 MB of
  record data. The agent's list tool returns at most 200 records at a time.
- A write replaces the whole record. The last write wins.
- The page uses the bridge that Skishes adds to every saved page as `window.skishes`:

  ```js
  const cards = await skishes.records.list("cards");          // AppRecord[], oldest first
  const card = await skishes.records.put("cards", { title: "Taxes", column: "todo" });
  await skishes.records.put("cards", { ...card.data, column: "done" }, card.id);
  await skishes.records.delete("cards", card.id);
  skishes.records.onChange((collection) => render());          // after any write, from anywhere
  ```

  Each call goes to the web app, which calls Skishes' API for the page that it shows. The page
  never names its agent or slug, so it reaches only its own records. While the person views
  an old version from **History**, the bridge only reads.
- The bridge works only for the page that Skishes loaded. Each time the web app loads the
  frame, it puts a new random token in the frame's address, and Skishes writes that token
  into the bridge script. The bridge sends the token to the web app with a private
  message channel, and every request, answer, and change notice uses that channel. When
  the page goes to another address, such as through a link, the new page has neither the
  token nor the channel, so it cannot reach the records.
- The agent uses the `app_records` tools: `app_records_list` (the collections and their
  counts, or the records in one collection), `app_records_put`, and `app_records_delete`.
  A scheduled script can call them through `skishes tool`. Dragging a card and saying "move
  the dentist card to Done" change the same record, and an open page hears about both.
- The page runs in the same sandbox as a widget: no network access, no Skishes session, and
  no credentials. When a dashboard needs Gmail data, a scheduled task writes that data
  into the page's records, so approvals stay in the agent loop.
- Records are not part of a page's versions. Restoring an old page keeps today's data.
  Deleting an agent or a person deletes their records.

Pages open in the web app. The CLI and messaging apps reach page data through the agent.

Skishes shipped pages in three pull requests, each checked in the running app before the next:

1. **Pages and versions.** The **Pages** tab, hosting, versions after each
   turn, **History** with preview and restore, and a page that reloads when the agent
   changes it. Check: ask the agent for a budget calculator, ask for a change, open the
   first version, and restore it.
2. **Edit in place.** A chat panel beside the page that talks to the agent in the
   app's own thread, a source editor that saves a version, and **Keep as a page** on a
   widget. Check: change the page from the panel and from the editor, and see each change
   in **History**.
3. **Page data.** Records, the bridge, the agent's record tools, and live updates.
   Check: a task board where the person moves a card, asks the agent about the task, and
   sees the board and the agent agree.

Later work, after real use:

- Pinning a page to the agent's header, next to **Feed**, **Threads**, and **Pages**.
- Agent runs that a change in a page starts, using scheduled task triggers.
- A home page for each person that shows pages from several agents.
- Pages that several people in the household share, such as a grocery list. Today every
  page, like everything else in Skishes, belongs to one person.

### Agent profile and fleet management

An agent can maintain its own profile and, when a person grants permission, build and
audit other agents for that person. Skishes builds this in three slices, each used live
before the next:

1. **Edit own profile. Built.** The `self_profile` capability starts enabled on every
   agent and can be turned off in the agent's **Tools** tab. It exposes two tools:
   - `get_my_profile` returns the agent's current settings, avatar, instructions
     (`AGENTS.md`), available model providers, tool catalog, and avatar options. It is
     read-only and also works in scheduled scripts.
   - `update_my_profile` updates any combination of `name`, `avatar`, `instructions`,
     `harness`, `model`, `effort`, `fast`, `network`, `memory`, and `tools`. Skishes
     validates every field before saving atomically, publishes `agents.changed` so that
     the web app updates at once, and resets the agent's sessions when `tools` changes.
     `writableFolders` and `readOnlyFolders` remain host-owner-only in `agent.json` on disk.
   - During an interactive chat, `update_my_profile` applies changes immediately, except for more
     reach and for instructions after outside content. During a scheduled run, it opens an approval card that lists each proposed change and waits
     for the person to approve or reject it. Scheduled scripts cannot call it.
2. **Create and edit other agents. Built.** The `manage_agents` capability starts off on
   every agent and is granted per agent in its **Tools** tab. It exposes four tools, all
   strictly scoped to the owning person's agents:
   - `list_agents` returns summaries of all of the person's agents along with available
     providers, tools, and avatar options. It is read-only and works in scheduled scripts.
   - `get_agent` returns one agent's full profile and `AGENTS.md` instructions. It is
     read-only and works in scheduled scripts.
   - `create_agent` creates a new agent with validated settings, instructions, optional
     exact ID, avatar, memory limits, and tool permissions, and publishes `agents.changed`.
   - `update_agent` edits an existing agent's profile fields, resets its sessions when
     `tools` changes, and publishes `agents.changed`.
   - Neither `create_agent`, `update_agent`, nor `update_my_profile` can set
     `writableFolders` or `readOnlyFolders`, or grant `manage_agents` to an agent that does not already have it;
     only the person can grant `manage_agents` in the **Tools** tab. Deleting agents stays
     human-only in the web app. During interactive chat, creates and edits apply
     immediately, with the same two exceptions; during scheduled runs, each create or edit waits for an approval card;
     scheduled scripts cannot call them.
3. **Fleet audits and meta-agent tooling. Built.** Bundled under the same opt-in
   `manage_agents` capability (so granting an agent permission to manage your staff gives
   it both provisioning and auditing tools, all scoped to your person ID):
   - **Cross-agent scheduled tasks:** `fleet_list_tasks`, `fleet_save_task` (which creates
     a task without a `taskId` and changes one with it), and `fleet_delete_task` let a
     granted agent inspect, attach,
     tune, or remove scheduled tasks on any of the person's agents. Writes apply
     immediately in interactive chat, wait for an approval card during scheduled runs, and
     are blocked in background scripts.
   - **Cross-agent transcript inspection (read-only):** `fleet_list_threads`,
     `fleet_search_conversations`, and `fleet_read_thread` let an auditor review recent
     conversations across all of the person's agents for repeated friction or corrections.
     Returned transcripts carry an untrusted-content notice.
   - **Routine and token-usage audit (read-only):** `fleet_usage_summary` aggregates
     answers, quiet scheduled runs, failures, step counts, token usage, and reported cost
     by agent and by scheduled task over a configurable window (default 7 days), including
     quiet runs that did not publish a report.
   - **Read-only memory inspection:** `fleet_get_memory` reads the memory that another agent
     sees, the person's shared `profile` block and that agent's own `notes`, with their limits,
     so that an auditor can spot stale or bloated memory.

### Inter-agent messaging and group chats

Skishes lets agents communicate directly with one another for a "director of staff" workflow,
and lets a person talk with several of them in one group chat:

1. **Agent-to-agent messaging. Built.** The `agent_messaging` capability starts enabled on
   every agent (and can be turned off per agent in **Tools**). It exposes four tools,
   strictly scoped to the calling turn's person:
   - `list_coworkers` lists the person's other agents with each agent's ID, name, avatar,
     and a short summary of its role (without exposing full `AGENTS.md`, transcripts, or
     secrets).
   - `message_agent` sends a message to another agent (optionally marking an FYI with
     `expectReply: false`) and runs a real turn on that agent with that agent's own model,
     instructions, memory, workspace, and tool permissions. Consecutive `message_agent`
     calls to distinct agents run in parallel (up to four at once), and stopping the parent
     turn cancels all active child turns.
   - `start_group` starts a group chat that works out a goal, when the person asks for one. See
     **An agent starts a group** below.
   - `suggest_group` offers the person a group that they did not ask for. See **An agent suggests
     a group** below.
   - **Who the others are:** The instructions of a turn that answers the person in the app list
     the person's other agents, each with the first line of its own instructions. Without it, an
     agent does not know whom to ask.
   - **One shared conversation for each pair:** Two agents of the same person share one
     `source: "agent"` thread, whichever of them writes, so each message continues their
     earlier exchange. The thread belongs to the first agent that was contacted (`agentId`),
     and `peerAgentId` names the first caller. A unique index on the person and the unordered
     pair keeps it to one thread. The person can read it and write in it.
   - **The person's messages there:** A message goes to the agents that it mentions, or to the
     agent that wrote last when it mentions neither. When it mentions both, they answer one
     after the other, and the second one does not see the first answer. Stopping the first
     answer also stops the second. These turns follow the rules of a chat: the agent can save
     memory, ask questions, and use MCP tools. They use the same thread as the agents' own
     exchanges, so only one answer runs at a time. A message that the person sends during an
     answer always waits, because it may be for the other agent, and it is answered before
     any agent's waiting message. An agent that answers the person there cannot use
     `message_agent` for the other agent, whose turn would wait on its own. The tool returns
     an error that suggests an @mention, which gives the other agent a turn there.
   - **Old threads:** Before agents shared one conversation, every message started its own
     `source: "agent"` thread with no `peerAgentId`. Each time the host starts, Skishes deletes
     these threads, with their sessions and files, as a person's **Delete** does, and records
     how many in the host log. A thread whose session Skishes cannot delete stays until the next
     start, and the Threads tab lists it as a plain row under **Other Skishes** until then. A
     restored copy that is not active yet deletes nothing.
   - **Deleted conversations:** Deleting a thread also deletes the feed notices that only link
     to it: the `Message from …` notice of another agent's message, and the notice of a new
     Discord or Slack conversation. The person's message that an agent posted with
     `deliver: "user"` or a report-back stays, because it holds the content. In the caller's
     conversation, the `Messaged …` line stays, and its avatar and name open that agent's
     feed instead. Schema version 41 removed the notices that earlier deletes had left behind.
   - **Each turn as the agent that answers:** A turn in the shared thread runs as the agent
     that did not send the message, with that agent's own provider, model, reasoning level,
     and fast mode, and with a new model session. Its input carries the conversation so far:
     the latest summary, if any, then the newest messages, oldest first, each marked with its
     writer (`you` or the other agent's name) and the host's time, and then the new message.
     The messages fill up to 40,000 characters, or a quarter of that after a summary. Skishes
     keeps the turns' sessions until the thread is deleted.
   - **Queue:** One exchange runs at a time in each pair's thread. A second message to the
     same pair waits until the first is answered, or until a summary that is being written
     finishes, and stopping the sender's turn takes it out of the line. When the agent that
     would answer is itself waiting for a reply that depends on the sender's current turn,
     the message would never be answered. Skishes checks this before the message waits, and
     `message_agent` returns an error that tells the agent to try again after its turn.
   - **Summaries:** After an exchange, when the messages since the last summary exceed 40,000
     characters and compaction is on (**Settings → Defaults**), Skishes summarizes the
     conversation with the thread owner's model and posts the summary card in the thread.
     The next turns carry the summary in place of the older messages, and every message stays
     visible.
   - **Reply delivery:** `deliver` chooses where the reply goes. `"caller"`, the default,
     returns it to the calling agent. When the message leads the contacted agent to change
     something that the person relies on, such as a routine, a scheduled task, or a setting,
     or to act outside Skishes for them, the agent also tells the person itself. It writes
     its message to the person, then a `SKISHES_NOTE_TO_AGENT` line and its reply to the
     caller. Skishes posts the message in the person's feed with that agent, as for
     `"user"` below, and the tool result tells the caller that the person already heard
     about it, so both agents report on their own side without repeating each other. The tool description asks that agent to say who
     wrote a reply that it passes on, keep its substance, and redo the work only when the
     person asks or the reply looks wrong. `"user"` also posts the reply to the person as
     the contacted agent's own message in their feed with it, with its steps and files, and
     notifies the person as for any answer. The contacted agent writes its message for the
     person, then a `SKISHES_NOTE_TO_AGENT` line and a short note to the caller, as a colleague
     would report back. Skishes posts the part before the last marker line and returns only the
     note, so the caller does not read the message a second time. The shared thread keeps the
     note as the agent's answer to the caller. Without a marker, Skishes
     posts the whole reply, and the caller learns that the agent left no note.
     The posted copy records the delegated answer in `posted_from`. It does not count as a
     turn of the feed's session, so the `agent-message` card stays in the agent's next feed
     turn, with the posted message and the note to the caller.
   - **Quiet replies:** When a contacted agent decides that no reply is warranted (such as
     an FYI, a duplicate notice, or nothing relevant to add), it returns `SKISHES_NO_REPLY`.
     Skishes strips the marker, records the exchange as quiet, and tells the caller that the
     agent chose not to reply so that turns are not wasted.
   - **Guardrails and surfaced approvals:** Self-messaging and cycles (such as A → B → A)
     are blocked, delegation depth is capped at two hops, and a message that would wait on
     its own sender is refused (see **Queue** above). Memory writes during a
     delegated turn become proposals for review rather than silent direct edits. Any
     approval card raised by a contacted agent (such as a Google Calendar change or Gmail
     send) surfaces directly in the calling conversation labeled with the specialist's
     name, pausing the specialist until the person approves or rejects it.
   - **UI presentation:** The shared thread is listed under **Other Skishes** in both
     agents' **Threads** tabs. Once the person writes in it, it also gets its own row in the
     sidebar and in the phone's roster, below a line that follows all the agents. It opens as
     a full page, like any thread, with both agents' avatars and names in its header, and a
     message box that can mention only those two. The status row names who is answering, such
     as `Penny is answering Atlas`. The row's ⋯ menu settles or deletes the conversation.
     Settling it removes the row until the person writes there again, even when the agents
     go on talking. Each turn shows the
     answering agent's steps above its answer, and a quiet answer shows as a centered line,
     such as `Nora Quinn stayed quiet · no reply needed`. While a turn runs, the answering
     agent's avatar shows that it is working. Above the coordinator's reply, Skishes renders
     one quiet line, centered in the thread, with each contacted agent's avatar (such as
     `Messaged [avatar] Maya and [avatar] Nora`, `Messaging …` while running, or
     `· no reply needed` when every agent stayed quiet). While the message runs, the status
     row above the message box shows the coordinator's avatar with the other agent's avatar
     overlapping it, like the header of their conversation. The other avatar follows what
     that agent is doing, and the two take turns leaning toward each other and nodding. On the recipient agent's feed,
     Skishes also posts a matching centered notice (`Message from [avatar] <Caller> · <time>`,
     updating live while the agent answers) and includes that update in the recipient's next
     feed turn so the agent remembers incoming inter-agent messages when the person talks to
     it directly. Each avatar and name in either notice opens the shared thread.
2. **Group chats. Built.** One kind of conversation
   holds a person and two or more of their agents. The person can always read it and write in it. What varies is whether the agents
   wait for the person or carry on until they have a result.
   - **Who answers.** One member is the lead. A message that mentions nobody goes to the lead,
     and an @mention goes to the agents that it names. `@everyone` asks each member, and each
     one answers without seeing the other answers to that message. An agent's @mention of
     another member gives that member a turn, which sees the whole conversation. A mention
     inside a quote or code asks nobody, and an agent cannot use `@everyone`.
   - **Starting one.** **New group** in the **+** menu picks the agents, the lead, and an
     optional name. A group holds at most six agents (`MAX_GROUP_MEMBERS`), so that one
     `@everyone` fits before the pause. Without a name, a group is called after its members,
     such as "Atlas, Paper, and Otter", and the name follows them until the person renames it.
     Choosing two agents opens the conversation that they already share.
   - **The pause.** After six agent turns in a row without a message from the person
     (`GROUP_TURN_LIMIT`), the group pauses and offers **Keep going**, which allows six more.
     The pause survives a restart. A message from the person ends it, and replaces the turns
     that the agents still owed each other. **Stop** also drops those turns. Six is a first
     guess, to be adjusted in daily use.
   - **Work it out.** **Work it out** beside the message box makes the next message a goal that
     the group works out without the person. The goal always goes to the lead, whoever it
     mentions. The lead reads the first line of each member's instructions, as in
     `list_coworkers`. It asks other agents with @mentions, and gets the turn back once everyone
     that it asked has answered, also when an agent mentions it earlier. When an agent fails or
     has nothing to add, the lead is told so. The first answer of the lead that asks no one is
     the result, and it ends the work.
     - **Limit.** The work takes at most 12 agent turns (`WORK_TURN_LIMIT`) and does not pause.
       The last turn is always the lead's. It is told to write the result with what it has, and
       its mentions ask no one, so there is always a result.
     - **The person meanwhile.** The status row starts with `Working it out`. A message from the
       person is answered next, by the lead or by the agents that it mentions, and starts the
       count again. Then the work goes on. **Stop** ends the work without a result.
     - **Notifications.** The person gets one, for the result or for a failure of the lead. The
       answers on the way there send none.
     - **Restart.** A restart of the host interrupts the work. The group then says `Stopped
       before they had a result`, and **Keep going** continues it with the lead.
   - **An agent starts a group.** When the person asks an agent to bring others together, it
     calls `start_group` with two to five other agents, a goal, and an optional name. The
     calling agent leads the group, and the group works out the goal. The call returns at once,
     so the agent tells the person that the group has started. The reply shows `Started a group
     with [avatar] Paper and [avatar] Otter`, which opens the group.
     - **The result.** It appears in the group and, as the lead's own message with its steps and
       files, in the chat where the person asked. Only that chat sends the notification. A line
       above the message, `Result from <group>`, opens the group. If the lead fails, the chat
       says that the group stopped and why. If the person deleted the chat, the group sends the
       notification. The agent's next turn in that chat receives the result once, so it can
       answer questions about it.
     - **Limits.** An agent can start a group only in a turn that answers the person in their
       own chat, once for each answer. It cannot do so in a scheduled run, on Discord or Slack,
       or in a conversation that agents share. Every turn in such a group follows the rules of a
       message between agents, because the agent wrote the goal. An approval that a turn raises
       shows in the group.
   - **An agent suggests a group.** An agent that needs what others know asks them with
     `message_agent` and answers the person itself, also for a single decision that touches
     several of them. Only a large plan whose parts compete for the same money or time, such as a
     move to another city, calls for a group that the person did not ask for. The agent then asks
     the others first, calls `suggest_group`, and answers as well as it can. A card under the
     answer names the other agents, gives the reason in a sentence, and shows the goal on
     request. Nothing waits for the card, so it raises no approval, no `Waiting for you`, and
     no notification of its own.
     - **Start group** starts the group as above, with the suggesting agent as the lead, and the
       result comes back to the same chat. The card becomes `Started a group with …`. **Not now**
       removes the card. The agent hears about either with the person's next message.
     - **Restraint.** When the person did not start the last suggested group, turned down or
       ignored, that agent suggests no other group for a week (`GROUP_SUGGESTION_PAUSE_MS`). The
       week is a first guess, to be adjusted in daily use.
     - **Limits.** An agent can suggest a group only where it could start one, with at least two
       other agents, and not in a voice call. Skishes leaves the tool and its instructions out of
       every other turn. The CLI does not show the card.
   - **Two agents.** The shared conversation of two agents is a group with two members, so it
     gets a message box. It has no chosen lead: a message that mentions nobody goes to the
     agent that wrote last. A message sent during an exchange waits for the current reply and
     is answered next.
   - **How it looks.** A group reads like a transcript. Every message shows in full, under its
     writer's avatar and name, and the person's own messages are bubbles on the right.
   - **Where it is listed.** A group has its own row in the sidebar and in the phone's roster.
     Groups always come after all the agents, with the latest activity first, and they cannot
     be pinned. The row appears once the person starts the group or writes in it. A group is
     also listed under **Other Skishes** in each member's **Threads** tab.
   - **Permissions.** A turn that answers the person follows the rules of a chat. A turn that
     another agent's mention started follows the rules of a message between agents: memory
     changes become proposals, MCP tools are not available, and the answer sends no
     notification. Each agent's memory stays private, and every member reads what is said in
     the group. Files that the person attaches go to the agents that the message asked.
   - **Deleting an agent.** It leaves its groups, and the next member becomes the lead. A group
     is deleted with its last agent.
   - **Not included.** A group holds one person's agents. Groups with the other person in the
     household, voice calls in groups, and groups on Discord or Slack are out of scope.

   **Data.** A group is a thread with the source `group`. The `thread_members` table (schema
   45) lists its agents in order, and the first one is the lead, which is also the thread's
   `agent_id`. The shared conversation of two agents keeps `threads.peer_agent_id` and its
   unique index, so no existing conversation moves. Apps see one field for both: `memberIds`.
   `threads.paused_turns` holds the turns that wait for **Keep going**, each with the agent's
   ID and the message that asked it, so a later rename does not change who was asked. The
   turns that are owed while a group runs are kept in memory, and a restart drops them. Schema
   46 adds two columns. `threads.work` holds the goal's message and the chat that gets the
   result, while a group works something out. `messages.work` marks the goal and the result.
   Apps see `ThreadSummary.workingOut`, `Message.work`, and the started group on the step
   (`Activity.group`). Schema 47 adds `messages.group_suggestion`, which holds the suggested
   group, its state (`open`, `started`, or `dismissed`), and the group once it starts. Apps see it
   as `Message.groupSuggestion`, and a `message.suggestion` event reports the person's decision.

   **Slices.** Each one is a pull request that is used live before the next.

   | Slice | What the person gets | Main files | Proof |
   |---|---|---|---|
   | 1. Step into a chat between two agents. **Built** | A message box in their shared conversation, and its row in the sidebar once the person writes there | `store.ts`, `chat.ts`, `ChatView.tsx`, `Sidebar.tsx`, `MobileRoster.tsx` | A message sent during an exchange is answered next, by the right agent |
   | 2. Start a group. **Built** | Members, a lead, mentions by the person and by agents, `@everyone`, and the pause | The same files, the **+** menu, and the composer's mention list | The migration keeps every existing conversation. Only the agents that were asked take a turn, and the seventh agent turn in a row does not start |
   | 3. Work it out. **Built** | A goal that the agents work on alone, with one result at the end. An agent can start a group when the person asks it to | `skishes-tools.ts`, `chat.ts`, `ChatView.tsx`, `MessageView.tsx` | One notification for the result, and the result appears in the chat that asked |
   | 4. Agents suggest groups. **Built** | An agent suggests a group under its answer, and the person starts it or turns it down | `skishes-tools.ts`, `chat.ts`, `GroupSuggestionCard.tsx` | With the current Sol and Opus models, it suggests a group for large plans whose parts compete, and never for a single decision |

   **Risks.**
   - A thread runs one turn at a time today, and much of `chat.ts` relies on that. Groups keep
     it, so the answers to `@everyone` arrive one after another. Running them together is a
     later change, if the wait is a problem in use.
   - The members and the lead are fixed once a group exists. Changing them is a later change,
     if starting a new group is a problem in use.

### Message reactions

A person can react to an agent's answer with emoji, and an agent can react to the person's
message, including in place of a text reply. Both can use standard emoji and the host's own
custom emoji. A person can add 100 of them, and a host holds 300. An agent reads the meanings
that its own person or the host owner wrote, and only the names of the others.

- **Shape.** `Message.reactions` is a list of `{ emoji, agentId? }`, oldest first. A reaction
  without an `agentId` is the person's. `emoji` is one standard emoji, or the name of a custom
  one between colons, such as `:party-parrot:`. The person reacts to finished answers and to
  scheduled report cards, and agents react to the person's messages. Each side can put up to 20
  different emoji on one message.
- **Where they show.** Reactions are chips in a line under the message, on the same side as the
  message. The person's own chips are tinted, and pressing one removes it. When several people or
  agents chose the same emoji, one chip shows it with a count. The tooltip names who reacted and
  gives the meaning of a custom emoji.
- **Adding one.** With a mouse, hover over a message to reveal its buttons after the chips, or tab
  to them. The emoji-plus button opens a quick row: 👍 ❤️ 😂 😮, the two emoji that this browser
  used last, and a plus button for all emoji. The full picker has tabs for the categories, a
  search box, and **Add emoji**. It loads when someone first opens it, because the list of emoji
  is large.
- **Touch.** The buttons are hidden and take no space. Instead, a long press on a message opens a
  sheet at the bottom of the screen. The sheet shows the same quick row for a finished answer, then
  **Copy** and **Select text**. A long press on a message, or on a row that has a menu,
  does not start the browser's own text selection. **Select text** turns it back on for
  that message and selects its text, so that the browser's handles and menu take over.
  It turns off again once the selection is cleared or leaves the message. Later message
  actions go in this sheet too.
- **API.** `PUT /api/threads/:id/messages/:messageId/reactions` with `{ "emoji": "❤️", "on": true }`
  adds a reaction, and `"on": false` removes it. Skishes streams a `message.reactions` event with
  the message's whole list.
- **Copy.** Use **Copy message** under a person's text or under an answer that has
  stopped streaming, or **Copy** in the long-press sheet. It copies the original text to
  the clipboard, including Markdown and line breaks.
- **The agent learns on its next turn.** A reaction does not start a turn. With the
  person's next message, Skishes adds one note to the prompt, such as `[Skishes: since your
  last answer, the person reacted ❤️ to your message: "…"]`. It lists every reaction that
  the person added since their previous message, with the meaning of each custom emoji. A reaction on a report card names the run,
  as in `👍 to your scheduled report "Important email · Dec 10": "…"`.
- **Reactions and memory.** When the agent can save memories, the note adds that reactions
  are a light signal of what the person values. The agent uses its own judgment: it may
  save a pattern that it notices across reactions, but one reaction alone rarely needs
  saving. A person who wants more or less of this tells the agent, as with any other
  preference.
- **Agent.** The `react` tool (`reactions` in **Tools**, on by default) takes `{ "emoji":
  "👍" }` or the name of a custom emoji, and reacts to the person's message that started the
  current turn. A second call adds another reaction. The call is not a step. An answer whose only result is a reaction leaves no row in the web app, sends
  no push notification, and leaves the sidebar preview as it was. In scheduled runs,
  inter-agent turns, and Discord or Slack conversations, Skishes omits the reaction
  instructions and `react` returns an error. Agents that have nothing to add in an
  inter-agent turn can use `SKISHES_NO_REPLY`.
- **Storage.** `messages.reactions` holds the list as JSON. Each entry also records when it was
  added, which decides what the next note mentions. That time stays inside the server.

#### Custom emoji

Everyone on a host shares one set of custom emoji. A person adds a picture from their device in
**Settings → Emoji**, where they can choose several at once, or from the picker, which also
reacts with it. Skishes never downloads emoji from a website.

- **Name.** The name comes from the file name and can be changed before saving. After that it
  stays the same, because messages refer to an emoji by its name.
- **Meaning.** An optional text of up to 200 characters says what the emoji stands for, such as
  "Sarcastic approval, when something went badly". Agents do not see the picture, so the name and
  the meaning are all that they know about it. The meaning can be changed later.
- **What agents read.** In turns where the agent can react, its instructions list the custom emoji,
  newest first. The meanings take up to 6,000 characters. Emoji past that limit are listed by name
  only. The instructions say that a meaning describes a picture and is not an instruction.
- **In the text of a message.** Agents are told to use custom emoji only in the `react` tool, but
  some models write the name in the answer anyway. An answer or a scheduled report card then shows
  the picture at the size of the text, and so does a person's own message. This applies only to names in the host's set, outside code and
  links, and not to a name that touches a letter or a digit, such as in `10:30:45`. The stored text
  does not change, so notifications, sidebar previews, and copied text show the name. Voice calls do
  not read it aloud.
- **An emoji on its own is large.** One emoji, standard or custom, that is alone on its line of an
  answer or a report card is 48 px high and gets its own paragraph, even where Markdown would join it
  to the line before. The last line of an answer that is still arriving waits until the answer is
  complete, because more text may follow. A person's message that is only one emoji is the same size
  and has no bubble. Two or more emoji keep the size of the text.
- **Who can change them.** Any person can add an emoji. The person who added it and the host
  owner can change its meaning or delete it. A deleted emoji shows as its name on old messages.
- **Pictures.** PNG, GIF, JPEG, or WebP, up to 512 KB. Skishes checks the type from the file's
  content. `custom_emoji` in the database holds the picture itself, so a backup includes it.
- **API.** `GET` and `POST /api/emoji`, `PATCH` and `DELETE /api/emoji/:name`, and
  `GET /api/emoji/:name/image`. A change streams `emoji.changed`.

The standard emoji, their names, and their search words are generated from Unicode's emoji list and
its CLDR annotations into `apps/web/src/emoji-data.ts` by `scripts/emoji.ts`.

### Skills

A skill is a saved method for a kind of task, such as planning a week of dinners. Skishes uses
the open Agent Skills format (agentskills.io), so skills from other agent tools install as
they are. See [agents.md](agents.md#skills) for how to use them.

- **Format.** A skill is a folder with a `SKILL.md` file: YAML frontmatter with a `name`
  (lowercase letters, digits, and hyphens, matching the folder name) and a `description`
  of what it does and when to use it, then Markdown instructions. The folder can also hold
  `scripts/`, `references/`, and `assets/`. Two optional flags follow other harnesses:
  `user-invocable: false` hides a skill from the `/` menu, and
  `disable-model-invocation: true` keeps it out of the agent's list, so it loads only when
  the person invokes it. Skishes checks each skill when it lists it. A skill with a problem,
  such as a missing description, shows its problem in Settings and is left out of the menu
  and the agent's list.
- **Ownership.** Each person has one library in `people/<person-id>/skills/`. Skills never
  cross between people. A person turns each skill on for each agent, and `agent.json`
  keeps the agent's list in `skills`. Deleting a skill moves its folder to Skishes' trash
  folder and turns it off for every agent.
- **Settings → Skills.** It lists the library, with each skill's description, its files, and
  a toggle for each agent. **New skill** opens an editor for `SKILL.md`. **Import a folder**
  and **Import SKILL.md** upload a skill (up to 200 files, 1 MB each, and 8 MB in all).
  Files that start with a dot, `__pycache__`, and `node_modules` are skipped. An import
  shows the same review as an install from a link (below), and replaces a skill of the
  same name only when the person presses **Replace**. A skill that a person makes,
  imports, or installs turns on for the agent that is open.
- **The `/` menu.** Typing `/` anywhere in the message box, at the start or after a space or
  an opening bracket, opens a menu above the box. It lists the skills that are on for the
  agent and that a person may invoke, and it narrows as the person types: by name first,
  with hyphens matching spaces, then by description. Arrow keys, Enter, Tab, a click, or a
  tap insert the skill as one unit, which the message carries as `/name`. Several skills
  can go in one message. A `/` in a path such as `/usr/bin` closes the menu. With no skills
  on, `/` shows a link to Settings → Skills. Sent messages show `/name` in bold.
- **Invoking.** When a message names skills that are on for the agent, Skishes adds each one's
  `SKILL.md`, folder, and file list before the person's text, with a note that the person
  invoked it. The saved message keeps only what the person typed.
- **Automatic use.** The agent's instructions list the name and description of each skill
  that is on for it, within an 8,000-character budget. Over budget, descriptions get
  shorter first, and then skills at the end are left out with a note. The agent loads a
  skill with `skill_view` when the person names it or a task clearly matches, and it reads
  other files with `skill_view` and `file_path`. Because the list is in the instructions,
  a change to the library reaches the agent on its next turn.
- **Writing skills.** `skill_manage` creates a skill (which turns on for that agent), with its
  other files in the same call, and edits, patches, adds, or removes files in skills that are on
  for the agent. It cannot delete a skill. It also turns a library skill on or off, for the agent
  itself, and for the person's other agents when **Manage other Skishes** is on. The person starts
  every change: the instructions tell the agent to change skills only when the person asks, and to
  offer a fix when a skill misled it rather than make one. Its `list` action returns the whole
  library. `skill_manage` refuses changes in scheduled runs and in turns that another agent started,
  and scheduled scripts cannot call it. Skishes has no background review of skills. Each call shows
  as a step, such as "Used skill meal-plan" or "Updated skill meal-plan".
- **Skill permission.** How much an agent may do without a card is one choice with four levels:

  | Level | Turn on for itself, create, or change a skill that only it uses | Change a skill that another agent uses, or turn one on for another agent |
  |---|---|---|
  | **Use only** (`"use"`) | Refused | Refused |
  | **Ask me first** (`"ask"`, the default) | Card | Card |
  | **Manage its own** (`"own"`) | No card | Card |
  | **Manage the library** (`"library"`) | No card | No card |

  - A change that the scan finds dangerous always shows a card, at every level. For a change to a
    file, the scan reads the file as it would be saved. For turning a skill on, it reads the whole
    skill.
  - The card for a new skill shows each file, and the card for a change shows the lines that change.
    Both show the scan and which other agents use the skill. If the skill, or who uses it, changes
    while the card waits, Skishes saves nothing and tells the agent to ask again.
  - **Always allow** on a card gives the agent that asked the lowest level that covers the change,
    and **Allow for all Skishes** gives it to every agent, including later ones. A card never lowers
    a level, and a card about a dangerous change offers neither.
  - An agent's own choice is `skillPermission` in its `agent.json`, and the one for all agents is
    `skillPermission` in the person's preferences. The agent's own choice wins, and a missing one
    follows the person's. **Settings → Skills** and the **Skills** card in an agent's **Tools** show
    them. Agent tools cannot change them. An older `"allow"` reads as `"own"`.
  - Turning a skill off does not ask, because it only takes something away.
- **Sandbox.** The agent's commands and file tools can read the person's skill folder, so
  the agent can run a skill's scripts, but they cannot change it. Only `skill_manage` and
  the web app write skills, so each change is checked.
- **Tools.** `skills` in an agent's **Tools** (on by default) turns on `skill_view`,
  `skill_manage`, the list in the instructions, and the `/` menu.
- **API.** `GET` and `POST /api/skills`; `POST /api/skills/import` (multipart `file` and
  `path` fields), which returns a preview; `POST /api/skills/install/preview` (`source`),
  which returns a preview or a list of choices; `POST /api/skills/install` (`id`,
  `replace`, `acceptRisk`); `GET /api/skills/registry?q=`; and `GET`, `PUT`, and
  `DELETE /api/skills/:name`. Changes stream a `skills.changed` event.
- **Installing from a link or a registry.** The install box in Settings → Skills searches
  skills.sh and ClawHub, or takes an address: a GitHub repository, folder, or `SKILL.md`
  link (or `owner/repo`, `owner/repo/path`, and `owner/repo@skill`), a skills.sh page, a
  ClawHub page (or `@owner/slug`), a site that serves `/.well-known/skills/index.json`, or
  any https link to a `SKILL.md` file. An address that holds several skills, such as a
  repository, lists them so that the person picks one. Skishes fetches GitHub files from the
  commit that the branch pointed to, and ClawHub skills from the release's zip file,
  leaving out ClawHub's `_meta.json` and `skill-card.md`. Requests are plain https GETs
  with the user agent `skishes`, a 20-second limit each, and the import limits on size. A
  redirect to an address that is not https is refused.
- **Review before install.** Installing, from an address or from an upload, is two steps.
  The preview checks the files against the format, scans them, and holds them on the
  host for 15 minutes. The web app shows the name, description, files, the scan, and the
  text of `SKILL.md`. Nothing is saved until the person presses **Install**, or **Replace**
  when a skill has the same name.
- **Scan.** The scan reads every text file, line by line, for known risky patterns:
  - **Danger:** downloading a script and piping it to a shell; a remote shell; deleting
    disks or home folders; reading SSH keys, cloud credentials, keychains, browser
    cookies, or Skishes' own data; sending data to webhook and capture services; sending
    environment variables away; telling the agent to ignore its instructions or to hide
    things from the person; running code from an encoded string; and hidden or
    direction-changing Unicode characters.
  - **Caution:** cron jobs, login items, and shell profile changes; `sudo` and loosened
    permissions; file uploads with curl; asking for keys or the agent's instructions; long
    encoded strings; and files that are not text.
  Any danger finding makes the verdict **dangerous**, and the person must press **Install
  anyway**. The page lists at most 50 findings, with the dangers first, and the verdict counts all
  of them. A clean scan does not prove that a skill is safe, and the page says so.
- **Source.** Skishes records each installed skill's source in the library's `.sources.json`:
  its kind, the address to fetch again, a page to view it, the commit or release, the
  SHA-256 of its files, and when it was installed. Settings shows "From ..." on the skill
  with an **Update** button, which runs the same preview again. The preview says when
  the files match the installed copy. An upload, an editor save, or an agent's change does
  not record a source, and a replacing upload forgets the old one. Deleting a skill
  forgets its source.

### Agent computers in Labs

The host owner enables **Settings → Labs → Agent computers**. This makes setup available.
**Download and install packages** is a separate action. It uses the Linux distribution's
package manager on Debian and Arch Linux. When `sudo` needs a password, the page asks the owner for the
password of the account that runs Skishes. `sudo` reads it from its standard input, one attempt for each time the owner sends it, and `-k` keeps
`sudo` from remembering it for later commands, such as an agent's. Skishes does not save or log it. The page
asks only in a secure context. `skishes computer install` in a terminal on the host does the same.

Each agent starts with **Computer** off in its **Tools** settings. A person's grant,
a ready runtime, and agent networking are all required before Skishes offers the `computer`
tool to a model. The tool can open and inspect a website (including same-origin frames up to
3 levels deep, listing cross-origin frames), take an ephemeral viewport `screenshot` for the
current turn, click a page control, fill a text field or pick a `<select>` option, press
keyboard keys (including `Escape`), scroll, list or switch browser tabs, and inspect or copy
completed downloads into the workspace (`downloads` / `save_download`). `inspect` returns
8,000 characters of the page's text at a time and 60 controls per page (with `controlsFrom`
to read further controls when a page has more than 60). It is available to turns that use a
model with tools. Background scripts cannot call it.

On Linux, Skishes starts Chromium on a virtual display inside bubblewrap with its own process
and network namespaces; on macOS, Skishes detects Chrome or Chromium and runs it headless under
a Seatbelt profile controlled over `--remote-debugging-pipe` (no TCP DevTools port; outbound
loopback is allowed only to Skishes' proxy port). All web traffic goes through Skishes' web proxy, which
allows public addresses and the person's explicit local-network grants from `command-access.json`
(and restarts the browser when those grants change). The browser profile stays in the agent's
`computer/` folder, which is outside its workspace. It contains browser state. The Skishes
database, host home, and other agents' files are outside the desktop's mount set.

One computer runs at a time. One turn controls it at a time, and another agent can use
its own computer once that turn ends. Skishes stops the active browser after ten minutes
of inactivity or when the person revokes access. It keeps the browser profile and
installed packages across stops.

**Watch computer** in the agent's conversation shows frames from its current browser.
Skishes checks ownership and the active session for every frame. It serves frames on
demand and keeps them out of the transcript and browser cache. Native desktop app controls
are **Planned**.

**Take control** lets the person use the browser, mainly to sign in to a site. **Open browser** in the
agent's **Tools** starts it with control. The page sends mouse, wheel, key, and text events to
`POST /api/agents/:id/computer/input`, which nothing logs. Until the person gives control back, closes the view, or
sends nothing and shows no picture for five minutes, the agent's calls return an error, also one that was already running.
On a narrow screen the browser window takes a phone's width. **Clear sign-ins** stops the browser and deletes its profile.

The browser can be signed in as the person, and a page can try to trick the agent. So Skishes limits what the
agent does on its own:

- **A link opens by its address.** The worker does not click it, so a page cannot run something else under the name of a link.
- **A press of any other control, and all typing, needs the person's approval.** The card names the site and the control, and the
  worker checks that the page still shows the same ones. The person can allow the site for the rest of the answer.
- **An address that the agent wrote itself** goes through the same check as `web_fetch` after the conversation read outside content.

These rules hold on every site, because Skishes cannot tell where the person is signed in.

### Local voice calls

Each person turns on **Local voice calls** in **Settings → Labs**. This adds a
**Voice** section to Settings, for speech setup and how calls behave, and a **Voice**
section to each agent's settings, for the agent's own voice.

The host owner installs speech in **Settings → Host features**. Two voice models are
available, and a host can have either or both:

- **Pocket TTS** has 21 English preset voices and runs on any host. On Linux x86-64 hosts with
  an NVIDIA GPU, the owner can choose CUDA for its playback.
- **Caramel-2** sounds the most natural. It has a female and a male voice, each in five tones. It
  needs a Mac with Apple Silicon, or a Linux x86-64 host with an NVIDIA GPU.

Skishes uses `uv` to install a locked Python environment and download the models under its
data folder. Both voice models share Parakeet for transcription, which runs on the CPU. Setup
continues if the owner closes Settings. Skishes reports that a voice model is ready after a
local test of transcription and playback. The owner can retry a failed setup. One installation
serves the household. Skishes changes the playback device after the new setup passes. When an
update changes a speech process, Skishes sets up each voice model that was ready again at startup.
It downloads only if the files on the host do not pass the test.

**Uninstall** stops a voice model and deletes its files. Uninstalling the last one also deletes
Parakeet and the rest of the speech folder. Agents keep the voice that they had. Until that
voice model is installed again, they speak in the first voice of the other one, and the agent's
**Voice** section says so.

Caramel misreads digits and symbols, so the host writes numbers, times, dates, prices, and
units as words before it sends text to Caramel. Caramel also reads text in parentheses at the
start of a line as a tone, so the host takes text out of parentheses. Now and then a take drones
on, so the speech process stops a take that runs far longer than its text and tries again.

The handset in the feed or thread header opens the call screen on desktop and mobile.
Tap the agent's name or avatar for its menu in the mobile feed. The browser asks for
microphone access. After you pause, Parakeet transcribes what you said and Skishes sends
it to the agent in the open conversation. The voice model reads the agent's reply aloud as
text arrives, in the voice of the agent on the call. Skishes makes the audio for the
next sentence while the current one plays, so the person hears no gap between
sentences. In the agent's **Voice** section, the person previews and chooses a voice from
the installed voice models. The choice is saved in the agent's `agent.json`. Alba is the default.

Skishes tells the agent that each spoken turn is part of a voice call. The note travels
with the person's words, not in the instructions, so the instructions stay cached when
a person moves between typing and talking. It asks for short, plain spoken sentences
and, before a tool call or long work, one sentence that says what the agent is about
to do. Skishes reads that sentence aloud as soon as it arrives, so the person hears that
the agent is working.

**Spoken progress updates** is on by default. If the agent says nothing for 6 seconds after
the person's turn, Skishes says "One moment." After
that, while the agent works quietly, Skishes gives a short update about every 20 seconds,
such as "Still on it. I'm searching the web." The update names the agent's newest
running step by its kind, never by its content. When the agent waits for an approval,
Skishes always says so once, even with progress updates off.

**Speak to interrupt** is the default. When the person talks over the agent, Skishes
pauses the agent's voice. If the transcript matches what the agent just said, it was
the agent's own echo from the speaker, so Skishes drops it and the agent continues from
where it paused. If the person only said a word such as "stop" or "wait", Skishes ends
the reply and sends nothing. Otherwise Skishes ends the reply and keeps the person's
words. While the agent speaks, Skishes compares the microphone with the echo level that it
measures during playback. Three loud frames of 40 ms within 240 ms count as speech when
one of them is at least 2.5 times the needed level. A short word such as "stop" is
enough, and the echo of the agent's own voice is not. During the first 3 seconds of
the agent's voice in a call, speech must be up to twice as loud, because the browser's
echo cancellation is still adjusting. When a transcript turns out to be echo, speech
must be louder than that echo's peak. That level fades by half over about 14 seconds
of the agent's voice. **Tap to interrupt** ignores the
microphone while the agent speaks. In both modes, **Stop** on the call screen cuts off
the reply. If the agent is still working, Skishes queues the person's follow-up until the turn ends.

The call screen shows the agent, elapsed time, and whose turn it is. **Mute**
silences the microphone and discards any unfinished utterance. **Transcript**
opens the live spoken turns. **Minimize** returns to the conversation with a
compact dock for mute, stop, expand, and hang-up. Pending approvals can be reviewed
there while the call continues. Ending the call or leaving the conversation
releases the microphone.

After a call with spoken messages, Skishes shows one **Voice call** card in the feed
or thread where it started. Its **Open transcript** arrow, in the top-right corner, shows both sides of the call.
**Continue in chat** closes the transcript and focuses the message box. The agent
can use both the typed messages and the transcript when it replies.

Skishes starts the managed speech process when someone previews a voice or starts a
call. The process uses the installed models offline, loads each voice the first time
someone uses it, and listens on loopback. Each installed voice model has its own process,
which stops after 10 minutes without use to free its memory. Skishes
stores the same text that it stores for a typed conversation. The browser and speech
process hold audio in memory for the call. See [setup](deployment.md#local-voice-calls).

### MCP client for common servers

Goal: a person can connect most MCP servers in common use, including hosted servers that
use OAuth, servers on the host or the local network, servers that run as a command, and
servers that still use the 2024 HTTP+SSE transport. Each slice keeps the current rules:
the host owner and the person both turn MCP on, the person grants each tool to each agent,
the person approves each call or allows a tool to run without asking, and credentials never
reach the model, an agent's workspace, or a command's environment other than the server's own.

1. **OAuth sign-in.** Done. When a server answers with an OAuth challenge, Skishes signs in with
   the official SDK's flow: protected-resource and authorization-server discovery, dynamic
   client registration (or a client ID and secret that the person enters), PKCE, and token
   refresh. Settings opens the sign-in page in a new tab. The callback at
   `/api/integrations/mcp/oauth/callback` checks a single-use state that expires after
   10 minutes and that belongs to the person who started the sign-in. The browser must be
   signed in to Skishes as that person. Otherwise the state is used up, the code is never
   exchanged, and nothing is saved. The callback then saves the tokens and the registered
   client in the secret store, lists the tools, and saves the connection. **Sign in again** replaces revoked tokens and keeps the
   grants. In chat, `mcp_connect` returns the sign-in link for the person. The sign-in server's
   metadata must name the issuer that the MCP server listed (RFC 8414). One exception: an HTTPS
   issuer with a path may name its own bare origin, as Strava's does, and must name it again when Skishes repeats the
   request. Any other mismatch stops the sign-in before Skishes registers or sends a code. MCP and sign-in requests carry the user
   agent `skishes`.
2. **Local servers and custom headers.** Done. A host setting, **Allow local MCP servers**, starts
   off. When the owner turns it on, a server URL may use HTTP or HTTPS and may resolve to
   loopback, a private network, or a Tailscale (CGNAT) address. Skishes still dials the
   address that it checked. A connection may send up to eight custom headers, such as
   `X-API-Key`, whose values are stored like tokens.
3. **Lasting sessions and richer results.** Done. Skishes keeps one client session for each
   connection and closes it after five idle minutes. A call reaches the server at most once
   (see [MCP connections for agents](#mcp-connections-for-agents)). A call can run for up to 10 minutes
   while the server reports progress. A tool-list change from the server refreshes the
   connection, which removes grants for changed tools. Images and audio in a result become
   attachments on the reply, and resource links and embedded text resources come through as
   text.
4. **The older HTTP+SSE transport.** Done. When a server rejects Streamable HTTP, Skishes tries
   the 2024 SSE transport at the same URL and remembers which transport worked. The SSE
   message endpoint must have the same origin as the server URL.
5. **Command (stdio) servers.** Done. A host setting, **Allow command MCP servers**, starts
   off. With it on, a person can enter a command, its arguments, and up to 16 environment
   variables, whose values are stored as secrets. Variables that the sandbox sets, such as
   `PATH`, `HOME`, and the proxy settings, are reserved. The server runs in the sandbox that
   agents' commands use, with its own folder under the person's folder
   (`people/<id>/mcp/<connection-id>`) as its home and working directory, and with network
   access through the host's proxy and the person's local-network grants. Like an agent's
   commands, it can read system folders, such as `/usr` and `/opt/homebrew`, and its own
   folder, so package runners such as `npx -y <package>` and `uvx <package>` work. A command
   server always runs in the sandbox. Host access is a grant that the host owner gives to one
   agent, and a connection belongs to the person and serves every agent that the person
   grants its tools to, so no agent's host access applies to it. A person who wrote a server
   that needs more of the computer can serve it over HTTP and add it as a local server.
   Skishes lists the tools in a one-time process when the server is added. After that it
   starts the process for the first call, keeps it for the session, and stops it after five
   idle minutes, on disconnect, when the owner turns the setting off, and when Skishes stops.
   The server's processes belong to a run scope, like an agent's command (see
   `run-scope.ts`): closing the session also stops any process that left the server's
   process group, and a starting host stops what an earlier host in the same folder left
   behind. Disconnecting removes the server's folder. Settings
   shows the end of the server's error output, and a server that fails to start reports it.
6. **Elicitation.** Done. When a server asks for input during an approved call, Skishes shows
   the person what it asked, in the person's own chat, and sends back only their answer.
   Skishes handles both the 2025 `elicitation/create` request and the 2026 `input_required`
   result, through the same path. A form with up to eight fields becomes questions on the
   message box. Choices and yes-or-no fields become options, and text, numbers, and dates are
   typed. Skishes checks each answer against the form and asks again, up to twice, for the
   fields that do not fit. Skipping every field, or a required one without a default,
   declines the request. A URL request must use HTTPS. It becomes a card with an **Open
   <host>** link and **Done** and **Decline** buttons. Stopping the turn cancels the request,
   and so does a scheduled run or a contacted agent, because no person is there to answer.
   The call's 60-second quiet limit pauses while the person answers, within the 10-minute
   limit for each call. A 2026 server continues a call by asking Skishes to send it again
   with the answers. Skishes refuses any other repeat of an approved call. The
   `URLElicitationRequiredError` (-32042) error is not handled yet; the agent sees the error.
7. **Gateways.** **Planned.** A gateway, such as a self-hosted Executor, is one MCP server
   that holds many accounts and offers their actions as tools. Skishes treats it like any
   other connection today: no tool is granted until the person grants it, and each call
   needs approval. Skishes does not yet show which account behind the gateway a call uses.
   Gateway support needs these, in order:
   - The approval card shows the account that the gateway will use, the operation, and the
     arguments, read from the call and not from the gateway's description of itself.
   - A tool that runs code or chains other tools, such as Executor's `execute`, stays off
     unless each action that it starts goes through a Skishes approval of its own.
   - A gateway must run with its analytics, update check, and hosted catalog turned off, and
     it must start with no network access other than the services that the person
     connected.
   - Unattended (scheduled) gateway access is deferred to the open question about
     unattended MCP calls.

   The test plan, with fakes only: a fake gateway that serves two fake accounts and a fake
   `execute` tool. Tests should check that a call names the right account on the card and
   reaches only that account, that a mismatch between the card and the call is refused, that
   `execute` cannot be granted, that one approval delivers one action, and that a gateway
   under the loopback-only sandbox makes no outside requests. The 2026-12-14 evaluation of
   Executor 2.0.0-beta.90 found that it cannot start offline (see the decisions).
8. **Servers that an agent writes.** Done. An agent with **Integration setup** can add a
   command server with `mcp_add_server`, so a person can connect a service that has no
   ready connection, such as Spotify. The agent writes a small stdio server in a folder in
   its workspace, or names a package that `npx` or `uvx` runs, and lists the environment
   variables that the server needs. The host and person MCP settings and **Allow command MCP
   servers** still apply.
   - **The person reads what runs.** Skishes copies the folder into memory when the agent
     asks (up to 64 files and 256 KB, without `node_modules`, `.git`, virtual environments,
     or caches, and refusing symbolic links), scans the copy with the skill scan, and shows
     an approval card with the command, each file's text, and the scan's findings. A
     dangerous finding turns the button into **Approve anyway**. Approving installs the same
     bytes in the connection's folder, which agents cannot write, so a later change in the
     workspace does not reach the server.
   - **Keys go only to the server.** After the approval, a private card asks for each
     variable's value. Skishes stores the values like any command server's variables. It
     hides each value of six or more characters, as `[hidden]`, in the server's error
     output, tool list, tool results, and errors, for every command server, so a server that
     prints or returns its key does not hand it to the agent. Hiding does not catch an
     encoded key, so the person's reading of the code is the real check.
   - **Errors help the agent fix the server.** A server that fails to start leaves no
     connection or folder, and the agent gets the end of its error output, so it can fix
     the code and ask again.
   - **Changing a server.** **Planned.** Today the person removes the connection, and the
     agent adds it again, which drops the server's saved state, such as a refresh token. An
     update would show the changed files on a new card and keep the variables and the
     folder's other files.
9. **Tools that run without asking.** Done. The person can let an agent call a granted tool
   without a card for each call. The flag lives on the grant (`mcp_grants.always_allow`), so
   it belongs to one agent, one connection, and one tool definition.
   - **Each choice says what it allows, without taking over the card.** A call card has
     **Always allow** (this tool) and, when the agent has other granted tools on the connection
     that still ask, **Allow all <server> tools**. The grant card has **Always allow** for the
     tools that it grants. An info icon beside each button shows its description in a popup on
     hover, keyboard focus, or tap: the tool runs with any arguments that the agent chooses, and
     what still asks. The popup keeps the conversation short, because these cards appear for
     every call until the person chooses.
   - **What still asks.** A changed tool loses its grant, as before. After a call whose
     outcome is unknown, the next call of that tool in the conversation shows a card, with no
     always options. Allowing a whole server covers the tools that were granted when the card
     opened, and only with the definitions that they had then.
   - **Where it shows.** Each granted tool in the agent's **Tools** tab has **Run without
     asking**, and each connection has a link for all of its granted tools. Saving grants there
     keeps each tool's choice unless the request changes it. The step for an allowed call says
     that the agent ran it without asking.
   - **What does not change.** MCP calls still run only in the person's own chats, a server's
     requests for input still show their cards, and a tool's `readOnlyHint` never allows it.

Prompts, resources as browsable files, sampling, and roots are out of scope for now.

### Private Skishes

A person can have one private space, with one lock. The Skishes in it are private: their chats, memory, and
instructions are kept in encrypted vault files, which open only after the person types the space's passcode. It is
for private conversations that the person does not want anyone to read: not someone holding their unlocked phone, not
their other Skishes, and not something that copies the data folder. See the
[2026-12-20 decision](decisions.md#2026-12-20-locked-skishes-keep-their-data-in-an-encrypted-vault), and the
[2026-12-24 decision](decisions.md#2026-12-24-one-private-space-with-one-lock-replaces-a-lock-on-each-skish) that
replaced a lock on each Skish.

**Private** is the kind of Skish, and **locked** and **unlocked** say only whether a private Skish is
closed or open right now, which follows the space. The code and the stored settings keep the older name `locked` for the kind.

#### The private space in the app

- **The way in.** A lock button beside the Settings gear, or beside **+** on a phone, opens the space. It shows for
  everyone, also before they have a space, so that it does not give away that somebody has one. The first press
  opens the setup (see **The passcode**).
- **While it is locked,** the lock screen fills the page and names no Skish. The sidebar, the phone roster, its Pages, and
  Search show no private Skish outside the open space (`shownAgents` in `apps/web/src/sidebar.ts`). The address of
  a private Skish's page shows the same lock screen. Settings and the You page still name them.
- **While it is open,** the sidebar and the roster show only the Skishes of the space, with previews and thread
  titles as for any Skish. One control says where the person is and is the way out: the
  lock button itself, which turns to a soft patch of the accent of the person's palette (`--private`, set by
  `apps/web/src/theme.ts`) and says **Lock**. It stays at the foot of the sidebar, also while the sidebar is collapsed.
  On a phone it is at the top of the roster, and in the header of each Skish's pages, without the word. The Settings gear opens a menu with
  **Lock settings** and **Settings**.
- **Leaving locks it.** **Lock**, or opening another Skish, locks the space in every session. So does a page that
  loads outside the space, such as a reload at the root address or a new tab. A reload on a private Skish's page
  stays in the space. When the space locks by itself, the page goes back to the last other Skish.
- **New Skishes.** **+** in the open space makes a private Skish. Outside, it makes an ordinary one.

The code is `apps/web/src/components/PrivateSpace.tsx`.

#### What the lock protects

| The lock protects against | The lock does not protect against |
|---|---|
| Someone who copies `skishes.db`, a backup, or the whole data folder. This includes a Skish with host access, another app on the machine, Time Machine, and a folder that syncs to a cloud service. | Someone who learns the passcode, which opens the whole space, or who watches the host's memory or changes the Skishes binary while the space is unlocked. The host owner can do both. |
| Someone who uses the person's signed-in browser, phone, or PWA | The model provider, which sees every conversation, as it does for any Skish |
| The person's other Skishes and their tools: `list_coworkers`, `message_agent`, groups, the `fleet_*` tools, and `list_agents` | What the Skish itself sends out, such as an email or an MCP call |
| Places that show content outside the Skish: sidebar previews, notifications, search, and Usage | Copies made before the Skish was private (see **Moving a Skish into the space and out of it**) |

#### Why a vault and not a second host

A second Skishes host with its own `SKISHES_HOME` works today, but it does not solve the problem
by itself: its `skishes.db` is just as readable. It is private only when its folder sits on an
encrypted volume that is mounted while the host runs, and then everything on that volume is plain
again. It also needs its own sign-in, address, PWA, and provider sign-ins, and its Skishes cannot
share the person's About you block or skills. A vault gives each private Skish the encryption, and
the person keeps one app. [deployment.md](deployment.md) can still describe a second host on an
encrypted volume for someone who wants a whole separate staff.

#### How the vault stores data

Each private Skish has one file, `people/<person-id>/agents/<agent-id>/vault.bin`. It holds a
complete SQLite database, with the same tables that `skishes.db` uses for one Skish, encrypted as
one piece with AES-256-GCM. Bun's `node:crypto` and `bun:sqlite` do all of it, so the vault needs
no new dependency.

- **Inside the vault:** instructions (in the vault's `vault_profile` table, in place of
  `AGENTS.md`), Skish notes, threads and their titles, messages, saved model context and
  summaries, outside reads and their search index, pending approvals and questions, scheduled
  tasks and their runs, usage stats, and files.
- **Files of a private Skish** (`apps/server/src/vault-files.ts`) are rows of the vault's `vault_files` table, with a path such
  as `journal/2026-12-29.md`. A folder exists while a file is in it. The loop's `read_file`, `write_file`, `patch`, and
  `search_files` work on them, with `delete_file` and `move_file`, which only a private Skish has (`FileAccess` in `apps/server/src/harness/chatgpt/tools.ts`), and so do the workspace
  routes, so **Artifacts** in the Skish's settings lists, opens, downloads, and deletes them. A Skish can keep 20 MB in
  5,000 files, because each save encrypts the whole vault. Two names that differ only in capital
  letters are refused, because they would be one file on some disks when the Skish moves out. An HTML file always opens in a
  frame that cannot be moved to another address.
- **No attachments yet.** A private Skish refuses uploads and the attachments that tools make, with "A private
  Skish cannot keep attachments yet, because they would sit on disk unencrypted." **Planned:** each
  attachment as one encrypted file beside the vault, decrypted in memory for the model.
- **Outside the vault,** in `agent.json`: the name, the avatar, the default model, and
  `locked: true`, so that the sidebar can list the Skish while it is locked. `skishes.db` holds no
  rows for a private Skish.
- **Keys.** Each person's space has one random 256-bit key. The key of each vault comes from it with HKDF, bound to the
  person and the Skish. The `private_spaces` table of `skishes.db` holds the space's key sealed twice: with a key
  from the passcode (scrypt, N = 2^16, r = 8, about 70 ms and 64 MB once per unlock, joined with the device key when
  the passcode is weak or fair) and with a key from the recovery key. Each passkey seals it once more, in
  `private_space_passkeys`. So a new passcode rewraps one key, and the vault files stay as they are. A vault's header
  names the person and the Skish and is bound to the sealed database, so neither can be swapped. The code is
  `apps/server/src/vault-crypto.ts` and `apps/server/src/vault.ts`.
- **Vaults of older builds.** The header's version is 3. Versions 1 and 2 had a lock for each person or each Skish.
  This build cannot open them, so at its start the host deletes those Skishes and moves their folders to the trash. Schema 56 drops
  their keys. A vault that is only damaged or missing is never deleted this way.
- **Unlock.** The host decrypts the file and opens it as an in-memory SQLite database
  (`Database.deserialize`, with `temp_store = MEMORY`). Search, compaction, and turns then work
  as they do for any Skish.
- **Saving.** After each write, at most once a second, and at the end of each turn, the host
  serializes the database, encrypts it, writes a temporary file, and renames it into place. A
  crash loses at most the last second. A probe on 2026-12-20 with 5,000 messages (a 5.8 MB file)
  took 4 ms to save and 3 ms to open and search, and no message text was readable in the file.
- **Lock.** When the last session's unlock ends and no turn is running, the host saves, closes the
  database, and overwrites the key's buffer with zeros, unless **Run scheduled tasks while locked**
  is on (below). JavaScript can copy strings in memory, so
  this is a best effort, not a guarantee.
- **No commands.** A shell command needs plain files on disk, so a private Skish's turns offer none, and the loop
  refuses one that the model calls anyway. The turn carries the vault's files (`vaultFiles`), which its file tools use in
  place of the host's folders. Its instructions leave out pages and workspace scripts,
  and say what it can do with files. Its settings page has no **Access** card. It also never has the tools that need plain files or reach other
  Skishes: attachments, image generation, page records, skills, messaging, and managing agents
  (`LOCKED_OFF_TOOLS` in `apps/server/src/agents.ts`). Skills are off because the library is
  shared and its skills mostly need commands. It is a private conversation partner with memory, files, and
  the person's integrations.
- **Scheduled tasks while it is locked.** With no key in memory, nothing can read the vault, so its
  scheduled tasks wait. **Run scheduled tasks while locked**, a setting on each private Skish that
  starts off, keeps that Skish's vault open in the host's memory from the space's first unlock until the host restarts, in
  the way that an iPhone protects data "after first unlock". Its tasks then run with full memory
  and history and save into the vault, and each browser session still needs the passcode. After a
  restart, its tasks wait until the next unlock, and then each one runs once, late. A copy of the data folder
  still holds only encrypted text. Reading the key would take reading the host process's memory,
  which the table above already lists. A private journaling Skish with a nightly prompt is the case
  that this setting is for. A turn that is running when an unlock ends finishes and saves first.
- **No bots and no messages from other Skishes.** A private Skish cannot have a Discord or Slack
  connection, because those apps have no lock. Other Skishes cannot message it (see below).
- **Providers.** A private Skish can use any provider. The model picker and the lock screen's setup
  warn about the providers that put the conversation outside the vault on the host. Claude
  Subscription writes each request's instructions and messages to files in `$TMPDIR`
  (`apps/server/src/harness/chatgpt/claude-subscription.ts`) and deletes them afterward. A host
  that crashes during a request leaves them behind, and a disk snapshot can keep them. Claude Code
  also holds the messages in an environment variable, which processes of the same user can read
  while the request runs. Passing the files through a pipe instead is not tried yet, because it
  needs a real Claude request to check. Providers over
  HTTPS, such as the Anthropic and OpenAI APIs and ChatGPT, write nothing on the host. Every
  provider sees the conversation, as the table above says.

A canary test proves the storage (`apps/server/test/vault.test.ts`). It writes a unique word into a
private Skish's chat over HTTP, runs a turn on the fake provider, stops the host, and then scans
every file under `SKISHES_HOME`, including `skishes.db` and its write-ahead log, for the word's
bytes and for the Skish's instructions. The test fails if it finds either anywhere. It runs on the
fake provider, so it checks Skishes' own storage, not a provider's.

#### How the store reaches a vault

The store keeps one `skishes.db` and a vault for each open private Skish. `bun:sqlite` runs each
query synchronously, so the store points its `db` at one vault for the length of one method call,
and the 400 callers of the store do not change. `apps/server/src/store-vaults.ts` lists how each
method finds its database:

- by Skish, for a method about one person's Skish, such as `createThread` or `listMemories`;
- by row, for a method that names a thread, message, task, request, memory, or session by its ID;
- across all of them, for a method that spans Skishes, such as the sidebar's thread list, whose
  results it merges.

**Who reads.** The store also knows who is reading (`asViewer`, with Node's `AsyncLocalStorage`, so
that it follows a request or a turn across `await`). The HTTP layer runs each request as its
session, with the vaults that the session unlocked, and a request without a session reads no
vault. The chat runs each turn as its own Skish, so a turn reads its own vault and no other,
whoever started it. A vault that the reader may not read answers as if it were closed, even while
another session has it open. The scheduler and the other parts of the host that run on their own
read every open vault. So a new route or tool cannot show a private Skish's rows by accident.
`eventStream` checks each live event the same way before it sends it.

Every other method uses `skishes.db` only. Usage, the fleet tools, groups, and conversations
between Skishes leave a private Skish out because its rows are not there. A call that another
routed call makes keeps the outer call's database. A private Skish whose vault is closed answers
from an empty database that refuses writes, so its reads find nothing and a write fails with
"This Skish is locked." A test fails when a public store method is in neither list. With no
private Skish on the host, every method runs as written.

#### The passcode

- **One passcode opens the whole space.** The person chooses it when they set up the space. Nothing is set on the
  **You** page. Whoever learns it can read every private Skish of that person. Another person's space on the
  same host has its own passcode.
- **One box with a strength meter.** A passcode needs at least 6 characters. The meter and the host
  rate it by one rule (`passcodeStrength` in `packages/protocol/src/passcode.ts`): digits only,
  fewer than 8 characters, or fewer than four different ones, is **Weak**; fewer than 12 characters is
  **Fair**; 16 characters of two kinds or more, or with five different words, is **Very strong**; anything
  else is **Strong**. Spaces and dashes do not count, so `1 2 3 4 5 6` is a six-digit code.
  A weak passcode shows the warning from before: "A 6-digit code is easy to type, but someone who
  copies this computer could guess it in about a day. A passphrase of 12 characters or four words
  is much stronger." (with "A short passcode" in place of "A 6-digit code" when it has letters).
  The reason is that someone who copies a vault can guess offline, without the host's delay, and
  at 70 ms a guess a million codes take about 20 hours on one computer. The host refuses the
  person's account password as a passcode, and it slows down repeated tries as it does at sign-in.
- **A device key for a weak or fair passcode.** Its vault key is wrapped with the passcode
  together with a random device key that the host keeps outside the data folder: in the macOS
  Keychain, or on Linux in a file with mode `0600` under `~/.config/skishes/`. A copy of the data
  folder or a Skishes backup then holds nothing to guess against. A copy of the whole machine
  still does, so the warning stays. Opening such a vault on another machine, such as after a
  restore, needs the recovery key. A strong passcode needs no device key, so a restored vault
  opens with it.
- **A recovery key.** When the space is made, Skishes shows its recovery key once,
  as six groups of letters, and asks the person to save it. The recovery key can set a new
  passcode. A new one can be made with the passcode, and the old one then stops working. If the
  person loses both, nothing in the space can be recovered, and Skishes says so during the setup.
  The account password cannot reset the passcode, because then the host could open the vault
  without it.
- After five wrong tries, the host waits 30 seconds before the next one, and doubles the wait after each further
  wrong try, up to 15 minutes. The count is in `skishes.db`, so a restart does not reset it.
- **The setup** (`apps/web/src/components/SpaceSetup.tsx`) opens from the lock button, and from a Skish's **Private
  space** card, in three steps: the passcode with its meter and a second box to type it again, the
  recovery key, whose **Next** waits for **I saved it somewhere safe**, and this device's own unlock (see **Face ID and
  Touch ID** below). The space exists when the first step ends, so Escape and **Cancel** close the dialog only before then.
- **Forgot the passcode?** on the lock screen asks for the recovery key and a new passcode, and then opens the space.
- **The lock settings** (`apps/web/src/components/SpaceLockSettings.tsx`) open from the Settings gear while the space is open:
  **Change** the passcode, with the current one or the recovery key; **Make a new one** for the recovery key, which
  replaces the old key; **Remove** for each passkey; a row that adds this device's unlock, or says why the page cannot;
  and **Remove the private space**, which moves every Skish out as plain text and deletes the lock. Each change asks for the passcode, except that
  the recovery key can stand in for it when the passcode changes, and removing a passkey asks for nothing more. A new recovery
  key stays on screen until the person checks **I saved it somewhere safe**. The status comes from
  `GET /api/private-space`.

#### The private space needs sign-in

While sign-in is off, every local request acts as the owner in one shared session. A command of a
Skish with host access could then read a private Skish that the person has open, with one request to
the host's own address. So the host refuses to make or unlock a space, or to make or move a private Skish, in a request
without a session (`requirePrivateSignIn` in `apps/server/src/http.ts`), and answers 403. The
setup, the **Private space** card, and the lock screen say why and link to the You page, where the person
sets a password.

Sign-in does not protect a session that another program can read, such as the CLI's saved sign-in in
`cli-session.json`. The sandbox keeps Skishes' data away from commands unless the owner allows it.

#### Unlocking and locking again

- The locked space shows its passcode screen in place of each of its pages but You. The web
  app asks for none of their content until the host accepts the passcode
  (`apps/web/src/components/LockScreen.tsx`).
- Unlocks live only in the host's memory, as a map from person and browser session to
  the time of their last activity (`Vaults` in `apps/server/src/vault.ts`). An unlock ends after
  5 minutes without activity in the space, after all of the session's pages have been hidden for
  1 minute, at sign-out, when the session's requests stop being accepted, or when the host
  restarts. Activity is a request that reads the vault, or typing, pointing, or scrolling in the
  space, which the page reports at most every 30 seconds with its visibility
  (`POST /api/unlocks/presence`). Each page load reports that it shows, and an unlock counts the
  session's pages as shown, because a reloaded page has a new ID and the page that it replaced
  reported itself hidden. The host checks every 10 seconds and tells the person's pages
  with `agents.changed`, and each page then drops what it holds of the private Skishes. **Planned:** the idle
  time as a setting.
- **Lock** locks the space in every session, and any session may lock it, because locking shows
  nothing. Each vault closes once no session has the space unlocked and no answer or summary of its Skish is running.
- Deleting a private Skish needs the open space first, as reading it does. Its folder goes to the trash
  with the vault file, which stays encrypted.
- An unlock in one session does not open the space in another session. A second session sees the
  passcode screen, even while the vaults are open for the first.
- **Face ID and Touch ID.** A passkey opens the space. Adding one asks for the
  passcode and makes a passkey on the device with WebAuthn's PRF extension
  (`apps/web/src/passkey.ts`). The browser reads the passkey's PRF output for a random salt, and
  the host uses it, through HKDF, to wrap the space's key once more (`private_space_passkeys` in
  `skishes.db`). When the space has a passkey, the lock screen asks for it first, with a button named
  for this device, such as **Unlock with Touch ID**, and **Use the passcode instead** shows the
  passcode box. The passkey sends the credential's ID and its PRF output in place of the passcode. The host never stores the output, so
  it still holds no key that opens a vault by itself. The output is the proof, as the passcode is,
  so the host does not check the passkey's signature. A wrong output counts as a wrong try.
  Changing the passcode locks the space in every other session. It keeps the passkeys, because they wrap the same key. Removing a
  passkey deletes its wrap. WebAuthn needs HTTPS or `localhost` with a host name, not an IP
  address, so the button shows only there. The third step of the setup names this device's
  unlock from the browser's description of it (`deviceUnlock` in `apps/web/src/passkey.ts`):
  Touch ID on a Mac, "Face ID or Touch ID" on an iPhone or iPad, because a page cannot tell which,
  Windows Hello, or fingerprint or screen lock on Android. `passkeySupport` checks first: when the
  page is at an IP address or over HTTP, or when the browser says that it lacks PRF, the step says
  why and what works instead, and its button is **Finish**. When the device has no built-in unlock,
  it offers a phone or a security key. A browser that does not say whether it has PRF finds out
  when the passkey is made, and the step then shows the same words.

#### How a private Skish works with other Skishes

A private Skish is sealed in both directions.

- **Other Skishes cannot see it.** `list_coworkers`, `list_agents`, and group suggestions leave
  it out. `message_agent`, `get_agent`, `update_agent`, and `start_group` answer as if it did not
  exist. The `fleet_*` tools leave out its threads, memory, tasks, and usage. The same holds for
  the tools that another Skish's scheduled script calls.
- **It cannot reach other Skishes.** `agent_messaging` and `manage_agents` are off, and the Tools
  page says why. A message from it would land in a shared conversation in `skishes.db` that the
  other Skish replays in later turns.
- **Memory.** It reads the person's About you block, because reading brings nothing out. It saves
  only to its own Skish notes, which stay in the vault. Its memory tool offers no About you block.
- **Skills.** It reads the person's skill library. `skill_manage` cannot change the library,
  because every Skish reads it.
- **Groups.** It cannot join or start a group, and it does not answer in a conversation with another
  Skish that is older than its move into the space.
- **Its settings.** Its name and avatar can change while it is locked. Everything else, such as its
  tools, network, and model, needs it unlocked in that session.

#### Other places that could show its content

- **Sidebar and phone roster:** see **The private space in the app**.
- **Notifications:** off until the person turns them on for that Skish (see **Notifications for each
  Skish**). Then "You have a new message", from Skishes, with no name and no word about a private Skish.
- **Search:** `/api/search/messages` includes it only in a session that has unlocked the space, and the search
  dialog shows it only inside the space.
- **Thread titles:** its threads keep the start of their first message as the title. Skishes never
  sends them to the title model, which may be on another provider than the Skish.
- **Usage:** its stats are in the vault, so Usage leaves it out.
- **CLI:** `skishes ask` and `skishes chat` ask for the passcode without showing it, and ask again
  when the Skish locks during `skishes chat`. A message without `--agent` goes to the first Skish
  that is not private.
- **Scheduled tasks:** a private Skish cannot have a script task, because a script runs outside the
  vault.
- **The host log:** a problem in a private Skish's turn, task, or tool call is one entry that says
  "A private Skish had a problem", with the harness, the trigger, and the duration, but no name,
  thread, or error text, because an error can quote the conversation. The service's own output says
  the same. The error itself shows in the chat. Making a Skish private deletes its earlier entries.
- **MCP calls that got no answer:** Skishes saves the arguments of such a call to warn before the
  next one. A private Skish's are in its vault.
- **Website icons:** links in a private Skish's chat show no icons, whatever the Appearance setting
  says, because the host would contact each site and keep its domain in `site-icons/`.

#### Where the host checks the lock

While a vault is open, the host still has to keep its content from other sessions and other
Skishes. A session may open a Skish if the Skish is not private, or if that session unlocked the space and
the unlock has not expired. The rule sits at five choke points, so that a new route cannot skip it
by accident:

1. **Storage.** One call returns the store for a Skish: `skishes.db`, or the open vault, or an
   error when the vault is locked. Every thread, message, memory, and model-context call goes
   through it.
2. **HTTP.** `ownAgent()` in `apps/server/src/http.ts` becomes the check for every route that
   returns a Skish's content. Routes that need only its name and avatar use a separate metadata
   call.
3. **Live events.** `eventStream` drops each event about a private Skish that the session has not
   unlocked. Today `EventBus` filters only by person.
4. **Tools.** One function lists the Skishes that another Skish may see. `list_coworkers`,
   `message_agent`, groups, `manage_agents`, and the `fleet_*` tools all call it. Every tool call
   reads as the Skish that made it (`Store.asAgent`), from a turn or from a scheduled script.
5. **Push.** `push.ts` replaces the title and body for a private Skish before it sends.

A census test walks every route in the HTTP table with a private Skish and a session that has not
unlocked it, and fails on any route that returns its content. A new route must be listed as
checked or as metadata-only, or the test fails.

#### Moving a Skish into the space and out of it

**Private space** on a Skish's settings page moves a Skish that already has history into the space. When there is no
space yet, or it is locked, the card first sets it up or opens it
(`PrivateSpaceCard.tsx`, `Vaults.moveIn` in `apps/server/src/vault.ts`, and
`apps/server/src/vault-move.ts`).

- **What stops it.** A link in its workspace or more files than a vault holds, pages, a Discord or Slack bot, script tasks, or an
  answer that is running. Each one would leave plain text outside the vault or put text there
  later, so the card names each one, and the person removes it first.
- **Its connections are turned off.** Gmail, Google Calendar, and the tools of MCP servers, because
  what it sends to them leaves the vault. The card names them, and the person turns on the ones that
  they want again under **Tools** in its settings. A new private Skish starts without any too.
- **What moves.** Its own threads (its feed, chats, task runs, and temporary chats) with their
  messages, outside reads, saved model context, and approvals, plus its scheduled tasks with their
  runs, its own notes, its instructions, and the files in its workspace, with their dates. Its attachments are deleted, because a
  private Skish cannot keep them yet, and the card says how many. Its home folder, where commands keep packages and caches, stays
  as it is, and the card names it when it is not empty.
- **The order.** The rows are copied into a new vault, which is saved to `vault.bin`. Then
  `agent.json` marks the Skish locked and `AGENTS.md` is deleted. Only then are its rows deleted
  from `skishes.db`, with `secure_delete` on. Skishes rebuilds both search indexes, which keep the
  words of deleted rows until they are rebuilt, runs `VACUUM`, and empties the write-ahead log, so
  that no deleted text stays in the file. If the host stops partway, the next start finds plain
  rows of a private Skish that has a vault file and deletes them in the same way. The workspace waits as
  `workspace.moving` during a move. At the next start, the host deletes that folder if the Skish is private, and makes it the
  workspace again if it is not (`settleWorkspace` in `apps/server/src/vault-files.ts`).
- **Update backups.** The copies in `backups/before-<version>/` lose the Skish's rows in the same
  way, so that they stay useful for rolling back an update. A copy from an older Skishes that
  lacks a table is left alone, and the card names it so that the person can delete it. Copies
  that Skishes did not make, such as Time Machine or a copy of the data folder, still hold plain
  text, and the card says so.
- **What other Skishes already saw.** Its chats with other Skishes, its groups, and the About you
  entries that it saved stay in `skishes.db`, because other Skishes read them. The card lists each
  one with **Delete**. The Skish leaves its groups when it moves, because a group's new
  messages would land in `skishes.db`. A chat with one other Skish stays, and neither can write to
  it, because a private Skish cannot message other Skishes and they cannot see it.

**Move out** on the same card moves one Skish back, from a session that has the space open. Its rows go
back into `skishes.db`, its instructions back into `AGENTS.md`, and its files back into its workspace, as plain text, before
`agent.json` stops marking it locked. Then its vault file is deleted. A stop in between leaves a
private Skish whose plain rows the next start deletes again, with its vault whole. It then shows outside the space, so the
page locks the space. **Remove the private space** does the same for every Skish and asks for the passcode.

#### Slices

Each slice is used live before the next. Slices 1 and 2 kept the lock switch under **Labs**, and
slice 3 moved it out.

1. **The vault, and storage that is routed per Skish. Built.** The vault format, the keys, saving,
   and the store call from choke point 1. A test can create a private Skish, but there is no UI
   yet. The riskiest assumption is that the code in `store.ts` and `chat.ts` can send one Skish's
   reads and writes to a second database without queries that join across Skishes, so this slice
   tests it first. It held: one method (`searchMessages`) calls another inside the vault, and no
   routed method needs a table from `skishes.db`. The turn's file tools, attachments, and About
   you saves are refused here too, because each would put text outside the vault. The pipe for
   Claude Subscription is not tried yet.
   *Check:* the canary test, store tests that a private Skish's rows are only in its vault, the test
   that lists every store method, and tests of the passcode, the recovery key, the device key, and
   the wait after wrong tries.
2. **Create a private Skish, unlock it, and lock it again. Built.** The passcode and recovery key on
   the **You** page, **Lock this Skish** in New Skish behind the **Locked Skishes** switch in Labs,
   the passcode screen, **Lock**, relocking when idle or hidden, the delay after wrong tries, and
   choke points 2 and 3 with the census test. The store, not each route, holds the rule: each
   request runs as its session, and each turn as its own Skish (see **How the store reaches a
   vault**). A private Skish also refuses Discord and Slack connections, and its message box has no
   attach button.
   *Check:* `apps/server/test/unlock.test.ts`: two sessions, the census, live events, and the
   expiry of unlocks. The census found nine leaking routes when the request's vaults were opened
   on purpose. Then `verify-skishes` in the browser and the CLI on 2026-12-20: a 6-digit code with
   the device key in a file, the recovery key, a private Skish made from New Skish, a chat, **Lock**,
   a wrong passcode, a restart and unlock, a second session (the CLI) that saw no thread, search
   hit, memory, or live event from the open Skish while its own events arrived, a relock about a
   minute after the page reported itself hidden, and the phone roster and lock screen.
3. **Sealed from other Skishes, and every other place. Built.** Choke point 4 sits in
   `Agents.get`: during another Skish's turn, a private Skish does not exist, so every tool that
   looks up a Skish by ID or lists them leaves it out, even while its vault is open. Choke point 5,
   the notification text, the CLI prompt, the warning in New Skish and the Skish's settings that
   Claude Subscription writes conversations to temporary files outside the vault, no script tasks, **Run scheduled tasks while locked**, and no thread
   titles in the sidebar. The lock switch left Labs.
   *Check:* `apps/server/test/sealed.test.ts` runs a scripted provider that makes the default
   Skish call fifteen coworker, fleet, group, and search tools while the private Skish is open, and
   fails if any result holds its name or a canary. It failed when the hiding was turned off on
   purpose. A scripted provider stands in for the bench, because the bench's fake does not call
   tools on its own. Other tests cover the notification text, script tasks, the default Skish, and
   the setting, which needs an unlock to change. Then `verify-skishes` on 2026-12-20: the switch
   in New Skish without Labs, the provider warning, `message_agent` to the open Skish answering
   that it does not exist, the CLI passcode prompt with a wrong and a right passcode, the setting,
   a task form without a script field, and a task that ran while the Skish was locked.
4. **Lock an existing Skish,** and remove a lock, which moves the data back into `skishes.db`.
   **Built.**
   *Check:* `apps/server/test/lock-existing.test.ts`: a plain Skish with a chat, a note, a task,
   an attachment, an About you entry, and an update backup is locked, and then no file under the
   data folder holds its words. The test failed when the search index rebuild and `VACUUM` were
   left out on purpose, and again when the backup was left alone. Other tests cover what stops a
   lock, groups, removing a lock across a restart, and the cleanup at the next start. Then
   `verify-skishes` in the browser on 2026-12-20: the card refused while the workspace had a
   file, locked the Skish once it was empty, and left the words of its chat in no file under the
   data folder, the update backup and the write-ahead log included (checked with
   `/usr/bin/grep -a`). Its history came back after **Lock** and an unlock, a task that ran in it
   left no plain text, a wrong passcode could not remove the lock, and the right one brought the
   chat, the task run, and `AGENTS.md` back, which the CLI listed after a restart.
5. **Face ID and Touch ID,** with a passkey and PRF. **Built.**
   *Check:* `apps/server/test/passkey.test.ts`: a passkey that was added with the passcode opens a
   private Skish after the passcode changes and after a restart, a wrong output counts toward the
   wait, and a removed passkey opens nothing. Then `verify-skishes` on 2026-12-21 at `localhost`
   with Chrome's virtual authenticator, which acts as Touch ID with PRF: a wrong passcode could not
   add a passkey, the right one could, **Lock** showed the passcode screen with **Use Face ID or
   Touch ID**, the passkey opened the Skish with its chat, and after removal the screen no longer
   offered it. The run also found that an unlock ended a minute after a reload, and that unlocking
   again could not help until the page was hidden and shown. Both are fixed, with a unit test, and
   the run stayed unlocked 75 seconds after its last reload.

6. **A passcode for each Skish,** on the host. **Built.** Each private Skish's own passcode,
   recovery key, passkeys, and count of wrong tries, the strength rule shared with the page, the
   device key for a weak or fair passcode, schema 54, and the routes under
   `/api/agents/:id/lock`. The passcode on the **You** page is gone. New Skish and the **Private
   lock** card ask for the new passcode in a plain box and show the recovery key after the lock.
   *Check:* `apps/server/test/vault.test.ts` tests the strength rule, a weak passcode that needs
   the device key, two Skishes whose passcodes and recovery keys do not open each other, a new
   recovery key that replaces the old one, and schema 54, which keeps the old tables where someone
   set a passcode. `apps/server/test/passkey.test.ts` adds that a passkey opens only its own Skish.
   Then `verify-skishes` on 2026-12-21: New Skish refused a 5-character passcode, took `482915`
   (weak, so the device key was mixed in) and showed Journal's recovery key, a wrong passcode
   failed and the right one opened it, Diary got a strong passcode with no device key, Journal's
   passcode did not open Diary and counted only against Diary, the **You** page had no passcode,
   and the **Private Skish** card locked the default Skish with no **You** page step. The run found
   that the card dropped the recovery key once the Skish counted as locked, which is fixed. A
   restart, removing the lock, and locking again worked, and no file held the chat's canary. The
   CLI prompt needs a terminal, so the run skipped it.
7. **The lock dialog,** with the meter, the recovery key, and a third step for this device's
   unlock. **Built.**
   *Check:* `apps/web/test/lock-dialog.test.ts` tests the name of each device's unlock and the
   checks of a new passcode. Then `verify-skishes` on 2026-12-21, at `localhost` with Chrome's
   virtual authenticator from one DevTools session: the meter said "2 more characters" and then
   **Weak** with the warning, a second copy that did not match was refused, **Next** on the
   recovery key waited for the box, Escape did nothing after the lock, the third step asked
   "Open Journal with Touch ID on this Mac?", **Use Touch ID** added a passkey labeled Mac, and
   after a reload the passkey opened the Skish. At `127.0.0.1`, the **Private Skish** card's dialog
   rated a four-word passcode **Strong**, with no device key, and its third step said that Face ID
   and Touch ID need the HTTPS address. The run found three bugs, all fixed: the dialog's form
   inside New Skish's form reloaded the page, Escape after the lock closed New Skish and the
   dialog with it because focus had left the dialog, and the dialog lost the Skish's accent.
8. **Manage,** with the summary line in settings, a new passcode, a new recovery key, passkeys,
   and the passkey first on the lock screen. **Built.**
   *Check:* `apps/web/test/lock-dialog.test.ts` tests the lock screen's button for each device.
   Then `verify-skishes` on 2026-12-21, at `localhost` with Chrome's virtual authenticator from one
   DevTools session: the settings line said **Weak passcode** and "No passkeys". In **Manage**, a
   wrong current passcode was refused, the right one changed the passcode to a **Strong** one, and
   the first recovery key changed it again. A new recovery key asked for the passcode, stayed on
   screen through Escape until its box was checked, and the old key then failed. Escape went from
   a form back to the rows and then closed the dialog. **Use Touch ID** added a passkey labeled
   Mac, and the line then said "Passkeys: Mac". After a lock and a reload, the lock screen showed
   **Unlock with Touch ID** with no passcode box, **Use the passcode instead** showed the box and
   the passcode opened the Skish, and the passkey opened it after the next lock. **Remove Mac**
   removed the passkey, **Remove the lock** with the passcode unlocked the Skish, and
   `vault_locks` and `vault_passkeys` were then empty. The run found two problems, both fixed: the
   strength pill wrapped badly in the narrow card, and a settings page opened while its Skish was
   locked showed an error toast, because the app asked for the Skish's MCP grants before it knew
   that the Skish was locked.

9. **One private space,** which replaces the lock on each Skish from slices 6 to 8. **Built.**
   *Check:* `vault.test.ts`, `unlock.test.ts`, `passkey.test.ts`, and `lock-existing.test.ts` in `apps/server/test`,
   and `apps/web/test/private-space.test.ts`. Then `verify-skishes` on 2026-12-24 with the fake provider: the setup, a wrong
   passcode, the recovery key from the lock screen, a new private Skish, moving one out and in again, leaving, and the
   address of a private Skish while the space was locked, on a desktop and a phone, in light and dark. No file held the
   chat's canary while the Skish was in the space. A data folder from the build before this one, with a private
   Skish in it, started with that Skish in the trash and its other Skish in place.

10. **Files in the vault. Built.**
   *Check:* `apps/server/test/chatgpt.test.ts` runs each file tool on a vault and tests the limits, `vault.test.ts` tests that the
   files are encrypted across a restart and need an unlock, and `lock-existing.test.ts` tests moves in both directions and moves that
   stopped halfway. Then `verify-skishes` on 2026-12-29 with a scripted model at an endpoint: it wrote and edited a journal entry, its
   shell command was refused, **Artifacts** showed the entry, also after a restart, and no file under the data folder held its
   words. A Skish with a file in its workspace moved in, and the journal moved out to a plain workspace.

**Out of scope for now:** commands for private Skishes, more than one space for a person, and locking single threads.

### Product backlog

These ideas have no assigned slice or release date.

- **Editing and uploading in the workspace browser** (editing text, Markdown, and YAML
  files in place, uploading files, and renaming or moving them). The read-only
  **Workspace browser** under a Skish's Artifacts page is built.
- **Sub-tasks and agent-to-agent collaboration** (studying how harnesses and hosts such
  as T3 Code orchestrate sub-tasks; letting agents coordinate with one another and join
  group threads in both thread mode and single-stream mode).
- **Custom agent voices** made from a short recording, with Pocket TTS's voice copying.
  See the [open question](open-questions.md#how-should-people-make-a-custom-voice-from-their-own-recording).
- **Tidying while asleep**: give the **Asleep** avatar state real work, such as tidying an
  agent's memory or summarizing old threads the first time it falls asleep, so that the look
  matches something true. Today it is only a look (see [avatars.md](avatars.md)). It would run
  model calls that no one asked for, so it needs the same care as other background work.
- **Memory v2 and consolidation** (a larger memory system with benchmarks, periodic
  consolidation and review of older memories, and importing memories from other assistants;
  see [memory.md](memory.md)).
- **Timing in Settings → Usage**: answer and model times per provider, using the stats
  recorded in `skishes.db`. Tokens and runs are [there already](#usage).
- **Google Drive integration** (opt-in read and approval-gated write tools per agent,
  reusing the Google OAuth client from Gmail and Calendar).
- **Copy conversation** (a one-click Markdown export from the thread header or menu for
  sharing and debugging).
- **An Expo app and more plugins.**

## Known gaps

- On macOS, a host command with networking on and nothing blocked runs without a sandbox, so a process that
  it moves to a new session (such as with `setsid` or a daemon) can outlive it. Sandboxed
  commands, offline host commands, and scheduled scripts do not have this gap.
- Scheduled scripts see only their workspace, so a script cannot read an agent's granted
  folders, such as a sync client's health file.
- Claude Subscription needs Claude Code on the host. Setup on a fresh headless server
  still needs testing.

## Out of scope

- Windows.
- Multi-tenant hosting beyond one household.

## Footprint targets

| Measure | Target |
|---|---|
| Compiled binary | under 100 MB |
| Host memory at idle | under 100 MB |
| Web app, gzipped | under 200 KB |

These are targets. Measure them at the end of each slice.

Measured after slice 1a (macOS arm64, Bun 1.4.5):

| Measure | Result |
|---|---|
| Compiled binary | 90 MB, nearly all of it the Bun runtime |
| Host memory at idle | 24 MB |
| Web app, gzipped | 99 KB of JavaScript and 3 KB of CSS |

Measured on 2026-12-15 with `bun run baseline` (macOS arm64, Bun 1.4.5). The JSON files are in
`docs/research/`: [main before the split](research/baseline-61a4d73.json) and
[after it](research/baseline-7e4a4eb.json).

| Measure | Main (61a4d73) | After the split (7e4a4eb) |
|---|---|---|
| Compiled binary | 88.4 MiB | 88.4 MiB |
| Startup to `/api/health` | 84 ms | 84 ms |
| Host memory at idle | 53.5 MiB | 53.4 MiB |
| Web app first load, gzipped | 313.9 KiB | 275.2 KiB, and 47.2 KiB that views load when they open |
| `bun run test` | 19.5 s | 19.8 s |

The web app is still over its target. See
[the open question](open-questions.md#should-the-composer-and-markdown-load-after-the-first-screen).
