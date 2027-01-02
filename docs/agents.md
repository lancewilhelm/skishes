# Agents

An agent is a folder with instructions, settings, and a workspace. Every conversation
belongs to one agent. Skishes makes no agent by itself: the first time a person opens the
web app with no agents, a short walkthrough makes their first one from a name and a line
about what it should help with.

## Where agents live

```
~/.skishes/people/<person-id>/agents/<agent-id>/
├─ agent.json      settings (outside the sandbox; edited in Skishes or via `update_my_profile`)
├─ AGENTS.md       instructions (outside the sandbox; edited in Skishes or via `update_my_profile`)
├─ avatar.png      the agent's picture, when its avatar is one (or .jpg, .webp, .gif)
├─ workspace/      the agent's working folder
└─ home/           the agent's home folder

~/.skishes/people/<person-id>/skills/<name>/
└─ SKILL.md        one of the person's skills, with any scripts and notes beside it
```

Each person in the household has their own agents. The owner's person ID is `default`.
The agent ID is the folder name. It uses lowercase letters, digits, and dashes, such as
`travel` or `kids-homework`.

**The workspace** is where the agent works. The agent can create, edit, and run files
there: notes, scripts, and outputs such as reports. Files that the agent makes
stay there between conversations.

**See what the agent made.** Open the agent's settings, choose **Artifacts**, and
then **Workspace**. Open folders to move down, and use the breadcrumbs or **Up one
folder** to move back. Each entry shows its size and when it last changed. Files whose
names start with a dot stay hidden until you tick **Show hidden**. The search box finds
file and folder names anywhere in the workspace. Select a file to preview it: text, code,
JSON, YAML, Markdown, images, PDFs, and HTML pages show in place. Larger text files (over
512 KB) and other kinds of files get a **Download** button. You can download or delete any
file from its preview. Editing, uploading, renaming, and moving files are **Planned**.

**The home folder** is the
agent's `$HOME` and `~/`, so packages that the agent installs, such as a Python virtual
environment or `pip install --user` packages, stay there between conversations. The
agent's commands cannot see your own home folder or Skishes' data.

When you send attachments, Skishes puts the files together in a new
`workspace/attachments-<id>/` folder and gives the agent their paths. If a
copy fails, you can retry with the same uploads. On a separately mounted
workspace, the files appear directly in the workspace with an `upload-` prefix.

**Tables in replies.** When a table is wider than the reply, scroll sideways within
the table to see the remaining columns. On a phone, look for **Swipe to see more**
below the table.

**Widgets.** Ask an agent for something interactive, such as a chart, a filterable
table, or a calculator. The agent writes one self-contained HTML file and attaches it
with `attach_file`, and the web app shows the page inside the reply. The page runs in a
sandbox. It cannot load anything from the network, read your Skishes session, or call
Skishes' API, so it uses only the data that the agent wrote into it. The page sits on the
reply with no border, in Skishes' colors. Point at it to show buttons that open it in a new
tab or download the file. The CLI and messaging apps show the reply text instead.

**Reactions.** Point at an answer or a scheduled report card, or press and hold it on a
touch screen, to react. The quick row has common emoji and the ones that you used last, and its plus
button opens all of them, with a search box. You can add several reactions to one message. They
show in a line under it, and choosing one of yours again removes it. The agent does not answer a reaction. It sees your new reactions with your next message,
and it may save a pattern that it notices in them to memory. The agent can react to your
message too, with the `react` tool, and its emoji appears under your message. When a reaction says everything, such as for thanks, the agent may
send no text at all.

**Custom emoji.** Add your own in **Settings → Emoji**, or with **Add emoji** in the picker. Download
a picture from a site such as Slackmojis, choose the file, and check the name. Then say what it
means, such as "Sarcastic approval, when something went badly" for a thumbs-up kid. Your agents
cannot see the picture, so the name and the meaning tell them what you mean when you react with it,
and when to use it themselves. Everyone on the host shares the same custom emoji.
Agents are told to use them only as reactions, but if an answer contains a name such as
`:party-parrot:`, you see the picture there too. You can also type a name in your own message. One
emoji alone on its line of an answer, or as your whole message, is large.

**Pages.** Ask an agent to build a page you can keep, such as a budget calculator. It
appears as a thumbnail in the agent's **Pages** tab, next to **Feed** and **Threads**.
A page is a full app, so the agent can give it its own layout and as much detail as it needs.
On your phone, open **All pages** at the top of the list to see pages across agents. Select a thumbnail to use
the page, or ask your agent to share the page in chat and select its preview card.

Open the menu beside a page in **Pages** to **Rename** or **Delete** it. Rename changes the
name in Skishes and keeps the link, records, and version history. Confirm Delete to remove the
page and its saved records and versions. Skishes keeps the chat and source file in the agent's
workspace. To use the source again, ask the agent to create a page in a new folder.

Ask the agent for changes. The open page reloads when its turn ends. Skishes saves a version
after each change. **History** lists those versions. You can open an old version and
restore it. A restore saves a new version, so you can undo it too.

Three buttons in the header work on an open page:

- **Chat** opens the page's conversation with the agent. The thread also shows under **Threads**.
- **Source** opens the HTML for editing. **Save** creates a version under your name.
  If the agent changed the page while you were editing, Skishes keeps your text so that you
  can copy it and reopen the source.
- **History** lists the versions.

**Page data.** A page keeps its data, such as a Kanban board's cards, in records that Skishes
stores rather than in the page. The page loads and saves them as you use it, and the agent
reads and changes the same records with its **Page data** tools. You can drag a card and
then ask the agent "what's in Doing?", or ask it to move a card, and the open board updates
right away. A scheduled task can fill an app's records too. Restoring an old version of
the page keeps today's data. While you view an old version from **History**, the app can
read its data but not change it.

A widget in a reply has a **Keep as app** button. It copies the page into a new app on
that agent and opens it.

**`agent.json` and `AGENTS.md` sit outside the workspace on purpose.** Skishes'
file tools and command sandbox prevent direct file edits to these files so that an agent
cannot corrupt its JSON settings or add host folders to `writableFolders` or
`readOnlyFolders`. When an agent
has the **Edit own profile** (`self_profile`) tool enabled, it can read and update its
profile safely through `get_my_profile` and `update_my_profile`.

## Settings

`agent.json` holds one JSON object. Every field is optional; missing fields use the
defaults shown.

| Field | Default | Meaning |
|---|---|---|
| `name` | `"Skishes"` | The name shown for the agent. |
| `avatar` | a random bot | How the agent looks: `{ "kind": "bot", "shape": "egg", "color": "aurora" }` (add `"mouth": true` for a smile, and `"style": "gummy"` for shading instead of the default flat silhouette), `{ "kind": "letters", "text": "MP", "color": "#3f7cf0" }`, or `{ "kind": "image", "version": <n> }` after an upload. See [avatars.md](avatars.md) for the shapes and colors. Skishes writes a random bot when the field is missing, and ignores a broken one. |
| `voice` | `"alba"` | The voice that reads the agent's replies in a local voice call, such as `"george"`. The **Voice** section of the agent's settings lists every voice. Skishes uses Alba when the field is missing or names a voice that it does not offer. |
| `harness` | `"chatgpt"` | The default model provider for new conversations. See below. |
| `model` | `null` | The default model, such as `"gpt-6.2-sol"` or `"claude-sonnet-5-5"`. Use `null` for the provider's default. |
| `effort` | `null` | The default reasoning level, such as `"low"` or `"high"`, or `null` for the model's default. A level that the model does not offer is ignored. |
| `fast` | `false` | Whether to use the provider's fast mode. It costs more; see below. |
| `followsDefaultModel` | `false` | Whether the agent uses your default model from **Settings → Models** instead of the four fields above. Skishes writes `true` for a new agent, unless you pick its own model. |
| `contextWindow` | `null` | How many tokens the agent's model can hold, from 1,000 to 10,000,000, when the agent uses an OpenAI-compatible endpoint, such as a local model. Skishes uses it to decide when to summarize. Use `null` for the size from the endpoint's settings or its server. Other providers ignore it. It does not apply to a thread that was moved to another model. The agent's settings write it, and its own tools cannot change it. |
| `network` | `true` | Whether commands that the agent runs can reach the network. Web search works either way. |
| `builtInTools` | `{}` | The loop's own tools that are turned off for this agent: `{ "web": false, "shell": false, "files": false }`, each optional. `web` covers `web_search` and `web_fetch`, `shell` covers `terminal`, and `files` covers `read_file`, `write_file`, `patch`, and `search_files`. A missing key leaves that tool on. **Built-in tools** in the agent's **Tools** writes it, and only a signed-in person can change it. The agent's own tools cannot, so a model with weaker safeguards cannot turn its shell back on. An unknown key or a value other than `true` or `false` stops the agent with an error. |
| `writableFolders` | `[]` | Extra folders that the agent may write to, as absolute paths or paths starting with `~/`. |
| `readOnlyFolders` | `[]` | Extra folders that the agent may read but not change, written the same way. Only the host owner sets them, in this file. |
| `hostAccess` | none | The host owner's permission for the agent to run commands directly on the host. **Settings → Access** writes it, with a `level` (`"ask"` or `"full"`), `protectSkishes`, and the `allowed` private places. By hand, `true` means full access, including Skishes' own data. The agent's tools cannot change it, and a new agent never starts with it. |
| `taskPreauthorization` | none | The changes to its own scheduled tasks that the agent may make outside a chat without asking: `{ "pauseResume": true, "changeTime": true, "oneTime": true }`, each optional. The agent's **Tools → Scheduled tasks** writes it, and only a signed-in person can change it. See [When an agent changes its own tasks](automations.md#when-an-agent-changes-its-own-tasks). |
| `notifications` | none | Whether the agent sends notifications to your devices. Without it, a private Skish sends none and any other agent does. The **Notifications** switch in the agent's settings writes it, and its own tools cannot change it. |
| `skillPermission` | none | How much the agent may do with skills without asking: `"use"`, `"ask"`, `"own"`, or `"library"` (see [Skills](#skills)). Without it, the agent follows your choice in **Settings → Skills**. The agent's **Tools → Skills** writes it, and so does **Always allow** on an approval card. |
| `webPermission` | none | What the agent does before it opens a web address that it wrote itself, once the conversation has read outside content: `"ask"` shows a card, and `"allow"` opens it at once, also in scheduled runs. Without it, the agent follows your choice in **Settings → Defaults**. **Built-in tools** in the agent's **Tools** writes it, and so does **Always allow** on the card. |
| `newWorkAllowed` | none | `true` lets an agent with **Manage other Skishes** save tasks, prompts, and instructions for your other agents without a card, in a chat that has read outside content. New or changed scripts, new access, new agents, its own tasks and instructions, and scheduled runs still ask. **Tools → Manage other Skishes** writes it, and so does **Always allow** on the card. The agent's own tools cannot change it. |
| `locked` | none | `true` for a private Skish, whose conversations, memory, and instructions live in its encrypted `vault.bin` beside this file. Only Skishes sets it, when the person creates a private Skish, and no profile edit or tool can change it. A private Skish has no commands or tools that reach other Skishes. See [Private Skishes](spec.md#private-skishes). |
| `memory` | `{ notesLimit: 2200, nudgeInterval: 1 }` | The character limit of the agent's **Skish notes** (`notes`) memory block, and how often (in person messages; `0` turns it off) Skishes reminds the agent to consider saving memory. In a voice call, the reminder also tells the agent not to say that it is saving. The **About you** (`profile`) block belongs to the person and all of their agents share it, so its limit (4,000 by default) is not here: it is one setting per person, in **About you** on the **You** page or with `skishes memory limits --profile`. An older `profileLimit` in this file is ignored. Editable on the agent's **Memory** page (open its settings, then **Memory**) or with `skishes memory limits`. |
| `tools` | `{}` | Per-agent overrides for built-in Skishes tools (`attach_file`, `reactions`, `image_generation`, `memory`, `conversation_search`, `threads`, `scheduled_tasks`, `check_ins`, `app_records`, `request_secret`, `ask_questions`, `integration_setup`, `self_profile`, `agent_messaging`, `manage_agents`, `gmail_read`, `gmail_write`, `calendar_read`, `calendar_write`). The `reactions` key covers `react`, which lets the agent respond to your message in the Skishes app with an emoji, sometimes in place of a short reply such as thanks. The `image_generation` key covers `image_generate`, which generates and edits images with `gpt-image-2` using the host's signed-in ChatGPT subscription and appears to models only when ChatGPT is signed in. The `scheduled_tasks` key covers `list_scheduled_tasks`, `save_scheduled_task`, which creates a task without a `taskId` and changes one with it, and `delete_scheduled_task`. Their changes apply at once in a chat with you and wait for your approval elsewhere, unless `taskPreauthorization` allows them. In a chat that read outside content, such as an email, a new task and a changed prompt or script wait too. Scripts and earlier conversations that call the older `create_scheduled_task` and `update_scheduled_task` names still reach `save_scheduled_task`, and the same holds for the `fleet_` tools. The `conversation_search` key covers two tools: `conversation_search`, which searches the agent's threads, and `read_thread`, which reads one of them. The `threads` key covers `start_thread`, which starts a new thread with you when you ask for one, sends the first message there, and gives you a link. It works only when the agent answers you in the Skishes app. The `self_profile` key covers `get_my_profile` and `update_my_profile`, which let an agent inspect and edit its own profile in chat (and propose profile edits for approval during scheduled runs). In chat, it still asks you before it turns on a tool or Internet for commands, and before it changes its instructions in a conversation that read outside content. The `agent_messaging` key covers `list_coworkers`, `start_group`, which starts a group chat when you ask for one, `suggest_group`, which offers you one, and `message_agent`, which lets an agent message your other agents directly, in one ongoing conversation with each (supporting quiet `SKISHES_NO_REPLY` replies, `deliver: "user"` to post the reply in your chat with the contacted agent, parallel calls, surfaced approval cards, proposal-only memory writes on the contacted agent, and a matching notice on the recipient agent's feed). The `manage_agents` key starts disabled; when enabled, it gives an agent cross-agent profile tools (`list_agents`, `get_agent`, `create_agent`, `update_agent`), cross-agent scheduled-task tools (`fleet_list_tasks`, `fleet_save_task`, `fleet_delete_task`), and read-only fleet audit tools (`fleet_list_threads`, `fleet_search_conversations`, `fleet_read_thread`, `fleet_usage_summary`, `fleet_get_memory`) for your other agents (excluding `writableFolders`, agent deletion, and granting `manage_agents`). The Gmail and Google Calendar tools also start disabled and need that service on the person's Google connection (see [Google Calendar](#google-calendar)). All other built-in tools start enabled. Set a key to `false` to restrict it, or use **Tools** on the agent's settings page. The rarely used tools, such as the profile, coworker, image, secret, connection, skill-editing, and agent-management tools, load on request: the model sees a one-line list of these groups and loads one when it needs it, which keeps each request smaller. |

An agent can use `react` when replying to you in the Skishes app. The tool returns an error
during scheduled runs, inter-agent turns, and Discord or Slack conversations.

If `agent.json` has a problem, Skishes refuses to start a conversation with that agent and
says what is wrong.

### Temporary chats

To talk with a Skish without keeping the conversation, open a new thread and turn on
**Temporary** under the message box before you send the first message. The header turns to
soft diagonal stripes in the Skish's color as soon as you turn it on, and its title says
**Temporary chat**. On wider screens it also says **Deleted when you leave · nothing is saved**.

- **What it knows.** The Skish reads its memory as usual, so it still knows you. It saves
  nothing new to memory, and it cannot schedule tasks, message your other Skishes, or start
  threads or groups from a temporary chat. Ask in a normal chat for those.
- **When it goes.** Skishes deletes the chat, its attachments, and Skishes' copies of those
  attachments in the Skish's workspace when you open anything else, start a new chat, or close
  or reload the page. If a page closes without telling Skishes, the host deletes the chat after
  24 hours without activity, or at its next start.
- **Where it shows.** Nowhere else: not in the sidebar, the Threads tab, search, or the feed.
  It gets no title from the title model, and backups never hold it.
- **What stays.** Files that the Skish writes in its workspace during the chat stay there. Your
  model provider may still keep its own log of the requests.

### Clear an agent's feed

Open the agent's settings and choose **Profile → Clear feed**. Confirm **Clear feed** to
permanently delete the feed's messages, cards, and attachments. The next message starts
a fresh conversation. You can still open earlier scheduled runs from the **Threads** tab.

### Model providers

| `harness` | Provider | Set it up |
|---|---|---|
| `chatgpt` | ChatGPT | **Settings → Providers** or `skishes login chatgpt` |
| `claude-subscription` | Claude Subscription | **Settings → Providers** or `claude auth login` on the host |
| `openai`, `anthropic`, `openrouter` | OpenAI API, Anthropic API, OpenRouter | **Settings → Providers** |
| `local`, `endpoint-…` | An OpenAI-compatible endpoint, shown under its name | **Settings → Providers** |

The **Tools** tab controls what Skishes can use on this agent's behalf. Its groups start collapsed,
and each one shows how many of its tools are on. Open a group to change them. The **Built-in tools**
group has a switch for web search, shell commands, and workspace files. Turn them off for an
agent on a model that you trust less, such as a small local model, and the model never sees them
and cannot call them. To change them, set a password on your profile and sign in. When a tool needs
approval or private input, Skishes shows a card in the conversation and waits for you. In a
scheduled run, an approval card expires at the sooner of 30 minutes or the task's next
scheduled time, and the run's report says what did not happen (see
[Approvals in a scheduled run](automations.md#approvals-in-a-scheduled-run)).

**Web addresses.** Once a conversation has read outside content, such as search results, the agent asks
before it opens an address that you did not write and that it did not read. Such an address could carry
something private to the site. A scheduled run skips it instead. To stop this, choose **Always allow** or
**Allow for all Skishes** on the card. You can change it later under **Built-in tools** in the agent's
**Tools**, or in **Settings → Defaults** for all of them. An allowed agent opens any address, so a web page
or an email could trick it into sending something private in one.

**Claude Subscription** requires Claude Code 2.1.337 or newer on the Skishes host. In
**Settings → Providers**, press **Sign in**, sign in on the page that opens, and paste the code
that it shows. You can also run `claude auth login` on the host as the user who runs Skishes.
Claude Code keeps the sign-in, which can expire. The provider then shows **Not signed in**, and
you sign in again the same way. Pick **Claude Subscription** once it shows **Ready**. Claude Code uses your plan, and
Skishes runs the tools and keeps the conversation history. Any extra usage that you enable
is billed according to your Claude plan.

The model picker is the same menu in the chat, an agent's settings, the New Skish window,
scheduled tasks, **Settings → Models**, and **Settings → Defaults**. It shows ready providers and the one that is
already chosen.
If you upgraded from a release with Codex, Claude Code, or Antigravity, see
[Upgrading from the old runtimes](deployment.md#upgrading-from-the-old-runtimes).

The signed-in host owner can set up **OpenAI API**, **Anthropic API**, and **OpenRouter**
under **Settings → Providers**. Open **Other providers** to find a provider that needs setup.

Under **OpenAI-compatible endpoints** in the same pane, press **Add endpoint** to add a model
server such as llama-swap, vLLM, Ollama, or LM Studio, or a service such as Groq or Together.
Give it a name, which the model pickers show, and the base URL as seen from the Skishes host, such
as `http://127.0.0.1:11434/v1` for Ollama on that host. The API key is optional. You can enter a
default model ID when the server does not list models. Turn on **Supports tool calls** only when
the server's models accept tools, and turn on **Supports images** only when they accept images.
Without **Supports tool calls**, the model only chats; without **Supports images**, Skishes sends
text only. You can add as many endpoints as you like, and each one is its own provider. A
"Local model" that you set up before named endpoints becomes the first endpoint, and its agents
keep using it.

An endpoint also has two optional settings under **Advanced**, which apply to every model on it:

- **Context window in tokens** tells Skishes how much the models can hold, so that it summarizes a
  long conversation in time. Set it when the server loads a model with less context than the model
  allows, or when the server does not report a size, as with Ollama. Leave it empty to use the size
  that the server reports. When the endpoint serves models of different sizes, set **Context window in
  tokens** in a Skish's own settings instead, which wins over this one.
- **Extra request parameters** is a JSON object that Skishes adds to every request, such as
  `{"temperature": 0.6, "top_p": 0.95}`. Servers accept different parameters. For example,
  `{"chat_template_kwargs": {"enable_thinking": false}}` turns off thinking in llama.cpp for models
  that support it. Skishes sets the model, messages, streaming, and tools itself, so the object
  cannot change those.

To use different settings for two models on one server, add the server twice under two names.

**Edit endpoint** changes any of these settings. A new address forgets the saved key. **Remove endpoint** moves the Skishes, conversations, and scheduled tasks
that used it to the default provider and its default model. The confirmation names those Skishes
first. A server that loads models on demand, such as llama-swap, can take a minute or two to
answer the first message, and Skishes waits for it. Skishes saves API keys on the host and uses
them only for requests to that provider.

Skishes searches the web and reads public pages with this computer, Exa, Firecrawl, or any mix of them. Exa and
Firecrawl receive the search queries and page URLs of every Skish on the host, also of private ones. With this computer,
the search engines and the websites receive them instead. The tools work even when the agent's command sandbox is
offline. The host owner sets them up under **Settings → Web search**, after setting a password:

- **This computer** is free and needs no account. Choose **Install**, and Skishes downloads and runs
  [its own search server](deployment.md#web-search-on-this-computer), SearXNG, and reads pages itself. It needs Linux with
  Podman.
- **Exa** works without a key, but its free service has a low limit that the whole host shares. A
  key gives the host the limits of your own Exa plan.
- **Firecrawl** needs a key, or the address of your own Firecrawl server, such as
  `http://127.0.0.1:3002`. Your own server reads only pages on the public internet, so an agent
  cannot use it to reach your home network. See
  [Firecrawl's guide](https://docs.firecrawl.dev/contributing/self-host). To search with your own
  server, connect it to SearXNG (`SEARXNG_ENDPOINT`), because other search engines may block it.
- **Ask in this order** sets which one Skishes asks first. When the first one fails, Skishes asks the
  next. For pages, it passes on only those that the first one could not read. Skishes never contacts
  one that you turn off there. Until you change the order, what you set up comes before Exa's free service.
- **Ask all of them for recent news** appears when at least two are on, and it is off at first. With it on, a search that a
  Skish limits to the past day, week, or month goes to all of them at once, and Skishes joins the results, because each
  one finds different news. Every such search counts against the limit or the credits of each service, and each service
  sees it. When one of them does not answer, the Skish hears that pages may be missing. Other searches still follow the
  order.
- **Sites to leave out** lists the sites that Skishes removes from every search, with their subdomains. Skishes ships
  a short list of sites that write news with AI or copy it from others, and you can add your own, one domain per line,
  or allow a shipped one.
  When this leaves fewer results than the agent asked for, the agent hears how many were left out.

Search results show the day that each page was published when the provider gives it, and a page that an agent reads
starts with its published day and author when the page names them.

A Skish can limit a search to the past day, week, or month, which helps with news. This works with all three services.
On this computer, such a search asks only DuckDuckGo and Yahoo, because the other engines do not keep to a time.

A card shows the last problem with an account or a server, such as a refused key, until a request
works again. The same problem is in **Settings → Logs**, without the search or the address. The keys are in
`auth/web-search.json`, where agents cannot name them. A key that you saved earlier as the secret `exa.api_key` moves
there when Skishes starts.

Some sites refuse programs, and then the Skish says that it could not read the page. **Reddit** is one of them. A Skish can
still search it, for example with `site:reddit.com/r/selfhosted backups`, which finds threads with a short excerpt of
each but not the whole discussion. To let it read whole discussions, [sign in to Reddit in its browser](#agent-computers).

Attach a PNG, JPEG, WebP, or non-animated GIF in the composer to ask **ChatGPT**
about the image itself. Each model request includes up to eight images and 20 MiB of image
data, with newer uploads first. The original files stay in the conversation. Skishes sends a
smaller copy of an image that is too large for the provider, so you never have to shrink one.
**Claude Subscription** has less room, because Claude Code takes at most 2 MiB for the whole
conversation. Skishes keeps each image under 350 KB there, which leaves room for at least four large
images in most chats. When a request is still too large, Skishes leaves out the oldest images and tells the agent.

When the host is signed in to **ChatGPT**, agents that have **Image generation** enabled
in **Tools** can create and edit images with `image_generate` using `gpt-image-2` on your
ChatGPT subscription, even when the conversation itself runs on another model provider.
Each generated image is saved in the agent's workspace (`generated-images/` by default)
and attached to the reply automatically unless the agent sets `attach` to `false`. For
image edits, the agent passes local image paths from its workspace (such as uploaded
attachments or earlier generated images).

When the conversation nears the model's context limit, **ChatGPT** can condense
the context that it receives. Skishes keeps the full conversation visible.

Skishes applies the same scope to commands and files for each provider. Tools can use the
agent's workspace, home, and the writable folders that you grant, and can read the read-only
folders that you grant. The agent's command networking setting controls whether sandboxed
commands reach the network.

### Writable folders

A folder in `writableFolders` must exist, and it cannot be Skishes' data folder, a folder
inside it, or a folder that contains it. Use this for an agent that maintains files
somewhere else, such as a builder agent that edits a project:

```json
{
  "name": "Builder",
  "writableFolders": ["~/projects/Skishes"]
}
```

### Read-only folders

A folder in `readOnlyFolders` follows the same rules, and the agent's commands and file tools
can read it but not change it. A read-only folder cannot sit inside one of the agent's
writable folders, because it could change there anyway. A writable folder inside a read-only
one is fine, so you can grant a notes vault read-only and its `Inbox` writable:

```json
{
  "name": "Notes",
  "readOnlyFolders": ["~/Vaults/Household"],
  "writableFolders": ["~/Vaults/Household/Inbox"]
}
```

The agent's **Profile → Access** lists both kinds. A folder that is missing, such as an
unmounted disk, keeps the agent from loading until the folder is back. Read-only folders are
enforced only in Skishes' sandbox. An agent with host access can change these folders
too, and its **Access** row says so.

The agent's [scheduled scripts](automations.md#calling-skishes-tools-from-scripts-skishes-tool)
can read its read-only folders too, but they get none of its writable folders. In the example
above, a script can read the vault and its `Inbox`, and it cannot change either. Host access
does not apply to scripts, so this holds for an agent with host access too.

## Agent computers

When the host owner has set up Agent computers in Labs, open your agent's **Tools**
settings and turn on **Computer**. Each agent starts with this switch off. The agent
also needs network access and a model that supports tool calls.

Ask the agent to use its computer to open a public website. When the browser starts,
choose **Watch computer** in the conversation to follow along. You can close the view
while the agent works. Turning Computer off stops its browser. The browser profile
stays with the agent for future use.

**To let the agent read a site that needs an account,** such as Reddit, sign in to it yourself. Choose
**Open browser** on the Computer card, or **Take control** while you watch. Then use the page with
your mouse and keyboard, or tap it on a phone and type in the field below it. **Back** also closes a window that a site opened.
Choose **Give back control** when you are done.

- **The agent cannot see or use the browser while you have control,** and Skishes never shows it what you typed. You also give
  back control by closing the view, or when it has been gone for five minutes.
- **From then on, the agent can read what your account can read.** It opens pages and links by itself, and some sites have links
  that do something, such as signing out. It asks you before it presses a button or types, once or for the rest of the answer. After it has read a page, it
  also asks before it opens an address of its own making.
- **Use an account that you can afford to lose.** The browser tells sites that a program controls it, and Skishes does not hide that. A site
  can refuse such a browser, ask you to prove that you are a person, or lock the account.
- **Clear sign-ins** deletes the browser's sign-ins, history, and saved site data. The sign-ins are plain files on the host, also for a private
  Skish, and backups include them only with `--include-credentials`.

## Examples

An agent that only answers from the web, with no network access for its own commands:

```json
{
  "name": "Researcher",
  "network": false
}
```

An agent that uses Haiku 5.5 through a Claude subscription:

```json
{
  "name": "Quick Check",
  "harness": "claude-subscription",
  "model": "claude-haiku-5-5"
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
   project also needs the OAuth client and test users, as **Settings → Google**
   explains under "How to create your Google Cloud OAuth credentials".
2. Open **Settings → Google**. On the **Google** card, click **Connect Google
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
| **Propose changes** (`calendar_write`) | `calendar_create_event`, `calendar_update_event`, `calendar_delete_event` | Shows an approval card with the event's title, its time in plain words, the calendar, and the guests. Skishes changes the calendar only after you click **Approve**. |

Google emails an event's guests only when the agent asks to notify them and the approval
card says **Notify guests: Yes**. Otherwise Skishes tells Google not to send updates.

A scheduled task's script can read the calendar with `skishes tool calendar_list_events`
when its agent has **Read**. Scripts cannot propose changes, because nobody is there to
approve them. Disconnecting Google in **Settings → Google** stops Calendar and Gmail
for every agent.

## MCP servers

MCP servers provide tools that your agents can use to work with other services. The host
owner turns MCP on for the host and for your account. Then ask your agent to connect a server,
or add one in **Settings → MCP servers**. For a service without a server, your agent can
write one, and you read its code and enter its keys before Skishes installs it. Grant each tool to each agent under **Tools** on its settings page,
and approve each call. Skishes sends an approved call at most once, and tells you when a call
may have run without an answer. [Connecting MCP servers](mcp-servers.md) covers OAuth sign-in,
local and command servers, requests for input, and what leaves the host.

## Discord and Slack

An agent can have its own Discord bot, its own Slack app, or both, so that you can talk to
it in a direct message. Nothing is connected by default. Each bot is an app that you create
by hand, and it belongs to one person and one agent. Open the agent's settings and
choose **Connections** to see each app and its status. Expand a card to set up or manage
the connection. Open **How to create the Discord bot** or **How to create the Slack app**
to see the setup steps in Skishes.

Skishes opens its own connections to Discord and Slack, so the host needs no public address,
port forwarding, or webhook.

### Set up a Discord bot

1. Open the [Discord Developer Portal](https://discord.com/developers/applications), click
   **New Application**, and name it after the agent.
2. On the **Bot** page, click **Reset Token** and copy the token. Leave **Presence Intent**,
   **Server Members Intent**, and **Message Content Intent** off. Skishes asks only for the
   `DIRECT_MESSAGES` Gateway intent, and Discord sends a bot the text of its direct messages
   without the privileged Message Content intent.
3. On the **Installation** page, keep **Guild Install** with the scopes `bot` and
   `applications.commands`. The bot needs no server permissions. Open the install link and
   add the bot to a server that you are in. A private server of your own works. Discord
   lets you message a bot only when you share a server with it.
4. In Skishes, expand **Discord**, paste the token, and click **Connect Discord**.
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
8. In Skishes, expand **Slack**, paste both tokens, and click **Connect Slack**.
9. In Slack, open the app under **Apps** and send it the one-time code that the card shows.

### Who can talk to the bot

A bot answers only the account that sent it the link code. Until then, it answers nobody.
It ignores messages and button presses from anyone else, and Skishes' log records the other
person's user ID but never what they wrote. **Link another account** forgets the linked
account and shows a new code.

Skishes keeps the tokens in `~/.skishes/secrets.json`, under your own person, and never in the
database. **Replace tokens** saves new ones, and **Disconnect** removes the connection and
its tokens. Turning a bot off keeps its settings and closes its connection. Deleting the
agent or removing the person disconnects their bots too.

### Conversations

- **Slack:** a new direct message starts a new Skishes thread, and the answer arrives in that
  message's Slack thread. A reply in the Slack thread continues the same Skishes thread.
- **Discord:** direct messages have no threads. A plain message continues the latest Skishes
  thread in that direct message. Type `/new` to start a fresh one. Reply to an earlier answer
  to continue that answer's thread.
- Threads that start in a bot appear in the web app like any other thread, with a small
  chat mark, so you can read the steps or continue them in Skishes.
- The answer appears as one message that Skishes edits while the agent works, at most every
  1.5 seconds, which stays inside Discord's and Slack's rate limits. The last edit adds a
  short step line, such as "Searched the web · 4 steps". An answer that is longer than
  Discord's 2,000 characters, or about 3,900 on Slack, continues in more messages.
- Images and files that you send become attachments in the Skishes thread, and the agent can
  read them. Files must be 25 MB or smaller.
- While the agent is still answering, a new message in the same conversation gets a note to
  wait. Skishes does not queue it.
- **Planned:** files that the agent sends with `attach_file` appear in the web app only. They
  do not reach Discord or Slack yet.
- Reactions are not mirrored. The agent cannot react in a bot conversation, and a reaction
  that you set on its answer in the web app does not appear in Discord or Slack.

### Approvals and scheduled results

When the agent asks for approval during a bot conversation, such as a Google Calendar
change, the card arrives in the conversation with **Approve** and **Reject** buttons and
in the web app. Answering in either place settles both, and the bot's card changes to
"Approved" or "Rejected". A request for a secret still needs the web app, and the bot says
so.

Memory proposals reach the bot in the same way. When an answer in a bot conversation proposes a
memory change, for example because the agent read an email first, a card follows the answer
for each proposal. The card names the block (About you or Skish notes), says whether the change
adds, replaces, or removes an entry, and quotes the text, with **Approve** and **Reject**
buttons. A replacement also quotes the entry that it replaces. Answering on the bot or in the web app settles both,
and the bot's card changes to "Saved" or "Not saved". To edit the text before you save it, use
the web app. One answer shows at most five cards, and a line after them says how many more wait
in Skishes. A reply to a card continues the answer's thread.

A card with buttons always shows the whole text. When the text is too long for one message, the
card is cut short, has no buttons, and asks you to open Skishes to read all of it and answer. This
applies to approvals and to memory proposals.

Bot messages do not show link previews, because Discord and Slack would open each link by
themselves. The agent can read files that you upload to the chat. A file that Slack only links to,
such as one on Google Drive, is not read.

Bot cards offer only **Approve** and **Reject**. **Always allow**, which lets an agent run an
MCP tool, open web addresses, save memory, or change skills without asking, is in the web app, where an info icon
beside it shows what it would allow. The card for a new or changed skill does not hold the files, so
it asks you to read them in Skishes first. See [Stop asking for a tool](mcp-servers.md#stop-asking-for-a-tool)
and [Some changes can only be proposed](memory.md).

A card that Skishes posted before the host restarted still works: a press answers the proposal
and changes that card. A proposal that a turn makes in the web app, even in a thread that
started on a bot, shows only in the web app.

**Send scheduled task results to Discord** (or Slack) also sends each of the agent's finished
scheduled tasks to the bot's direct message. It is off by default, because Skishes stays quiet
until you ask. On Discord, reply to the result to continue its thread. On Slack, reply in its
thread. You can reply as soon as the result appears. The run's memory proposals follow the
result as cards, like those above. A run that ends quietly, with nothing to report, sends no
result, so its proposals show only in the web app.

## Creating and editing agents

Click **New Skish** (`+`) at the top of the sidebar to create an agent. To edit an agent,
select it in the sidebar, then click or tap its name or avatar in the header. The
**Profile** section lets you change the agent's name, default provider, model, reasoning
level, fast mode, and instructions. Skishes names the folder after the agent, for example
`morning-paper` for "Morning Paper".

To control the model of all your agents in one place, open **Settings → Models** and pick a
**Default model**, with its reasoning level and fast mode. New agents follow it. When you change
it, every agent that follows it switches from the next message in its feed and in new threads.
Open threads keep their model.

The list below it shows every agent. Pick a model there, or in the agent's settings, to give one
its own. To take it back, choose **Default model** at the top of the same menu. **Move all to the
default model** does that for every agent at once, and **Undo** returns their own models.
Agents that you made before this setting existed keep their own model, unless it already
matched your default. A warning triangle in a private Skish's row means that its model writes its
conversations outside the vault. Hover it or tap it to read more.

Click or tap the avatar beside **Name** to open the avatar editor. See
[Choosing a look](avatars.md#choosing-a-look) for the available options.

When you turn on **Local voice calls** in **Settings → Labs**, the agent's settings gain a
**Voice** section. It has a row for each voice model that the host owner installed, which shows the voice
that you chose. Open a row to see its voices. Play a sample of any voice, which says the agent's name, and select one. If the host owner
uninstalls its voice model, the agent speaks in another voice until you choose a new one. Each agent keeps its own voice, and a change applies even during a call.

In the agent's **Profile**, open **Access** to change **Internet for commands**. Sign in to
Skishes to use the switch. Changes apply when you save the profile and start the next answer.
New agents have networking on by default. Web search works with command networking off.
With it on, a link to another website on the agent's pages and HTML files opens in a new tab.
With it off, the agent's pages and HTML files also cannot open another website, so a link to one
shows the browser's "blocked" page.

For Skishes' own agent loop, sandboxed commands use the proxy for HTTP and HTTPS. The
proxy allows public destinations. A host owner can [grant access to a specific
private service](deployment.md#command-network-access).

**Access** also shows what the agent's commands can reach now: where they run (in Skishes'
sandbox, or directly on the host), what network they reach, and which folders they can
change. Only the host owner can let an agent run commands on the host, in [**Settings →
Access**](deployment.md#host-access), either with questions about private places or with everything. An agent cannot turn host access on for itself
or for an agent that it creates, and a coworker that it messages keeps its own access.

Each command's processes end when the command ends, including ones that it starts in the
background. A long-running service, such as a sync client for a notes vault, runs as a
systemd user service or a launchd agent that the host owner sets up next to Skishes. The
service manager starts those processes itself, so they carry no mark of the command and keep
running. See [Running a service next to Skishes](deployment.md#running-a-service-next-to-skishes).

The host owner can set `network`, `writableFolders`, `readOnlyFolders`, and `hostAccess` in
`agent.json`.

You can also create an agent by hand:

```sh
mkdir -p ~/.skishes/people/default/agents/travel
echo '{ "name": "Travel", "harness": "chatgpt" }' > ~/.skishes/people/default/agents/travel/agent.json
echo "You help plan trips. Prefer refundable options." > ~/.skishes/people/default/agents/travel/AGENTS.md
skishes ask --agent travel "Find a hotel in Lisbon for December 12."
```

Skishes creates the `workspace/` folder the first time the agent runs. Changes to
`agent.json` and `AGENTS.md` apply to the next message; you do not need to restart Skishes.

### Private Skishes

Your private space holds Skishes that nobody else should read. It keeps their chats, notes, and instructions
encrypted, and one passcode opens all of them. To set it up, press the lock beside the Settings gear, or beside
**+** on a phone. The lock shows for everyone, so it does not give away that you have a space.

The space needs sign-in, so first set a password on your You page. Without it, any program on the
computer could read the space while it is open. The setup takes three steps:

1. **Passcode:** 6 characters or more, typed twice. The meter shows how strong it is. A passcode
   of 12 characters or four words is much stronger than a short one, and Skishes warns you when
   yours is weak.
2. **Recovery key:** save it somewhere safe, such as a password manager. Skishes shows it only
   once. It can set a new passcode, and nothing else can. If you lose both, nothing in the space can be recovered.
3. **Face ID, Touch ID, or Windows Hello,** named for your device: turn it on to open the space
   without typing, or skip it. It needs HTTPS, or `localhost` on the host's own computer, and
   the step says so when the page cannot use it.

**In the space,** the sidebar shows only the Skishes there, and the lock turns to the app's accent color and says
**Lock**. On a phone, it is at the top of the list and of each Skish's pages. **+** makes a
new private Skish. Press **Lock** to go back. That locks the space everywhere, and so does opening another Skish, or
loading Skishes at any other page, such as in a new tab. It also locks after 5 minutes without use, after a minute
with the page hidden, at sign-out, and when the host restarts. Each browser session unlocks it on its own.

While the space is locked, the sidebar, Search, and the lock screen name none of its Skishes. Settings and
your You page still list them.

**To change the lock,** open the space, press the Settings gear, and choose **Lock settings**. There
you can change the passcode (with the current one or the recovery key), make a new recovery key, which replaces the
old one, add this device's unlock, or remove a passkey.
**Remove the private space** moves every Skish out as plain text and deletes the passcode. If you forget the passcode, press
**Forgot the passcode?** on the lock screen and use the recovery key.

**Files:** a private Skish has its own workspace, where it can write, edit, move, and delete text files and folders, such as a journal with a file for each day. They are encrypted with
its chats. Open its settings and press **Browse** under **Artifacts** to read, download, or delete them. A deleted
file is gone for good. The workspace holds up to 20 MB.

For now, a private Skish cannot use commands, attachments, skills, or other Skishes, and it cannot have a
Discord or Slack bot. It starts with no connections, such as Gmail or MCP servers, and you turn on the ones that you
want under **Tools** in its settings. If it uses Claude Subscription, Skishes warns you that it writes each
conversation to temporary files on this host, outside the vault, while it answers.

**To move in a Skish that you already have,** open its settings and press **Move in** under **Private space**. This
turns off its connections, and the page names them. Skishes first lists what stops it (links in its workspace, pages, a
Discord or Slack bot, or script tasks) and what other Skishes already read (its chats with them,
its groups, and the About you entries that it saved), with a **Delete** button for each. Moving in
encrypts its chats, notes, files, tasks, and instructions, deletes its attachments, takes it
out of its groups, and removes its plain copy from `skishes.db` and from the update backups.
Copies that Skishes did not make, such as Time Machine, still hold plain text. So does its home folder, where
commands keep packages and caches, and Skishes shows its path when it has files. **Move out**, in the same place,
moves everything back as plain text.

A private Skish from before the private space, with a passcode of its own, is deleted when this version of Skishes
first starts. Its encrypted folder goes to the trash, but its key is gone.

Skishes never sends a private Skish's messages to the title model, so its threads keep the start of
their first message as their title.

Other Skishes cannot see a private Skish at all, even while you have it open: they cannot list it,
message it, or search it. It sends no notifications until you turn them on in its settings, and then
they say only "You have a new message". In the
CLI, `skishes ask --agent <id>` and `skishes chat --agent <id>` ask for the passcode.

A private Skish's scheduled tasks wait while it is locked. Turn on **Run scheduled tasks while
locked** in its **Scheduled tasks** settings to keep it open on the host from the space's first unlock
until the host restarts, so that a nightly journal prompt runs on time. Each browser still needs
the passcode. A private Skish cannot have a script task. See [Private Skishes](spec.md#private-skishes) for what the lock
protects against.

**Deleting an agent** deletes its conversations and scheduled tasks, including their saved model context, and moves its folder, with its workspace, to `~/.skishes/trash/agents/`.
Any agent can be deleted. A private Skish needs the open space first, and its vault goes to the trash
still encrypted. Deleting a person's last agent opens the first-run walkthrough
again.

## Scheduled tasks

Select the agent's name or avatar in the header and switch to **Scheduled tasks** to create,
edit, pause, delete, or run scheduled tasks for that agent. A task can run daily (or on
chosen weekdays) at a local time of day, on a fixed minute or hour interval, or once at a
chosen date and time.

A scheduled run keeps its steps in a thread marked with a clock icon. When the run
reports, the agent's feed shows a card with the report and an **Open run** arrow in its top-right corner, which opens the
run's thread. A run that failed shows a warning card instead. To let the agent know that
you saw a card, react to it or reply in the feed. The agent sees either one on its next
turn. Run threads appear under **Scheduled runs** in the agent's **Threads** tab, with one
collapsed row per task. A run moves to **Open**, and to the sidebar's open threads, once you
write in it or while it waits for you. Turn on **Report only when needed**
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
  blue dot means that something is new, such as an answer, a scheduled report, or a memory
  proposal. It goes away on all your devices once you open the conversation. The feed then opens
  at a line, such as "2 new since 8:02 AM", that shows where you left off. If the news is in a
  thread, the agent's **Threads** tab has the dot too. Proposals from a scheduled run or
  from a message that another agent sent show under that card in the agent's feed, so you can
  review them without opening the thread.
- **Collapse the sidebar** with the button at the top left. Select an avatar to switch
  agents. Choose **Expand sidebar** to see previews and reach the account menu.
  Skishes remembers the layout in this browser.
- **Read the feed.** The feed is a chat with the agent. It also shows a card for each
  scheduled report, and a one-line notice when you start a new thread from Discord or Slack.
  The notice links to that thread.
- **Follow a reply.** The agent's avatar and current status appear just above the message
  box while the agent replies or waits for you to answer a request. The details of the
  agent's steps are still in the conversation.
- **Write a longer message on a phone.** On a phone or tablet, the return key starts a new
  line, and only the send button sends. On a computer, Enter sends and Shift+Enter starts a
  new line. With a keyboard on a tablet, ⌘+Enter or Ctrl+Enter sends.
- **Steer or queue while the agent works.** You can send a message while the agent is still
  answering. By default, the message **steers** the answer: the agent reads it at its next
  step, such as after a search or a command, and changes course. The answer so far stays
  above your message, and the agent goes on in a new message after it. If the agent finishes
  before its next step, it answers your message right away in the same run. To have messages
  wait instead, choose **Queue** in **Settings → Defaults**. A queued message is sent on
  its own after the current answer ends. Waiting messages show above the message box, where
  **Steer now** or **Queue instead** switches one and **×** takes it back. When you stop the
  answer, Skishes sends the next waiting message right away. Only an answer to your own
  message can be steered. During a scheduled run or a message from another agent, your
  message waits until the run ends.
- **Mention another agent.** Type `@` in the message box and enter a few letters of the
  agent's name. Use the arrow keys and Enter to select it, or click or tap its row. The
  agent's avatar and name appear in line with your text, and they stay in your message
  after you send it, where the name opens that agent's feed. To remove the mention, put the cursor just after it and press
  Backspace. Press Escape to close the picker.
- **Follow links in a chat.** An agent can name another agent or point you to a place in
  Skishes, such as **Settings → Skills** or its own memory. Each of these is a link that opens
  in the same tab. Web addresses in your own messages are links too. If you changed **Names and
  places** in **Settings → System prompt**, your text decides what agents link to. Each link
  to a website shows that website's icon, which your host asks the website for. To stop this,
  turn off **Show website icons on links** in **Settings → Appearance**.
- **Keep a long feed going.** When the feed reaches its context budget, Skishes writes a
  summary and starts a fresh session from it and the most recent messages. The feed shows
  an **Earlier messages summarized** divider there. Click it to read the summary. Every
  message stays in the feed. The host owner can change when Skishes compacts the feed in
  **Settings → Defaults**.
- **See the agent's threads.** The agent's **Threads** tab
  lists every thread with where each one started: your pinned threads, then your other open
  conversations, then **Scheduled runs** grouped by task, then **Other Skishes**, then **Settled**. **Other
  Skishes** has one row for each group that the agent is in, and one for each agent that this
  agent talks with. The scheduled groups
  start collapsed, and a search opens the ones that match. In **Settings →
  Appearance**, you can also show up to eight open threads under the agent's row.
- **Read what two agents said to each other.** Two of your agents share one conversation,
  however many times either one messages the other. Open it from **Other Skishes** in either
  agent's **Threads** tab, or click an agent's avatar in a `Messaged …` or `Message from …`
  notice. Each agent's messages show its avatar and name. You can write in the conversation
  too. The agent that wrote last answers you, unless you @ the other one. Once you write
  there, the conversation gets its own row below your agents. When a message leads an agent
  to change something for you, such as a routine or a setting, that agent also tells you in
  its own feed.
- **Start a group.** Choose **New group** from the **+** button above your agents, pick up to
  six of them, and choose the lead. A name is optional. Groups are listed below all your
  agents. If you pick only two, Skishes opens the conversation that those two already share.
  - The lead answers a message that mentions nobody. To ask someone else, type `@` and
    choose them. `@everyone` asks each of them, and they answer one after another, without
    seeing each other's answers to that message.
  - The agents can ask each other by name, and the one that is asked answers next. After six
    replies in a row without you, the group pauses. Choose **Keep going** to allow six more,
    or write a message to take over.
  - **Work it out.** Turn on **Work it out** at the message box and write a goal. The lead
    works on it with the others, without you, and you get one notification, for the result.
    They take at most 12 turns. You can read along, write to them, or stop them at any time.
    If a restart of the host interrupts them, choose **Keep going**.
  - **Ask a Skish to start one**, such as "Get Paper and Otter together and work out where we
    should eat". It leads the group, and the result also appears in the chat where you asked.
  - **A Skish can suggest one** for a large plan whose parts compete for the same money or time,
    such as a move to another city. For a single decision, such as whether a trip fits your budget
    and your calendar, it asks the others and answers you itself. The suggestion is a card under
    its answer.
    Choose **Start group**, choose **Not now**, or ignore it. If you do not start it, that Skish
    suggests no other group for a week.
  - You get a notification for an answer to you, and not for an answer to another agent.
    Files that you attach go only to the agents that your message asks.
  - The ⋯ button renames, settles, or deletes the group. You cannot change its agents or its
    lead later. When you delete an agent, it leaves its groups, and the next agent in the
    list becomes the lead.
- **See when things happened.** A chat shows the date and time above its first message, at
  the start of each new day, and after a pause of more than an hour.
- **Start a new thread** with **New thread** above the list in the **Threads** tab. You
  can also send a message from the **Threads** list. A new thread starts empty and
  leaves nothing in the feed. In a thread, the button next to its title goes back to
  the agent's feed.
- **Pin a thread** that you keep going back to with the pin button at the top of the thread, or
  with **Pin thread** in its ⋯ menu. It then stays under its agent in the sidebar, or in the
  list of Skishes on a phone, so one press opens it. A thin line joins it to its agent's avatar. It also moves to **Pinned**, at the top of
  the agent's **Threads** tab. The arrow on the agent's row folds the
  threads away and shows how many are pinned. Press the pin again when you no longer need the
  thread there. Settling a thread also unpins it.
- **Rename, settle, or delete a thread** from its ⋯ button, which shows when you point at
  the row or move to it with the keyboard. On a touch screen, press and hold the row
  instead. **Settle** takes the thread out of the sidebar, and **Move back to open**, in the
  **Threads** tab, puts it back. To rename, enter a title and choose **Save**. The
  conversation stays in the same place in the list.
- **Get better thread titles.** A thread is named after the start of its first message. To
  get short titles instead, such as "Weekly grocery list", the host owner turns on **Write
  titles with a model** under **Settings → Defaults → Thread titles** and picks a small, fast
  model. Skishes then asks that model for a title after each thread's first answer. A title
  that you edit stays.
- **Open Settings or sign out** from your name at the bottom of the sidebar.
  On a phone, use the gear at the top of the list of Skishes. Settings opens on a list of its
  sections. Choose one to open it, and go back to return to the list.

In a thread, the pill under the message box shows the model or provider, and the
reasoning level and fast mode when they are set, such as "Opus 5.5 · High · Fast". Its
menu picks the provider, model, reasoning level, and fast mode for this thread, and shows
only the levels and the fast mode that the chosen model offers.

The feed has no pill. It answers with **Model** in the agent's **Profile**, and saving
the profile moves the feed to that model. New threads also start with it.

To see context usage in your feeds and threads, turn on **Chat context stats** in
**Settings → Labs**. Open **Context** on the right below the message box.
The prompt cache dot is blue when the last reply used the current model settings,
reported a cache read or write, and started less than five minutes ago. The dot
is orange-red when there is no recent evidence of a warm cache.
The panel shows the latest model request's token counts and cache hit rate when the
provider reports the data. **What filled the request** shows where its input tokens went:
the instructions (with memory and skills), the tool definitions, the conversation so far
(with summaries and tool results), and your new message. The parts are estimates that add
up to the provider's own count. If **Tool calls and results** is the largest part, a new
thread is the simplest way to make the next messages cheaper.

A new thread starts with the provider, model, and level that were last picked for the agent
in this browser, or with the agent's defaults before anything is picked. Fast mode does
not carry over, so that a forgotten switch cannot keep costing. Saving the agent in its
panel resets the choice to the new defaults.

During a conversation:

- **Another model, level, or fast setting on the same provider** applies from the next
  message.
- **Another provider** starts a new session on that provider. Skishes passes it the earlier
  questions and answers as text, but not the details of earlier steps, such as command
  output. A divider in the conversation marks the switch.

In the terminal, `skishes ask` and `skishes chat` take `--harness`, `--model`, `--effort`, and
`--fast` or `--no-fast`:

```sh
skishes ask --harness claude-subscription --model claude-haiku-5-5 "Summarize today's weather in Lisbon."
skishes ask --harness claude-subscription --model claude-sonnet-5-5 "List the files in my workspace."
skishes ask --thread <id> --model gpt-6.2-astra "Now in two sentences."
skishes chat <id> --effort high
```

When a Skish needs an approval, an answer, or a private value, both commands ask for it in the
terminal. Press Ctrl-C to stop the answer instead. In a script, they print the conversation's
address and wait until you answer there or with `skishes chat <id>` in a terminal.

The model picker lists the models from each provider and their available settings.
Claude Subscription lists each model by its number, with Sonnet 5.5 as the default:
Fable 5.2, Opus 5.6, 5.5, 5, 4.8, 4.7, and 4.6, Sonnet 5.5, 5, and 4.6, and Haiku 5.5 and 4.5.
Claude Code has no command that lists the models of a plan, so Skishes keeps this list by
hand. The Fable models need usage credits on the Claude account. Skishes reads an older
choice of Claude Code's `opus`, `sonnet`, or `haiku` alias as Opus 5.5, Sonnet 5.5, or
Haiku 5.5.

### Reasoning levels

| Provider | Levels | Default |
|---|---|---|
| ChatGPT | The levels that each model lists | The model's default |
| Claude Subscription | Low, medium, high, xhigh, and max. Opus 4.6 and Sonnet 4.6 have no xhigh, and Haiku 4.5 has no levels | What Claude Code asks for: medium on the 5.5 and 5.6 models, xhigh on Opus 4.7, and high on the others |
| Anthropic API | The levels in each model's `capabilities` from `/v1/models` | The model's default |
| OpenAI API, OpenRouter, local | None yet | The model's default |

The Anthropic API also turns on adaptive thinking for each model that accepts it, so that
the level controls how much the model thinks. Claude Sonnet 4.6 and Opus 4.6, 4.7, and 4.8 think only
when Skishes asks for it.

### Fast mode costs more

| Provider | Fast mode | Cost |
|---|---|---|
| ChatGPT | Codex's "Fast" service tier, 1.5–2× faster | Uses more of the ChatGPT plan's limits on most models |
| Anthropic API | `speed: "fast"` on Claude Opus 5.5, Fable 5.2, and Mythos 5.2, up to 2.5× faster output | Twice the price per token |

Claude Subscription has no fast mode, because Claude Code turns it off when another
program runs it.

Fast mode is off unless an agent or a conversation turns it on. Skishes shows what it costs
next to the switch.

### Plan usage

ChatGPT and Claude Subscription show how much of the plan is used, in the model picker
and in **Settings → Providers**. Each window, such as Claude's 5-hour and weekly
windows, gets a bar and the time until it resets. The line across the bar marks where
the bar would be if the plan were used at an even rate through the window. When use is
ahead of the line, the percentage turns amber, because the plan would run out before the
window resets. Each provider's bars use its brand color: clay orange for Claude and green
for ChatGPT.

To see what is left instead, turn on **Show what's left of each plan** in **Settings →
Appearance**. It changes every usage bar on that device. Each bar then fills with what
remains, and the line moves to the share of the window that remains, so a bar that stops
short of its line is ahead of pace.

Skishes reads usage from the provider when a view shows it and keeps the reading for a
minute. A turn spends part of the plan, so the next view reads it again. The refresh
button in Settings reads it at once. Providers that bill by the token show no usage.

## Skills

A skill is a saved method for a kind of task, such as planning a week of dinners or
writing the monthly budget summary. Skills use the open Agent Skills format, so a skill
written for Claude Code, Codex, Hermes, or OpenClaw works in Skishes as it is.

Each skill is a folder with a `SKILL.md` file:

```markdown
---
name: meal-plan
description: Plans the week's dinners around what is in the pantry. Use when someone asks what to cook.
---

# Meal plan

1. Ask how many people are eating each night.
2. Check the pantry list in references/pantry.md.
```

The folder can also hold scripts and notes that the instructions point to.

**Your skills belong to you.** They live in `~/.skishes/people/<person-id>/skills/`, and
another person in the household never sees them. Turn each skill on for the agents that
should use it.

**Install a skill** in Settings → Skills. Type a few words to search skills.sh and
ClawHub, or paste a link:

- a GitHub repository, folder, or `SKILL.md` file, or just `owner/repo`
- a skill's page on skills.sh or ClawHub, or `@owner/slug` for ClawHub
- a site that lists skills at `/.well-known/skills/`, or any https link to a `SKILL.md`

When a link holds several skills, pick one. Skishes downloads the skill, scans it, and shows
you its files, the scan, and its `SKILL.md` before it saves anything. Skishes refuses a public link
that redirects to your home network. To install from a server at home, paste its https address. Read it, then press
**Install**. The scan looks for known risky patterns, such as a command that sends your
keys to another computer or text that tells the agent to hide something from you. If it
finds one, the button says **Install anyway**. A clean scan does not prove that a skill
is safe, so install skills from authors that you trust.

Skishes remembers where each installed skill came from and shows it under the skill. Press
**Update** (the arrows) to fetch it again. Skishes shows you the new copy and its scan, or
tells you that nothing changed. Updating replaces your copy, including any edits.

**Add your own skill** with **New skill** to write one, **Import a folder** to add a
skill's folder, or **Import SKILL.md** for a skill with only that file. Imports get the
same scan and review. A skill that you add turns on for the agent that is open. To turn a
skill on or off for an agent, select the agent's name under the skill.

**Use a skill** by typing `/` anywhere in a message. A menu lists the skills that are on
for the agent. Keep typing to narrow it, then press Enter or Tab, or click the skill. You
can name several skills in one message, such as "Use /meal-plan and /groceries for
Sunday." The agent also loads a skill without being asked when a task clearly matches the
skill's description, so write descriptions that say when to use the skill.

**Agents change skills when you ask.** Ask an agent to save something that it just worked
out as a skill, to fix a skill, or to turn on a skill from your library. A skill that an agent
creates turns on for it, and it can edit only skills that are on for it. It can turn skills on for
your other agents if you turned on **Manage other Skishes** in its **Tools**. Agents never change
skills on their own: when a skill misled one, it tells you and offers a fix. Scheduled runs cannot
change skills. Each change shows as a step in the answer. Agents cannot delete skills. Delete one in
Settings, which moves it to Skishes' trash folder.

**You choose how much each agent asks:**

- **Use only:** the agent uses the skills that you turn on for it and changes none.
- **Ask me first** (the default): it shows you a card before each change. The card shows the new
  skill or the lines that change, and the result of the scan.
- **Manage its own:** it turns on skills, creates them, and changes ones that no other agent uses,
  without asking. It still asks before a change that reaches another agent.
- **Manage the library:** it does all of this without asking, for skills that your other agents use
  too. Give this to an agent that you trust to look after the others.

A change that the scan finds dangerous always asks, whatever you chose.

Set the choice for all of your agents in Settings → Skills, and a different one for an agent in the
**Skills** card of its **Tools**. An agent's own choice wins. A card can also set it: **Approve**
covers one change, **Always allow** stops this agent from asking about changes of that kind, and
**Allow for all Skishes** does so for all of your agents.

Two optional lines in the frontmatter change who can start a skill:

- `user-invocable: false` hides the skill from the `/` menu.
- `disable-model-invocation: true` stops agents from loading it on their own, so it runs
  only when you invoke it.

To turn skills off for an agent entirely, turn off **Skills** in its **Tools**.

## What Skishes adds to the instructions

Each run gets Skishes' own short guidance first (answer first, use Markdown), then the
agent's `AGENTS.md`. When the agent's **Skills** tool is on, the list of its skills follows,
with each one's name and description. The date and time zone go with each message that you
send, not in the instructions, so that the instructions stay the same from one conversation
to the next and the model provider can reuse them from its cache.

The host owner can read and change Skishes' guidance in **Settings → System prompt**. Each
section shows when Skishes adds it, such as "When the Memory tool is on". A changed section
applies to every agent in the household from its next message, an empty section is left out,
and **Use default** puts the shipped text back. **Preview the whole prompt** shows what one of
the owner's agents gets, without the memory of a conversation.
