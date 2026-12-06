# Agents

An agent is a folder with instructions, settings, and a workspace. Every conversation
belongs to one agent. Staf makes no agent by itself: the first time a person opens the
web app with no agents, a short walkthrough makes their first one from a name and a line
about what it should help with.

## Where agents live

```
~/.staf/people/<person-id>/agents/<agent-id>/
├─ agent.json      settings (you edit this; the agent cannot)
├─ AGENTS.md       instructions (you edit this; the agent cannot)
├─ workspace/      the agent's working folder
└─ home/           the agent's home folder, on Staf's own loop only
```

Each person in the household has their own agents. The owner's person ID is `default`.
The agent ID is the folder name. It uses lowercase letters, digits, and dashes, such as
`travel` or `kids-homework`.

**The workspace** is where the harness runs. The agent can create, edit, and run files
there: notes, scripts, skills, and outputs such as reports. Files that the agent makes
stay there between conversations.

**The home folder** is used only by Staf's own agent loop (`chatgpt`). It is the
agent's `$HOME` and `~/`, so packages that the agent installs, such as a Python virtual
environment or `pip install --user` packages, stay there between conversations. The
agent's commands cannot see your own home folder or Staf's data.

When you send attachments, Staf puts the files together in a new
`workspace/attachments-<id>/` folder and gives the agent their paths. If a
copy fails, you can retry with the same uploads. On a separately mounted
workspace, the files appear directly in the workspace with an `upload-` prefix.

**`agent.json` and `AGENTS.md` sit outside the workspace on purpose.** The harness sandbox
only lets the agent write to its workspace, so a prompt injection in an email or a web
page cannot make the agent grant itself more access or rewrite its own instructions.

## Settings

`agent.json` holds one JSON object. Every field is optional; missing fields use the
defaults shown.

| Field | Default | Meaning |
|---|---|---|
| `name` | `"Staf"` | The name shown for the agent. |
| `harness` | `"codex"` | The default harness for new conversations: `codex`, `antigravity`, `claude`, or `chatgpt`. See below. |
| `model` | `null` | The default model, such as `"gpt-6.2-sol"`, `"sonnet"`, or `"gemini-4-neon"`, or `null` for the harness's default. |
| `effort` | `null` | The default reasoning level, such as `"low"` or `"high"`, or `null` for the model's default. A level that the model does not offer is ignored. |
| `fast` | `false` | Whether to use the harness's fast mode. It costs more; see below. |
| `network` | `true` | Whether commands that the agent runs can reach the network. Web search works either way. |
| `harnessApps` | `[]` | Apps that come with the harness account, by name or ID. See below. |
| `writableFolders` | `[]` | Extra folders that the agent may write to, as absolute paths or paths starting with `~/`. |
| `memory` | `{ notesLimit: 2200, profileLimit: 1375, nudgeInterval: 10 }` | Character limits for the agent's **About you** (`profile`) and **Agent notes** (`notes`) memory blocks, and how often (in person messages; `0` turns it off) Staf reminds the agent to consider saving memory. Editable in the agent panel's **Memory** tab or with `staf memory limits`. |
| `tools` | `{}` | Per-agent overrides for built-in Staf tools (`attach_file`, `memory`, `conversation_search`, `scheduled_tasks`, `request_secret`, `integration_setup`, `gmail_read`, `gmail_write`, `calendar_read`, `calendar_write`). The `conversation_search` key covers two tools: `conversation_search`, which searches the agent's threads, and `read_thread`, which reads one of them. The Gmail and Google Calendar tools start disabled and need that service on the person's Google connection (see [Google Calendar](#google-calendar)). All other built-in tools start enabled. Set a key to `false` to restrict it, or use the agent panel's **Tools** tab. |

If `agent.json` has a problem, Staf refuses to start a conversation with that agent and
says what is wrong.

### Harnesses

| `harness` | Runs | Sign-in |
|---|---|---|
| `codex` | ChatGPT through `codex app-server` | Staf's own: `staf login codex` |
| `antigravity` | Gemini through `agy acp` | Your Antigravity sign-in (run `agy` once) |
| `claude` | Claude through `claude -p` | Your Claude Code sign-in (run `claude` once) |
| `claude-subscription` | **Claude Subscription** through Staf's own agent loop. **Experimental.** | Your Claude Code sign-in (run `claude auth login` on the host) |
| `chatgpt` | ChatGPT through Staf's own agent loop. **Experimental.** It runs commands and works with files in Staf's sandbox and can use the Staf tools that you enable for the agent. | Staf's own: **Settings → Providers** or `staf login chatgpt` |

The **Tools** tab controls Staf tools for both **ChatGPT (Staf)** and external harnesses.
When a tool needs approval or private input, Staf shows a card in the conversation and
pauses the answer until you respond.

**Claude Subscription** requires Claude Code 2.1.337 or newer on the Staf host. Run
`claude auth login` as the user who runs Staf, then check **Settings → Providers**.
Pick **Claude Subscription** once it shows **Ready**. Claude Code uses your plan, and
Staf runs the tools and keeps the conversation history. Any extra usage that you enable
is billed according to your Claude plan.

The model picker offers providers that are ready for the current chat or task. It also
shows the provider that is already selected. When you sign in to **ChatGPT (Staf)**,
Staf moves existing Codex agents, conversations, and scheduled tasks to **ChatGPT (Staf)**
and uses it for new agents by default. If you are already signed in when you update,
the switch happens when Staf starts. Any Codex answer that is in progress finishes first.
Staf keeps the conversation history and schedule, and uses the new provider's default
model, reasoning level, and speed. The old Codex setup is available in **Settings → Providers**
until you sign in to **ChatGPT (Staf)**.

The signed-in host owner can set up **OpenAI API**, **Anthropic API**, **OpenRouter**,
and **Local model** under **Settings → Providers**. Open **Other providers** to find a
provider that needs setup. For a local model, enter the OpenAI-compatible server URL
as seen from the Staf host, such as `http://127.0.0.1:11434/v1` for Ollama on that host.
You can enter a default model ID when the server does not list models. Enable tool
calls for a local server only when its models support them. The local provider sends
text to the server. Staf saves API keys on the host and uses them only for provider
requests.

**ChatGPT (Staf)** uses Exa to search the web and read public pages. Staf sends the search
queries and page URLs to Exa. The tools work even when the agent's command sandbox is
offline. The free service works without a key. To use your Exa plan's limits, save an
API key as `exa.api_key` under **Settings → Secrets** in the host owner's account.

Attach a PNG, JPEG, WebP, or non-animated GIF in the composer to ask **ChatGPT (Staf)**
about the image itself. Each model request includes up to eight images and 20 MiB of image
data, with newer uploads first. The original files stay in the conversation.

When the conversation nears the model's context limit, **ChatGPT (Staf)** condenses the
earlier context that it receives. You can still read the full conversation in Staf.

The harnesses do not support every setting in the same way:

| Setting | Codex | Antigravity | Claude |
|---|---|---|---|
| `network` | Yes | **No**: commands never reach the network. Its own web search still works. | Yes |
| `harnessApps` | Yes | Not applicable | Not applicable |
| `writableFolders` | Yes | **No**: the agent can write only to its workspace, and the answer shows a note. | Yes |

In every harness, commands run in the harness's sandbox, file changes outside the
workspace and the writable folders are refused, and the agent's own instructions come
from `AGENTS.md`. Staf keeps the person's own setup for each harness (global
instructions, hooks, skills, plugins, and MCP servers) out of Staf runs.

Claude Code runs with restricted file tools and a required shell sandbox.
Claude can use its workspace and the folders you grant in `writableFolders`.
Staf explicitly protects its data directory even when you set a custom
`STAF_HOME`. Claude Code also restricts reads of home directories and mounted
volumes while allowing the system files its commands need. Use directory
names without wildcard characters so Claude treats each grant as a literal
path. [Claude Code sandboxing](https://code.claude.com/docs/en/sandboxing#filesystem-isolation)

When Staf refuses a step on Antigravity, Antigravity ends the answer there. The answer
then says which step Staf refused.

### Harness apps

The ChatGPT account that Codex signs in with can have apps connected to it, such as
Gmail, Google Drive, or Expedia. **Staf turns all of them off by default.** These apps
belong to the account, not to a person in Staf, so they would give every agent, including
a second person's, access to the account owner's mail and files. Staf also cannot put its own
approvals in front of them.

To allow some of them for one agent:

1. Run `staf apps` to list the connected apps. The first run can take a minute.
2. Add the names to `harnessApps`, for example `["Expedia"]`.

Allowed apps cannot take actions that the app marks as destructive, such as sending or
deleting. Searching and reading still work. If a name does not match a connected app,
the answer shows a "Skipped the app" step, and the conversation continues without it.

Codex's computer use, browser use, and plugin features are always off in Staf. For
Claude, Staf allows only these built-in tools: Bash, Read, Edit, Write, WebSearch,
WebFetch, and Skill. Claude account features such as publishing pages, remote triggers,
and push notifications are off.

### Writable folders

A folder in `writableFolders` must exist, and it cannot be Staf's data folder, a folder
inside it, or a folder that contains it. Use this for an agent that maintains files
somewhere else, such as a builder agent that edits a project:

```json
{
  "name": "Builder",
  "writableFolders": ["~/projects/Staf"]
}
```

## Examples

A travel agent that can search Expedia:

```json
{
  "name": "Travel",
  "harnessApps": ["Expedia"]
}
```

An agent that only answers from the web, with no network access for its own commands:

```json
{
  "name": "Researcher",
  "network": false
}
```

A Gemini agent that thinks less, for faster answers:

```json
{
  "name": "Gemini",
  "harness": "antigravity",
  "model": "gemini-4-neon",
  "effort": "low"
}
```

## Google Calendar

An agent can read a person's Google Calendar and propose changes to it. Each change waits
for the person's approval, like a Gmail send. Calendar uses the same Google connection
and the same Google Cloud OAuth client as Gmail. It is off for every agent until a person
allows it.

**Set it up once per person:**

1. In the Google Cloud project that holds your OAuth client, open **APIs & Services →
   Library** and enable the **Google Calendar API**. (Gmail needs the **Gmail API**.) A new
   project also needs the OAuth client and test users, as **Settings → Integrations**
   explains under "How to create your Google Cloud OAuth credentials".
2. Open **Settings → Integrations**. On the **Google** card, click **Connect Google
   Calendar**, or **Add Google Calendar** when Gmail is already connected. Google asks for
   consent once more and keeps Gmail.
3. Under **Google Calendar**, check **Read** and, if you want, **Propose changes** for each
   agent that should use your calendar. The agent's **Tools** tab has the same switches.

You can also ask an agent in chat to connect Google Calendar. It calls
`gmail_start_connect` with the service `calendar` and gives you the sign-in link.

**Tools:**

| Permission | Tools | What happens |
|---|---|---|
| **Read** (`calendar_read`) | `calendar_list_calendars`, `calendar_list_events`, `calendar_get_event` | Lists calendars, lists events in a time range (the next 7 days by default) with an optional text search, and reads one event. Event text comes back marked as untrusted, because other people write event titles and notes. |
| **Propose changes** (`calendar_write`) | `calendar_create_event`, `calendar_update_event`, `calendar_delete_event` | Shows an approval card with the event's title, its time in plain words, the calendar, and the guests. Staf changes the calendar only after you click **Approve**. |

Google emails an event's guests only when the agent asks to notify them and the approval
card says **Notify guests: Yes**. Otherwise Staf tells Google not to send updates.

A scheduled task's script can read the calendar with `staf tool calendar_list_events`
when its agent has **Read**. Scripts cannot propose changes, because nobody is there to
approve them. Disconnecting Google in **Settings → Integrations** stops Calendar and Gmail
for every agent.

## Discord and Slack

An agent can have its own Discord bot, its own Slack app, or both, so that you can talk to
it in a direct message. Nothing is connected by default. Each bot is an app that you create
by hand, and it belongs to one person and one agent. Open the agent's window from the
sidebar and choose **Connections**. Each card shows these steps too.

Staf opens its own connections to Discord and Slack, so the host needs no public address,
port forwarding, or webhook.

### Set up a Discord bot

1. Open the [Discord Developer Portal](https://discord.com/developers/applications), click
   **New Application**, and name it after the agent.
2. On the **Bot** page, click **Reset Token** and copy the token. Leave **Presence Intent**,
   **Server Members Intent**, and **Message Content Intent** off. Staf asks only for the
   `DIRECT_MESSAGES` Gateway intent, and Discord sends a bot the text of its direct messages
   without the privileged Message Content intent.
3. On the **Installation** page, keep **Guild Install** with the scopes `bot` and
   `applications.commands`. The bot needs no server permissions. Open the install link and
   add the bot to a server that you are in. A private server of your own works. Discord
   lets you message a bot only when you share a server with it.
4. In Staf, paste the token under **Discord** and click **Connect Discord**.
5. In Discord, open the bot from the server's member list, click **Message**, and send it the
   one-time code that the card shows, such as `link-ab3cd4ef5g`.

### Set up a Slack app

1. Open [Slack apps](https://api.slack.com/apps), click **Create New App → From scratch**,
   name it after the agent, and pick your workspace.
2. Under **Socket Mode**, turn on **Enable Socket Mode**. Create an app-level token with the
   `connections:write` scope and copy it. It starts with `xapp-`.
3. Under **OAuth & Permissions → Bot Token Scopes**, add `chat:write` (to answer),
   `im:history` (to read your direct messages), `im:write` (to open a direct message for
   scheduled results), and `files:read` (to read files that you send).
4. Under **Event Subscriptions**, turn events on and add the bot event `message.im`. Socket
   Mode needs no request URL.
5. Under **Interactivity & Shortcuts**, turn interactivity on, so that the **Approve** and
   **Reject** buttons work.
6. Under **App Home**, turn on the **Messages Tab** and check **Allow users to send Slash
   commands and messages from the messages tab**.
7. Click **Install App**, install it to the workspace, and copy the **Bot User OAuth Token**.
   It starts with `xoxb-`.
8. In Staf, paste both tokens under **Slack** and click **Connect Slack**.
9. In Slack, open the app under **Apps** and send it the one-time code that the card shows.

### Who can talk to the bot

A bot answers only the account that sent it the link code. Until then, it answers nobody.
It ignores messages and button presses from anyone else, and Staf's log records the other
person's user ID but never what they wrote. **Link another account** forgets the linked
account and shows a new code.

Staf keeps the tokens in `~/.staf/secrets.json`, under your own person, and never in the
database. **Replace tokens** saves new ones, and **Disconnect** removes the connection and
its tokens. Turning a bot off keeps its settings and closes its connection. Deleting the
agent or removing the person disconnects their bots too.

### Conversations

- **Slack:** a new direct message starts a new Staf thread, and the answer arrives in that
  message's Slack thread. A reply in the Slack thread continues the same Staf thread.
- **Discord:** direct messages have no threads. A plain message continues the latest Staf
  thread in that direct message. Type `/new` to start a fresh one. Reply to an earlier answer
  to continue that answer's thread.
- Threads that start in a bot appear in the web app like any other thread, with a small
  chat mark, so you can read the steps or continue them in Staf.
- The answer appears as one message that Staf edits while the agent works, at most every
  1.5 seconds, which stays inside Discord's and Slack's rate limits. The last edit adds a
  short step line, such as "Searched the web · 4 steps". An answer that is longer than
  Discord's 2,000 characters, or about 3,900 on Slack, continues in more messages.
- Images and files that you send become attachments in the Staf thread, and the agent can
  read them. Files must be 25 MB or smaller.
- While the agent is still answering, a new message in the same conversation gets a note to
  wait. Staf does not queue it.
- **Planned:** files that the agent sends with `attach_file` appear in the web app only. They
  do not reach Discord or Slack yet.

### Approvals and scheduled results

When the agent asks for approval during a bot conversation, such as a Google Calendar
change, the card arrives in the conversation with **Approve** and **Reject** buttons and
in the web app. Answering in either place settles both, and the bot's card changes to
"Approved" or "Rejected". A request for a secret still needs the web app, and the bot says
so.

**Send scheduled task results to Discord** (or Slack) also sends each of the agent's finished
scheduled tasks to the bot's direct message. It is off by default, because Staf stays quiet
until you ask. On Discord, reply to the result to continue its thread. On Slack, reply in its
thread.

## Creating and editing agents

Click `+` next to the **Agents** heading in the left sidebar to create an agent, or click
the edit button on an agent row to open its agent panel. There you can change an agent's name,
default provider, model, reasoning level, fast mode, and instructions. Staf names the
folder after the agent, for example `morning-paper` for "Morning Paper".

In the agent's **Profile**, open **Access** to change **Internet for commands**. Sign in to
Staf to use the switch. Changes apply when you save the profile and start the next answer.
New agents have networking on by default. Web search works with command networking off.

For Staf's own agent loop, sandboxed commands use the proxy for HTTP and HTTPS. The
proxy allows public destinations. A host owner can [grant access to a specific
private service or grant full command access](deployment.md#command-network-access).

The host owner can set `network`, `writableFolders`, and `harnessApps` in `agent.json`.
Use that file to change extra writable folders and account apps.

You can also create an agent by hand:

```sh
mkdir -p ~/.staf/people/default/agents/travel
echo '{ "name": "Travel", "harnessApps": ["Expedia"] }' > ~/.staf/people/default/agents/travel/agent.json
echo "You help plan trips. Prefer refundable options." > ~/.staf/people/default/agents/travel/AGENTS.md
staf ask --agent travel "Find a hotel in Lisbon for December 12."
```

Staf creates the `workspace/` folder the first time the agent runs. Changes to
`agent.json` and `AGENTS.md` apply to the next message; you do not need to restart Staf.

**Deleting an agent** deletes its conversations and scheduled tasks, including the
harnesses' copies, and moves its folder, with its workspace, to `~/.staf/trash/agents/`.
Any agent can be deleted. Deleting a person's last agent opens the first-run walkthrough
again.

## Scheduled tasks

Open an agent's panel from the sidebar and switch to the **Scheduled tasks** tab to create,
edit, pause, delete, or run scheduled tasks for that agent. A task can run daily (or on
chosen weekdays) at a local time of day, on a fixed minute or hour interval, or once at a
chosen date and time.

A scheduled run keeps its steps in a thread marked with a clock icon. When the run
reports, the agent's feed shows a card with the report, **Open run**, which opens the run's
thread, and **Settle**. A run that failed shows a warning card instead. Run threads appear
in the agent's **Threads** tab, and among its open threads in the sidebar only while they
wait for you. Turn on **Report only when needed**
to let the agent finish quietly. See [scheduled reports](automations.md#report-only-when-needed)
for the setup.

Scheduled tasks with a prompt run on ChatGPT (Codex) or Claude. Fast mode starts off
on scheduled tasks.

## Picking an agent and choosing a provider or model

Each agent has one ongoing conversation, its feed, and every other conversation is a
thread under the agent. The left sidebar lists your agents like chats. On phones, open the
menu button in the top-left corner to reach the same sidebar.

- **Pick an agent** in the sidebar to open its feed. Each agent row shows the latest message in
  its feed, with "You:" in front when you wrote it, and the time. An agent whose feed is
  still empty shows its newest thread's title instead. An amber
  dot means that one of the agent's conversations waits for you, such as an approval. A
  blue dot means that one has memory proposals to review. Click `+` next to the **Agents**
  heading to create an agent, or click the edit icon on an agent row to open its agent panel.
- **Read the feed.** The feed is a chat with the agent. It also shows a card for each
  scheduled report, and a one-line notice when you start a new thread from Discord or Slack.
  The notice links to that thread.
- **Keep a long feed going.** When the model's memory of the feed fills up, Staf writes a
  summary and starts a fresh session from it and the most recent messages. The feed shows
  an **Earlier messages summarized** divider there. Click it to read the summary. Every
  message stays in the feed. To do this sooner, choose **Start fresh** from the ⋯ button in
  the feed's header. The host owner turns this on or off, and sets when it happens, under
  **Settings → Conversations**. It works on the providers of Staf's own loop. Codex and
  Claude Code compact inside their own sessions, so on those only **Start fresh** applies.
- **See the agent's threads.** The current agent's open threads sit under its row, newest
  first, with up to eight of them. **All threads** opens the agent's **Threads** tab, which
  lists every thread, open and settled, with where each one started. Its search box finds
  threads by title. The agent's header switches between the **Feed** and **Threads** tabs.
- **Start a new thread** with the current agent with the pen icon at the top of the
  sidebar, or with the message box in the **Threads** tab. A new thread starts empty and
  leaves nothing in the feed. In a thread, the button next to its title goes back to the
  agent's feed.
- **Rename, settle, or delete a thread** from its ⋯ button, which shows when you point at
  the row or move to it with the keyboard. On a touch screen, press and hold the row
  instead. **Settle** takes the thread out of the sidebar, and **Move back to open**, in the
  **Threads** tab, puts it back. To rename, enter a title and choose **Save**. The
  conversation stays in the same place in the list.
- **Open Settings or sign out** from your name at the bottom of the sidebar.

The pill under the message box shows the model or provider, and the reasoning level and
fast mode when they are set, such as "Opus 5.5 · High · Fast". Its menu picks the
provider, model, reasoning level, and fast mode for this conversation, and shows only the
levels and the fast mode that the chosen model offers.

A new thread starts with the provider, model, and level that were last picked for the agent
in this browser, or with the agent's defaults before anything is picked. Fast mode does
not carry over, so that a forgotten switch cannot keep costing. Saving the agent in its
panel resets the choice to the new defaults.

During a conversation:

- **Another model, level, or fast setting on the same provider** applies from the next
  message.
- **Another provider** starts a new session on that provider. Staf passes it the earlier
  questions and answers as text, but not the details of earlier steps, such as command
  output. A divider in the conversation marks the switch.

In the terminal, `staf ask` and `staf chat` take `--harness`, `--model`, `--effort`, and
`--fast` or `--no-fast`:

```sh
staf ask --harness claude --model haiku --effort low "Summarize today's weather in Lisbon."
staf ask --harness claude-subscription --model sonnet "List the files in my workspace."
staf ask --thread <id> --model gpt-6.2-astra "Now in two sentences."
```

Model IDs come from each harness, and the agent panel and model menu list them:

- **ChatGPT** lists its models and the levels of each, from `low` to `ultra`.
- **Claude** lists aliases such as `opus` (the newest Opus) and full model IDs such as
  `claude-opus-4-8`. An alias moves to the next model when Anthropic releases one.
- **Claude Subscription** offers the Sonnet, Opus, and Haiku aliases. Sonnet is the
  default, and fast mode is off.
- **Gemini** lists each level as a separate model, such as `gemini-4-neon-high`. Staf
  shows one model, `gemini-4-neon`, with its levels, and asks Antigravity for the matching
  one.

### Fast mode costs more

| Provider | Fast mode | Cost |
|---|---|---|
| ChatGPT | Codex's "Fast" service tier, 1.5–2× faster | Uses more of the ChatGPT plan's limits on most models |
| Claude | Claude Code's fast mode, on Opus and Fable models | **Billed to usage credits on top of the Claude plan**, so it costs money |
| Gemini | None | |

Fast mode is off unless an agent or a conversation turns it on. Staf shows what it costs
next to the switch.

## What Staf adds to the instructions

Each run gets Staf's own short guidance first (answer first, use Markdown, the current
date and time zone), then the agent's `AGENTS.md`.
