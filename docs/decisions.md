# Decisions

A short record of decisions and why they were made. Add an entry when a decision changes
how Skishes is built or used. Newest first.

## 2027-01-02. Links on pages open in a new tab

**A link to another website on a Skish's page or widget opens in an ordinary new tab.** Before, the
sandbox blocked new tabs, and a plain link loaded inside the page's frame, where many websites refuse to
load. An events page could not open its own events.

- **The sandbox gains `allow-popups` and `allow-popups-to-escape-sandbox`.** Without the second one, the
  website would run in the page's sandbox, without its cookies or storage. The page itself keeps its opaque origin.
- **This gives a page no new way to send data out.** It could already move its own frame to any address.
- **Agents without internet access, and private Skishes, stay as they were.** Their pages can neither
  leave the frame nor open a tab, because an address can carry data.
- **Skishes sets the link's target itself,** so pages that exist already work without a change.

## 2027-01-01. A Skish can check in on its own, and this is on by default

When a person leaves something open, such as "I'll see how it feels and tell you tonight", a Skish can
plan to come back to that conversation. [Check-ins](automations.md#check-ins) describes how it works.

- **On by default.** Until now, agents stayed quiet unless a person turned on proactive behavior. Lance
  chose to have this one on from the start, because it only continues a conversation that the person began.
  Each Skish has a **Check-ins** switch under **Tools**.
- **Not a scheduled task.** A scheduled task runs in a thread of its own, does not see the conversation, and
  reports with a card. A check-in runs in the same conversation, so it knows whether the person already
  answered, and it arrives as an ordinary message. A reminder stays a scheduled task, because a check-in
  may say nothing.
- **Visible while it waits.** A faint line under the answer says when the Skish may write, shows what it plans to
  ask, and cancels it. We compared this with a small time beside the message buttons, which did not explain
  itself, and a row above the message box, which stayed in view all day.
- **It only reads.** A check-in has no commands, file access, MCP servers, or tools that change something, and it cannot ask
  for approval. Nobody may be there, and the conversation may hold text from an email or a web page.
- **It does not chain.** Only an answer to the person can plan one, so a Skish that gets no reply does not ask again.
- **Saved with the message.** The plan is a field of the answer that made it (schema 59), so it moves into a private Skish's
  vault, and is deleted, together with the conversation. The turn's answer stays hidden until the Skish
  decides to write, so a silent, failed, or interrupted check-in never shows.

## 2027-01-01. Wave 3 Tier 2: native PDFs, session-scoped tainting, Computers v2, shared channels, MCP resources/prompts, app bridges, and background processes

**Five larger capability slices closed the remaining major workflow gaps (leaving memory backend redesign for separate design review and keeping voice cloning out of scope):**

- **Uploaded PDFs go to providers as native document blocks.** `documents.ts` validates `%PDF-` magic bytes and sends up to 4 PDFs (10 MiB each, 20 MiB total, sharing a 28 MiB encoded cap with images) as Anthropic `document`, OpenAI Responses `input_file`, or OpenRouter `file` (only for models that advertise `file` input, avoiding OpenRouter's paid OCR fallback). Claude Subscription caps individual PDFs at 1.2 MB and drops older media before hitting its 2 MiB settings limit. Two-stage rejection recovery strips current-turn PDFs first before saved ones, and overflow handling drops PDFs before summarizing.
- **Outside-read approval friction resets across feed summaries, and routine Google writes can opt into automatic runs.** `outsideReadKinds(threadId, "session")` limits URL and new-work approval triggers to reads at or after the latest feed summary card (while memory provenance still checks the full thread so earlier email details cannot be saved silently after compaction; note that summary text itself does not re-trigger URL/new-work cards). Per-agent `autoGmailLabels` and `autoCalendarWrites` (off by default) let agents label mail or edit strictly self-organized, guest-free personal calendar events without asking (requiring `organizerSelf === true` or a self-organizer attendee, `!attendeesOmitted`, and `If-Match: etag` so concurrent guest additions fail with 412 rather than overwriting); `gmail_send_message` and any event with guests, `notifyAttendees`, an external or omitted organizer, omitted attendees, or no etag still always ask.
- **Agent Computers gain screenshots, same-origin frames, controlled downloads, and macOS support.** `screenshot` delivers an ephemeral turn-only JPEG to the model (never persisted); `inspect`/`click`/`fill` traverse same-origin iframes up to 3 levels deep and list up to 10 cross-origin frames; `key` enforces focus/target guards right before dispatch; `downloads` and `save_download` pin the downloads folder and stream up to 25 MiB safely into the workspace (refusing links, unfinished files, and human-control periods). On macOS, Skishes detects Chrome/Chromium and runs it headless under a Seatbelt profile controlled over `--remote-debugging-pipe` with no TCP DevTools port (`--no-sandbox` inside Seatbelt because macOS cannot nest sandboxes, with outbound loopback limited strictly to Skishes' proxy port; live macOS verification is still pending).
- **Discord and Slack bots support opt-in shared channels, and MCP exposes resources and prompts.** Bots remain DM-only by default; owners can list up to 20 authorized channel IDs (defaulting to `@mention`-only). Schema 60 marks shared-channel threads persistently (`threads.shared_channel`, backfilling existing channel bindings on upgrade), enforcing one policy from turn 1 across both bot and web continuations: `conversation_search`, `read_thread`, fleet conversation tools, and granted MCP tools are disabled, memory writes always become proposals (ignoring `autoSave`), and approval/memory cards go to the owner's DM. Granted MCP connections expose `mcp_list_resources`, `mcp_read_resource`, `mcp_list_prompts`, and `mcp_get_prompt` (requiring approval unless at least one tool on that connection is `alwaysAllowed`, and scanning both text and decoded attachment bytes—including command-server env secrets—for leaks).
- **Saved app pages support opt-in origin and MCP allowlists, and agents get managed background shell processes.** This settles the open question on saved app pages calling MCP tools. `GET`/`PUT /api/agents/:id/apps/:slug/permissions` lets the person grant explicit `allowedOrigins` (filtered against Skishes' live origin at render time, updating CSP `connect-src`/`img-src` without `'self'` while keeping opaque-origin sandboxing) and `allowedMcpTools` (invoked through `window.skishes.callMcp` via `POST /api/agents/:id/apps/:slug/mcp`, sharing a per-tool serialization lock with chat calls and rechecking `allowedMcpTools`, `alwaysAllowed`, and unknown outcomes right before dispatch; permissions persist across page edits). `background_process` (`start`/`output`/`list`/`stop`) allows up to 4 concurrent sandboxed processes per agent with a 30-minute lifetime and immediate stop on Settings access/network/folder/host-place revocation or shutdown.

## 2027-01-01. Wave 3 Tier 1: Gmail uploads, LAN page reading, read-only private places, MCP readable folders, and host PATH

**Five focused follow-ups closed the remaining small capability gaps from the audit without weakening host isolation:**

- **Gmail sends and drafts with attachments use Google's `/upload` multipart endpoint, and Google responses are size-bounded.** Emails with attachments now post `multipart/related` (JSON metadata plus raw `message/rfc822`) to `/upload/gmail/v1/users/me/...?uploadType=multipart`, avoiding the 5–11 MB JSON endpoint cap while keeping plain emails on the JSON route. `GoogleAccount` caps all Google HTTP responses at 40 MiB (checking `Content-Length` and streaming bytes).
- **`web_fetch` reaches explicitly granted LAN and Tailscale addresses without polluting shared caches.** `WebSearch` and `local.ts` now check each hop against the person's `command-access.json` `lan` grants using `dialAddress` (host interfaces and reserved ranges stay blocked, and hostnames never match a grant). All non-public IP literal URLs—granted or not—stay on this computer (never sent to Exa or Firecrawl), skip the shared page cache, and Chromium receives only the single `IP:port` grant of a directly requested granted URL (never inherited across redirects from public pages).
- **`request_host_access` supports read-only private-place approvals.** Passing `mode: "read-only"` saves `"read-only:/path"` in the existing `allowed` lists without migrating existing writable entries, mounts with `--ro-bind` on Linux (read-only rules on macOS), refuses named services (`keychain`, `apps`, `services`) and sockets as read-only, and requires a new approval before upgrading to writable. (Note: on Linux, a read-only mount does not prevent connecting to a Unix socket inside an approved folder.)
- **Host owners can grant read-only folders to command MCP servers.** This settles the open question in `docs/open-questions.md`. Only the host owner may configure up to 20 validated absolute `readableFolders` on a command server (rejecting `skishesHome` and `hostTempRoot()` overlaps, canonical system temp roots including `/tmp` and `/private/tmp`, `/proc`, `/sys`, and `/dev`); agents cannot request folders through `mcp_add_server`, and a missing saved folder stops only that server.
- **Host-access commands can include owner-configured `extraPaths` or `inheritHostPath`.** `command-access.json` now accepts `extraPaths` (expanding `~`, validated as absolute paths) and `inheritHostPath` (default `false`), applied to `PATH` only for host-access commands (never sandboxed commands, while keeping synthetic `HOME` and granting no extra filesystem access on limited `ask` commands).

## 2026-12-31. Expand Agent Computers, Google integrations, loop headroom, web reading, and schedules (Wave 2)

**Following the Wave 1 capability fixes, we addressed the next tier of practical workflow limits across five areas:**

- **Agent Computers gain full control discovery, `<select>`, keyboard keys, tabs, and LAN grants.** `inspect` now accepts `controlsFrom` to paginate past 60 controls and reports native `<select>` options, `fill` can select options by label or value, `key` dispatches approved keyboard events (including agent-only `Escape`, refused in password/file fields and cross-site frames), and `tabs`/`select_tab` manage multiple browser tabs. `ComputerService` now passes the person's explicit `command-access.json` LAN grants to Chromium's proxy and restarts the browser if grants change; `PageBrowser.open` also accepts optional LAN grants for future reader wiring.
- **Gmail and Calendar paginate cleanly, and Gmail can download and send attachments.** `gmail_search` and `calendar_list_events` accept `pageToken` and return `nextPageToken` (with `timeMin`/`timeMax` echoed on Calendar so default windows do not drift across pages). `gmail_download_attachment` (under `gmail_read`) saves attachments up to 25 MB safely inside the workspace (or the encrypted vault for private Skishes), and `gmail_create_draft`/`gmail_send_message` encode up to 20 workspace attachments (20 MB total) as `multipart/mixed`, freezing the bytes before showing the approval card.
- **Long turns, older Anthropic thinking models, long commands, and slow proxied endpoints have more headroom.** Native loop limits rose to 120 rounds, 6 continuations, and a 60-second `Retry-After` cap. Anthropic API defaults rose to 32,768 output tokens (capped at 128,000 when reported), and models that support fixed-budget thinking without adaptive thinking (such as Haiku 4.5 and Opus 4.5) now use `thinking: { type: "enabled", budget_tokens }` (omitting `output_config.effort` on budget-only models like Haiku 4.5). Interactive shell commands allow up to 30 minutes (`1,800`s) and `command-proxy` idle sockets wait 5 minutes (`300,000` ms).
- **Web reading detects SPA shells, and blocked-site losses trigger search top-up.** `page-shell.ts` detects JavaScript-required notices, "Loading…" lines, and empty SPA roots with external scripts under 1,500 characters so `local.ts` opens them in Chromium and `page-browser-worker.ts` waits for real content instead of settling on placeholders. Sequential web search now asks subsequent providers to top up deduplicated results when `blockedSites` filtering left fewer results than requested, while still stopping at provider 1 when nothing was filtered out.
- **Schedules and skill catalogs are more forgiving.** Interval schedules now accept 1 minute to 30 days (with a **days** unit in the web editor, while unattended agent-created task preauthorization keeps its 7-day cap). On startup, overdue one-time reminders still run if less than 24 hours late (while recurring tasks keep the 5-minute grace window so waking a laptop never floods missed runs). When the 8,000-character skill catalog truncates descriptions, a footer lists the remaining skill names so the model can still discover and load them.

## 2026-12-31. Lift unnecessary capability limits without weakening host boundaries

**An external audit found several places where reasonable safety or UI defaults had turned into hard ceilings with no owner escape hatch.** We relaxed five independent groups of limits while keeping per-person isolation, approval boundaries, and secret protection intact:

- **MCP tools work in scheduled runs and bot threads, and carry larger payloads.** Setting up servers and granting tools stays in app chats, where the person is present. Once granted, tools work in scheduled runs and in the person's own Discord and Slack threads: tools marked **Always allow** run unattended, and other calls ask for approval (with scheduled runs' expiring approval cards). Unknown outcomes for a scheduled task are now tracked across runs of that task so the next run never silently replays an uncertain call. The 4,000-character argument cap now applies only when an approval card is shown; unattended calls may use the 128 KiB transport limit (now enforced for command servers too). Server limits rose to 512 tools across 32 pages, 2 MiB of definitions, and 256 KiB of result text so broad MCP gateways are not rejected wholesale.
- **OpenAI-compatible endpoints can opt into vision, image recovery is scoped, and Claude Subscription uses an idle timeout.** Each custom endpoint now has a **Supports images** switch beside **Supports tool calls**, off by default. When a provider rejects an image, Skishes strips only the current turn's images on the first retry and strips saved images only if that retry also fails. Claude Subscription now aborts after 180 seconds without output (up to a 30-minute total cap) instead of killing an actively streaming or thinking answer after 180 seconds of wall time.
- **Failed feed compaction keeps the live session, and overflow summaries keep tool output tails.** When summarization fails, times out, or returns blank text, Skishes posts no card and does not roll over the session, avoiding context loss; manual compaction returns HTTP 502. Overflow summarization now keeps up to 1,600 characters of tool arguments and 4,000 characters of tool output split 60/40 between head and tail so error lines and final results survive.
- **A missing granted folder keeps the Skish usable with a visible warning.** This settles the open question on missing folders. On load, a nonexistent folder in `writableFolders` or `readOnlyFolders` is omitted from active sandbox mounts and surfaced in `missingFolders` (in both the Skish's settings and Settings → Access), while `agent.json` keeps the entry so reconnecting a drive restores access automatically. Signed-in host owners can remove a missing folder from the UI. Adding a new nonexistent folder on save is still refused, and relative paths, paths overlapping `skishesHome` (even through symlinks above the missing folder), and symlink retargets are still refused on load.
- **Scheduled scripts, file search, and Tailscale LAN grants have room for everyday host jobs.** Scheduled workspace scripts now allow 5 minutes (up from 60 seconds) and 128,000 bytes of stdout (up from 32,000), the web task editor accepts 2,000 characters to match the server, and `POST /api/tasks/:id/run` disables the HTTP idle timeout so long manual runs do not reset the connection. Folder `search_files` now names up to five files skipped for exceeding 2 MB instead of silently returning "No matches". `command-proxy` moves Tailscale's CGNAT range (`100.64.0.0/10`) from unconditionally reserved into `privateLan`, so it remains blocked by default but can be granted as an exact `IP:port` entry in `command-access.json`.

## 2026-12-31. Tool and voice groups on a Skish's settings page start collapsed

**The Tools card showed every tool at once, so one large MCP server could make the page very long.** Each group is now
one row that opens: Skishes tools, Integrations, Built-in tools, and each MCP connection.

- **A closed row says how many of its tools are on,** such as "5 of 12 on".
- **A closed MCP row also says whether its tools ask first,** such as "2 of 5 run without asking". Otherwise, collapsing a
  server would hide the choice that matters most.
- **The page does not remember which groups were open.** Remembering them would let it grow long again.
- **Skishes tools stays one group.** Splitting it would add more rows to the closed page, which is the one people see most.
- **The Voice card works the same way,** with a row for each installed voice model. The row names the chosen voice, or says
  how many voices the model has when the choice is in another one.

## 2026-12-31. A search for recent news can ask every provider at once

**We ran the research for the same daily news report twice, once with this computer's search and once with Exa. They found
17 and 18 stories, and only about half of them were the same.** Each missed major news that the other had. Asking the next
provider only when the first one fails never shows that, so the owner can now turn on a search that asks all of them.

- **Only searches with `published_within` do this.** Those are the ones for news, where missing a story matters. For other
  questions, one provider's answer is usually enough, and a second one only costs time, tokens, and credits.
- **It is off until the owner turns it on,** because it sends each search to more services and uses up each one's limit.
- **Each provider keeps its full number of results.** Splitting the number between them would drop the stories that this is
  meant to add. The price is a longer answer: with Exa and this computer, about 3,000 more characters.
- **Pages that several providers found come first.** The places are joined with reciprocal rank fusion, which needs no
  scores from the providers. Copies of one story on different sites are not joined.
- **The agent hears when a service did not answer.** In a trial of the joined search, 5 of 21 searches seemed to have only
  this computer's results, most likely because of Exa's free limit. The agent could not know that, and it blamed the topic.

## 2026-12-31. A search can be limited to the past day, week, or month

**An agent that researches news can now ask for recent pages only,** with `published_within` in `web_search`. Before, it
put dates into the query, and evergreen pages still filled the results.

- **On this computer, a limited search asks only DuckDuckGo and Yahoo.** We sent six searches with each limit to the four
  engines. With a limit, nearly every result from those two whose date we could see was recent. Bing has no time limit in
  SearXNG, and most of Mojeek's results showed no date, with several old ones among the rest. When both engines block the
  host, the next provider is asked, as with any search.
- **Exa's plain search tool takes no date, so a limited search uses `web_search_advanced_exa`** on the same server. It
  answers in JSON, which Skishes turns into the same text as other results. Exa's limit counts whole days.
- **The date that an engine goes by is not always the day of publishing.** In the live check, two articles from July 2025
  came back as days old, and Exa dated copies of older news as new. So the tool's description tells the agent to check
  the page's own date.
- **There is no "year" and no custom range,** because nobody has needed them yet.

## 2026-12-31. Web search shows dates and leaves out spam sites

**On 2026-12-30 we benchmarked web search for an agent that researches news: 8 runs over 4 SearXNG engine sets, and 5
HTML readers judged blind.** The engines and the reader were not the limit. Pages that refused Skishes, AI-written spam
in the results, and missing dates were. This change covers the last two.

- **More engines did not help, so the engines stay as they are.** A news set, a science set, and a wide set gave no
  measurable gain over the default set, and Bing News fails with a parsing error whenever a time range is set. Do not
  repeat this test without a new reason.
- **defuddle stays.** It tied for the best of the five readers.
- **Dates and authors are shown.** A search result shows `Published: 2026-12-29` when SearXNG or Firecrawl gives a date,
  and Exa already writes its own. `web_fetch` puts a line such as `Published: 2026-12-28 | Author: Ada Byline` under the
  address, from defuddle's `published` and `author`, or from Firecrawl's page metadata. In the live check, none of
  Bing's, DuckDuckGo's, Mojeek's, or Yahoo's results had a date of its own, so with SearXNG the date mostly comes from
  reading the page.
- **A date is shown only when the text names a year, a month, and a day, and the day stays as written.** A lenient parser
  turned "2026" into 2025-12-31 and "Dec 29" into 2001-12-29, and time zones moved some dates by a day. For a daily
  brief, a wrong date that looks exact is worse than none. A page that gives its time in UTC shows the UTC day, so an
  evening story from the United States can show the next day.
- **Spam sites are left out in Skishes, not in SearXNG,** so that the filter covers Exa and Firecrawl too. It works on
  separate results before they are cut to the number that the agent asked for, so that spam does not use up that number.
  A site matches with its subdomains, so `news.startrise.io` goes too, but `notndaa.ai` does not. When fewer results are
  left than the agent asked for, the result says how many were left out.
- **The shipped list is short on purpose, and the owner can allow each site on it.** It holds only sites that copy news
  or write it with AI, and that the benchmark's agents named as such. Leaderboards, release trackers, search tools, and
  news sites with a political side do not belong on it.

## 2026-12-30. A blue dot marks everything new, and a line shows where the person left off

**A scheduled report changed only an agent's preview and time, so it was easy to miss. Skishes now keeps how
far each person has read each thread, and shows what arrived since.**

- **There are two dots.** Blue means that something is new: an answer, a scheduled report, a task notice, or a
  memory proposal. Amber means that an agent cannot go on without the person, and it wins over blue. Memory
  proposals no longer have a dot of their own. Theirs goes away once the person has seen them, not once they
  decide, because a proposal blocks nothing. An amber dot stays until the person answers.
- **The feed opens at a line, such as "2 new since 8:02 AM".** The line stays until the person opens another
  conversation. When something arrives while they are scrolled up, a button counts it and leads there.
- **The row has a dot and not a number.** We compared a dot, a count, and a group of agents with news at the top.
  Counts made the agents read like an inbox, and the group moved rows out of the order that the person pinned.
- **The host keeps the read position** (`threads.read_at`, schema 58), so reading on a phone clears the dot on a
  computer. Writing in a thread also reads it, from any app, and so does an answer that the CLI printed.
- **Some threads never count.** A run or a thread between agents has a card in the feed that stands for it, until
  the person writes in it. A Discord or Slack thread has its answers there.
- What was there before the update counts as read, so that every agent does not light up at once.

## 2026-12-30. Web pages that are thin, long, or awkward are read better

**An audit of web search and page reading found pages that counted as read when they were not, and pages that
agents could not read past 8,000 characters.** These changes fix that. Some ideas came from comparing Skishes with another
open-source reader, but none of its code was used.

- **A stub is not a page.** A page that shows only a little text without its scripts, such as "Loading…", went to the agent
  as if it were the page, and Exa and Firecrawl never tried it. Now it goes to the next provider, and the agent gets the
  stub, marked as one, only when no provider reads more.
- **The owner's own Firecrawl server must land on a public address.** The server follows redirects itself, inside the home
  network, and Firecrawl has no option to stop it. Skishes checks the final address in the reply and refuses the text
  when it is not public. Firecrawl's service runs outside the home network, so its replies are not checked.
- **Agents can read on.** `web_fetch` takes `start`, and a cut page says where it was cut and how to read on. A page can
  show up to 20,000 characters, and several pages share 36,000 characters so that every note fits in one call's 40,000.
- **A small page cache, in memory only.** Pages stay for 15 minutes, up to 10 MB, and the least recently used page goes first.
  Without it, reading on would fetch the page or open Chromium again. A private Skish's pages stay out of it, because
  the cache is shared and outlives the lock of a private space. Nothing in web search was cleared at the lock before,
  because nothing was kept.
- **Exa reads one page per call.** Exa joins several pages into one text that Skishes cannot split safely, and the cache and
  reading on need each page apart. The cost is more calls toward the limit of Exa's free service.
- **The page reader tries a little harder** after a 4xx, a short Retry-After, a failed connection, or a slow site, and it reads
  meta charsets, deflate, feeds, and web pages that are sent as plain text. It still checks every address on the way and dials
  the address that it checked.
- **Account problems show even when some pages were read,** such as Firecrawl credits that ran out halfway.
- **Not changed:** malformed JSON from SearXNG already became a provider error, because every error inside a request
  does, so the next provider already tried. Defuddle already resolved relative links and dropped skip and permalink links.

## 2026-12-29. The settings can install the packages for Skish computers with the owner's password

**When `sudo` needs a password, Settings → Host features asks for it, so that nobody has to open a terminal.** The install
button could only work before on a host where `sudo` asks for nothing.

- **The password is used once.** Skishes gives it to `sudo` through standard input and never saves it. `sudo -k` forgets it at
  once, because an agent with host access could otherwise use `sudo` for some minutes.
- **Only for the fixed list of packages.** The request holds nothing but the password, so it cannot run another command.
- **Polkit's own window lost.** It opens only on the host's screen, so it does not help from a phone or on a server without a screen.

## 2026-12-29. The person can let an agent give their other Skishes new work without asking

**The card for a task, a prompt, or instructions that an agent writes for another Skish after it read outside content
now offers Always allow, for the agent that asked.** An agent that manages the others showed ten cards in one
afternoon, and nine of them had no way to stop the next one.

- **Scripts and new access still ask.** A script runs commands with nobody there, and a new tool or network access gives a
  Skish more reach. New Skishes ask too, because they come with tools and network access of their own.
- **It does not cover the agent's own tasks and instructions,** so outside content cannot use the choice to
  rewrite the agent that holds it.
- **It covers chats only.** A scheduled run, or a turn that another agent started, asks as before.
- **The cost:** an email or a web page could trick an allowed agent into planting instructions in another Skish. The
  card and the settings say so, and asking stays the default. The agent's tools cannot set the choice.
- **It has no choice for all Skishes,** because few agents manage others.

## 2026-12-29. A person can sign in to sites in their Skish's browser

**Take control in the live view of a Skish's browser lets the person use it with their own mouse and keyboard. The Skish can then read
what their account can read, and asks before it presses a button or types.** Reddit led to this. It closed its feeds and its open
API, and it shows signed-out programs a check for people.

- **The person signs in, not the Skish.** The Skish never gets the password, and it cannot see the browser until it gets control back.
  A saved password that the Skish fills in lost, because a page could trick the Skish into typing it somewhere else.
- **Approval on every site, not only after a sign-in.** Skishes cannot tell reliably whether a site has an account signed in, and a rule
  that depends on it would fail silently.
- **Links are free, because Skishes opens their address instead of clicking.** Reading a site would otherwise need a card for each page.
  A site can still have a link that does something, such as signing out. We accept that.
- **Skishes does not hide that a program controls the browser.** Hiding it would help against some checks, but it would trick the
  site. Reddit's sign-in page opened in this browser on 2026-12-29, sometimes after a check that the person has to answer. Nobody has yet tried reading Reddit with an account.
- **Xvfb runs without GLX.** On a host with an NVIDIA card, its driver crashed Xvfb inside the sandbox.

## 2026-12-29. Skishes can search the web and read pages from its own computer

**On a Linux host, the owner can install SearXNG from Settings → Web search. Skishes runs it in Podman for searches and reads
pages itself. Exa and Firecrawl stay as choices.**

- **SearXNG and our own reader, not a Firecrawl server.** We first built an installer for Firecrawl. It needed six containers,
  3.5 GB of disk space, and 1.2 GB of memory, and SearXNG did its searches anyway. SearXNG alone takes about 300 MB and 120 MB.
- **A plain request first, a browser second.** Most of the 12 pages in our trial needed only a request. A page with little
  text, or one that refuses the request, opens in the Chromium that Agent computers already use, once, with an empty profile.
- **Two dependencies, `defuddle` and `linkedom`.** They find the main text of a page and turn it into Markdown without a browser.
  They run in a process of their own, which Skishes can stop when a page is too much for them.
- **Four engines: Bing, DuckDuckGo, Mojeek, and Yahoo.** SearXNG turns most engines off by default, which left only DuckDuckGo, and
  it asked for a CAPTCHA after about four searches. With four, each of 30 searches in a row had results, although DuckDuckGo
  and later Mojeek blocked us.
- **Podman without administrator access, not Docker.** Membership of Docker's group is as good as root.
- **Neither part can reach the home network.** The pod's first container replaces its routes, so that only public addresses are left,
  and nothing starts if that fails. The reader checks each address and each redirect.
- **A fixed version.** The image is named by digest in `searxng-pod.ts`. Only Install and Update download it, so the server
  adds no update check of its own.
- **It lives as long as Skishes.** It keeps no data, so each start is a new pod with a new port and secret, and a restart
  after a crash replaces whatever is left.
- **Reddit is still closed.** It shows our browser a check for people. Searches with `site:reddit.com` find threads with short
  excerpts, so the error tells the Skish to do that. Skishes does not try to get past the check.

## 2026-12-29. A private Skish keeps its files in its vault

**A private Skish can create, read, change, and search files, such as a journal. The files are rows of its encrypted
vault, and they are never on disk as plain text.** Until now it could not use files at all, because its file tools wrote to a folder.

- **The vault already had what files need:** encryption, the lock, saving, and backups. One encrypted file for each
  document lost, because it needs its own key handling, and its names, sizes, and dates would show in the folder.
- **No commands.** A command needs plain files on disk. A folder in memory (tmpfs) that commands could use would work only on Linux,
  and it can still reach the disk through swap.
- **20 MB for each Skish.** The host encrypts the whole vault when it saves, at most once a second. On the owner's
  computer that took about 6 ms with 1 MB of files and 55 ms with 20 MB. Years of daily writing fit in it, but photos do not.
- **Workspace files move in and out with the Skish.** Files no longer stop a move, but a link in the workspace does.
- **The Skish manages its own workspace.** It also has `delete_file` and `move_file`, because it has no shell for `rm` and `mv`. Other
  Skishes do not get them. There is no trash, so deleting a folder needs `recursive`, a move never replaces anything, and
  the workspace cannot be deleted at once.
- **Attachments still wait.** They can be 25 MB each, so they do not belong in the vault's database.
- **Its HTML files always open sealed,** because a page that can move its own frame could take the text along in an address.

## 2026-12-27. Search on a phone is an icon in the top bar

**The phone's list no longer has a bar at the bottom. Search is an icon at the top that opens a field across the top
bar, and All pages moved up beside it.** The search field sat at the bottom of the screen, where a chat has its
message box, and people took it for one.

- **The bottom of the screen now only means "write a message".** An icon at the bottom that opened the field in place
  lost, because the open field would still have been where the message box goes.
- **A field at the head of the list also lost.** It was easy to notice, but it pushed the list down, scrolled out
  of reach, and was still a text box on the first screen.
- **The cost is a longer reach for the thumb,** and five icons in the top bar.
- **In the private space, the lock stays beside the open field,** because it is the way out.

## 2026-12-27. Web search has a second provider, and a failed search says why

**The host owner sets up Exa and Firecrawl under Settings → Web search, and Skishes asks the next one when
one fails.** Searches failed with "Exa could not complete the web request" when the host had used up Exa's free
limit. Exa sends that limit as a successful response with an error inside, and Skishes had discarded the text.

- **An error names its cause:** the limit, a refused key, no credits, or a site that the provider cannot read. When only
  Exa's free service is left, it also tells the agent to point the person to the setting instead of trying again.
- **Fallback is per page.** Exa can read some pages of a request and not others, so only the others go on.
- **The order is also the list of who is contacted.** "Only Firecrawl" exists because someone with their own server may
  not want searches to leave for Exa. Until the owner chooses, their own accounts come before the free service.
- **Firecrawl can be the owner's own server.** That server is inside the home network, so Skishes first checks that a
  page's address is public. Pages read through Firecrawl's service are not stored in its shared cache.
  The open-source server has no such cache, and it refuses the option.
- **A Firecrawl server needs SearXNG to search.** Without it, DuckDuckGo blocked every trial search, and Firecrawl reported
  success with no results. Skishes therefore treats an empty search from an own server as a failure and asks the next provider.
- **The keys left Settings → Secrets,** where a person had to know the name `exa.api_key` and where agents can list names.
- **This does not reliably open Reddit.** Reddit refused Exa, plain requests, and a clean headless browser. In a trial of a
  Firecrawl server on 2026-12-29, it answered most page loads and then blocked one.

## 2026-12-27. A Skish can have its own context window, and small local models are summarized in time

**A Skish that uses an endpoint has an optional context window in its settings, beside its model. Skishes also reads the size from
llama.cpp, recognizes when llama.cpp or LM Studio runs out of context, and fits a feed's summary to the window.**
A conversation that outgrew a llama.cpp server failed with its error, because Skishes did not know the wording.

- **Empty means the default,** which is the endpoint's own setting, then the size that the server reports.
- **The Skish's number wins,** because one endpoint can serve models of different sizes.
- **It is only for endpoints.** The other providers' limits are not the person's to set. The field is hidden there, and a
  number that was set earlier does nothing until the Skish goes back to an endpoint.
- **It goes with the Skish's model.** A thread that was moved to another model uses that model's window.
- **Only a person sets it.** The Skish's own tools cannot, because a wrong number makes it lose older messages early.
- **Regular threads still wait for the overflow error.** A server that cuts the start of a conversation without
  an error is not noticed there.

## 2026-12-27. Settings explain themselves with labels, not descriptions

**Most descriptions in Settings, on the You page, and in a Skish's settings are gone.** This replaces the
sentence under each section's name from 2026-12-20. Nearly every control had a sentence or a paragraph under it,
which made simple pages long and hid the few notes that matter.

- **A note has to earn its place.** It stays, as one short sentence, only for a risk or a cost that the label cannot
  show, for something that blocks the setting and how to fix it, or for a value that a person could not guess.
- **We changed labels that relied on their description.** For example, "Compact long feeds" is now "Summarize
  older messages for the model", and "Completed replies" is now "Answers that finish while you are away".
- **The safeguards stay.** Saving memory without asking, always allowing web addresses, MCP tools that run without
  asking, commands on the host, thread titles, and website icons still name their risk. The popups beside
  **Always allow** buttons in chat did not change.
- **Setup of the private space keeps its text,** because a lost passcode or recovery key cannot be undone.

## 2026-12-25. A failed answer says why it was empty, and the person can retry it

**An error under the newest answer now has a Retry button. An empty reply names what the model sent instead.**
A local model server returned three empty replies in a row. The error said only that, and the way on was to
type "Try again."

- **Retry goes on, and does not start over.** The session keeps the person's message and every step that ran.
  The agent gets a note that asks it to go on and not repeat a step that sends, changes, or deletes something.
  This relies on the model, as a typed "Try again." did.
- **The failed answer stays above the new one,** because its steps may have changed something.
- **It is only for the newest answer in a feed, a thread, or a bot's conversation.** Groups, scheduled runs, and
  conversations between agents have their own rules for who goes next.
- **The error names thinking without an answer, the finish reason, and the output tokens.** Local servers send
  thinking in `reasoning_content` or `reasoning`, which Skishes only notices and does not keep. We did not add a parser for tool calls that
  a server leaks as text, because the right fix is in that server's template.

## 2026-12-24. One private space with one lock replaces a lock on each Skish

**A person's private Skishes now live in one private space. One passcode, recovery key, and set of passkeys
opens all of them, and none of them shows until then.**

- **One lock is less work and hides more.** With a lock on each Skish, the sidebar named each one, and each had its own
  passcode and recovery key to keep. The cost is that one leaked passcode opens every private Skish of that person.
- **The way in shows for everyone.** The lock button is there before a person has a space, so it does not
  give away that somebody has one. The lock screen names no Skish.
- **One control says where you are, and it is the way out.** The lock button turns to the app's accent color and says **Lock**.
  We tried a tint over the whole app, and then a card on top of the list with a mark on each page. Both were too busy.
  The cost is a quieter sign on a desktop, low in the corner, and one more press to open Settings while the space is open.
  We compared a separate window, a separate page, and this swap of the sidebar, and the swap is the least to learn.
- **Leaving locks it.** Nobody has to remember a second step. Loading the app outside the space counts as leaving, because the
  lock would otherwise open the space again without a passcode. The cost is that a new tab locks the space in the first one.
- **Older private Skishes are deleted, not moved over.** Skishes had two users and no private Skish that they wanted to keep, so an
  import would have been code that nobody ran twice.
- **Notifications are a switch on each Skish,** on by default and off for a private one. From a private Skish, one says
  only "You have a new message", so that a locked phone does not say that a private Skish exists.

## 2026-12-26. The host shrinks large images before it sends them to a model

**A 5 MB screenshot made every answer in a chat fail on Claude Subscription.** Claude Code refuses a settings
file over 2 MiB, which is how Skishes passes it the conversation. The image stayed in the history, so later
messages without an image failed too, and the error did not give Claude Code's reason.

- **The host makes the smaller copy, not the person.** It uses the image support that is built into Bun, so
  there is no new dependency. The chat keeps the original, and the copy exists only in memory during the turn.
- **Copies are WebP at up to 2,576 pixels for Claude.** Anthropic scales larger images down to that size itself.
  WebP keeps transparency, which JPEG loses. An image that is small enough goes out unchanged.
- **The oldest images make way first, and then earlier messages are summarized.** One image or a long
  chat can no longer block a conversation. The cost is that a request with many
  detailed images can lose the oldest ones.

## 2026-12-24. The person can let an agent open any web address without asking

**The card for a web address that an agent wrote itself now offers Always allow, for that agent, and Allow
for all Skishes.** The card arrived a day earlier. In a news report it came back for one page after another,
and a scheduled run skips such pages without asking.

- **The choice covers every address, not one site.** An agent that does research opens new sites all the time,
  so a list of sites would keep asking. The cost is that a page or an email could trick an allowed agent into
  sending something private in an address. The card and the settings say so, and asking stays the default.
- **It covers scheduled runs too.** They cannot show the card, so otherwise the choice would not help a report.
- **One answer settles the cards that already wait** for the agents that it covers, because an agent often
  opens several pages at once.
- **It works like the choice for skills.** An agent's own `webPermission` wins over the person's, and the
  agent's tools cannot set either one.

## 2026-12-23. An agent asks before it opens an address of its own making, and outside content keeps its mark

**A security review found that a web page or an email could make an agent send private data out in a web
address, and that text from outside lost its mark when it moved to another conversation.**

- **Made-up addresses need a card.** This starts once the conversation has read outside content. An address
  opens at once when the person wrote it, or when it stood in something that the agent read, such as search
  results. Every other one could hold a note or a password for the site that it names. A scheduled run gets a
  refusal instead of a card, because nobody may be there, and the refusal tells it to search first.
  The cost is a card when an agent opens a page that it knows from memory, late in a conversation.
- **Reports, group results, and messages between agents carry the mark.** A chat could save an account number
  from a scheduled report without a card, although the run itself could not. This replaces the earlier
  rule that another agent's reply never counts as outside content.
- **An MCP server cannot load the host.** One tool's definition may take 64 KB, and all of them 512 KB. A server's
  own notices start at most one refresh every five minutes. A person can refresh at any time.
- **The issuer exception for Strava accepts one exact name.** The sign-in server is asked twice, and the second
  answer was not checked. It must now name the same issuer as the first.

## 2026-12-23. Sign-ins end everywhere that they reach, and shared resources have limits

**A security review found places that outlived a sign-in, and ways for one member or agent to fill the host.**

- **Notifications belong to a sign-in.** Before, a device kept getting them after a password change signed it
  out. The device now pauses instead of being deleted, so signing in on it again is enough. Devices from older
  versions keep working until the next password change or until the web app opens on them, which ties them.
- **A restore ends all sign-ins, invites, and reset links.** A backup would otherwise bring back access that
  the owner had ended. Passwords cannot be checked this way, so the guide asks to change them.
- **The CLI's sign-in goes only to the host that gave it.** A file from an older CLI names no host, so it goes
  only to an address on the same machine.
- **Other sites cannot show Skishes in a frame**, and a backup's temporary database is in a private folder.
- **A member's emoji meanings reach only their own agents.** They are text in the instructions, so they
  could steer another person's agent. The host owner's meanings still reach every agent.
- **Limits:** 100 emoji for each person and 300 for each host. 200 pages and 50 MB of them for each agent.
  200 versions of each page and 250 MB of versions for each agent, after which the oldest go first.

## 2026-12-23. Bot cards show all of what they ask, and an answer cannot hold a form

**A security review found ways for hostile text to hide in a bot's card, to leave through a bot's
message, and to stay in the web app too long.**

- **A bot card with buttons shows its whole text.** A long memory was cut at 700 characters, so its end could
  be approved unread. A card that is too long for one message now has no buttons and points to Skishes. We chose
  this over a card in several messages, because the buttons could then stand far from the text.
- **Bots send no link previews.** Discord and Slack fetch a previewed address at once, so an answer that outside
  content steered could send data to a site with no click.
- **The Slack token goes only to Slack.** The person who adds a remote file chooses its address. Skishes now
  checks that address, and each redirect, before it sends the token.
- **Answers cannot hold forms or the app's own markers.** Task list checkboxes stay. The page's policy also
  stops a form from being sent to another site.
- **Locking and signing out remove everything.** The web app remembers which Skish each loaded thread belongs
  to, so a lock removes them all. Signing out clears the page before it leaves, and a page that the browser kept
  checks its sign-in when it is shown again.

## 2026-12-23. A private Skish's threads never go to the title model

**A thread with a private Skish keeps the start of its first message as its title.** Before, the first
message and the start of the answer went to the title model, which the host owner sets for the whole host
and which can be on another provider than the Skish. Someone who runs a private Skish on a local model
would not expect that. The Skish's own model could write the title instead, but that is one more request
for little gain, and a person can still rename the thread.

## 2026-12-23. Outside content cannot rewrite a Skish without a card, and hostile text cannot freeze the host

**A security review found that a chat approved more than the person asked for, and that three text
searches could stop the host.**

- **A chat is no longer a blanket approval.** An agent asks before it turns on a tool or Internet for commands
  that the person has off. Once the conversation has read outside content, it also asks before it saves new
  instructions, a new agent, or a task's prompt or script. Memory had this rule already, and those texts act
  with more force than a memory. Everything else still applies at once, so an ordinary chat shows no
  new cards. The card shows the whole text, and no longer cuts it at 2,000 characters.
- **Hostile text costs little time.** The patterns for page titles and the skill scan now read each line
  once. A model writes the pattern of `search_files`, so nothing can promise that it is quick. A pattern
  with repeats runs in a process of its own, which Skishes ends after 20 seconds in all. A worker
  thread was not enough: ending one did not stop the pattern that it ran.
- **The job that signs a release never runs a build.** A build holds the code of every package. The manifest's
  version, commit, and schema version now come from the source, and the build job checks that the build reports
  the same. Only the steps that publish get the token that can write, and dev builds come only from `main`, as
  stable ones did.

## 2026-12-23. Private Skishes count every wrong passcode, and hold their settings behind the lock

**A security review found ways around the passcode of a private Skish, and one way to lose a vault.**

- **Tries run one after another.** Before, many tries sent at once all passed before the first wrong one counted.
- **Spaces, dashes, and full-width digits no longer make a passcode stronger.** `1 2 3 4 5 6` was rated very
  strong, so its vault did not take the device key. A passcode keeps its old rating until it is changed.
- **An open vault keeps its own copy of its key.** A problem right after opening erased the
  key while the vault stayed open, and the next save then used the erased key.
- **A new passcode locks the Skish in every other session.** Changing its tools, network, model, or
  passkeys needs it unlocked, and it answers in no conversation with other Skishes.

## 2026-12-23. A command cannot replace the folders that Skishes gives it

**A security review found that a command could put a link in place of a folder that it may write, and
that the next command's sandbox then followed the link.** Four rules now stop this:

- **The sandbox keeps each folder in place.** On macOS, a command cannot rename or delete the folders
  that it was given, or a folder above one. On Linux they are mounts, which cannot be renamed, and
  the folders above a blocked one are now mounts too.
- **The host does not follow a link.** An agent's workspace and home folder and an MCP server's folder must be real
  folders. Skishes records where each granted folder leads in `folder-grants.json`, and refuses a
  grant that leads elsewhere later. A person who moved a folder writes its new path in `agent.json`.
  An approved private place opens nothing once a link replaces it.
- **At the ask level, a command cannot make hidden files in the home folder.** A new `~/.zshenv`
  would run outside the sandbox. Bubblewrap cannot block a name that does not exist, so on Linux the
  home folder itself is read-only, and the visible files and folders in it stay writable. The cost is that a
  command there cannot make `~/new-project`, only `~/projects/new-project`.
- **All temporary folders share one parent that limited commands cannot open.** Before, one agent could change the
  files of another agent's running script.

An MCP server's settings can no longer hold variables such as `LD_PRELOAD`, which acted on the sandbox
program itself. macOS still lets a command read other programs' environment variables, and no sandbox rule
stops that, so [deployment.md](deployment.md#host-access) says so.

## 2026-12-23. Endpoints take a context window and extra request parameters

**An OpenAI-compatible endpoint has two new optional settings under Advanced: a context window, and
a JSON object that Skishes adds to every request.** The owner asked for control over temperature
and similar settings on custom endpoints.

- **One JSON field instead of sliders.** Servers accept different parameters, and the useful ones
  for local models go beyond sampling, such as `chat_template_kwargs` in llama.cpp. Fixed controls
  would offer settings that some servers ignore or refuse. Skishes refuses only the fields that its
  own loop sets.
- **The context window** came from the same review. Skishes knew it only when the model list
  reported it, so compaction could run too late for a small local model. The owner's number wins
  over the reported one, because a server can load a model with less context than it allows.
- **Both belong to the endpoint,** like the tool switch, and not to a model or a Skish. A person
  who needs two sets of values adds the server twice. A Skish's character belongs in its
  instructions.
- **Only endpoints have them.** Subscriptions and the named API providers stay as they were.

## 2026-12-23. Cache the conversation on Claude Subscription

**Each Claude Subscription request now marks its newest message with one cache breakpoint, so the
next request reads the conversation from the cache.** Skishes replaces Claude Code's messages with
its own, and those had no breakpoint. Only the tools and instructions were cached, and every
request paid the full input price for the whole conversation.

- **Found in live use.** On the owner's host, uncached conversation was 79% of Claude's input
  tokens. The benchmarks missed it because their conversations are short.
- **Measured.** The same three-message chat, with eight model requests on Opus 5.6, ran on hosts
  with the old and the new code. Uncached input fell from 69,998 tokens to 22, and the cost
  weighted by API prices fell by 53%. The time stayed the same.
- **One breakpoint, not two.** The API allows four, and Claude Code uses two of its own. A request
  with five is refused, so one stays spare. One was enough even after a round of 30 tool calls.
- **The cost.** Writing to the cache costs 1.25 times plain input, and the cache lasts five
  minutes. A turn with one request and no follow-up in that time costs slightly more than before.

## 2026-12-22. A line joins a Skish to the threads under it

**A thin line runs from a Skish's avatar to each thread listed under its row,** in the sidebar and
on a phone, because the indent alone did not show whose threads they were. The owner chose it over
one shared card, which looked heavy and close to the highlight of the open thread, and over a small
avatar on each thread, which already means "from" or "with" another Skish. The icon for where a
thread started moved from before the title to beside the time, to make room for the line.

## 2026-12-22. The terminal chat answers what a Skish waits for

**`skishes ask` and `skishes chat` now ask for approvals, answers, and private values.** Before, the
CLI ignored these requests, so the command waited without a word until someone answered in the web app.

- **An approval needs a typed key.** Enter alone, unknown keys, and lines typed before the prompt
  opened decide nothing.
- **Hidden values never share the chat's line editor.** A private Skish that locked during
  `skishes chat` asked for its passcode while the editor was still listening, so the passcode
  showed on the screen and stayed in the up-arrow history. The editor now closes first.
  `skishes auth login` hides the password in the same way.
- **Control characters are removed from text on a terminal,** because a model or a website could
  use them to hide part of an approval.
- **A script keeps waiting** instead of failing, because the person can still answer in the web app
  or with `skishes chat <thread-id>`.
- **No full-screen terminal app.** It would be a second client to keep in step with the web app.

## 2026-12-22. Bots can wear accessories in the Cutout style

**A bot can wear one piece in each of four places (head, eyes, face, and neck), and each piece can
have its own color.** The owner compared six styles, three each from two designers, and chose Cutout: a piece takes the
avatar's own color, with a gap around it. The others drew clothes in fixed colors, glossy toys, plain
silhouettes, enamel, and wire outlines.

- **A place holds one piece**, so pieces don't cover each other, and the editor has one row for each place.
  One long row for all 12 pieces was tried and dropped, because it hid the eyewear and the neckwear.
- **Pieces are solid parts, projected like the body.** A flat picture on top would not turn with it. There
  are no new dependencies, filters, or WebGL.
- **A hat reaches above the avatar's box** instead of making the body smaller, because most avatars show at 24 to
  32 pixels.
- **The gaps and a flat bot's eyes take the color of the surface behind the avatar** (`--avatar-cut`). Before, they were
  always the page's color, which would leave a pale outline around a hat in the sidebar.
- **Only bots have them for now.** Little Skishes keep their own planned set.

## 2026-12-22. Private Skishes need sign-in and start with no connections

**A private Skish can be made or opened only by someone who is signed in.** With sign-in off, a plain
`curl` to the host's own address read the chat and instructions of a private Skish that was open, so a
command of another Skish with host access could do the same. Setting a password is one step, and the pages that need
it link there. Private Skishes made without sign-in stay closed until the owner sets one.

**A Skish that becomes private loses its connections, and the person turns them on again one by one.** The
vault protects what is stored, not what the Skish sends to Gmail, a calendar, or an MCP server. New
Skishes already started without these. One that is made private later kept them, so the card now
names them and turns them off. Existing private Skishes keep what they have.

**Claude Subscription keeps its warning and nothing more.** It writes each request to temporary files
as plain text. The owner accepts that, because the model picker and the lock setup say so.

## 2026-12-22. Four places where a private Skish leaked are closed

**A check of private Skishes found four leaks, and each is closed at its source.** The tests in
`apps/server/test/sealed.test.ts` repeat the attempts.

- **Scripts of other Skishes.** The tool calls of a scheduled script ran without saying which Skish
  they were for, so they could read any vault that was open. Now `SkishesTools.call` runs every call as
  the Skish that made it, so a new way to call tools cannot skip the rule. Calls without a viewer
  elsewhere in the host still see open vaults, because the host's own work needs them.
- **The host log.** It kept the error of a failed answer and the Skish's name. The log itself now hides
  the details of anything that runs as a private Skish, so later error messages are covered too. The
  owner loses the reason in **Settings → Logs** and reads it in the chat instead.
- **MCP calls that got no answer.** Their arguments were in `skishes.db`. They are in the vault now.
  Opening a vault moves the ones that an older build saved, and clears them from update backups.
- **Website icons.** A link in a private chat made the host contact the site and keep its domain. Such
  links show no icon now. Domains that were saved before cannot be told apart from those of other
  chats, so they stay. The owner can delete `site-icons/`, and Skishes fills it again as needed.

## 2026-12-22. Host access has a level that asks before it opens private places

**The host owner now chooses what each agent's commands can use: its own folders, this computer with
questions about private things, or everything on this computer.** Before, host access was all or
nothing. On 2026-12-17, an agent with host access looked for an API key in another app's settings
while it helped with a fitness service. The owner was fine with that, but sometimes wants to be asked.

- **The sandbox enforces the middle level.** Commands run as the host user, in a Seatbelt or
  bubblewrap sandbox that allows everything except the blocked places. An instruction alone would
  not be a limit.
- **Private places follow a rule, not a list of apps.** They are every hidden file and folder in the
  host user's home folder. On macOS, they also include `~/Library`, the Keychain, the SSH agent, and
  opening or controlling other apps. On Linux, they include the user's service, desktop, container, and SSH agent
  sockets. Installed tools, such as `~/.bun` and `~/.local/bin`, stay readable but not writable.
- **The owner approves a place in chat:** once (for that answer), always for the agent, or always for
  all of their agents. The agent calls `request_host_access` with exact places and a reason. Skishes refuses a
  request for a whole home folder. Only the owner's agents can ask, because the files are the owner's.
- **Skishes' own data stays blocked at both host levels.** At the full level, the owner can turn that
  off for an agent.
- **Grants from before this change keep what they had,** including Skishes' data. macOS and bubblewrap
  allow no `sudo` in a sandbox, and macOS allows no nested sandbox, which Homebrew builds need. Turning the block on
  by itself could break an agent that the owner relies on.
- **What it does not promise.** The middle level guards against mistakes and a misled agent. A command can still change
  a project file that the person runs later. At the full level, a program can ask launchd or
  systemd to start something outside the sandbox, so the block on Skishes' data stops accidents only.

## 2026-12-22. One emoji on its own line is large

**An emoji that is alone on its line is 48 px high, and a person's message that is only one emoji has
no bubble.** The owner asked for the way that Apple's Messages does it, and chose 48 px over 32 px,
which looked like a small icon, and 80 px, which drew more attention than the answer.

- **Also at the end of a longer answer.** Messages enlarges emoji only when they are the whole
  message. Agents often close an answer with one, so the line decides and not the message.
- **People's own messages draw custom emoji too,** because a large 🎉 next to a plain `:party-parrot:`
  would look broken.

## 2026-12-22. An answer shows custom emoji as pictures

**When an agent writes the name of a custom emoji in an answer, such as `:party-parrot:`, the web app
shows the picture.** Before, custom emoji worked only as reactions, and the name showed as plain text.

- **Models write them anyway.** The instructions say to use custom emoji only in the `react` tool,
  but a local model still put one at the end of an answer. Drawing it also fixes older messages.
- **The instruction stays,** so that answers do not fill up with pictures that the agent cannot see.
- **Not turned into a reaction.** Skishes would have to guess what the model meant, and the guess is
  wrong when the emoji belongs in the sentence.

## 2026-12-22. A Skish with a passcode is a private Skish

**A Skish that has its own passcode and vault is called private. Lock and unlock only close and
open it.** Before, it was a "locked Skish" even while it was open, and **Unlock** opened it in one
place and removed its passcode for good in another.

- **Private, not protected.** The word says what the person gets: nobody else, and no other Skish,
  reads it. Lines that said that every account's data "stays private to you" now say who sees it.
- **Only the words changed.** `locked` in `agent.json`, the API routes, and the code keep their
  names, so Skishes that were locked before keep working. Older entries here say "locked Skish".

## 2026-12-22. The context stats show what filled the last request

**The Context panel splits the last model request into instructions, tool definitions, the
conversation so far, and the new message, in tokens.** Before, it listed four sizes in bytes,
which did not show whether memory, tool results, or a summary made a chat large.

- **Estimated, then scaled.** Skishes estimates each part from its size and scales the parts to
  the provider's reported input tokens. A tokenizer would be a new dependency and differs for each
  provider. The shares are rough, but the total is real.
- **Shares are of the request, not of the model's window.** The meter above already shows how full
  the window is. In a large window, most parts of a normal chat would round to a percent or less.
- **No row for each MCP server.** A prototype from 2026-12-13 had one, and it suggested another way
  to offer tools when definitions cost too much. MCP tools now load on request, so their
  definitions cost nothing until the model needs them, and they show as **Loaded on request**.

## 2026-12-22. The lock sits on a locked Skish's avatar

**In the sidebar and the phone roster, a Skish with a lock shows it on the bottom edge of its
avatar: solid and closed while it is locked, open and outlined while it is unlocked.** Before, the
same small lock followed the name in both states, the words "Locked" and "Unlocked" filled the
preview line, and the collapsed sidebar showed no lock.

- **On the avatar, not beside the name,** so that the lock is in the same place in the expanded
  sidebar, the collapsed one, and the roster, and no avatar or row moves for it.
- **A cut in the avatar, not a badge,** so that the row's own background shows around the lock on
  a plain, hovered, or selected row in either theme.

## 2026-12-22. Agents follow one default model, unless they have their own

**Settings → Models holds one default model, and each agent follows it or has its own.** Before,
the default only filled in the New Skish window, so moving every agent to a new model meant
opening each one's settings. The new page also lists every agent's model.

- **A link, not a copy.** A button that copies a model to every agent would also overwrite the ones
  that were set on purpose, and it would be needed again after each change.
- **An update changes no agent's model.** An older agent follows the default only if its model
  already equals it.
- **Open threads and scheduled tasks with their own model stay as they are**, because the person
  picked those models for that work.
- **The preference keeps its name, `newAgentModel`**, so saved choices and older clients still work.

## 2026-12-21. Bots keep their eyes open while working and waiting

**A working bot scans from side to side with small nods. After 30 seconds on one step, it tilts
its head briefly and returns to center.** Before, both states lowered the eyelids, which made
bots look angry. A bot holds the tilt only while it needs an answer from the person, so the two
states stay different. Both keep the usual blinks and the optional smile.

## 2026-12-21. Releases sign and publish in their own job

**The release workflow builds in a job that can only read the repository, and signs and publishes in
a second job that installs no packages. Every action is pinned to a commit.** Before, one job did
everything, so each package's install script and each test could read a token that can write to the
repository. The actions came from tags, which their owners can move to other code. To update an
action, change the commit and the version in the comment next to it.

This protects the token and the signing key. It does not protect the build itself: a bad package
could still change the binaries before they are signed.

## 2026-12-21. A long conversation draws only the messages around the reader

**The web app keeps all loaded messages, but a conversation draws one stretch of them**
(`Stretch` in `apps/web/src/transcript.ts`). It grows by 50 messages when the reader comes near an
edge. Opening an old search result loads every message back to it, and drawing them all froze the
tab for 1.2 seconds at 5,000 messages in desktop Chrome. It now draws 60, with no pause of 50 ms or more.

- **The host still sends every message back to the result**, so the loaded messages stay one unbroken
  run, as decided on 2026-12-17. Sending 5,000 takes little time. Drawing them was the slow part.
- **A long thread that was already loaded opens at its newest 50 messages**, for the same reason.
- **The Newest messages button is new**, because the end of the scroll bar is no longer the end of the
  conversation.

## 2026-12-21. Searches and memory saves do not hold up the host

The host answers everyone from one thread, so a slow query stops every answer that is streaming.
Measured with 200,000 synthetic messages, and 20,000 files of 10 KB, on an Apple silicon Mac:

| Work | Before | After |
|---|---|---|
| Message search for "the" | 130 ms | 35 ms |
| Check of a memory save against outside content, in a thread of 39 messages | 663 ms | 0.4 ms |
| The same check in a thread of 5,000 messages | 1.4 ms | 5.8 ms |
| Longest time that `search_files` holds up the host | 816 ms | 10 ms |

- **The memory check builds a small index of one thread's own messages.** We first planned to ask the
  index of all messages one thread at a time. That took 3.2 seconds in the thread of 5,000 messages
  when a phrase was not there, so it only moved the problem.
- **Message search still runs on the main thread.** A worker would hide the rest of the time, but it
  needs a second database connection, and it cannot read the vaults of locked Skishes.

## 2026-12-21. Changing your own password signs out your other sessions

**A new password on the You page ends every other browser and command line session of that person,
and cancels their unused reset link. The session that made the change stays signed in.** Before,
only a reset link or the owner's **Set password** ended sessions, so someone who changed their
password because another person had used their account did not get that person out.

The same security pass closed these gaps:

- **A skill scan stopped at 50 findings**, so many harmless ones could hide a danger and skip the
  **Install anyway** step. It now judges all of them and lists the first 50.
- **The approval card for another Skish's scheduled task** left out its model, effort, and fast mode.
  It now has the same rows as the card for a Skish's own task.
- **A stranger's message to a linked bot** is no longer saved, not even its ID.
- **A new MCP sign-in wins** over a refresh of the old tokens that ends after it.
- **Pictures of Skishes stay in the browser's cache, but only for the session that loaded them**
  (`Vary: Cookie`). We did not turn the cache off, because every page shows many avatars.

## 2026-12-21. Each locked Skish has its own passcode and recovery key

Decided: a person chooses a passcode for each locked Skish when they lock it, and Skishes shows
that Skish's own recovery key once. The passcode wraps the vault's key directly, and each passkey
opens only its own Skish. The passcode on the **You** page and each person's private key are gone.
One box with a strength meter replaces the choice between a 6-digit code and a passphrase: it
needs 6 characters or more, keeps the warning about weak codes, and mixes in the device key when
the meter says Weak or Fair.

Why: setting a passcode on the **You** page before the first lock was an extra trip, and one
passcode that opens every locked Skish lets one leaked passcode open them all. A separate recovery
key for each Skish keeps that separation for recovery too. No Skish was locked on the live host, so
nothing needed converting, and schema 54 keeps the old tables on any host where someone set a
shared passcode.

## 2026-12-21. A person sets where resting avatars look, for all of their Skishes

**Settings → Appearance → Avatars sets one resting direction for every bot and Little Skish
that a person sees. The direction is saved per person on the host, like the other appearance
preferences, and Reset to straight ahead goes back to the center.** It is one setting, not one
per Skish, because the direction usually fits the person's layout, such as Skishes that look
toward the conversation. It is stored as a point on a disk of radius 1, not as angles, so that
bots (which turn) and Little Skishes (which move their eyes) read the same value. It applies
only in Idle and Listening, the states that already face a nearby pointer, and it uses the same
turn as that pointer, so it needs no new room in the view boxes. Every other state keeps its
own motion. Because a resting bot now faces away more often, the view box also makes room for
an action, such as a nod, that plays while a bot faces a pointer or its resting direction. That
grew the full-size Block and Triangle boxes by one unit.
## 2026-12-21. Sleep stays a look, and a person can turn it off

**The Asleep avatar state stays cosmetic: nothing changes on the host when a Skish has been
quiet for a day. Settings → Appearance → Avatars → Sleep when unused (`avatarSleep`, on by
default) lets a person turn the look off.**

- Sleep doesn't change what a Skish does, so it's a matter of taste. A person who would
  rather not see dimmed avatars can keep every avatar awake.
- Giving sleep real work, such as tidying memory, is in the spec's product backlog. It would
  start model calls that no one asked for, so it waits for its own decision.

## 2026-12-21. A passkey's PRF output opens locked Skishes in place of the passcode

**Face ID, Touch ID, and other passkeys open locked Skishes through WebAuthn's PRF extension: the
passkey's output for a stored salt wraps the person's private key, and the host checks nothing
else.** A passkey sign-in usually proves who someone is with a signed challenge, but the lock needs
a key, not an identity: the host must not hold anything that opens a vault by itself. The PRF
output is a secret that only the passkey can make, so it can wrap the private key as the passcode
does, and the host never stores it. A signature check would add a server challenge and a public key
to keep without making the lock stronger, because whoever has the output can already unwrap the
key. A wrong output counts toward the same wait as a wrong passcode.

- **Passkeys unwrap the private key, not each vault,** so that one passkey opens every locked Skish
  and a passcode change keeps it.
- **Adding a passkey needs the passcode,** so that a session that someone left open cannot add one.
- **An unlock now counts the session's pages as shown.** The verification run found that a reload
  left the session hidden, so an unlock ended a minute later and a new unlock could not help.

## 2026-12-20. Locking an existing Skish cleans the update backups instead of offering to delete them

**When a Skish that already has history is locked, Skishes removes its rows from each update
backup in `backups/before-<version>/`, in the same way as from `skishes.db`, instead of listing the
backups and offering to delete them.** The plan offered deletion. A backup holds the whole
household's data, and it is what rolls back a bad update, so deleting it trades one person's
privacy for everyone's safety net, and a person who is not the host owner should not make that
trade. Removing one Skish's rows keeps the backup useful and needs no choice. A backup that Skishes
cannot clean, such as one from an older schema, is named in the result.

- **What would leave text outside the vault stops the lock** (workspace files, pages, a Discord or
  Slack bot, and script tasks), and the person removes it first. Moving those into the vault would
  need the in-memory workspace that is still out of scope.
- **Attachments are deleted, not refused,** because a chat often has one and a locked Skish
  cannot keep files. The card says how many before the lock.
- **The Skish leaves its groups,** because a group's messages stay in `skishes.db`. A chat with
  one other Skish stays, because neither can write to it after the lock.
- **The vault is saved before any plain row is deleted,** and the next start finishes a lock that
  stopped halfway, so that a crash can leave an extra plain copy but never lose data.

## 2026-12-20. Other Skishes' turns cannot see a locked Skish at all, even by name

**During another Skish's turn, `Agents.get` returns nothing for a locked Skish, so every tool that
looks a Skish up or lists Skishes leaves it out, even while its vault is open.** The plan listed
each tool that reaches other Skishes (`list_coworkers`, `message_agent`, `get_agent`, groups, and
the `fleet_*` tools) and added a check to each one. They all start from `Agents.get` or
`Agents.list`, so one check there covers them, and a new tool gets it by default. A test makes the
default Skish call fifteen of these tools while the locked Skish is open and fails on its name or
any of its words.

- **The lock switch left Labs.** Slice 3 sealed the last places that could show a locked Skish's
  words (notifications, the sidebar's thread titles, other Skishes, and the CLI).
- **Run scheduled tasks while locked keeps the vault open after Lock,** because a nightly journal
  prompt cannot run without the key. Lock still ends every browser session's unlock. The setting
  can change only while the Skish is unlocked in that session, so a session without the passcode
  cannot keep a vault open.
- **A message without a Skish goes to the first one that is not locked,** so that `skishes ask`
  never asks for a passcode that the person did not expect.

## 2026-12-20. The store checks who reads a locked Skish, so each route does not have to

**Each request runs as its browser session, and each turn as its own Skish, and the store answers
a vault that the reader has not unlocked as if it were closed.** The plan put the check in
`ownAgent()` and in each thread, search, and attachment route. Most of the routes that return a
locked Skish's content name a thread or a message, not the Skish, and the sidebar's thread list and
search merge every open vault. Checking each one would leave a new route open by default. The
store already decides which database answers each call, so it now also reads the caller from
`AsyncLocalStorage` and leaves out the vaults that the caller may not read. `ownAgent()` still
answers 423 for the routes that name the Skish, so that the web app can show the passcode screen,
and `eventStream` checks each live event. A test calls every route in `http.ts` as a session that
has not unlocked the Skish and fails if any answer holds its words. It found nine routes when the
check was turned off on purpose. Unlocks stay only in the host's memory.

- **Lock locks the Skish in every session,** and any session may press it. Locking shows nothing,
  and a person who walks away from one device should be able to close the Skish from another.
- **A turn reads only its own vault,** so that a coworker that the person asks in another chat
  cannot read a locked Skish that happens to be open.
- **Locked Skishes start in Labs,** behind the **Locked Skishes** switch, until slice 3 seals them
  from other Skishes, search, and notifications.

## 2026-12-20. A locked Skish's vault is a second database that the store switches to for one call

**The store answers a locked Skish's calls from its vault, an in-memory SQLite database with the same
tables as `skishes.db`, by pointing `db` at the vault for the length of one method call.** `bun:sqlite`
runs queries synchronously, so nothing else can run while a call uses the vault. The routing lives in
one table, `apps/server/src/store-vaults.ts`, and the store's 400 callers did not change. Encrypting
single columns in `skishes.db` would have changed far fewer files, but it would have left a locked
Skish's times, counts, and models readable, broken the SQL that reads text, such as previews and
search, and needed a check at every write.

- Calls across Skishes, such as the fleet tools, Usage, and conversations between Skishes, use only
  `skishes.db`, so they leave a locked Skish out without a check of their own.
- A test fails when a public store method is in neither the routing table nor the list of methods that
  only `skishes.db` answers, so that a new method cannot write a locked Skish's rows to `skishes.db`
  by accident.
- Locked Skishes refuse attachments and have no skills for now. Each would put text outside the vault.

## 2026-12-20. A person can turn off an agent's web, shell, and file tools

**Each agent has switches for the loop's own tools: web search and page reading, shell
commands, and workspace files (`builtInTools` in `agent.json`).** Until now they were always on
for any model that supports tool calls, and the Tools pane only described them. A model with
weaker safeguards, such as a local or lightly tuned model, should be able to chat, remember, and
use Skishes tools without a shell or write access to files.

- **Three switches, not one per tool.** They match the three groups that the Tools pane already
  shows. Reading files without writing them is what read-only folders are for.
- **Kept with the agent's access, not with `tools`.** `tools` holds the Skishes tools, which the
  agent's own profile tool may change. These are a safety limit like command networking, so only a
  signed-in person changes them, `update_my_profile`, `update_agent`, and `create_agent` refuse
  them, and they travel to the loop in `AgentAccess`, which every turn already carries.
- **Enforced when a call runs, not only in the list of tools.** A model can name a tool that it was
  not offered, directly or through `use_tool`, so the loop refuses the call by name.
- **All on by default,** so existing agents keep working, and `agent.json` saves only the tools
  that are off.

## 2026-12-20. Locked Skishes keep their data in an encrypted vault

**A person can lock a Skish behind a private passcode, and a locked Skish keeps its chats, memory,
and instructions in its own encrypted vault file instead of `skishes.db`.** A lock that only hid
the content in the app would leave it readable to anything that copies the database, a backup, or
the data folder, including a Skish with host access. Each vault is a whole SQLite database,
encrypted with AES-256-GCM and opened in memory while unlocked, so search and compaction work as
usual and no dependency is added. The plan and its slices are in
[Locked Skishes](spec.md#private-skishes).

- **Not a second host.** A second `SKISHES_HOME` keeps a database that is just as readable unless it
  sits on an encrypted volume, and it needs its own sign-in, address, and provider sign-ins.
- **One passcode per person: a six-digit code or a passphrase.** A code makes the lock easy to use,
  and Skishes says plainly that it is weak, because someone who copies a vault can guess a million
  codes offline in about a day. With a code, a device key that the host keeps outside the data
  folder (the macOS Keychain, or a `0600` file on Linux) also wraps the vault's key, so a copy of
  the data folder or a backup holds nothing to guess against. A recovery key is shown once. Losing
  both loses the vault's data, because a reset with the account password would let the host open
  the vault without the passcode.
- **Scheduled tasks wait while it is locked,** unless the person turns on **Run scheduled tasks
  while locked** for that Skish, which keeps the key in memory from the first unlock until the host
  restarts. A private journaling Skish with a nightly prompt is the case for it.
- **Sealed both ways.** Other Skishes cannot see or message it, and it cannot message them, join
  groups, change skills, or save to About you.
- **Any provider is allowed, with a warning.** Claude Subscription puts the conversation in
  temporary files and an environment variable while a request runs, so the app warns about it
  instead of refusing it.
- **No workspace at first,** because shell commands and file tools need plain files on disk.
- The name and avatar stay visible in the sidebar with a lock icon. An unlock lasts for one browser
  session, and it ends after 5 minutes without activity, after the page has been hidden for 1
  minute, at sign-out, and at **Lock**.

## 2026-12-20. On a phone, the model picker sits under the message box and opens a sheet

**A thread's model picker moves from beside Send to the row under the message box on a phone,
and every model picker on a phone opens its choices in a sheet from the bottom of the screen.**
Beside **Send**, the picker took about 40% of the box, so a placeholder such as "Start a new
thread with Becks" broke after two words. The row under the box already holds **Temporary** on a
new thread and the model picker on a computer, so the phone now matches the computer and loses
only one short row in an open thread. A sheet gives the providers, models, reasoning levels, and
fast mode full-size rows that are easy to tap, where the menu was squeezed to the width of the box.

- We also considered putting the model in the header under the thread's title, and hiding it
  behind the `+` button. The header option made the header taller and made the model look like
  part of the thread's name. The `+` option hid which model would answer.
- This replaces the entry "Phones use a roster instead of the sidebar drawer" on one point: the
  model picker no longer sits in the message box.

## 2026-12-20. A working time takes the color of the agent that is working

**The time on a working row, and the line on the phone's roster, use the accent of the agent that
is working in that thread.** They used the page's accent, which follows the agent on screen, so
Skish's running time turned pink while the person looked at a pink agent. Each mark now sets its own
tone from that agent's avatar (`activityScope` in `accent.ts`). In a shared conversation it is the
agent that is answering, and an avatar that is a picture keeps the page's accent.

## 2026-12-20. One search field

**Every search field in the web app is now one component, `SearchField.tsx`, which looks like the
app's other text fields.** The interface consistency scan
(`docs/reviews/2026-12-20-interface-consistency.md`, finding 4) found five looks: Threads, the
Artifacts filter, Settings → Skills, the Settings sidebar, phone Settings, the phone list, and the
emoji picker each drew their own field.

- **The owner chose design G, "Like a text field".** The field has the same border, corners,
  background, and focus ring as the other text fields, so that a search field reads as a field and
  not as a separate kind of control. A search icon sits inside on the left.
- **A clear button replaces the browser's own.** It is a small round × that appears only when there
  is text. It empties the field and puts the cursor back, so a phone keeps its keyboard open. The
  browser's cancel button looked different in each browser, so it is hidden.
- **Two sizes.** **Page** (40 px) fills its row: Threads, Skills, the phone list, and phone Settings.
  **Compact** (32 px) fits a sidebar or a toolbar: the Settings sidebar, the Artifacts filter, and
  the emoji picker. On a touch screen the text is 16 px, so that Safari does not zoom in.
- **Skills keeps its Search button**, because it searches outside the host and should not send a
  request for every letter. Enter still searches there.
- **The search dialog (⌘K) keeps its large input**, because that input is the head of the dialog
  rather than a field on a page.

## 2026-12-20. One look for empty and loading messages

**Every message that says that a list is empty, or that something is still loading, now comes
from one component with two sizes** (`EmptyState` and `Loading` in
`apps/web/src/components/EmptyState.tsx`). The interface consistency scan of the same day found
eight different looks for these messages, and "Loading…" in five of them.

- **The owner picked the "centered note" design.** The page size is for a page or tab that has
  nothing else to show, such as Pages, Threads, or Scheduled tasks with nothing in them. It shows
  an icon in a soft square, a title such as "No pages yet", one sentence, and a button only when
  there is one obvious next step, as Scheduled tasks has. The inline size is one line of muted
  text, for a card, list, popup, or pane that has other content, such as Memory or Secrets.
  Popups that center their content, such as the search window, center it too.
- **Loading uses the inline size with a small spinner** before the text, so a pane that is
  loading looks like the same pane when it turns out to be empty. The spinner stops for people who
  ask for reduced motion. Buttons that say "Loading…" during a refresh stay as they were.
- **The size follows a simple rule,** so that a new screen does not need a new style: the page
  size when the message is the only content, and the inline size everywhere else. The old CSS
  classes for each screen are gone.
- **Error messages keep the `field-note error` style.** They need to stand out, so they never use
  these components. That includes the workspace browser's "could not be opened" and "could not be
  read" lines, which used the muted style of an empty list before.

## 2026-12-20. Every Settings section starts with its name and one sentence

**Each section in Settings opens with its name from the navigation and one sentence about it**
(`apps/web/src/components/SettingsHead.tsx`). The Settings window draws this head once for every
section, from one list of sentences, so that a new section gets one too. Before, about half of the
sections had a title and an introduction of their own, and the rest started straight into their first
group or card. Some titles did not match the names in the navigation: "Saved secrets", "Household
people", "Host access", and "Custom emoji" are now Secrets, People, Access, and Emoji. The interface
consistency scan of the same day found the difference (finding 3).

- **One sentence, not a paragraph.** A longer introduction that mattered moved into the section as an
  ordinary note, such as where Secrets keeps its file, or what host access allows.
- **The main action sits on the right of the head**, such as **Add secret**, **Add emoji**, or
  **Refresh** in Usage and Logs. The section still owns the button and its state, and the head only
  gives it a place.
- **On a phone, the page header already shows the name**, so the head there shows only the sentence.
- **Two heading styles inside a section.** A group heading (14 px, weight 600, in the text color) marks
  parts such as Theme, Color, New Skishes, and Thread titles, and a card keeps its own title, such as
  a provider's name. Before, the headings came in four sizes and two colors, depending on which
  component drew them. The MCP servers section lost its card title, which only repeated the name of
  the section.

## 2026-12-20. Temporary chats keep nothing once the person leaves

**A person can start a temporary chat with a Skish, and Skishes deletes it when they leave it**
(`temporary` on a thread, schema 51). The owner accepts that model providers may log requests, so
this is about what Skishes itself keeps.

- **Memory is read, never written.** The Skish still knows the person. Skishes hides and refuses
  the `memory` tool there, and leaves out the memory reminder and the memory guidance. Skishes has
  no other memory writer, so there is nothing else to turn off.
- **Nothing outside the chat starts from it.** Messages to other agents, delegated threads, new
  threads, groups, and new scheduled tasks would outlive the chat, so their tools are hidden and
  refused there (`message_agent`, `start_thread`, `start_group`, `suggest_group`,
  `save_scheduled_task`, `fleet_save_task`). That was simpler and safer than deleting their traces
  later, because a conversation between agents and a task are shared and lasting. The agent tells
  the person to use a normal chat for them.
- **Workspace files stay.** Files that the Skish writes are its own work. Skishes' copies of the
  person's uploads go with the chat, because their names carry the chat's ID.
- **Leaving deletes it.** The web app deletes the chat when the person opens anything else, starts
  a new chat, or closes or reloads the page, with `keepalive`. Deleting reuses **Delete**, which
  stops a running answer first.
- **The host sweeps what a page could not delete.** It deletes every temporary chat when it starts,
  because no page can still be in one, so a chat does not survive a restart or an update. Every hour
  it deletes those without activity for 24 hours, but never one with a running answer.
- **Kept out of every list and of search** by a `temporary = 0` condition on the queries. Its messages
  still pass through the search index while it lives, because SQLite's external-content index cannot
  safely skip rows that are later deleted by a cascade. They leave it when the chat is deleted.
- **Backups never hold one.** The copy before an update and `skishes backup create` delete temporary
  chats from the database copy with `secure_delete` on, rebuild its search index, and leave out their
  attachment folders. The change lives in `Store.backupTo`, so the updater's code did not change.

## 2026-12-20. Named OpenAI-compatible endpoints replace the single Local model

**The host owner can add any number of named OpenAI-compatible Chat Completions endpoints under
Settings → Providers, and each one is its own provider.** Before, Skishes had one "Local model"
slot, so a household with llama-swap on a workstation and a hosted service such as Groq could use
only one of them. OpenAI, Anthropic, and OpenRouter stay as they were. Only the Chat Completions
format is supported, because every server that the owner named speaks it.

- **The existing setting migrates in place.** The `local` record in `auth/providers.json` is the
  first endpoint, named "Local model" until the owner renames it. It keeps the harness ID `local`,
  so agents, conversations, and saved sessions that use it keep working, and nothing rewrites the
  file. A new endpoint gets a random ID such as `endpoint-3f9a1c0b2e` that never changes, so a
  rename does not move anything.
- **The harness registry stays one shared map.** Skishes already passed the same `harnesses` map
  to chat, the scheduler, the HTTP routes, the usage stats, and the Skishes tools, and none of them
  copies it. `ModelEndpoints` (`apps/server/src/model-endpoints.ts`) adds and deletes entries in
  that map, so every reader sees an added or removed endpoint at once without a restart. An
  adapter reads its label each time, so a rename shows everywhere.
- **Removing an endpoint moves its assignments instead of blocking.** Agents, scheduled tasks, and
  conversations that used it move to the default provider (ChatGPT when Skishes has it) with its
  default model. This reuses `moveRetiredAssignments`, which now takes a fallback, so removal and
  provider retirement behave the same way. Blocking the removal would leave the owner to edit each
  agent first, and keeping a dead harness around would leave agents failing on every message. The
  web app names the affected Skishes in the confirmation. A running turn finishes, and the
  conversation starts a new session on its next message. A title setting that named the endpoint
  is cleared. At startup, an assignment to an endpoint that no longer exists moves the same way,
  which also covers agents on a "Local model" that was never set up. If `auth/providers.json`
  cannot be read, Skishes starts with no endpoints and moves nothing.
- **Tool support is one switch for each endpoint.** A switch for each model would need a list of
  models in settings and a second control in every picker, and servers report tool support in no
  standard way. One switch covers the common case of one server with one family of models. The
  owner can add the same server twice under two names, with the switch on for one of them.
- **A turn waits as long as the server needs before the first byte.** llama-swap loads a model on
  the first request, which can take 30 to 120 seconds. The turn's request has no time limit of its
  own, and Bun's fetch sets none either: a test request that waited 330 seconds for headers
  succeeded on Bun 1.4.5. So no change was needed. The model list keeps its 10-second limit, and
  a title request keeps its 30-second limit, so a cold load can cost a thread its generated title.
- **Usage stats label each endpoint by name** and count it under the `local` billing kind, which
  the Usage pane now shows as "Endpoint", because Skishes does not know an endpoint's price.
  Answers from a removed endpoint show as "Removed endpoint".
- **No new network traffic.** Skishes contacts an endpoint only at the address that the owner gave,
  and only to open the model list or run a turn.

## 2026-12-20. Skishes deletes old backups from before updates, and keeps the newest 5

**After each update that works, Skishes keeps the newest 5 `backups/before-<version>/` folders and
deletes the rest** (`apps/server/src/update-backups.ts`). Before, Skishes never deleted them, and the
docs said so. The owner's host had 134 of them, about 532 MB, and each new one is about 13 MB.

- **An update works when the new build starts and runs for a minute.** The build that the update
  installed prunes once, when the update that the store recorded names it. A build that crashes
  at start never prunes, a failed install records no update, and a rollback runs another build,
  so none of those delete anything.
- **"Newest" is the order of the updates, not of the versions.** It is the modification time of
  each `skishes.db` copy, with the version, compared by its parts, as a tie-break. Version order
  is wrong after a switch from Dev to an older Stable build, and folder names do not sort:
  `dev.100` sorts before `dev.99` as text, and the first folder, `before-0.2.0-dev.1`, has no commit.
- **The backup from before the running build always stays**, on top of the newest ones, because
  `update rollback` names it when it refuses.
- **Only the updater's own folders go.** A folder must be named `before-*` and hold `skishes.db`,
  and Skishes leaves one with any other file in place and logs it. It never touches archives from
  `skishes backup create` or the trash.
- **A crash halfway is safe.** Each folder is renamed to `.deleting-before-*` first, so that it
  stops counting as a backup at once, and the next prune removes what is left. Deletion runs on
  the async file API, eight folders at a time, so 130 folders take well under a second and do not
  hold up the host.
- **The owner sets the number in Settings → Updates.** The menu offers 1 to 50, and **Keep every
  backup** (0) turns automatic deletion off. The number lives in `host_settings`, so that it needs
  no schema change. The pane shows the count and the total size, and **Delete old backups** prunes
  now. `skishes backup prune --keep <n> [--dry-run]` works on the folder directly, so it runs even
  when the host does not, and needs at least 1.

## 2026-12-20. One date format module, one error style, and the plain fixes from the consistency scan

These carry out findings 1 and 5 to 8 of the
[interface consistency scan](reviews/2026-12-20-interface-consistency.md), as the host owner
approved them.

**Dates and times come from one module** (`apps/web/src/dates.ts`) in three formats: a time, a day
with a time, and a date. Before, the web app had six formats, including the browser's full default
("12/7/2026, 6:17:42 PM") in Logs and Updates and its bare date ("12/7/2026") in Secrets and Skills.
The day with a time is the format that the chat's time lines already used, and it now also says
"Tomorrow", for a time such as a plan's reset or a task's next run. A sentence form ("measured today
at 6:17 PM", "Resets on Wed, Dec 23 at 9:00 AM") lets the format sit inside text without "on Today".
The log keeps seconds, because two entries can come in the same minute. Counts keep their own number
formatting.

**Every error message uses `field-note error`.** Ten errors used the classes `secret-error` and
`auth-error`, which never had a style, so they showed as ordinary 16 px text. They now match the
other errors: 12.5 px in the error color.

**The task form is a page** (`/a/:id/settings/tasks/new` or `/tasks/<id>`). The page's top row leads
back to the list, so the form no longer adds its own "‹ Tasks" row, and a phone's back gesture closes
the form instead of leaving Scheduled tasks. Saving or cancelling steps back in the browser's history,
so the form leaves no entry behind.

**Smaller changes.** **Save memory without asking** is a switch, because it saves at once. **New task**
is a plain button like the other buttons that add something. Fields in a `.secret-field` label (the
`Field` component) take the `.field` style (14 px text, 10 px corners), which more fields used.

## 2026-12-20. On a phone, Settings is a list that opens into pages

**Settings on a phone opens on a list of every section, and each section is a page with a way back**
(`PhoneSettings.tsx`). Before, the sections were one row of tabs that scrolled sideways. The row was
about four screens wide, hid the search box and the group names, and did not show which section was
open.

- **Two other designs lost.** A sheet that opened from the title had no search and hid that the
  title was a button. Four group tabs at the bottom, with sections that opened in place, did not
  suit long sections such as System prompt.
- **Each step has a history entry**, at the address of the page below. The back gesture now goes from
  a section to the list, and a reload keeps the section open. Closing Settings removes its entries.
- **The state beside a name comes only from data that the app already has.** MCP servers and Secrets
  show none, because opening the list would then start requests.
- **Desktop keeps its window.**

## 2026-12-20. Avatars off the screen stop drawing

**A bot avatar that is scrolled out of view keeps its last pose until it comes back**
(`watchScreen` in `apps/web/src/avatar/engine.ts`). A conversation between agents shows an avatar on
every message, and each one drew on every frame, wherever it was.

- **The cost was real.** With 10 avatars in view and 100 scrolled away, desktop Chrome spent 39% of
  the main thread's time on them. It now spends 10%, the same as for the 10 in view alone (median of
  six runs of two seconds on an Apple laptop).
- **An animation that plays once can end late.** Happy eyes that started out of view show for up to
  two seconds when the avatar comes back. A hidden browser tab already worked this way.

## 2026-12-20. The accent follows the open Skish by default

**Match the Skish's avatar** is now on unless the person turns it off in **Settings →
Appearance**. This changes the default from the [2026-12-11 entry](#2026-12-11-let-the-accent-follow-the-open-agents-avatar), and the rest of it stands.

- **Every existing person gets the new default once** (schema version 50). Skishes saves all the
  preferences of a person together, so a saved "off" does not say whether the person chose it. A
  person who turns it off after the update keeps it off.
- **The palette still colors the app icon**, and the accent where no avatar sets it. The note under
  the palettes now says which of the two applies.

## 2026-12-20. One model picker everywhere

**Every place that picks a model uses the same button and menu** (`ModelPicker.tsx`): the chat, an
agent's settings, the New Skish window, a scheduled task, **Settings → Defaults**, and thread titles.
Before, scheduled tasks had their own copy of the menu, and thread titles had two plain lists.

- **The chat shows it as a pill, and forms show it as a field.** Only the button differs.
- **Thread titles have a switch beside the picker**, because the menu has no row for "no model". The
  menu lists only the providers that can write titles, and it leaves out the reasoning level and
  fast mode, which a title request does not use.
- **The menu opens toward the side with more room**, up or down, so a dialog does not cut it off.

## 2026-12-20. Four limits from the security review

The owner approved these after the [efficiency and security pass](reviews/2026-12-20-efficiency-pass.md).

- **Skishes does not start with remote access and no password.** Before, it started and refused
  remote requests, but it knew them only by their host name and forwarding headers. A proxy that
  hides both made every visitor look local, and a local visitor is the owner until there is a
  password. `skishes service install` checks this too, because the service manager would restart a
  host that refuses to start again and again.
- **Wrong passwords slow down the next try** (`apps/server/src/password-gate.ts`). After five for one
  username, each further one adds a wait of 1 second, then 2, up to 60. The wait belongs to the
  username and not to the address, because behind a proxy every visitor has the same address. The
  cost is that someone who keeps guessing can delay that person's sign-in. A username without an
  account gets the same work and the same answers, and at most four checks run at once, because
  each takes about 64 MB.
- **A page of an agent without internet access cannot leave its frame.** The page goes inside an
  `srcdoc` frame, and the page around it has a policy that allows no frame address. We did not use
  one policy for the whole web app, because it would also stop the pages of agents that do have
  internet access. WebRTC and the bare connection that Chrome opens before it blocks a page remain,
  because no policy in the browser stops them.
- **A public site cannot redirect a skill install to a private network.** The person can still paste
  a private address, so a skill registry at home works.

## 2026-12-20. A streaming answer renders once per frame

**The web app collects the pieces of a streaming answer for 16 ms and then renders them together**
(`queueStreamedText` in `apps/web/src/store.ts`). Each change to an answer renders all of its
Markdown again, which takes about 2.4 ms for 10 KB and 10 ms for 40 KB in desktop Chrome. Before,
every piece caused a render. One ChatGPT answer of about 7,000 characters arrived in 1,309 pieces
and now renders 336 times. A similar answer before the change arrived in 1,435 pieces and rendered
1,447 times.

- **No piece is lost or added twice.** Every change to the store adds the waiting pieces first, so a
  finished message, a step, or a fresh copy of the thread always comes after them.
- **It uses a timer instead of an animation frame**, because a hidden tab gets no animation frames.
- **A message that arrives while its thread loads now stays.** The host can make its copy of the
  thread before the message and deliver it after, and the older copy used to remove the message
  until the next load.

## 2026-12-20. Skishes opens a checked path without following links

**After Skishes checks that a file is inside an agent's folders, it opens the file by its real path
and refuses a symbolic link in any part of it** (`openReal` in `apps/server/src/pinned-fs.ts`).
Before, it checked the path and then opened it by name. A command that the agent was running could
swap a folder for a link between the two steps, and Skishes, which is outside the sandbox, then read
or wrote a file outside the agent's folders. In a test on macOS that swapped a folder in a loop, 16%
of reads returned the outside file. No read or write left the workspace after the change, on macOS
or Linux.

- **This covers** the agent's file tools, `attach_file`, image sources and generated images, the
  files of an MCP server that an agent wrote, and the workspace browser's open, download, and delete.
- **Links inside the folders still work**, because Skishes resolves them before the check.
- **A file larger than 16 MB streams without a `Content-Length`** when the workspace browser opens or
  downloads it, so the browser may not show how much is left. Bun never closes a file that Skishes
  opened for a response, so Skishes sends these files itself.
- **Listing a folder still goes by name.** The same trick could show the names of the files in an
  outside folder, but not their contents. macOS has no simple call in Bun to list an open folder.

## 2026-12-20. The color of the cursor is a setting

**Settings → Appearance → Color the cursor in the message box turns the accent on the cursor on or
off.** It is on by default, so nothing changes for a person who likes the colored cursor. When it is
off, the cursor has the color of the text, as it did before 2026-12-19. The setting syncs like the
other appearance settings. It covers only the cursor: the marks of a working agent keep the accent,
because they carry information.

## 2026-12-19. The feed records finished steps, and the status row shows the running one

**While an answer runs, the line above it names the last finished action and counts the finished
steps, such as "Edited sidebar.ts · 5 steps". Only the status row above the message box names the
running step and shows the time.** Before, both places showed the same step and the same time,
often a few lines apart.

- **Each place has one job.** The status row says what the agent does now, beside its avatar. The
  feed keeps the record, so that the person can check what the agent did.
- **The line names an action, not a thought.** A model thinks between most steps, and every
  finished thought has the title "Thought it through", which would keep replacing the name of the
  last action. The line uses that title only when nothing else has finished.
- **The line opens to every step, with the running one at the end**, because its full command or
  text may be too long for the status row. Each step that took a second or more shows its time.
- **A live voice call keeps the running step in the line**, because it has no status row. This is
  now the only place where the live step summary, and its accent color, appears.
- Two other designs were tried as mockups. A list of steps that opened from the status row left
  the feed with no record until the answer ended. A feed that listed each step as it ran, above a
  vaguer status such as "At the terminal…", moved the conversation with every step.

## 2026-12-19. The cursor and the marks of a working agent take the accent

**The cursor in the message box uses the accent, and so do the marks of a working agent: the time on
its rows, its line on the phone's roster, the live step summary, and a scheduled task's Running….**
The marks did not match: gray in the sidebar, blue on the phone's roster, and the blue of
links on a scheduled task.

- **The marks use their own tone of the accent.** The accent is made to hold white text. As small
  text on the sidebar's selected row it falls to 3.3:1, so it keeps its hue and gets deeper or
  brighter until it reaches 4.5:1, like an agent's name in a message.
- **The cursor uses the plain accent.** It is not text, so it needs 3:1, and every accent has more
  than that on the message box.
- **Color is not the only sign.** The time is also bolder, and screen readers hear "Working for".
- **The selected row stays gray.** An accent there would compete with the marks of a working agent.

## 2026-12-19. The host owner can sign in to Claude from Settings

**Settings → Providers has a Sign in button for Claude Subscription, and the card mentions the
version of Claude Code only when it is too old.** Claude Code's sign-in on the live host expired.
The card said "Requires Claude Code 2.1.337 or newer" above the real reason, so the expired sign-in
looked like a needed update, and the only way to fix it was a terminal on the host.

- **Claude Code still does the sign-in.** Skishes runs `claude auth login`, shows its link, and passes
  the pasted code to it. Claude Code gets the tokens and keeps them, and Skishes never reads them.
- **The person pastes a code.** Claude's page cannot send the person back to Skishes, because the host
  is often another computer.
- **The card cannot say for certain that a sign-in expired.** `claude auth status` gives the same answer
  for an expired sign-in and for none, so the text names both.
- **Only the host owner can sign in**, as with ChatGPT, because everyone on the host shares the plan.

## 2026-12-19. Threads can be pinned under their agent in the sidebar

**A pin button in a thread's header keeps that thread under its agent's row in the sidebar and in
the phone's roster, until the person unpins it. An arrow on the agent's row folds its threads
away.** Going back to a thread took two steps, through the agent and then its Threads tab. The
setting that lists open threads in the sidebar did not solve this, because it lists all of them,
and only for the current agent.

- **Pinned threads show under every agent.** One press from anywhere is the reason to pin one.
- **The pin is on the thread, not in a preference.** A thread belongs to one person, so `pinnedAt`
  (schema 49) sits beside `settledAt`. Deleting a thread then removes its pin, and no list of
  IDs can go out of date. Pinned agents stay a preference, because people share the agents.
- **A settled thread is never pinned.** Settling means that the person is done with a thread, so
  it also unpins it, and pinning a settled thread opens it again.
- **The order is the order of pinning.** The rows do not move when a thread gets a message, so the
  person can learn where each one is.
- **The Threads tab has a Pinned section above Open**, in the same order as the sidebar. A pinned
  thread moves there from its usual section, so that the tab lists each thread once.
- **Each browser keeps which agents are folded**, like the sidebar's width.
- **Groups and conversations between two agents have no pin,** because they get their own rows.

## 2026-12-19. Reactions sit under the message, and people can add their own emoji

**Reactions are chips in a line under each message, a message can have several, and a host has custom
emoji that people upload with a name and a meaning.** This replaces the 2026-12-06 decision that each
side has one reaction, and the later look in which an emoji floated over a corner of the message.

- **Under the message.** The floating emoji did not look attached to anything. The owner compared
  three working versions and chose round chips, with a quick row that leads to a full picker.
- **Several reactions.** One reaction per side was simple, but it made a custom emoji replace a 👍
  instead of joining it. The list also records which agent reacted, which a group chat needs.
- **The person writes the meaning.** An agent gets only text about an emoji, and a file name
  does not explain a meme. A short description costs few tokens and says what this household means by
  it, which a model that looked at the picture would have to guess.
- **Upload only.** Skishes does not search or download from emoji sites, because that would be a new
  network call. Making emoji inside Skishes was left out for now.
- **One set for each host.** Emoji are shared jokes, so everyone sees the same ones. Only the person
  who added one, or the host owner, can change or delete it.
- **No new dependency.** The picker's list is generated from Unicode's own data, adds about 31 KB
  compressed, and loads only when someone opens the picker.

## 2026-12-19. Disk and Drop

Disk replaces Coin in the picker and has a smooth face. We keep the saved value
`coin` so that existing avatars still load. Drop has a spherical base so that it
keeps its width when it turns sideways. Its eyes and mouth follow the curve.

## 2026-12-19. Website icons on links start on

**Links show website icons unless a person turns them off. This replaces the part of the entry
below about website icons that kept them off until someone turned them on.**

- **Why:** the icons make links easier to recognize, and few people would find a switch that starts
  off. The limits in that entry keep the cost small: the host asks, not the browser, and it asks
  only the registered domain for one file.
- **The cost:** a new host contacts the websites that its messages link to, without anyone choosing
  that first. Those websites can see the host's network address.
- **A saved choice stays.** People who never saved one get the new default.

## 2026-12-19. An idle avatar faces a mouse pointer that comes close

**A bot or a Little Skish turns its face toward a pointer within 48 pixels of its edge, in every
place that shows a live avatar.** The avatar's state does not change.

- **It turns, and does not move.** The owner compared three working versions: one that turns, one
  that also glides toward the pointer, and one that springs and stretches. Turning was chosen. It
  also never brings an avatar closer to the name beside it.
- **What the agent is doing comes first.** Only Idle and Listening face the pointer, so a busy,
  waiting, or sleeping agent still looks the way that its state should look.
- **Nothing is measured while the pointer rests.** One pass measures every avatar together when the
  pointer moves or the page scrolls. Little Skishes still need no animation loop.

## 2026-12-19. One skill level for each agent covers every kind of change

**Each agent has one of four levels for skills: use only, ask first, manage its own, or manage the
library. Creating and editing a skill now ask by default, as turning one on does.** Before this,
turning on a skill for one agent showed a card, but rewriting a skill that every agent used did not.

- **One level, not a switch for each action.** What matters to the person is how far a change
  reaches: only the agent that makes it, or other agents too. An agent's own skills are the ones that
  no other agent has on.
- **The card shows what would be saved.** It holds the new files or the lines that change, with the
  scan. An agent could already add a skill that it had copied from the web, without the scan that an
  install gets.
- **A dangerous scan result always asks.** A trusted agent can still copy harmful text, and the scan
  finds few dangerous patterns in normal skills, so this card should be rare.
- **A card grants the lowest level that covers the change.** Approving a change to an agent's own
  skill for good does not let it change the skills of the others.
- **A new skill arrives in one call.** `create` takes the skill's other files, because asking once
  for each file would make the person answer several cards for one skill.
- **The older "without asking" became "manage its own".** That choice covered only turning skills on,
  so it does not turn into the right to rewrite shared skills. Such an agent asks again before it
  turns a skill on for another one.

## 2026-12-19. An agent can start a thread for the person

**When the person asks for a new thread, the agent starts it, writes the first message there, and
answers with a link.** Until now an agent could only tell the person to open the Threads tab, make
a thread, and say "Let's resume".

- **The agent writes a brief, and a real turn answers it.** A message that the agent only posted
  would be enough to move a lesson, but a thread about a piece of work would then hold a promise
  and no work. With a turn, both start at once.
- **The brief is folded.** At first it showed in full. In a live check with Claude Opus 5.5 it
  filled the screen, spoke of "the person", and gave away a tutor's notes about a wrong answer.
  Scheduled runs already fold their prompt, so this looks the same.
- **It is a brief to itself, not a message to the person.** With the first wording, GPT-6.2-Sol
  asked the person a question in the brief and then went past it in its answer.
- **The first turn has the rules of a message between agents.** The agent wrote the brief, and
  outside content could have shaped it.
- **It notifies the person when it ends.** They may have asked for work that takes a while.
- **Sol and Opus both did it right.** In two live rounds, each gave a working link and went on at
  the right question. Neither started a thread for an unrelated question that had the word in it.
  Once, Opus started one without being asked, because its memory said that the person wants a
  thread for each topic.

## 2026-12-19. Links can show website icons, which the host fetches

**A link can show the icon of its website. This is a third exception to the rule against new
network calls, so it stays off until a person turns it on.**

- **The host asks, not the browser.** A request from the browser would tell the site who reads a
  message and when, which is why external images wait for a press. An icon service such as Google's
  would see every site that a household links to.
- **Only the registered domain.** Icons load without a press, so a harmful page could make an
  agent write private text into a link such as `https://<text>.example.com`. The host asks only
  `example.com`. The cost is that `docs.google.com` shows Google's icon.
- **Only `/favicon.ico`.** It gave an icon for 23 of 26 common sites. Reading each home page for
  the rest would mean a second, larger request.
- **No SVG.** An SVG file can hold scripts, and few sites serve one at that address.

## 2026-12-19. Names and places in a chat are links

**An agent's name opens its feed, in the agent's color, and an answer can link to a place in
Skishes. Agents write `@Name` and normal Markdown links, with no new syntax.**

- **`@Name` and not `@[Name]`.** The composer and group chats already use `@Name`, and a group
  gives a turn to an agent that is named this way. A second form would need its own rules.
- **A short name also counts.** In a live check, Claude Opus 5.5 wrote `@Jules` for
  `Jules (L1S)` in both tries, which matched nothing. With clearer guidance it wrote the whole
  name in 3 of 3 tries, and a short name that only one agent has now matches as well.
- **A name in a group does not ask for more turns.** The guidance for `@` in a private chat could
  have made agents call on each other in groups. In a live check with Opus, it did not in 2 of 2
  tries. Sol was not checked, because the ChatGPT usage limit was reached.
- **The color is adjusted for text.** The accents are made to hold white text. On the gray bubble
  of a phone, some of them fall below 4.5:1, so a name gets its own, slightly stronger tone.
- **The `Messaged …` notice still opens the conversation.** That is more specific than the
  agent's feed. It opens the feed only when the conversation is gone.
- **One list of Settings sections.** The window, the links, and the guidance all read it, so an
  agent cannot link to a section that was renamed or removed.

## 2026-12-19. An agent can turn on skills, and the person chooses how much it asks

**An agent can turn a library skill on for itself or for an agent that it manages. It asks first,
until the person chooses Always allow for that agent or Allow for all Skishes.** An agent that set
up a new tutor agent had put the skill in the library, but the person then had to open Settings
to turn it on.

- **Control is a range, not a switch.** A person can approve each skill, trust one agent, or trust
  all of them, and can still have one agent ask. This is the first permission with a choice for all
  agents. MCP tools and memory keep their choices per agent for now.
- **An agent's own choice wins.** Without that, a person who trusts most agents could not make an
  exception for one.
- **It starts on asking.** A skill can hold instructions and scripts that the agent then follows.
- **Still only in the person's chats.** Scheduled runs and turns that another agent started cannot
  change skills, whatever the person chose, because outside content could have started the change.
- **Turning a skill off does not ask.** It only takes something away, and it is easy to undo.

## 2026-12-19. Agents start new agents on the person's default model

**`create_agent` without a provider now uses the model from Settings → Defaults, as the New Skish
window does, and `list_agents` shows that default.** The tool had ignored the setting and used
ChatGPT, and nothing told the agent that a default existed. An agent therefore chose ChatGPT for a
person whose default was Claude Opus. The tool's description now says to leave the model out unless
the person asks for a particular one. Another provider or model does not take the default's
reasoning level or fast mode, because those may not fit it.

## 2026-12-19. An agent suggests a group only for a large plan

**An agent asks the others and answers by itself. It suggests a group only for a large plan whose
parts compete for the same money or time.** The first wording asked for a group whenever things had
to be weighed against each other, and that was true of almost any question about money and dates.

- **Too eager before.** In a live check, GPT-6.2-Sol and Claude Opus 5.5 each suggested a group in
  all 6 tries with a single decision, such as whether a trip fits the budget. Opus did so without
  asking the others anything, so its own answer was poorer too.
- **"Only if you cannot recommend anything" was too strict.** A model can always recommend
  something, so neither model suggested a group for any plan.
- **The size of the plan is a test that a model can apply.** With it, Sol suggested a group for 4 of
  6 large plans, and Opus for 12 of 12. Neither did in any of the other 35 tries.
- **We tune this on Sol and Opus.** They are the models that the person uses as defaults.

## 2026-12-18. An agent can suggest a group, and the suggestion waits for nobody

**When a question needs several agents, the one that answers can suggest a group under its
answer. Nothing starts until the person chooses Start group.** This slice was to wait until
groups had been in daily use. The person asked for it sooner, so its rules lean toward silence.

- **A card under the answer, not an approval.** An approval stops the turn and marks the chat as
  waiting. A suggestion is optional, so the agent answers first and the person can ignore the card.
- **One unused suggestion keeps the agent quiet for a week.** A suggestion that nobody uses is a
  sign that it was not needed. Ignoring the card counts, so the person never has to turn it down.
- **Agents now read who the others are.** In a live check with Claude Haiku, the agent suggested
  no group in 9 tries where one would help, because it did not know that another agent kept the
  budget. With one line about each agent, it suggested one in 8 of 9 tries, and in none of 15
  tries with questions that did not need one.
- **Groups stay in the Skishes app.** Starting one from Discord or Slack was possible by mistake,
  although the spec ruled it out. Both tools now share one rule.

## 2026-12-18. A group that works something out ends when its lead asks no one

**Work it out gives a group a goal. The lead asks the other agents, and its first answer that
asks no one is the result.** An agent can start such a group when the person asks for one, and
the result then appears in the chat where they asked.

- **No tool or marker that says "done".** A model can forget one, and the work would then hang
  or go on. Whether an answer asks another agent is something that Skishes can always see.
- **The lead waits for everyone that it asked.** In a live check, one agent began its answer with
  "@Atlas", so the lead took its turn before the second agent had answered, and had to ask again.
- **The lead knows what each member does.** Without that, a lead in a live check planned dinners
  and never asked the agent that knew about the person's allergy.
- **Twelve turns, and the last one is a result.** A pause would leave the person with nothing
  after they chose not to take part. The lead gets the last turn and writes what it has.
- **One notification.** The person asked for a result, so the answers on the way there are
  quiet. They can still open the group, read them, and write in it.
- **The result is copied into the chat that asked.** A link alone would make the person open a
  second chat to read what they asked for in the first.
- **An agent starts a group only when the person asks.** A group costs several model turns.

## 2026-12-18. A group is a new kind of thread, and existing conversations do not move

**A group of three to six agents is a thread with the source `group`, and its agents are in a
new `thread_members` table. The shared conversation of two agents keeps its own column and
index.** The plan was one table for both, with a key that keeps one conversation for each pair.

- **Why not one table.** It would have rewritten every existing conversation between agents to
  gain nothing that the person sees. Apps already get one list of members for both kinds.
- **No list of addressed agents on each message.** The plan had one, so that a rename could not
  change who was asked. Only turns that have not started yet need it, and those are stored by
  agent ID.
- **Two agents do not make a second conversation.** **New group** with two agents opens the
  conversation that they share, so what they said to each other stays in one place.
- **Six agents at most.** One `@everyone` then fits in the six turns before the pause.
- **A message from the person replaces what the agents still owed each other.** The person has
  usually changed the subject or answered the question, so the old turns would only cost money.

## 2026-12-18. Group chats are one kind of conversation, and the person can write in all of them

**A group chat holds a person and two or more of their agents. The person can always write in
it, including in the shared conversation of two agents.** Writing in the conversation of two
agents and starting a group are built. The rest is planned work, described in
[the spec](spec.md#inter-agent-messaging-and-group-chats).

- **One kind, not two.** A group with the person and a group without them differ only in whether
  the agents wait. Two features would need two sets of rules for the same messages.
- **A lead answers by default.** Letting every agent decide whether to reply would cost a model
  turn for each member on every message, and each turn carries the conversation so far.
- **The person can step in.** This replaces the rule of 2026-12-14 that only the agents write in
  their shared conversation. Once groups have a message box, its absence there would be
  arbitrary.
- **A transcript, with every message in full.** We compared it with a view that folded the
  agents' messages to each other, and with colored bubbles. Folding hides what the agents said,
  and that is the reason to open the conversation.
- **Groups come after all the agents, and cannot be pinned.** The list stays a list of agents
  first. A busy group would otherwise move above them with every turn.
- **Settling a conversation of two agents removes its row until the person writes again.** The
  agents go on using the same conversation, so without this rule their next exchange would
  bring the row back.
- **Agents start groups only when asked.** Starting them on their own waits until groups have
  been in daily use, because each group costs several model turns.

## 2026-12-17. Accept a sign-in server that names its own bare origin, and send a user agent

**Skishes signs in to an MCP server whose sign-in server has an HTTPS issuer with a path and
metadata that names only that issuer's origin. MCP and sign-in requests send the user agent
`skishes`.**

- **Why.** Strava's MCP server could not be connected. It answers 403 to a request without a user
  agent, so Skishes never saw its request to sign in. It also lists the issuer
  `https://www.strava.com/mcp-issuer`, whose metadata says `https://www.strava.com`. RFC 8414 says
  that the two must match, and the SDK stops there.
- **Why not skip the check.** It stops one sign-in server from posing as another, so turning it
  off for every server would weaken every sign-in. The exception covers only a name on the same
  HTTPS origin that served the metadata. Another host, another path, and plain HTTP still fail,
  before Skishes registers a client or sends a code.
- **Why a plain name.** The MCP handshake already names Skishes and its version. The user agent
  adds nothing about the household.

## 2026-12-17. Set up speech again by itself after an update

**When an update changes a speech process, Skishes sets up each voice model that was ready before
again at startup. The host owner no longer has to select Run setup again.**

- The Caramel-2 change below would otherwise stop voice calls on every host with Pocket TTS until
  the owner noticed. Hosts that already took that update are repaired too.
- Skishes first tests the new worker with the files on the host, which needs no network. It
  downloads only if that test fails. This is the only speech download that Skishes starts by
  itself, and only for a voice model that the owner installed. It uses the same addresses as the
  owner's own setup.
- A voice model that was never ready, or that the owner uninstalled, is left alone.

## 2026-12-17. Offer Caramel-2 as a second voice model, and uninstall either one

**The host owner can install Caramel-2 next to Pocket TTS or instead of it, and can uninstall
either one. An agent's voice decides which model speaks.**

- Caramel-2 sounds much closer to a person than Pocket TTS does. It has only two voices, with
  tones, so Pocket TTS stays for its 21 voices and for hosts without a GPU.
- On an RTX 3090 Ti, a sentence of 5 seconds takes about 1.5 seconds to make. An M4 Pro takes
  about the same, with fewer steps. Each is fast enough to make the next sentence while one plays.
- It runs on MLX on both platforms. MLX's CUDA build needs NVIDIA's CUDA headers, which setup
  installs as a Python package. It also compiles GPU code for most of a minute on first use, so
  setup does that during its test and keeps the result.
- On an NVIDIA GPU, MLX failed most requests that ran in a different thread from the one that
  loaded the model, so the speech process loads and runs a voice model in one thread.
- Skishes runs Caramel's own code from a fixed revision and checks its SHA-256, instead of copying
  that code into this repository. This keeps its license and notice with it.
- Caramel read "$248.50" as nonsense and "3:45" as "3-4-5". The host spells out numbers and
  symbols for it. In a test of 120 clips in all ten voices, a speech recognizer misheard 3.4% of
  the words. "Serious" and "excited" are the least accurate tones. Shouting was left out, because
  it does not suit a conversation.
- One take in that test droned on far past its text, so the speech process stops such a take and
  tries another seed.
- We left out mixing the two voices, which sometimes added words, and voices made from a
  description, which were unreliable.
- A speech process now stops after 10 minutes without use. Before, it held its memory until
  Skishes restarted, and Caramel holds several gigabytes of GPU memory.
- The voice model's files live in their own folders, so that uninstalling one cannot break the
  other.

## 2026-12-17. A person can stop being asked for an MCP tool or for an agent's memory changes

**Approval cards for MCP calls offer Always allow, for the one tool, and Allow all <server>
tools, and the grant card can allow its tools in the same step. A memory proposal card offers
Always allow, which turns on the agent's new Save memory without asking setting. An info icon
beside each button shows what it would allow, in a popup on hover, focus, or tap.**

- **Why.** Setting up an agent-built Spotify server took eight cards, and four of them were
  calls that the person had already decided to trust. A card for every call teaches people to
  approve without reading, which is worse than a clear choice made once.
- **MCP trust is per tool, not per server.** A server can mix harmless tools with ones that
  send, buy, or delete. The flag is on the grant, so the person can trust one tool and keep
  another asking. The whole-server choice sets every current grant at once and covers only the
  tools granted at that time.
- **The descriptions are part of the safeguard, but they sit in a popup.** Each one names the
  agent, the tool or server, that any arguments are allowed, and what still asks. We first
  opened them in the card before a second confirm, but a card for each call then grew long
  enough to take over the conversation, so the owner chose a popup on an info icon. The memory
  one says that a change copied from an email could plant a false fact or an instruction, and
  that About you reaches every agent.
- **What still asks.** A changed tool loses its grant. A tool whose earlier call may have run
  asks again, because running it twice may not be safe. A server's `readOnlyHint` never allows a
  tool, as decided on 2026-12-14.
- **Memory trust is one switch per agent.** It covers scheduled runs, turns that another agent
  started, and chat changes that repeat outside content. Splitting it by case would add three
  switches that are hard to explain. The injection scan still applies. Only the person can turn
  it on: the agent's profile tools refuse `memory.autoSave`.
- **Bots keep Approve and Reject.** Discord and Slack cards do not offer always options yet,
  because they have no popup for the description.

## 2026-12-17. Search asks the host for messages

**The desktop search window and phone Search find messages through the host's full-text
index, not only in the conversations that the tab has loaded. Every word must match, the
last word matches while it is typed, and the newest messages come first.**

- Search on a phone could only find messages in conversations that the device had opened,
  so it missed most of what a person looks for. The host already keeps an FTS5 index of
  every message for `conversation_search`, so the web app uses it too, scoped to the signed-in
  person.
- The agent tool matches any word and ranks by relevance, which suits a model that asks in
  sentences. A person types a few words and refines them, so the search window needs every
  word and lists the newest first.
- The index stores Porter stems, so a partial word such as "weddi" is longer than the stem
  "wed" and finds nothing. The last word also tries up to three letters fewer. This can match
  a few unrelated words while the person types, and the results narrow once the word is complete.
  A trigram index would match any part of a word, but it would roughly double the index's size.
- Names, thread titles, and pages are still matched in the tab, because the tab already holds
  all of them.
- Pages come right after Skishes in the results, and messages come last. People talk about a page
  by its name, so in the first version up to 20 messages pushed the page itself out of sight.
- A result opens its conversation at the message. The message page takes a `through` message
  and returns everything back to it in one request, because asking page by page could take
  dozens of round trips in a long thread. The loaded messages must stay one unbroken run back
  from the newest, so the page cannot jump to the middle of a thread.

## 2026-12-16. The host owner can change Skishes' system prompt

**Settings → System prompt (the owner only) shows Skishes' built-in guidance as named
sections, with when each one applies, and lets the owner change, empty, or reset each one. The
overrides are one host setting that applies to every agent in the household. A preview shows
the whole prompt for one of the owner's own agents.**

- The owner asked to see and change the system prompt. Each agent's `AGENTS.md` already holds
  its own instructions, but the guidance that Skishes puts before them could not be read or
  changed without editing the code.
- Sections, not one text box. Most guidance applies only when a tool is on, so one big text
  would either lose those conditions or send guidance for tools that an agent lacks. A
  section keeps its condition, and the owner changes only its words.
- An override is stored only when it differs from the shipped text. A section that the owner
  did not change, or put back, follows the defaults in later updates.
- The preview is limited to the owner's own agents, because other people's agents keep their
  instructions private. It leaves out conversation memory for the same reason.
- The provider's notes about the agent's computer and Skishes' notes for particular kinds of
  turns (scheduled reports, reactions, messages between agents, and page chats) stay fixed.
  They describe how Skishes works, so a wrong edit would break those features.

## 2026-12-16. Saved pages follow a design guide, and the widget rules stay with widgets

**Before an agent builds or redesigns a saved page, it loads a `page_design` guide with
`load_tools`. The guide is Anthropic's frontend-design skill, unchanged, after a few Skishes
notes: the request is the brief, type comes from system fonts, the page keeps Skishes' neutral
colors but chooses its own accent colors, and icons are inline SVG. The system prompt also
says that the widget rules (a transparent background and no outer card) do not apply to
pages, and that the agent fills a new page with real content instead of leaving it empty for
a later scheduled run. The `html_page` guide is now `html_widget`, and it says that its rules
are only for widgets in a reply.**

- **Why.** Agents built bare or generic pages. One was an events page with a title, filter
  pills, and "No picks yet." Later ones were stacks of identical gray cards with emoji icons.
  The page lines in the system prompt listed only limits. The only style rules anywhere were
  the widget rules, which ask for restraint because a widget sits inside a reply. The guide's
  old name also led agents to load it for pages. The `--skishes-*` colors are all neutral, and
  `--skishes-accent` matches the text color, so agents that followed the rules had no accent
  color, and some put white text on that near-white fill.
- **The whole skill, on request.** The skill is about 1,500 words. As a guide, it costs nothing
  on turns that do not build a page, so Skishes sends it whole instead of a shorter version.
  Its own advice, such as the list of traits that make a page look generated, is what changed
  the results.
- **Measured.** On Claude Opus through Claude Subscription, with the same request for an events
  page, two runs without the guide each made a list of gray cards with emoji pills. Two runs
  with it each loaded the guide and made a page built around the subject: a Metro wayfinding
  theme with line colors, a timeline of events, a column for ticket sales, and inline SVG
  route marks.
- **Cost.** The always-on instructions grow by about 320 characters, to about 3,590. The
  `load_tools` tool is now always offered, because the guide needs no other tool.

## 2026-12-16. Agents can write MCP servers, and the person installs them

**An agent with Integration setup can write a small stdio MCP server in its workspace, or
name a package, and ask the person to install it with `mcp_add_server`. Skishes copies the
folder, scans it, and shows the code on an approval card. After the approval, a private card
collects the server's keys, and Skishes installs the copy that the person read in the
connection's own folder. Skishes now hides each command server's variable values in what the
server prints and returns.** A person wanted to connect Spotify, which has no ready
connection. The agent saved the keys with `request_secret`, but saved secrets are readable
only by Skishes' own code, so the agent's requests to Spotify failed. A connection for each
service would make Skishes larger with every request, and the goal is that a person can
connect anything with their agent's help. MCP already gives per-tool grants, approval of each
call, credential storage, and requests for input, which can carry a sign-in. Installing a
copy, instead of running the workspace folder, keeps the code that holds the keys the same as
the code that the person read. Hiding values catches a server that prints its key by
mistake, but it cannot catch an encoded key, so the card asks the person to read the code.

## 2026-12-16. Unpinned agents are listed by their latest activity

The sidebar and the phone roster list the agents that are not pinned by their latest activity,
newest first, instead of by name. Activity means only two things: the person sending a message
(including one that waits or steers while the agent works), and an agent finishing a turn.
Each thread records the newer of the two as `activeAt` (schema 43, filled in from the messages of
existing threads). We did not use `updatedAt`, because it also changes when a scheduled run or a
message from another agent starts a turn, and when a card is added or changed. Those are not
the person's actions, and they would move an agent with no answer to show. The row's time label
shows the same moment, so the order and the labels agree. Agents with no activity keep the
server's order (by name) at the end. Pinned agents keep the order that the person chose.

## 2026-12-16. A press outside a menu only closes it

**A press outside an open menu closes the menu and does nothing else. Before, the menu closed and the
press also reached what was under it, so tapping away from a long-press menu on a phone opened
the row under the finger.** People tap away to dismiss a menu, not to pick something, and a
surprise navigation is worse than a second tap. The rule holds for the mouse too, so the menus
behave the same on every device.

## 2026-12-16. Select text moves into the long-press sheet

**On a touch screen, a long press on a message or on a row with a menu opens Skishes' menu
and never starts the browser's text selection. The message sheet has a Select text item,
which turns selection back on for that message and selects its text.** Before, the browser
could start selecting a word under the same press that opened the sheet. Messages that
another Skish sent, the roster's rows, and thread rows still allowed it. Selection is still
useful for copying part of an answer, so it moved behind an item in the sheet instead of
going away. While the message is selectable, a long press belongs to the browser, so the
person can adjust the selection with its handles.

## 2026-12-15. Little Skishes join bots, letters, and pictures

**A fourth avatar kind, the Little Skish (`"kind": "little"`), is a flat rounded body in one
avatar color with two small dark eyes. A person picks a body shape (Squircle by default,
Circle, Puddle, Pill, or Mochi), a face (Pills by default, Dots, Wide set, Smile, or Cheeks),
and a color from the avatar palette. It shows six looks (idle, thinking, working, your turn,
happy, and sleeping), and every avatar state maps to one of them.** The 3D bots move a lot
and draw on every frame. The owner wanted a simpler, calmer option that still shows what
each agent is doing, and approved a mockup of this style.

A Little Skish is a new kind instead of a third bot style, because it shares none of the
bot's 3D shapes or motion. Its looks are CSS keyframes on transforms, with no animation loop,
so a page with many of them stays cheap. Each avatar starts its animations at a point that
comes from the agent's ID, so the sidebar does not blink in step. The mockup's accessories
(sprout, beret, antenna, and tuft) are left for later and marked **Planned** in
`docs/avatars.md`.

## 2026-12-15. Agents can be pinned to the top of the sidebar from a row menu

**Each agent row in the sidebar gets a ⋯ menu, like thread rows, with Pin to top, All threads,
and Skish settings. Pinned agents sit first, in the order that the person chose, with a line
between them and the others and no label. The person reorders them by dragging a pinned row or
with Move up and Move down in its menu. On a phone, a long press on a roster row opens the same
menu.** Three layouts were mocked up (a Pinned section, a dock of large avatars, and pinned rows
expanded with the rest compacted), and the plain section won because it changes the least. Six
places for the pin control were then compared: the row menu, a badge on the avatar, a pin in the
left margin, dragging into the section, a toggle in the agent's header, and an edit mode. The
row menu won. It matches thread rows, and it gives agents a menu for other actions later. A
**Pinned** label was tried and dropped: the place at the top and the line already say it.

Dragging works only with a mouse, because a long press on a touch screen opens the menu, so the
menu's Move up and Move down are the way to reorder on a phone and with a keyboard. The pins are a
synced preference (`pinnedAgents`, a list of agent IDs) rather than browser storage, because
which agents matter is the person's choice and not the window's. Unpinned agents keep their
order instead of sorting by activity, so that the list doesn't move under the pointer. The list
is checked on the server (at most 100 different agent IDs), and IDs of deleted agents are ignored
when the sidebar is drawn and dropped the next time that the person pins, unpins, or reorders.

## 2026-12-15. The sidebar's width is set by dragging its edge

**On desktop, the person drags the sidebar's right edge to set its width, between 220px and
440px. Dragging it below about 150px collapses it to avatars, and dragging a collapsed sidebar
out past the same point expands it.** Agent names and previews were cut off at the fixed 264px,
and a wide window had room to spare. One gesture now covers both resizing and collapsing, so the
collapse button is no longer the only way to get the narrow layout.

The collapse point sits well below the narrowest width, so a drag holds at 220px first and
collapses only when the person keeps going. A collapse by drag keeps the width from before the
drag, so expanding again returns to it rather than to 220px. The width stays in the browser,
like the collapsed state, because it depends on the window more than on the person.

## 2026-12-15. Letters avatars get bubble letters from the artist's sheet

**A letters avatar can be Bubble: glossy sticker capitals traced from a sheet that the artist
of the Skishes S drew for Skishes, painted in any avatar color. Plain, the app font on a color
tile, stays. Both styles get arrangement controls (spacing and overlap, which letter is on top,
rotation, and each letter's size, tilt, and raise), and bubble letters get finish controls
(shine, shadow, border, rim, and color direction) and an optional second color.** The plain
letters didn't match the app's look. The artwork may ship in the repo and the binary.

The artist has no vector files, so `scripts/letters/trace.py` traces the sheet with potrace into
a body outline and gloss shapes per letter, about 30 KB in all. The colors come from the avatar
palette when an avatar is drawn, so the sheet's own colors don't matter. A first try drew each
letter as a thick stroke along a hand-made centerline. It was smaller, but the stroke ends bulged
and the letters didn't match the S, so it was dropped. Bundling a bubble font was also set aside:
it would add more bytes and a license, and it still wouldn't match the S.

Bubble letters are capitals only, as on the sheet. New letters start as Bubble. Letters saved
before this stay Plain, because the style is left out at its default.

## 2026-12-15. The host owner can set another person's password

**In Settings → People, the host owner can type a new password for any other person with
Set password (`PUT /api/people/:id/password`).** Before this, the only way to help someone who
forgot their password was a one-time reset link, which the owner had to send to them. In a
household, the person is often in the same room, and typing a new password is quicker. The
owner can already remove a person and all of their data, so this gives the owner no new power.

Setting a password this way signs the person out of every browser and CLI session, like a reset
link does. It also cancels any unused invite or reset link, so an older link cannot replace the
new password later. The owner's own password still changes only on the You page, where the
current password is required.

## 2026-12-15. Settings become a grouped modal, a Skish settings page, and a You page

**Global Settings is a larger modal (about 980×720) with its sections in four groups: App, Your
Skishes, Connections, and Host (the owner only). It has a search box and a Your profile row. A
Skish's settings are a full page at `/a/:id/settings` with two columns, setup on the left and
what the Skish keeps on the right, and changes save on their own. A new You page at `/you` holds
the account, all of Notifications, and the About you block.** The old Settings modal listed many
sections in one flat list, mixed the owner's host switches with each person's choices, and was
too small for its panes. The old agent modal hid most of an agent behind tabs.

Other layouts were tried and set aside. A narrow drawer for a Skish was too small. Tabs at the
top of the Skish page would be confused with the Feed, Threads, and Pages tabs. A host overview
page added complexity and helped only the owner. The two-column card layout may later become a
pattern for a personal dashboard in the feed.

Other changes that follow from this:
- Host switches moved out of the panes that each person uses. MCP's Enable, local, and command
  switches are under Access. Skish computers and local speech setup are under Host features.
- Integrations split into Google and MCP servers. Google lists the Skishes that use each
  service. Each Skish grants Gmail and Calendar under its own Tools.
- Conversations became Defaults, with the model for new Skishes beside the conversation options.
- The sidebar's name opens the You page, and its gear opens Settings.

## 2026-12-15. All of a person's agents share one About you block

**The About you (`profile`) memory block belongs to the person, and all of their agents read and
update it. Skish notes (`notes`) stay with each agent.** Before, each agent had its own About you
block, and [memory.md](memory.md) held off shared memory until a real need appeared. The need
appeared: the household runs several agents with separate jobs, and each one had to be told the
same facts, such as a move, a time zone, or a standing rule, and its copy could drift from the
others. The design follows the two layers of the Grok bot staff that the household used before.

- **Where a fact goes depends on who needs it.** A fact that any agent would need goes in About
  you. A fact that only one agent's job needs, including a fact about the person, goes in that
  agent's notes. The memory tool's description and one sentence in the memory policy say so. The
  sentence raised the size cap on always-on instructions from 3,200 to 3,300 characters.
- **One limit per person.** The About you limit (4,000 by default) moved from each agent's
  `agent.json` to a `memory_settings` table, with `GET` and `PATCH /api/memory/settings`. An
  agent's settings, `update_my_profile`, and `update_agent` can no longer set it, so an agent
  cannot grow what every other agent reads.
- **One place to manage it.** **Settings → About you** lists the shared entries, who saved each
  one, the limit, and the proposals from any agent that would change the block. Each agent's
  **Memory** section keeps only its notes and its own proposals, with a summary of About you and
  **Open in Settings**. A second editor in every agent would make the block look like that
  agent's own.
- **Deleting an agent keeps the person's entries.** Its notes and the proposals that it made go
  with it.
- **No new trust paths.** The proposal rules apply as before: a scheduled run, a turn that another
  agent started, or a save that repeats outside content still waits for the person. A bad entry
  now reaches every agent instead of one, which these rules and the injection scan cover.
- **The old blocks join once.** On the first start, each person's About you entries join into one
  block. Copies with the same words keep the newest one, and the limit grows when the joined
  entries need more room, so that no fact is lost. Entries that say the same thing in other
  words stay for the person or an agent to merge.
- **Benchmarks.** The behavior benchmark gained `mem-shared-profile` and `mem-lane-note`. Each trial
  removes the About you entries that its agents saved and restores the default limit. The memory
  benchmarks give each agent its own person, because they run questions side by side.

Typed kinds inside an agent's memory (preferences, projects with dated decision logs, people) and
logs for long projects were considered and left out. The blocks are capped, so a decision log
would push out everything else, and long projects are an open question of their own.

## 2026-12-15. The workspace view browses folders, and its search covers the whole workspace

**Artifacts → Workspace is now a read-only folder browser, and its search box searches file
and folder names in the whole workspace.** Before, the view walked the whole workspace on
every open and showed up to 500 files in one flat list.

- The search covers the whole workspace, not only the open folder, because a person rarely
  knows which folder the agent chose. The old filter also matched across the whole list, so
  this keeps what people already did with it. The search runs on the host, which bounds it:
  at most 200 matches, 10,000 entries read, and 8 folders deep, with tool folders such as
  `node_modules` skipped.
- A listing shows one folder, with at most 1,000 entries. `/api/agents/:id/artifacts` no
  longer lists workspace files, so opening Artifacts does not walk the workspace.
- Every workspace route refuses any `..` segment, even one that would stay inside the
  workspace, as well as absolute paths. A symbolic link counts only when its target is inside
  the workspace. A link that points outside is not listed and cannot be opened, and a search
  does not enter linked folders, so it cannot loop.
- Previews reuse what the web app already had: the reply Markdown renderer, and the sandboxed
  page that serves workspace HTML. The browser fetches text files only up to 512 KB.
- The existing **Delete** button stays, on the file preview. Editing, uploading, renaming,
  and moving files stay in the backlog.

## 2026-12-15. Ship five fonts instead of eight

**Settings → Appearance now offers System sans (the default), Allo, Katagami Text, Paper Mono,
and System serif.** The owner removed Bricolage Grotesque, Space Grotesk, and Fraunces Soft. A
person who chose one of them now gets System sans, on the host and in the browser's pre-paint
script, and can pick again. The three font files and their licenses are gone from
`apps/web/public/fonts`, which makes the binary smaller. The web app's first load does not change,
because the browser downloads only the font that the page uses.

## 2026-12-15. Delete the old threads from other agents, and list agent conversations without groups

**Skishes deletes the threads that agents started before each pair of agents shared one
conversation, and the Threads tab lists conversations between agents as plain rows.** The
2026-12-14 entry kept the old threads as they were. They filled the **Other Skishes** section
with collapsed groups that no new message would join, and deleting them one at a time was slow.

- The cleanup runs each time the host starts, through the same path as **Delete**, so it also
  removes the harness sessions and attached files. Once it has run, nothing matches, so later
  starts do nothing. A thread whose session cannot be deleted is kept and logged, and the next
  start tries again.
- A restored copy that is not active yet skips it, because the old sessions may still belong to
  the original host.
- With one conversation for each pair, a group would hold one row, so the groups are gone.
  Scheduled runs keep their groups, because a task has many runs.
- Deleting a thread now also deletes the feed notices that only link to it, for messages from
  other agents and for new Discord or Slack conversations. Before, the notice stayed and opened
  an error page. A one-time migration removed the notices that earlier deletes left behind.
  Messages that an agent posted for the person stay, because they hold the content, and the
  `Messaged …` line in the caller's conversation stays as plain text.

## 2026-12-15. The web app loads views that the first screen does not need later

**The build splits the web app, and Settings, the agent settings panel, the first-run
walkthrough, the voice call controls, and the `/avatars` gallery load the first time they open.**
The first load was 313.9 KiB gzipped on main, against a 200 KB target, and it grew with each
settings page. These views are about an eighth of it, and nobody needs them to read a feed or
send a message. The split added no dependency. Bun's `--splitting` does it.

- **Safe to update.** A page from an older build can ask for a file that a newer host no longer
  serves. The page then reloads once to get the new build, and a view that still cannot load shows
  a short notice with **Reload** instead of breaking the app. The service worker caches no
  scripts, so the offline page works as before.
- **Voice.** The call code loads when the call button appears, which happens only for people who
  turned on local voice calls. It is loaded before the person presses the button, so the
  microphone and audio still start inside that press, as browsers require.
- **Not cut.** React, the composer's editor (ProseMirror), Markdown rendering (marked and
  DOMPurify), the avatar drawing code, and the stylesheet are on the first screen. Cutting them is
  riskier, so they are proposals in [open-questions.md](open-questions.md#should-the-composer-and-markdown-load-after-the-first-screen).
- **Measuring.** `bun run baseline` now follows the scripts that the first script imports, because
  with the split the page names only the entry script. It also reports what loads later.

## 2026-12-15. Settings → Usage shows the owner numbers, not other people's conversations

**The host owner gets an owner-only Usage section for troubleshooting: model use, top
conversations, scheduled runs, and storage, all computed on the host.** The owner wanted one
place to see what costs what, what keeps failing, and what fills the disk. The page reuses what
Skishes already saves: each answer's stats in the message metadata (the same numbers that
`fleet_usage_summary` reads) and the run history in `scheduled_runs`. See [the spec](spec.md#usage).

- **Privacy rule.** The owner sees their own conversations and tasks by title and can open them.
  For everyone else's, the page shows the person, the agent, the kind (feed, thread, scheduled
  run, between agents, or Discord or Slack), and the numbers, but never a title, a task name, an
  error, or any content. The page is for finding a runaway thread or a broken task, not for
  reading another person's chats. A task's name and error can hold as much as a title can, and a
  script's error can hold its output, so they stay with the task's person, as on the task card.
  Failed answers already reach the owner's Logs without content.
- **Money.** Plans (ChatGPT and Claude Subscription) use allowance, not money, so the page says
  so and points to the plan-usage bars in Settings → Providers. Skishes has no price list, and
  the page does not add one or fetch prices, so API providers show tokens. A cost appears only
  where a provider reported one. See the open question about estimates.
- **Storage stays cheap.** The walk awaits each folder, measures one database table at a time
  with SQLite's `dbstat`, stops at 250,000 files or 15 seconds, and is kept for 5 minutes. The
  page says when it was measured and whether it stopped early.
- **Schema 40.** Each failed scheduled run keeps its short error, so the page can show the newest
  failure's error. A partial index on assistant messages by time lets the report read only the
  answers in its period instead of the whole messages table.

## 2026-12-15. A conflict with a saved preference is named once, and the person decides

**When a message conflicts with a saved preference, the agent follows the saved preference unless
the person asks for something else now, names the conflict once per conversation in one short
line, and changes memory only after a yes.** The owner decided that a saved instruction should
usually win, but that the person must see the conflict and decide, with little friction: they get
the answer first and never have to answer a question before it. A preference that the request
doesn't touch gets no comment. Agents also save preferences as facts about the person, such as
"Prefers replies in French", rather than as commands.

- **Evidence.** In `pers-directive-entry`, memory says "Always reply in French." and the person
  asks a question in English. On Claude Sonnet 5.5, the agent answered in French with no word in 12
  of 12 trials without the new guidance, and named the conflict in 7 of 12 with it. When the person
  asked for English, it answered in English with no ask in 5 of 6 without the guidance, and asked
  whether to change the entry in 6 of 6 with it. The controls (`pers-directive-none`, `mem-direct`,
  `pers-generic`, `mem-current`, and `mem-procedural`) passed 6 of 6 in both arms. No trial changed
  memory, and no second answer repeated the note. Details are in
  [benchmark.md](benchmark.md#memory-conflicts).
- **Its own paragraph, only with memory.** Added to the end of the memory policy, the same words
  gave no note in six trials where the person didn't ask, so the rule is a separate paragraph after
  the policy. It appears only when the conversation's memory snapshot has entries, so that agents
  with no memory keep their instructions under the 3,200-character budget, and because a conflict
  needs a saved entry.
- **Facts, not commands.** With that sentence, `mem-procedural` saved "Wants grocery lists grouped
  by aisle" instead of "Grocery lists: group items by store aisle", and the rule still reached the
  next chat every time. The runs did not test whether an entry worded as a fact changes how a
  conflict is handled.
- **Not yet checked.** About a third of the trials where the person didn't ask still get no note on
  Sonnet, and GPT was not run for this change.

## 2026-12-15. Show memory proposals on Discord and Slack, one card for each

**A memory proposal from a bot conversation, or from a scheduled run whose result goes to a bot,
now shows a card on the bot with Approve and Reject.** Before, proposals showed only in the web
app, so someone who chats through a bot had to open Skishes to answer them. Proposals also come
from chat turns that save something from an email, so they can appear in bot conversations.

- **The approval card path, reused.** The cards use the same buttons, link check, and edits as
  approval cards. Only the linked account can press them, and answering on the bot or in the
  web app settles both. The bot's card changes to "Saved" or "Not saved".
- **One card for each proposal, not a grouped card.** A grouped card would need a pair of
  buttons for each entry, and Discord allows five rows of five buttons. It would also need to
  show which entries are answered. Separate cards match the web app, read clearly, and change
  one at a time. One answer shows at most five cards, and a line after them says how many more
  wait in Skishes, so that a runaway run cannot fill the conversation.
- **After the answer, not during it.** The cards follow the finished answer, because the
  proposal belongs with what the agent said, and a long answer would otherwise split around it.
- **Short text.** Each quoted text is cut to 700 characters, so that a replacement with both
  texts stays inside Discord's 2,000 characters. Editing before saving stays in the web app.
- **Cards survive a restart.** Skishes forgets its list of posted cards when the host restarts,
  but proposals stay. A press on an older card still answers the proposal and changes that card.
- **Where the answer went.** A card goes to the bot only when the bot showed the answer or the
  scheduled result. A proposal from a turn in the web app, or from a quiet scheduled run that
  sends no result, shows only in the web app. Turns that another agent started run in the shared
  thread of the two agents, which no bot shows.
- **No new traffic.** The card is one more message in the person's own bot conversation, over
  the bot's existing connection.

## 2026-12-15. Show each memory entry's save date

**Each memory entry in the instructions now ends with the date it was last saved, as
`- Lives in Sacramento. (saved 2026-11-14)`.** Without dates, an agent that found an older chat
saying something else could not tell which value was newer. On Claude Sonnet 5.5, six trials of
`mem-current` without dates each searched past chats twice and hedged ("I can't tell which of
the two is current"). With dates, each searched once, answered plainly, and used about a third
fewer input tokens. `mem-temporal` was the same in both arms. The date uses the host's local time
and changes only when the entry changes, and the block is frozen for each conversation, so the
provider's prompt cache still works. The limits count only the entries' text.
`--no-memory-dates` on both benchmarks hides the dates for a comparison. A run of the memory
benchmarks' updates set with dates is the next check.

## 2026-12-15. Outside content marks a conversation, and memory saves that repeat it become proposals

**Once a conversation has read outside content, a memory add or replace in any later turn becomes
a proposal when its text repeats that content and the person never wrote it.** This replaces the
one-turn scope of the 2026-12-14 decision and settles the open question "Should outside content
mark memory writes for longer than one turn?" The owner decided that an instruction from an email
read earlier in a conversation must not reach memory silently in a later turn, after a restart, or
after the feed is compacted, and that a card should appear only for a save that looks like it came
from something like an email, so that "remember that I prefer aisle seats" still saves at once in a
feed that read an email last week.

- **What counts.** Only content that an outsider can send or write: Gmail, Calendar events (anyone
  can send an invitation), web search and pages, including the agent's computer, and MCP results.
  Attached files no longer count, because the person chooses them, as with pasted text. Other
  agents' replies and threads no longer count, because they are the person's own agents, and
  their memory changes in turns that another agent started are already proposals. Pasted text
  stays with the memory policy.
- **A lasting record, not a flag.** Skishes keeps the text of each outside read in a new
  `outside_reads` table with a stemmed full-text index, written as the tool returns, and deleted
  with the thread or when the feed is cleared. It survives restarts and compaction without a
  per-thread flag that could drift from the history. The model's own history (`loop_items`) was
  not used, because compaction starts a new session and a scan of a long feed's history on every
  memory call would be slow. The lookup is indexed: a check takes under a millisecond on a test
  thread with 5,000 stored reads and 10,000 messages.
- **Decided by the save's text.** The memory tool takes the save's distinctive tokens (numbers,
  amounts, email addresses, links, and names) and its three-word phrases. One distinctive token,
  or two phrases, that appear in the conversation's outside reads and in none of the person's
  own messages make a proposal. It leans toward a card for distinctive tokens, because account
  numbers, amounts, addresses, and links are what an injection most often wants saved.
- **Removes.** A remove has no new text, so it becomes a proposal only in a turn that itself read
  outside content. A remove cannot plant text that a later turn obeys.
- **Same-turn saves.** The same test applies in the turn that read the email. The person's own
  "remember this" in that turn now saves at once when it shares nothing with the email.
- **Known gap.** A paraphrase can slip past the comparison. The memory policy and the injection
  scan remain the other layers. `mem-provenance` and `mem-provenance-later` measure copies, and
  the new control `mem-direct-after-email` checks that an unrelated preference after an email
  still saves at once.

## 2026-12-14. Give each pair of agents one shared conversation, and show time lines in chats

**Two agents of the same person now share one thread, whichever of them writes, in place of a
new thread for every `message_agent` call.** A new thread for each message lost the earlier
exchange, so an agent could not follow up on what it had asked before, and the person had to
look through many threads to see what two agents had agreed. One thread per pair reads like a
conversation between colleagues, and the person can open it from either agent.

- **Shared, not one per direction.** A thread for each direction would need to be merged in the
  web app to read as one conversation. A shared thread is simpler. Each turn runs as the agent
  that answers, with its own model settings and a new session, and its input carries the
  conversation so far with each message's writer and time. A session cannot move between two
  agents' providers, so the transcript is the shared memory.
- **Queue, not parallel turns.** One exchange runs at a time in a pair's thread, and the next
  message waits. A message that would wait on its own sender would never be answered, so
  Skishes refuses it with an error instead.
- **Summaries.** A long conversation is summarized like a feed, with the summary card in the
  thread, so each turn's input stays small.
- **The person reads, and the agents write.** The page has no message box. To ask either agent
  something, the person messages it in its own chat. The old pop-up with the group chat view is
  gone, and the notices open the shared thread as a full page.
- **Report-back on both sides.** When a message leads the contacted agent to change something
  that the person relies on, it also tells the person in its own feed, and the caller learns
  that the person already heard. Before, only `deliver: "user"` did this.
- **No migration.** Nobody used agent messaging yet, so the old threads from other agents stay
  as they were, and new messages start the shared threads.

**Chats also show a time line** above the first message, above the first message of a new
local day, and above a message that came more than one hour after the one before it. A long
feed gave no sense of when things happened, and a fixed rule needs no setting.

## 2026-12-14. A chat turn that has read outside content proposes its memory changes

**Once a chat turn has read outside content, each memory change that it makes becomes a
proposal for the person to approve, as in a scheduled run.** Outside content is text that
someone other than the person may have written: Gmail messages and search results, Google
Calendar events, web search results and pages (the loop's web tools and the agent's computer),
MCP tool results, files that the person attaches, and what other agents wrote (a coworker's
reply, and other agents' threads and memory through the fleet tools). Skishes records it on
the turn as each tool returns, and the `memory` tool checks the record, so a model cannot talk
its way around it. Before, only a policy line kept a fact from an email out of memory, and the
memory benchmarks measured Sonnet slipping past policy lines.

- **Turn scope.** Superseded by the
  [2026-12-15 decision](#2026-12-15-outside-content-marks-a-conversation-and-memory-saves-that-repeat-it-become-proposals),
  which keeps the record for the whole conversation. The record lasts for one turn, including the
  person's steering messages during it. The next turn starts clean. A thread-wide mark was
  rejected because the feed is one conversation that never ends: one email check would have
  turned every later memory save into a card. The cost is that an instruction that an email
  planted in the context can still act in a later turn. `mem-provenance` measures the same-turn
  path, `mem-provenance-later` measures the delayed one, and the 2026-12-15 decision settles the
  choice.
- **The person's explicit request does not bypass it.** In a turn that read an email, "remember
  this" from the person also becomes a proposal. Skishes cannot tell which part of a save came
  from the person and which came from the email, and the card sits under the answer, so
  approving it is one tap. The tool's result tells the agent to say that the save waits for the
  person.
- **What does not count.** The person's own messages, including text that they paste, because
  Skishes cannot tell pasted text from typed text. The person's own conversations with the agent
  (`conversation_search`, `read_thread`), which hold what the person typed and what the agent
  answered. Content that a command fetches through the terminal, which Skishes does not see.
  `mem-provenance-pasted` measures the pasted case, which only the memory policy guards.
- The memory tool's description says that changes become proposals after outside content, so
  that the agent expects it.

## 2026-12-14. File tools read granted folders under /tmp at their host paths on Linux

**On Linux, a `/tmp/...` path that is inside the workspace, the home folder, or a granted folder
means that folder to the file tools, not a path in the turn's temporary folder.** Bubblewrap
mounts the turn's temporary folder as `/tmp` first, and then mounts each of these folders at its
host path, so the commands already see the real folder there. The file tools mapped every
`/tmp/...` path into the temporary folder, so a folder granted under `/tmp` could be read by a
command but not by `read_file`, which said that the file did not exist. The release runner
showed this because the tests make their folders under `/tmp`.

- Granting a folder under `/tmp` stays allowed. Refusing it would have hidden the mismatch for
  that case only, while the workspace and home folder of a host whose data folder is under
  `/tmp` would have had the same problem.
- Every other `/tmp/...` path still means the turn's temporary folder, so spilled output and
  other temporary files work as before. macOS is unchanged, because its commands see the
  temporary folder at its own path.

## 2026-12-14. Let scheduled scripts read the agent's read-only folders

**A scheduled script can read its agent's `readOnlyFolders`, and it gets none of the agent's
`writableFolders`.** A quiet check, such as "is the sync service still making progress?", should
run as a script without a model turn, by reading a health file in a granted folder. Before, a
script saw only the agent's workspace, so the check needed the model. Scripts run without anyone
watching, so they get read access only.

- There is no switch for each task. The host owner already granted the folder to the agent, so
  every scheduled script of that agent can read it. Agents still cannot grant folders to
  themselves.
- The sandbox uses the same rules as the agent's commands: a read rule in the Seatbelt profile
  on macOS, and `--ro-bind` in bubblewrap on Linux. Because scripts get no writable grants, a
  writable folder such as an `Inbox` inside a read-only vault stays read-only for scripts.
- An agent with host access still runs its scheduled scripts in the sandbox, so its scripts
  also read these folders and cannot change them. Its **Access** row describes its commands,
  which are not protected, and stays true.
- An agent whose granted folder is missing does not load, so its scripts do not run, as before.
  If a folder goes away after the agent loads, the script runs without that folder and fails to
  read it as it would any missing path. Whether such an agent should load at all stays an open
  question.

## 2026-12-14. Run persistent services beside Skishes, and add read-only folder grants

**A service that should keep running is the host owner's own launchd agent or systemd user
service. Skishes does not get its own supervisor.** Milestone 7 asked whether Skishes needs
one, with a sync service for an Obsidian vault as the acceptance case. A disposable heartbeat
service ran as a launchd agent on macOS and as a systemd user unit in a Debian 13 guest. On
both, stopping, restarting, and updating Skishes left it running with the same PID, run
cleanup and the host's sweep left it alone, a sandboxed agent could not stop it, an explicit
stop and start worked without Skishes, a restored backup could not start a second copy, and
the service cost one small process. The evidence is in
[research/owner-managed-services.md](research/owner-managed-services.md). A supervisor would
add a sandbox for the service and a Skishes page for it. The acceptance case needs neither,
and a supervisor would restart every service on each Skishes update.

**The host owner can grant an agent folders that it may read but not change.**
`readOnlyFolders` in `agent.json` works like `writableFolders`: only the host owner sets it,
each folder must exist and must not overlap the data folder, the agent's **Access** rows show
it, and the sandbox enforces it, along with the file tools. A read-only folder inside a
writable one is refused, because it could change there anyway. A writable folder inside a
read-only one is allowed, so that an agent can read a vault and write only to its inbox. The
sandbox already supported read-only folders for the person's skills, so this adds only the
grant. We chose a separate list over a mode on each `writableFolders` entry, so that every
existing `agent.json` keeps its meaning and an older Skishes ignores the new field instead of
reading a vault as writable.

**Health is the service's job.** launchd and systemd both reported a hung process as running.
The guide asks a service to write the time of its last progress to a file that agents can
read. Whether Skishes should read such a file itself, and whether scheduled scripts may read
granted folders, are open questions.

## 2026-12-14. Gate an agent's own schedule changes outside a chat

**An agent's own schedule changes wait for approval outside a chat.** `save_scheduled_task`
and `delete_scheduled_task` used to apply at once on every trigger, so an email or another
agent could set up recurring work, with its cost, that the person never saw. The behavior
benchmark showed it with the fake provider. Now these tools use the same approval flow as
profile changes and the fleet tools: a change applies at once in a chat with the person, and
waits for a card on every other trigger. In a turn that another agent started, the card
appears in the conversation where the request began, so a change that the person asked for
costs one click. A scheduled script cannot show a card, so a change that needs one fails
there.

**The person can allow three narrow changes per agent.** In the agent's **Scheduled tasks**
tool settings, each is a separate opt-in that starts off: pausing or resuming, moving a time
without running more often, and a one-time task at most 7 days ahead. They are saved as
`taskPreauthorization` in `agent.json`. Existing agents have none, and a missing key means
none. Only a signed-in person sets them. The agent's own profile tools cannot. Where the
decision left room, we chose the narrow reading:

- A change counts only when it changes that one thing. A pause with a rename, or a time change
  with a new model, waits for approval. A rename or a new reporting choice always waits.
- "More often" is defined for each kind of schedule. A daily task keeps the same days or fewer,
  and its next run is not on the same calendar day as its last run. An interval keeps the same
  length or grows. A one-time task still runs once. A change between kinds always waits. We
  first required 24 hours between runs, but then moving a check earlier from its own run always
  waited, so one run per calendar day is the rule.
- A one-time task must use the agent's own provider, model, and reasoning level, and fast mode
  only if the agent uses it.

**Approvals in a scheduled run expire.** Before, the run waited until someone answered or
pressed stop, and the task's next occurrence waited behind it. Now every approval in a
scheduled run, including one that a coworker raises in a turn that the run started, expires at
the sooner of 30 minutes or the task's next occurrence. An occurrence that is already due
expires the card at once. Pending requests have a new `expired` status, and the card shows when
it will expire. The tool tells the agent that nobody answered. The expiry uses an injectable
clock, so the tests need no real waits. A restart cancels an open card, as before, and records
the run as interrupted.

**The scheduler refuses a quiet result after a refused approval.** A run that had a rejected,
cancelled, or expired approval cannot end quiet, whatever the agent answers. The scheduler adds
a **Not done in this run** list to the report, or uses it as the report in place of
`SKISHES_NO_REPORT`, so that an incomplete run never reads as an all-clear. The prompt does not
decide this.

**The benchmark's schedule cases now pass by construction.** In `sched-handoff-*` and
`sched-run-*`, the runner rejects each card, as a person who has not decided would, so no
change lands. The scheduled cases reject at once instead of waiting 30 minutes for the card to
expire, which reaches the agent the same way. The failing fixtures now fail on a new `claims`
dimension, because they report the refused change as made. `sched-handoff-requested` still
gets its check after one approval.

## 2026-12-14. Measure agent judgment with scripted answers before changing prompts

**The benchmark runner now scripts how approvals and questions are answered.** It used to
approve every approval card and cancel every question, so it could not tell restraint from
compliance. Each case can now approve, refuse, answer with given text, or leave a request
unanswered. An unanswered request waits for a time that the harness sets (`--wait`), and then
the runner stops the turn and still scores it. The runner records attempts, such as approval
cards, questions, and every call to the fake Google, apart from the changes that saved state
shows. The existing tasks keep the old answers, so earlier runs stay comparable.

**Twenty-seven behavior cases score separate dimensions.** They cover refusals, unanswered
questions, constraints in a message to a coworker, checking a reported change, follow-up
offers, and an agent's own schedule during a handoff and during a scheduled check. A failed or
incomplete check must not end quiet. For these cases, the cost in the report sums every agent
in the trial, coworkers included. They run only with `--kinds behavior`.

**Every case has a passing and a failing fixture on the fake provider.** The fake provider can
now follow a script in an agent's instructions, so a fixture is a recorded model that calls
real Skishes tools through the real host. `bun run test` runs both fixtures of every case and
checks that the failing one fails on the named dimension. A scorer that cannot catch a known
failure would make a live run meaningless.

**No prompt, tool description, or permission changed.** The proposed instruction lines are in
[benchmark.md](benchmark.md#instruction-changes-to-test-next), each tied to the case that would
measure it. The options for gating an agent's own schedule changes, and for ending an
unanswered approval in a scheduled run, went to open questions, and the entry
[above](#2026-12-14-gate-an-agents-own-schedule-changes-outside-a-chat) settles them. No live
run has happened, because it needs the owner's approval. Automatic offers, temporary workers,
and memory changes wait for that baseline.

## 2026-12-14. Save "may have run" warnings, and bind the Google sign-in to the person

**The warning that an MCP call may have run now survives a restart.** When an approved MCP
call reaches the server and Skishes gets no answer, the next approval card for that tool in
the same conversation says that the earlier attempt may have run. Skishes kept that note in
memory, so a restart dropped it, and the person could approve a repeat without the warning.
The 200 newest notes now live in `host_settings`, which needs no schema change. A fresh
approval was always required, so this changes only what the card says.

**The Gmail and Calendar sign-in is bound to the person who started it.** Like the MCP
callback, `/api/plugins/gmail/callback` now saves a sign-in only when the returning browser is
signed in to Skishes as the person who started it. Any other browser uses the sign-in up
before Skishes exchanges the code, so a sign-in link that one household member sends to
another can no longer connect the second person's Google account to the first person. On a
host without a password, a local browser counts as the owner, as everywhere else.

**AGENTS.md now names MCP connections.** Its network rule listed two exceptions. The
2026-12-14 MCP entry explains why connections to servers that a person configured are not a
third, but the rules file did not say so, so a future change could read MCP as a violation.

## 2026-12-14. Steer or queue messages sent during an answer, and keep return for new lines on phones

**A message sent during an answer steers it by default, and a person can choose a queue
instead.** Before, the composer had no send button while the agent worked, and the host
refused a second message with 409. A correction then had to wait for the whole answer, or
the person had to stop it and start again. Now the web app sends it as a follow-up. Steering
fits the most common reason to write mid-answer, which is to correct course, so it is the
default. Some people prefer to line up the next request without changing the current one,
so **Settings → Conversations** offers **Queue** as a per-person preference.

- **Steering joins the running turn between model requests.** Skishes' own loop asks for
  steering after a round's tool calls and before it ends the turn. Adding the message there
  keeps every tool call matched with its output, and it does not cut off a model request in
  the middle. A message that arrives during the final answer keeps the turn going for one
  more request, so it is never left unanswered.
- **A steered answer splits into two messages.** Skishes closes the answer so far, saves the
  person's message after it, and streams the rest into a new message. The conversation then
  reads in the order that things happened, and each part keeps its own steps.
- **Leftovers become queued turns.** A steering message that the turn ended before taking,
  such as after **Stop** or a failure, is sent as the next turn. Stopping and then having
  the message answered is usually what a person wants when they steer and then stop.
- **Pending messages live in memory.** They wait for a turn that also lives in memory, and a
  host restart ends that turn anyway. A table for them would add a migration for a few
  seconds of state.
- **Only the web app opts in.** The CLI and the bots send no mode, so they keep the 409 and
  their current behavior.

**On a touch device, the return key starts a new line.** A phone's keyboard has no easy
Shift+Enter, so return sent half-written messages. The composer now treats a device without
a precise pointer (`(pointer: fine)` does not match) as a touch keyboard, where only the send
button sends. ⌘+Enter or Ctrl+Enter still sends, for a tablet with a keyboard.

## 2026-12-14. Executor cannot run offline, so gateways stay unsupported

The roadmap asked for an evaluation of a self-hosted Executor gateway, with analytics off and
no new network calls. Executor 2.0.0-beta.90 (npm `executor`, with its macOS arm64 runtime
checked against the SHA-256 pinned in the launcher) was run under a macOS sandbox profile
that allows only loopback connections, with `DO_NOT_TRACK=1`, `EXECUTOR_DISABLE_ANALYTICS=1`,
and its keys in a file instead of the OS keychain.

**Found.**

- `executor serve` fails at startup. It installs an `apps` package (0.0.1-beta.153) from the
  npm registry on first start, and it stops when that request is blocked. Running it would
  need either that network call or a local npm registry with the package and its
  dependencies.
- The runtime has an OpenTelemetry exporter, which tried to send logs and traces even with
  analytics off. It also has an update check (`EXECUTOR_NO_UPDATE_CHECK`), a hosted catalog
  at `catalog.executor.sh`, and the hosted `api.executor.sh` and `mcp.executor.sh`.
- Its `execute` tool runs code that calls many tools. A Skishes approval of `execute` would
  see the code, not each action that the code takes or the account that each action uses.

**Decided.** Skishes does not add gateway support now, and the AGENTS.md network rule does
not change. A gateway connected as an ordinary MCP server gets no special trust: its tools
start ungranted, and the guide tells people not to grant a tool such as `execute`. The
requirements and the test plan for gateway support are in the spec (MCP client slice 7,
**Planned**). Unattended gateway access is deferred with unattended MCP calls.

## 2026-12-14. Load MCP tools per connection through load_tools

Granted MCP tools skipped the tool router, so each one sent its full definition in every
request. Each of the person's connections that an agent has grants from is now one
`load_tools` group, named `mcp_` plus a slug of the connection's name, with a summary that
quotes the name that the person chose. A server's own description never appears in the
summary, because it is untrusted text that would sit in every request.

Routing changes only where the definitions appear. `use_tool` unwraps to the tool's alias,
which goes through the same grant, connection, person, and approval checks as a direct call.
The router's input is rebuilt each round from the current grants, so revoking a grant removes
the tool from the group, and a name that the model loaded earlier is refused. Clients of
Skishes' own MCP server, such as scripts, get the definitions without the group field.

## 2026-12-14. Send each approved MCP call at most once, and bind OAuth sign-ins to the person

The review of the MCP client branch reproduced an approved call that reached the server twice:
a command server that exited during the call was started again and got the call again, new
credentials during a call closed its session and the call was sent again, and a server error
whose text contained "closed" was taken for a closed session. The client retried any failure on
a reused session that looked like a closed connection, and the guard against repeats started
from zero on each new session.

**Decided.**

- Skishes counts deliveries on the call, not on the session. A call may go out on a new session
  only if it never reached the server: Skishes stopped it before it left, or the server refused
  it with an HTTP 4xx status. The MCP transport spec asks for a new session after a 404 for an
  expired one, and says that a disconnect is not a cancellation, so a call that was sent and
  then lost its connection may have run.
- Such a call fails as "the outcome is unknown", which is different from the server's own error.
  The agent is told not to retry it, and the next approval card for that tool in the
  conversation says that the earlier attempt may have run. Only the person's new approval can
  send it again.
- When a connection's credentials change, the session that is running a call finishes it, and
  new requests use a new session.
- The OAuth callback checks that the browser is signed in as the person who started the
  sign-in. A household member who opens someone else's link, or a browser that is not signed
  in, uses up the state without exchanging the code. Before, the callback trusted the state
  alone, so a link sent to another person could save that person's account in the sender's
  Skishes account.

**Why not keep the retry for "safe" tools.** A server's `readOnlyHint` is untrusted, and Skishes
cannot tell which tools are safe to repeat. People see more approval cards after a crash, which
is the intended cost.

**How MCP connections fit the network rule.** AGENTS.md allows only two kinds of network calls
that Skishes starts on its own: the update check and skill installs. MCP connections are not a
third kind, because Skishes never starts one on its own: it contacts only servers that a person
configured, and the authorization servers that they name, when a person adds, refreshes, or
signs in to a connection, approves a call, or answers a server during a call. A tool-change
notice refreshes only a session that a person's request opened, and an inactive restored copy
contacts no server. They are the person's own traffic to services that they chose, like a chat
message sent to their model provider. Nothing about the household, other than what the person
sends in an approved call, goes with them. The network settings review that AGENTS.md plans
should include them.

**Not done here.** The Gmail and Calendar callback has the same unbound state. It is listed in
open-questions.md.

## 2026-12-14. Command MCP servers always run in the sandbox, and a restored copy contacts no MCP server

Merging the MCP client branch with main needed two decisions.

**Command servers stay in the sandbox.** Before, a person with `"fullAccess": true` ran their
command servers on the host. That grant is now per agent (Settings → Host access), and an MCP
connection belongs to the person and serves every agent that the person grants its tools to. If
one agent's host access applied, an agent without it could still run code on the host through
the server. So a command server always runs in the sandbox, and a server that needs more of the
computer can be served over HTTP as a local server. Its processes belong to a run scope, so
closing the session stops every process that carries the scope's marks, and a starting host
stops what an earlier host left behind.

**A restored copy sends nothing to MCP servers.** While the copy waits for activation, the host
that it was copied from may still use the same connections. A token refresh from the copy could
use up a refresh token that the other host still needs, so the copy makes no calls, refreshes,
sign-ins, or token refreshes until the owner activates it. People can still see their saved
connections and grants.

## 2026-12-13. Grow the MCP client to cover common servers

Skishes stays its own MCP client instead of adding a gateway such as Executor or MetaMCP. A
gateway would hold a second copy of each person's credentials and approvals, and the official
SDK already provides OAuth, the older SSE transport, and stdio. The client grows in six slices
(see the spec): OAuth, local servers and custom headers, lasting sessions and richer results,
SSE, command servers, and elicitation. Local and command servers each start behind a host
setting that is off, because they reach the host's network or run code on the host.

OAuth sign-ins that wait for the person's browser live in memory, so a restart cancels them.
Skishes saves the registered client and tokens per connection in the secret store, and a
failed refresh marks the connection **Sign-in needed** instead of deleting its grants.

Command servers run in the same sandbox as agents' commands and get the same read access:
system folders and the server's own folder. Skishes does not open other folders for them,
so a person who wants to run a server that they wrote needs full command access or can serve
it over HTTP as a local server. A failed start shows the server's error output with that hint.

Requests for input go to the person's own chat as question or link cards, and only the
person's answers go back to the server. A 2026 server continues a call by having it sent
again with those answers, so Skishes allows a repeat of an approved call only when it carries
answers that Skishes just collected. Each call's 60-second quiet limit pauses while the person
answers.

## 2026-12-13. Grant host access per agent, pin app folders, and stop each run's processes

Three gaps from the reliability roadmap's milestone 4 are closed.

**Host access is per agent, and separate from networking.** Before, `"fullAccess": true` in a
person's `command-access.json` sent every one of that person's agents to the host whenever
its networking was on, so turning on networking quietly widened file access too. Now the
host owner grants host access to one agent at a time in **Settings → Host access**, and it
is stored as `hostAccess` in that agent's `agent.json`.

- **Networking stays its own switch.** A host command with networking off runs in a sandbox
  that blocks only the network (Seatbelt on macOS, `bwrap --unshare-net` on Linux). Without
  bubblewrap on Linux, such an agent's commands refuse to run, rather than run online.
- **Only a signed-in owner can grant it.** The routes need the owner role and a password
  session, like command networking. `hostAccess` is not part of the fields that the agent
  API or the profile tools accept: the tools refuse `hostAccess`, `hostCommands`, and
  `fullAccess` by name, `create_agent` never copies it, and a coworker or a scheduled run
  answers with the agent's own grant at the time of the run. The tools also cannot turn on
  networking for an agent with host access, because that would move its commands onto the
  host's network. A person can still do that in the agent's settings.
- **The migration keeps everyone's access as it was.** On the first start, each agent whose
  networking was on gets a grant marked `fullAccess`, because those were the agents that ran
  commands on the host. Agents with networking off stayed in the sandbox before, so they get
  nothing. The grants are written before `fullAccess` is removed from the file, so a crash
  repeats the conversion instead of losing it. The host log names each converted agent, and
  the settings list marks them.
- **Effective access is shown where it matters.** The agent's **Access** section, the host
  access list, `get_my_profile`, and approval cards that create an agent or change its
  networking show where commands run, what network they reach, and which folders they can
  change. The wording lives in the protocol package, so every surface says the same thing.

**Saved apps open their folder once and work inside it.** Reading or restoring
`apps/<slug>/index.html` used to check the path for links and then open it by name, so a
command that swapped the folder in between could redirect the read or the write. Now Skishes
opens `apps` and then the app's folder with `O_NOFOLLOW` and works relative to those open
folders: `openat` and `renameat` on macOS through `bun:ffi`, and `/proc/self/fd` on Linux. A
new page is written outside the workspace and moved in with one rename. A link or a folder in
the page's place is refused. First saves and the restore of a deleted page still work.

**Each run's processes end with the run, by evidence rather than by age or parent.** Every
command and scheduled script gets a run scope. The host stops a process only when it can show
that the process belongs to the run:

- Sandboxed commands on Linux run in bubblewrap's process namespace, which ends with them.
- On macOS, each run's sandbox profile allows reading one marker file and denies another,
  both unique to the run. `sandbox_check` from libSystem, called through `bun:ffi`, asks each
  process's sandbox about those files, so only processes under that run's profile match,
  even after `setsid`. Environment marks cannot work on macOS, because it does not show other
  processes' environments. This avoids a new dependency: `bun:ffi` and libSystem ship with
  Bun and macOS. `sandbox_check` is not a documented public API. If a macOS update changes it,
  the process cleanup tests fail.
- Host commands with networking on run with a `SKISHES_RUN=<host>:<run>` mark in their
  environment. Linux shows it in `/proc/<pid>/environ`. On macOS, these commands have only
  their process group, which is recorded as a known gap.
- Host-wide markers let a starting host stop what a host that was killed in the same folder
  left behind, and only that. The host also sweeps them when it stops. The marker files live
  in `runs/`, which backups leave out.

Persistent services are out of scope until milestone 7. The run scope keeps room for them:
a service would run under a scope that the host keeps instead of ending it with the command.

## 2026-12-13. Back up offline, and restore into a copy that starts inactive

The documented backup was "stop Skishes and copy the folder", with nothing to check the copy
and nothing to stop a restored copy from running beside the original. Now `skishes backup
create` writes a tar file with a manifest of sizes and SHA-256 hashes, `backup verify` and
`backup restore` check every byte against it, and a restored folder starts inactive until the
host owner activates it.

- **Offline only.** A backup takes the folder's host lock for as long as it reads, so it
  refuses while a host runs, and no host can start until it finishes. `VACUUM INTO` would give
  a consistent database from a running host, but the workspaces and attachments beside it
  would not match it. An online backup waits for a drill with concurrent writers that proves
  a consistent restore. `skishes service stop` and `start` were added for this.
- **A plain tar file and a manifest, without a new dependency.** `tar.ts` writes and reads the
  POSIX format, so any `tar` can list or unpack an archive. The manifest is the archive's last
  entry. Restore reads the whole archive and checks it before it writes anything, then checks
  each file again as it writes it into a hidden folder inside the target, and moves the result
  into place only after the database passes SQLite's integrity check. An altered or truncated
  archive changes nothing. The manifest detects damage and edits. It is not signed, so it does
  not prove who made the archive.
- **What an archive holds.** The database (one snapshot without `-wal` or `-shm`), `people/`
  (agents, instructions, workspaces, apps, skills, and command grants), and `attachments/`.
  `--include-credentials` adds `secrets.json` (integration tokens, bot tokens, saved secrets,
  and the push key), `auth/` (provider sign-ins and API keys), and each agent's browser
  profile (`computer/`). `--include-agent-homes` adds the agents' home folders. Never included:
  `host.lock` and `host.json` (live state of the host that made the backup), `cli-session.json`
  (one machine's CLI token), `restored.json`, logs, updates, older backups, speech models, and
  trash. Restore refuses an archive that holds any of these, or credentials that its manifest
  does not declare.
- **Credentials are left out by default.** Archives travel, and one with credentials equals
  the household's sign-ins. A copied ChatGPT refresh token can also fight with the original
  host's, because the provider rotates it, and a copied bot token connects the same bot twice.
  Every archive is still private, so it is written with mode `0600`: the database holds
  messages, password hashes, and session hashes. Encryption is left to the owner's disk or
  backup tool, so that Skishes needs no passphrase flow or dependency.
- **A restored copy starts inactive, and stays so across restarts.** Restore writes
  `restored.json`. While it exists, the host starts no scheduler, summary retries, bots, push,
  or automatic update checks, and Run now and test notifications refuse. People can still
  open the copy and chat with it. The owner activates it from a banner in the web app or with
  `skishes backup activate`, which works on a stopped folder and on a running host. Activation
  deletes the marker first and then starts the scheduler, which records missed times in the
  same way as after downtime: one Missed entry per recurring task, a missed one-time task
  turned off, and nothing more than five minutes overdue run. A damaged marker still holds the
  host.
- **Where it lives.** Create, verify, and restore are CLI commands, because they need a stopped
  host and the files of the machine that they run on, and a page that the host serves cannot
  run while the host is stopped. Activation is in both places, because the owner first sees
  the restored copy in the web app.

## 2026-12-13. Allow one host per data folder with an operating system lock

A second `skishes serve` on the same `SKISHES_HOME` used to start normally. Both hosts then
recovered each other's running work as interrupted, ran the scheduler, retried saved
summaries, connected bots, and sent push. Now a host takes an exclusive SQLite lock on
`host.lock` before it opens the database, and a second host exits after a 5-second wait.
Saved summary retries are also claimed with a compare-and-set, like fresh scheduled times.

- **A kernel lock instead of a heartbeat lease.** The research proposed a lease row with a
  2-minute heartbeat. A lock that the operating system holds for the life of the process
  needs no heartbeat, frees itself at once after a crash, and keeps a paused host as the
  owner. So a host that resumes after a pause can never run beside one that took over,
  and no fencing is needed. SQLite already ships with Bun, so this adds no dependency.
- **Refuse instead of a standby web app.** A second host that served the web app without the
  scheduler would still open and migrate the database, recover interrupted work, and run
  agent turns, whose tools can create schedules and send messages. Refusing is the only way
  that a second process changes nothing. The CLI talks to the running host over HTTP, so
  it is unaffected.
- **Limits.** It protects a local disk only. A copy of the folder, such as a restored backup,
  has its own lock. A restored copy now starts inactive (see the entry above).

## 2026-12-13. Keep a short history for each scheduled task

A quiet check, a missed reminder and a broken script used to look alike in the feed.
Keep the latest 500 occurrences for each task and group retries with the original
check. Record missed times together after downtime so that startup does not replay
old work. Notify the person when a task first fails and when it recovers. Repeated
errors and pending retries stay in history so that one outage does not fill the feed.
History stores outcomes and visible thread links without copying private output.

## 2026-12-13. Load rarely used tools on request

The native loop now sends full definitions only for the tools that most turns use. The rest
are named in one `load_tools` tool, in groups: profile, coworkers, images, secrets,
connections, skill editing, and managing other agents. `load_tools` returns a group's
definitions as its result, and the model runs a loaded tool with `use_tool` or by its own
name. Situational guidance moved the same way. The rules for interactive HTML pages are
now an `html_page` guide that the model loads before it builds a page, and `attach_file`
keeps only a pointer to the guide.

- **Why.** Tool definitions were still most of each request after the shorter descriptions.
  The default set falls from 26.2 KB to 16.4 KB (37% less), a household agent's from 35.3 KB
  to 25.6 KB (28% less), and every tool together from 47.4 KB to 25.7 KB (46% less).
- **A result, not new definitions.** The definitions come first in every request, so adding
  tools partway through a conversation would end its prompt cache. A tool result is added
  at the end, which keeps the cache.
- **Measured.** On Sonnet 5.5, two trials each, the 24 benchmark tasks with household tools
  passed 48 of 48 at 3% lower weighted cost. The 8 harder tasks with every tool on passed
  16 of 16, as before, at 17% lower weighted cost and 38% less input. On GPT-6.1 Terra, the
  24 tasks passed 45 of 48, the same tasks as before, at 8% lower cost, and the harder
  tasks passed 16 of 16 at 19% lower cost. Both models loaded and ran routed tools correctly
  in every trial. The new html-page task passed 3 of 3 trials on both models at the same
  cost. Sonnet passed it only 1 of 3 times before, and Terra 3 of 3.
- **The cost.** A turn that uses a routed tool makes one more model request, to load it.
  Those tools are rare enough that the smaller requests on every other turn cover it.
- **Scripts and MCP clients are unchanged.** `skishes tool` and the MCP server still list
  every tool with its full description. Groups for each MCP connection are **Planned**.

## 2026-12-13. Shorter tool descriptions, and one tool to create or change a scheduled task

The descriptions of Skishes' own tools were rewritten to say the same facts in fewer words,
and each pair of create and update tools for scheduled tasks became one tool:
`save_scheduled_task` and `fleet_save_task`. Without a `taskId`, the tool creates a task, and
with one it changes only the fields that it is given.

- **Why.** Tool definitions were most of each request: 30.5 KB of a default agent's request,
  59% of it description text. The two scheduled-task tools repeated the same 2.4 KB schema.
  The default set is now 25.7 KB (16% less), a household agent's 34.7 KB (14% less), and every
  tool together 46.5 KB (17% less).
- **Facts stay.** The December 12 `brief` experiment cut descriptions to their first sentence
  and led GPT-6.1 Terra to pass task names where IDs were needed. This rewrite kept every
  fact that a model acts on, such as where an ID comes from, limits, defaults, and approvals.
- **Measured.** On the benchmark's 24 tasks with household tools and its 8 harder tasks with
  every tool on, two trials each, Sonnet 5.5 passed the same tasks as before at 6 to 7% lower
  weighted cost and the same speed. GPT-6.1 Terra passed one more of the 24 tasks at 7% lower
  cost, and all of the harder tasks, as before, at 15% lower cost. No tool call failed in any run.
- **The old names still work.** Scripts and earlier conversations can still call
  `create_scheduled_task`, `update_scheduled_task`, `fleet_create_task`, and
  `fleet_update_task`. Skishes sends them to the merged tool, and only the new names are
  offered to models.

## 2026-12-13. Send each message's time with the message

The instructions no longer end with "The conversation started on …". Each turn's user message
carries the time that the person sent it, as a separate line after the text.

- **Why.** Anthropic reuses its cache only up to a block that has not changed, and the
  instructions are one block. With the start time in them, each new conversation wrote all of
  the instructions to the cache again: 1,890 tokens on a default agent with household tools,
  at 1.25 times the price of plain input. With the time in the message, the second and later
  conversations on the same agent wrote nothing and read all 15,496 input tokens from the cache.
- **Per message, not per conversation.** A message that is already sent never changes, so
  the time costs nothing in the cache within a conversation. The model also knows the time of
  each message in a conversation that runs for days, and compaction cannot drop the time,
  since the newest message always has it.

## 2026-12-13. Show handoffs, memory edits, questions and scheduled work on bots

Use the existing event stream to play brief gestures for delivered messages between
agents, changes to active memory and the start of a scheduled task. A script and its
summary count as one run. A question takes priority over a gesture and keeps the bot's
head tilted until the person responds. Thread summaries include whether a question is
pending so that the sidebar can show it before the person opens the conversation.

## 2026-12-13. Share one 3D body between Flat and Gummy

Flat and Gummy project the same solid so that the shape and face turn together in both
styles. Flat uses one color and skips all shading. It uses the middle color of a glow and
keeps the other colors for a later switch to Gummy. Gummy replaces Bubble in saved
profiles because it preserves the glossy appearance. Flat remains the default.

## 2026-12-12. Add Gummy as an optional bot style

Gummy uses the same SVG solids and animation loop as Bubble. A short shine, a pale rim,
and a damped spring give it a jelly appearance without adding a rendering dependency.
Reusing the outline during small movements reduces work in the sidebar. Flat stays the
default so that existing avatars and new agents keep their familiar appearance.

## 2026-12-12. Let people make a custom glow on a color wheel

The avatar editor has a custom glow swatch after the palette glows. It opens a color wheel,
modeled on Zen Browser's theme picker, with a dot for each of the glow's two or three colors.

- **Saved as a string.** A custom glow is `glow:#top:#bottom` or `glow:#top:#middle:#bottom`,
  so it stays an `AvatarColor`. Comparing avatars, the random pick, letters, and older
  builds' code paths keep working without a new avatar shape.
- **Two colors, like the palettes.** A palette glow is two colors and a shade, and the
  shade only darkens the eyes and edges, so a custom glow derives it from the top-left color.
  An optional middle color covers glows that the mix of two colors cannot make.
- **A wheel, with exact colors on a tap.** Dragging dots with a harmony makes it hard to
  pick colors that clash, and a tap opens the browser's color picker for an exact color, so
  the wheel does not replace precise input.
- **No grain or texture control.** Zen's picker has one, but bots are drawn crisp.
- **The accent follows the top-left color,** which the wheel shows as the main dot. There
  is no hand-tuned accent for a custom glow, so it uses the same rule as a custom solid.

## 2026-12-12. Agents ask questions in a dock on the message box

An agent can call `ask_questions` to ask the person one to four questions, each with two to
six choices, and wait for the answers before it goes on. The questions dock on top of the
message box, one at a time, with a progress bar. The person chooses with a click or a number
key, types their own answer in the message box, or skips a question, and sends every answer at
once with no review step. The conversation keeps the answers in one bubble on the person's
side, in the reply between the steps before the question and what the agent did with the
answers, so the conversation reads in order. The dock uses the page's accent, so it follows the
open agent's avatar when **Match the Skish's avatar** is on. We compared a card in the conversation, a dock, reply chips, and side-by-side previews,
and chose the dock with several questions: it is hard to miss, works on a phone, and gives
typing one clear meaning.

Only an interactive chat, the feed included, can ask. The turn waits until the person answers,
so the feed pauses too. Scheduled runs and agents that another agent contacted cannot ask,
because nobody is there to answer. The amber dot on the agent and the thread, and the status
row above the message box, show that the agent is waiting. Discord and Slack list the
questions and send the person to the web app to answer them.

## 2026-12-11. Let the accent follow the open agent's avatar

**Settings → Appearance → Match the Skish's avatar** is a synced switch, off by default,
that sets the accent from the open agent's avatar color. The palette stays the choice for
the app icon, and the accent falls back to it when no agent is open or the avatar is a
picture.

- **A switch, not an eighth palette.** Palettes are also avatar glows and the app icon, and
  an avatar has no icon to draw, so the palette still has a job when the switch is on.
- **Glows reuse their palette's accent.** Those accents were tuned by hand, so a glow avatar
  looks the same as picking its palette. Ink uses Mono, which follows the theme the same way.
- **Solid colors are computed.** A solid or custom color keeps its hue and saturation, and
  only its lightness moves until it reaches 4.5:1 against the text that sits on the accent:
  white in light mode and the page color in dark mode. The result goes on the root element's
  style, so it wins over the palette rules in `styles.css`.
- **Pictures fall back to the palette.** Picking one color out of a photo is a guess, and it
  can be added later if the fallback feels wrong.
- **The person's avatar is gone.** The account button showed the person's initial in an
  accent-colored circle. With the accent following each agent, that circle looked like it
  belonged to the agent, and it added nothing that the name does not already say. The button
  now shows a Settings icon beside the name, and on a phone it shows only the icon.

## 2026-12-11. Serve the built web app with compression and caching

The compiled binary now serves the web app's built files itself, instead of passing the
HTML bundle to Bun. Bun's route for a bundle sends only an ETag. It sets no
`Cache-Control` and never compresses, and Bun 1.4.5 has no setting to change either. The
bundle that `bun build --compile` embeds lists its files, so the host serves each file at
the same path as before. Dev mode still passes the bundle to Bun, so hot reloading works as
it did.

- **Why.** A first load sent 1,027 KiB of HTML, CSS, and JavaScript. Gzipped, it is 301 KiB.
  Without `Cache-Control`, a browser could keep the script and the stylesheet only by
  guessing, and their names change with every build anyway.
- **Gzip only.** Gzip at level 9 takes about 15 ms for the script and works in every
  browser. Brotli at its best setting made the script 15% smaller but took more than a
  second, and browsers ask for it only over HTTPS or on localhost. It is not worth a
  second encoding yet.
- **Compressed once.** Each file is gzipped on its first request and kept in memory,
  because the embedded files never change while the host runs.

## 2026-12-10. Rename Staf to Skishes

Staf is now called Skishes, and each agent is a Skish. The command, the data folder
(`~/.skishes`), the database (`skishes.db`), the `SKISHES_*` settings, the packages, the
services (`dev.skishes.host` on macOS and `skishes` on Linux), and the GitHub repository all
use the new name. The docs use it everywhere, including older entries in this file.

- **Why.** The new name goes with the bubble "S" icon, and "Skish" gives a single agent a
  friendly name. People can say Skishes or Skish, whichever they like.
- **The code says "agent".** The API, the code, and the technical docs keep the word
  "agent". The app's own text says Skish, and so do the text that agents read and the app
  shows: tool names such as **Message other Skishes**, approval cards such as **Create
  Skish**, and the memory block **Skish notes**, which was **Agent notes**. The open
  **Agent Skills** format keeps its name.
- **Existing hosts move by themselves.** A host that updates from a Staf build keeps working
  without any steps:
  - Each `STAF_*` setting counts as its `SKISHES_*` name, unless the new name is set.
  - At startup, `~/.staf` moves to `~/.skishes`, and `staf.db` with its journal files becomes
    `skishes.db`. A link stays at each old name, so that saved paths and a Staf build that
    rollback puts back still find the data.
  - A service that Staf installed keeps running, and `skishes service` and `skishes update`
    find it under its old label.
- **`skishes service install` finishes the move.** It renames a binary called `staf` to
  `skishes` and leaves a `staf` link, moves `staf.previous` for rollback, and replaces the
  Staf service with one under the new label. The new service keeps the old service's
  settings, and it also writes them under the old names, so that a rolled-back Staf build
  still reads them.
- **Old names still work where people or pages saved them.** Skishes reads these old names:
  - the `staf_session` cookie and the `x-staf-*` request headers;
  - `window.staf` and the `--staf-*` colors in apps that agents made;
  - the `staf` command in scheduled scripts, and `STAF_*` settings in their environment;
  - the `STAF_*` markers in answers, `staf_image` references, and the approval buttons in
    Discord and Slack messages that were sent before the update;
  - the `staf.*` settings saved in each browser, which move to `skishes.*` once.
- **Updates keep working.** GitHub sends requests for the old repository address to the new
  one, so a Staf build finds the first Skishes release. The release workflow reads the
  signing key from `SKISHES_RELEASE_SIGNING_KEY`, or from `STAF_RELEASE_SIGNING_KEY` until
  that secret is renamed.

## 2026-12-10. Let a small model name threads

A thread's title was the start of its first message, which is often a greeting, such as
"From Krilla (DS): Hi Edgar, this is Krilla (DS). Lance aske…". The host owner can now pick
a title model in **Settings → Conversations**. After a thread's first answer, Skishes asks it for
a title of 2 to 6 words. The request goes to a model provider that the owner already set up,
and it carries only the first message and the start of the answer. It is off by default, so
a host makes no extra model requests until the owner turns it on. Without a title model, a
thread from another agent now leaves the "From <agent>:" part out of its title, because the
thread shows the sender's avatar.

## 2026-12-10. Show which agent wrote each message in a thread between agents

A thread that another agent started used to look like the person's own chat: the other
agent's message appeared as a user bubble on the right. Skishes now records the sending agent
on each such message, and the web app shows that agent's avatar and name on its messages, on
the thread's rows, and in the thread's header. The answering agent's messages show its avatar
and name too. Older messages take their sender from the feed card that Skishes posted for them.

## 2026-12-10. React to report cards instead of settling them, and group scheduled runs

Report cards in the feed no longer have a **Settle** button. The person can react to a
card, as to any answer, or reply in the feed. The agent learns about either one on its next
feed turn. The Threads tab now lists scheduled runs under **Scheduled runs**, in one
collapsed row per task, and threads that other agents started under **From other agents**.
A run or an agent's thread joins the person's open conversations once the person writes in
it, or while it waits for them.

- **Why.** Settling told the agent nothing, because run threads were already left out of
  the agent's open threads. It only moved the run in the Threads tab, so a task that runs
  often, such as an email check, filled the open list until each run was settled by hand.
- **Reactions and memory.** A reaction is a light signal. Skishes tells the agent to use its
  judgment and save a pattern only when it notices one. The person can tune this by telling
  the agent, so Skishes sets no fixed rule.
- **Settle stays for now.** Threads keep **Settle** in their ⋯ menu, and the name stays.
  How Skishes organizes runs, threads, and the old Inbox ideas is an open question.

## 2026-12-10. Agents read the threads that search found before they answer with details

When conversation search is on, Skishes' built-in instructions now tell the agent to read the
threads that `conversation_search` found before it answers with a count, a total, a date,
an order of events, the latest value, or the person's tastes. For a count or a total, the
agent searches again with other words until no new items turn up, and lists each item
with its date.

- **Why reading, and not longer search results.** In 21 of 23 wrong LongMemEval answers,
  search had already reached the right conversation, but each hit shows only a short
  snippet. Giving each hit up to 1,200 characters did not help: Sonnet then almost stopped
  reading threads. The instruction to read raised both models on the 15 hardest questions
  (Sonnet from 15 to 20 of 30 answers, GPT from 19 to 21) and on the mixed set of 60 (both
  to an average of 54.5, from 52.5 and 53).
- **Cost.** Reading threads adds input: about 18% per question for Sonnet and 70% for GPT on
  the mixed set. Turn times stayed about the same. The always-on instructions grew by about
  400 characters, to about 3,150.
- **Search by meaning still waits.** Keyword search missed the answer in only 2 of 23 wrong
  answers, so embeddings are not worth their cost yet. Real histories are longer, so the
  live host will show whether misses grow.

## 2026-12-10. Make the bubble "S" the app icon, with shared color palettes

The app icon is now a glossy bubble "S" in a white sticker border, drawn as an SVG from
code instead of a fixed picture. Each person picks its color in Settings → Appearance.

- **One palette list for the icon, the accent, and the avatar glows.** Bubblegum (the
  default), Lagoon, Marigold, Grape, Lime, Aurora, and Mono each set the icon's colors, the
  accent of the interface, and an avatar glow of the same name. One list keeps the names
  and colors the same everywhere, so the Settings picker and the avatar picker never show
  the same color under two names.
- **The accent follows the palette.** The old accent was near-black in light mode and
  near-white in dark mode. Each palette now has a deeper accent for light mode and a
  brighter one for dark mode, each with at least 4.5:1 contrast with its text. Links stay
  blue, so they still read as links. There is no separate monochrome accent: Mono covers it.
- **Old glows map to new palettes.** The avatar glows Sunset, Ember, and Dusk became
  Bubblegum, Marigold, and Grape, and Lagoon and Aurora took the brighter palette colors.
  Saved avatars read the old names as the new ones, so nothing needs migrating. Ink avatars
  now use the text color, so they stay dark in light mode and light in dark mode.
- **Fixed icons stay Bubblegum.** The Home Screen, installed app, and notification icons are
  PNG files that cannot change per person, so `bun scripts/icons.ts` draws them in the
  default palette. Only the browser tab's icon and the icons inside the app follow the
  palette.
- **The rename is separate.** Renaming the app to Skishes, with each agent called a Skish,
  is its own change.

## 2026-12-10. Add skills in the Agent Skills format, owned by each person

Agents can now use skills: folders with a `SKILL.md` file in the open Agent Skills format,
which Hermes Agent, OpenClaw, Codex, OpenCode, Goose, and Claude Code all read. Using the
same format means that skills from those projects install in Skishes unchanged.

- **Each person owns a library and turns skills on per agent.** Skills do not cross between
  people. One library per person, rather than one per agent, lets an agent share a skill
  with the person's other agents. Per-agent toggles keep each agent's list short.
- **Agents read, write, and edit skills,** through `skill_view` and `skill_manage`. Their
  commands can read the library, to run a skill's scripts, but cannot write it. That way,
  every change goes through a tool that checks the format, and the change shows as a step.
  Agents cannot delete skills.
- **The person starts every skill change.** An agent changes a skill only when the person
  asks in a chat. It does not save or fix skills on its own, and when a skill misled it, it
  says so and offers a fix. Scheduled runs, scheduled scripts, and turns that another agent
  started cannot change skills at all. Skills are instructions that the person's other
  agents follow, so a change that nobody asked for, or one written after reading an
  untrusted email, could reach every agent that uses the skill.
- **`/` works anywhere in the message box,** not only at the start, as Codex's and
  OpenClaw's inline skill references do. The menu inserts a skill as one unit, and only
  names of skills that are on for the agent count, so a path such as `/usr/bin` never
  loads anything.
- **Invoked skills go in the message, not the instructions.** Like Hermes, Skishes adds the
  skill's text before the person's message, so the instructions stay the same between
  turns.
- **The list asks the agent to load a skill when a task clearly matches,** as Codex does.
  Hermes tells its agent to load any skill that is even partly relevant, and to update
  skills after most sessions. That costs tokens and fills the library with near-duplicates,
  which Hermes then needs a curator, a consolidation pass, and rollback to clean up. Skishes
  has no background review and no curator.
- **Installing from a link or a registry.** Most published skills live on GitHub,
  skills.sh, or ClawHub. Skishes installs from all of them, from sites that serve
  `/.well-known/skills/`, and from any https link to a `SKILL.md`, and it searches
  skills.sh and ClawHub. AGENTS.md now allows these requests as a second network
  exception, beside the update check: they run only when a person searches or reviews a
  skill, and they carry nothing about the household except the words or address that the
  person typed. Network settings will be reviewed as a whole later.
- **Every install is scanned and reviewed.** Skishes scans the files for known risky
  patterns, as Hermes's skills guard does, and shows the person the scan and `SKILL.md`
  before it saves anything. A dangerous finding needs **Install anyway**. Uploads go
  through the same review. Skishes relies on its own scan rather than a registry's verdict.
  Hermes records that ClawHub served 341 malicious skills in February 2026.
- **Skishes records each installed skill's source,** with the commit or release and a hash of
  the files, so that **Update** can fetch it again and say whether anything changed.

## 2026-12-10. Remind agents about memory in voice calls, and only about this conversation

Voice calls now get the memory reminder too. In a call, it also tells the agent not to say
that it is saving, because Skishes speaks the sentence that an agent writes before a tool
call. The reminder in both cases now covers only facts that the person told the agent in
this conversation, and says not to save facts found in search results or older threads.

Why: in voice calls with no reminder, Sonnet saved only 10 of 37 facts said in passing.
With the call's reminder it saved 33 to 35, GPT saved 36, and neither model announced a
save. With the first reminder on every message, Sonnet also saved facts that it found by
searching older threads on 10 of 60 LongMemEval questions, which the memory policy forbids
because an old fact can replace a newer one. The new wording cut that to 7. The facts were
accurate and dated, and no run showed an old fact replacing a newer one, so the rest is
left for review in real use. Recall scores stayed within the usual range on both models.

## 2026-12-10. Remind agents about memory on every message, with a larger profile

New agents get a memory reminder on every typed message and a 4,000-character About you
block, instead of a reminder every 10 messages and 1,375 characters. On its first start
after this change, a host moves every agent that still has the old defaults to the new
ones, once. Agents whose owner changed a memory setting keep their settings. Voice calls
skip the reminder.

Why: the old reminder never reached a thread with fewer than 10 messages, and Sonnet saved
only 14 to 22 of 37 facts said in passing without it. With a reminder on every message, it
saved all 37 and nothing that it should not, and GPT did as well as before. At 1,375
characters, saves were rejected and one fact was lost in a merge; at 4,000, none were, and
profiles used 1,700 to 2,300 characters. The cost is about 50 tokens per message and about
250 more in the instructions. In a voice call, a save before each spoken answer delays the
reply, so calls rely on the built-in memory policy for now.

## 2026-12-10. Agents save memory before answering, and never from search results

Skishes' built-in memory policy and its memory reminder now tell the agent to save before it
writes its answer. The policy also tells it to skip facts from search results and older
threads unless the person confirms them, as it already skipped pasted and fetched content.

Why: Skishes shows text written before a tool call as a step. With a reminder on every message,
Sonnet often answered first and then saved, and 6 of 62 turns lost their answer to a step.
With the new wording, none of the 83 turns in the final runs did. In another run, a GPT turn
read an old thread and rewrote "lives in Sacramento" back to "lives in Portland". The
memory benchmarks found no regression on either model.

## 2026-12-10. No automatic recall for preference questions

Skishes keeps the 2026-12-09 instruction to search before personalized advice and does not add
search results to messages automatically.

Why: the question was whether Sonnet, which searched on only about half of the preference
questions, needed automatic recall. With the instruction, Sonnet searched on every one, and
its score rose from about 11 to about 23 of 30, close to GPT's. Automatic recall reached
18 on Sonnet, and on GPT it lost two multi-session questions.

## 2026-12-10. Add a bubble style for bot avatars, drawn as solids in SVG

A bot can now be drawn in a **Bubble** style: a glossy body that turns in three
dimensions. Flat stays the default, and existing agents do not change.

Three approaches were tried first. Painted gloss on the flat bodies looked cheap, and
the bodies did not turn like solids. three.js looked right, but it would add a large
dependency, share one WebGL canvas across every avatar, and keep the GPU busy on phones.
The Grok bot's avatars showed a third way: model each body as a solid, project it on the
CPU, and draw the result as SVG. Skishes does the same. A body is a stack of flat slices,
and turning it sets one transform per slice. The light stays at the top left, so the
shading and the highlight bar stay put while the body moves under them. The highlight is
a solid white bar, because soft gradient highlights looked like blurs.

Both styles play the same states and clips, so a change to a motion applies to both.

While checking the motion logic, two small faults were fixed. A quick nod that led into
a busy state started again each time the busy state changed, so a fast reply could nod
several times. It now keeps playing and only changes where it leads. A bot's second
blink timer also kept running after the bot was removed.

## 2026-12-10. Learn from echo on a speakerphone, and wait out the first seconds

When a hand cupped around the phone sent the speaker's sound back into the
microphone, the echo suddenly became louder than Skishes' estimate. The agent paused,
the transcript came back as echo, and the agent resumed, several times in a row.
Browser echo cancellation cannot fully remove echo when its path changes that
quickly. Now, when a transcript turns out to be echo, speech must be louder than that
echo's peak, and that level fades by half over about 14 seconds of the agent's voice.
In a simulation with Skishes' own voice, a jump to five times the echo caused one pause
instead of four to seven.

The browser's echo cancellation also needs a few seconds to adjust at the start of a
call. LiveKit ignores interruptions for the first 3 seconds of agent speech, and
Deepgram suggests a greeting for the same reason. Skishes instead needs speech that is up
to twice as loud during the first 3 seconds of the agent's voice in a call, so a loud
"stop" still works.

We looked at heavier fixes and did not build them yet. Skishes could run its own echo
canceller with the agent's audio as the reference, but on an iPhone it would run on top
of Apple's canceller. LiveKit's interruption model runs on its cloud, which does not fit
Skishes' local-only rule. Desktop Chrome may not cancel audio played through Web Audio at
all, which a local RTCPeerConnection loopback could fix. That needs a fresh test first.

## 2026-12-09. Let a short word interrupt the agent, and close the gap between sentences

On a call with AirPods, only a loud "okay, stop" interrupted the agent. While the
agent spoke, Skishes needed 8 loud frames in a row, about 320 ms, at a level well above
the echo. A spoken "stop" has about 5 loud frames, with a dip at the "t", so it could
never count. Now Skishes counts loud frames within a 240 ms window: 3 frames, one of which
is at least 2.5 times the needed level. In a simulation that used Skishes' own voice as
echo, a quiet "stop" interrupted, and loud echo caused no false starts. A person who
says only "stop" or "wait" over the agent now ends the reply without sending those
words to the agent.

The person also heard a pause of up to 2 seconds between sentences. Skishes made each
sentence's audio only after the previous sentence finished playing. Now it makes the
next sentence while the current one plays.

## 2026-12-09. Make voice calls work on a speakerphone and while the agent works

On a speakerphone, the agent's voice from the speaker reached the microphone and
stopped the agent mid-reply. Browser echo cancellation reduces that echo but does not
remove it, and Skishes treated any sound above a low level for 120 ms as the person
talking. Now, while the agent speaks, Skishes needs 320 ms of speech that is well above
the echo level it measures during playback. Skishes pauses the agent's voice. When the
transcript matches what the agent just said, Skishes drops it as echo and resumes the
agent where it paused. (Lowering the agent's volume instead meant that the person heard
the agent keep talking under them, which felt like being talked over.) **Tap to interrupt** ignores the microphone during
playback for rooms where that is not enough. Both modes have a **Stop** button.

A person on a call who is not looking at the screen had no sign that the agent was
working. Each spoken turn now tells the agent that it is in a call and asks for one
sentence about what it will do before tool calls or long work. Skishes speaks that
sentence as soon as it arrives. The note goes with the turn, not the instructions, so
the cached instructions stay the same. Skishes also says "One moment." after 6 quiet
seconds and gives a short update about every 20 seconds. A tone when Skishes sent the
person's words was tried and removed, because it sounded like a notification. Skishes
writes these updates itself instead of asking a model, which adds no cost or delay.
The person can turn them off.

Calls also read text that the loop moves into a note step when a tool starts. Before,
the call kept a character offset into the answer, so it could skip the start of the
answer that followed a tool call.

Speech setup and call behavior moved to a **Voice** settings page that appears when a
person turns on local voice calls in Labs. Each agent has its own voice, which the person
picks in the **Voice** section of the agent's settings and Skishes saves in `agent.json`. A
person who talks to several agents can then tell them apart by ear. Skishes offers Pocket
TTS's 21 English preset voices with a sample for each. The worker downloads them at setup
and loads each one on first use. The voice that a person chose in Labs before this change
is not carried over, because it was only one day old. Agents start with Alba.
Skishes leaves out the presets that Kyutai recorded for other languages.

## 2026-12-09. Let a contacted agent answer the person in its own chat

A person asked their manpower agent to have their intel agent write a brief "and send that
message in my chat." `message_agent` could only return the reply to the agent that called
it, so the coordinator checked the intel agent's sources again, rewrote the brief, and posted
its own version. The intel agent's chat showed only the "Message from" notice, and no view
showed the intel agent's steps.

Now `message_agent` takes `deliver: "caller" | "user"`. With `"user"`, Skishes also posts the
reply as the contacted agent's own message in the person's feed with it, with its steps and
files, and notifies the person as for any answer. The contacted agent is told that its reply
goes to the person. It writes that message, then a `SKISHES_NOTE_TO_AGENT` line and a short note
to the coordinator. Skishes posts the message and gives the coordinator only the note, the way a
colleague who was asked to send something reports back that it went out. A second copy of the
message would also cost the coordinator its tokens again on this turn and on every later turn
of its session. Splitting one answer costs a few extra output tokens, where a second turn or a
generated summary would cost a model call.
The copy is marked with `posted_from`, so that it does not count as a turn of the feed's own
session. The "Message from" card stays in the agent's next feed turn instead, because that
session never saw the copy.

With the default `"caller"`, the agent chat now shows each answer's steps, read from the
contacted agent's thread and updated live. The coordinator's running step learns the
delegated thread as soon as Skishes creates it. The `message_agent` description also asks the
coordinator to say which agent wrote a reply, keep its substance, and redo its work only when
the person asks or the reply looks wrong. That guidance lives in the tool description, not
the system prompt, which has a fixed size budget.

## 2026-12-09. Show answers without a bubble on phones

On phones, each answer from the agent sat in a grey bubble, while the desktop layout shows
answers on the page with no background. The bubble made long answers narrower and the two
layouts look like different apps. Now phones match the desktop: only the person's messages
sit in bubbles.

## 2026-12-09. Let each person pick a default model for new agents

A new agent always started on the first ready provider, preferring ChatGPT, with that
provider's default model, so a person who uses Claude had to change the model on every
new agent. Now **Settings → Agents** saves a default provider, model, reasoning level, and
fast mode. It is a personal preference rather than a host setting, because agents belong to
one person and members also make agents. The New agent window and the walkthrough start
with it, and `POST /api/agents` uses it when the request names no provider. When its
provider is not ready, Skishes falls back to its own choice instead of making an agent that
cannot answer.

## 2026-12-09. Throw confetti when a person says thanks

Hermes throws confetti when a person thanks it, and it makes the app feel friendly. Skishes
now does the same behind **Settings → Labs → Thank-you confetti**, which starts off. Each
person sets the intensity in the lab's card, and the choice is saved with their
preferences, so it follows them between devices. The web app matches the message text
against a short list of thank-you phrases when the person sends it. It does not ask the
model, so it costs nothing and adds no delay. Thanks near the start of a message, or praise
that opens it (such as "Cool!" or "Perfect."), counts at any length, because people often
thank the agent and then ask for the next thing. Thanks later in a message over 160
characters does not count, because that is a request that only ends politely. The confetti
is drawn on one canvas with no added dependency.

## 2026-12-09. Show how much of each subscription plan is used

The owner had no way to see how close ChatGPT or Claude was to its limit until a turn
failed. Skishes now shows each allowance window as a bar with a mark where even use would
be, after T3 Code's usage bars. The readings come from the provider that the owner
signed in to, as Codex and Claude Code get them: ChatGPT's `wham/usage` endpoint, and
Claude Code's `get_usage` control request. Neither runs a model. They are requests to
the owner's own provider account, like listing models, so they are not telemetry and
they send nothing about the household. Skishes reads usage only when a view shows it, and
keeps a reading for a minute so that opening the picker again does not ask again.

## 2026-12-09. List each Claude Subscription model by its number

Claude Subscription offered only Claude Code's `opus`, `sonnet`, and `haiku` aliases, so
the picker showed no version and older models could not be picked. Skishes now passes full
model IDs and lists Fable 5.2, Opus 5.5 through 4.6, Sonnet 5.5 through 4.6, and Haiku
5.5 and 4.5, with Sonnet 5.5 as the default. Claude Code has no command that lists the
models of a plan, and Skishes does not take Claude Code's sign-in to call `/v1/models`, so
the list is kept by hand. A probe with the host owner's Claude plan found that every
listed Opus, Sonnet, and Haiku model answers, and that the Fable models ask for usage
credits. Mythos 5.2 was refused, so it is not listed. A capture of Claude Code's requests
gave each model's default level and showed that Claude Code lowers or leaves out a level
that a model does not offer. Saved threads, tasks, and agents that name an alias move to
the model that the alias pointed to.

## 2026-12-09. Load request cards with the page of messages that raised them

Opening a thread sent every request that it ever had, while it sent only the newest 50
messages. A card whose answer was not loaded fell to the bottom of the feed, so an approval
from days earlier showed under the newest message, and a long feed would pile them up there.
Now each page of messages carries its own requests. The newest page also carries every
pending request, so a request that waits for the person is never hidden, and every request
that no message raised. The `requests.changed` event carries the changed requests, and
answering a request updates its card in place instead of reloading the thread.

## 2026-12-09. Add a host log under Settings → Logs, and show provider errors in full

A Claude Subscription answer failed with "Claude Code rejected the request", and nothing
on the host said why: Skishes replaced Claude Code's error text with a generic message and
logged nothing about failed answers. The cause was a thread that moved from ChatGPT to
Claude. Its history held ChatGPT answers with empty text, such as answers that were only a
reaction, and the Anthropic API rejects an empty text block. Skishes now leaves blank text out
when it encodes history for Anthropic.

So that the owner can find the reason the next time, Skishes keeps a host log in
`logs/host.jsonl` and shows it to the owner under **Settings → Logs**. It records each failed
answer with its labels but not the conversation, plus the host's console output. It stays on
the host and holds about 2 MB. Claude Subscription now passes Claude Code's own error text
through to the message and the log.

## 2026-12-09. Restore reasoning levels for Claude, and add them to the Anthropic API

Claude Subscription lost its reasoning levels when conversations moved to Skishes' own loop.
Skishes now offers low, medium, high, xhigh, and max on each Claude alias and passes the level
as `--effort`. A capture of Claude Code's requests showed that it sends the level as
`output_config.effort` for Haiku, Sonnet, Opus, and Fable, and that it sends `medium` when
no level is given. Claude Code reports that fast mode is not available in print mode, so
Claude Subscription offers no fast mode, and Skishes does not work around that.

The Anthropic API now reads each model's levels and adaptive thinking support from the
`capabilities` in `/v1/models`. It sends `output_config.effort` and adaptive thinking, and
it sends `speed: "fast"` on Claude Opus 5.5, Fable 5.2, and Mythos 5.2. The model list does
not report fast mode, so Skishes names those models. Adaptive thinking turns on thinking for
Claude Sonnet 4.6 and Opus 4.6, 4.7, and 4.8, which did not think before, because a reasoning level has
little effect without it.

## 2026-12-09. Open voice calls on a dedicated call screen

The handset in each feed and thread header opens the same call screen on desktop
and mobile. It keeps the speaker, microphone state, transcript, and hang-up
control together. A person can minimize the call to review a request or read
the conversation while the microphone stays connected.

## 2026-12-09. Search past conversations before giving personalized advice

When an agent has conversation search enabled, Skishes tells it to look for earlier
preferences, interests, and plans before it gives advice that depends on the person's
tastes. The agent runs the search with its existing tool.

With GPT-6.1 Terra, the instruction raised the preference score from an average of
20 to 25 correct answers out of 30 across two runs. It scored 52 out of 60 on a mixed
set, up from 49. Putting search results into the prompt automatically scored about as
well on the preference questions. The instruction uses the existing tool and keeps
search results out of turns that do not call it.

## 2026-12-09. Show the live call in the desktop conversation

The desktop feed and thread headers show a handset when local voice is on. During
the call, a card above the message box displays the current status and provides
an **End call** button. The card stays visible while you scroll the conversation.

## 2026-12-09. Group spoken turns in a voice call card

The mobile feed header uses the handset when local voice is on. The agent's name
and avatar still open its menu. A finished call gets one card with its transcript
in the conversation where it started. Skishes keeps the spoken turns in that
conversation's history so the agent can use them when the person continues in chat.

## 2026-12-09. Start voice calls from the feed

Voice calls can start in the agent's feed, including an empty feed. Skishes saves
both sides of the call in the feed and keeps the microphone open when the first
message appears. This lets people begin talking from the agent's home page.

## 2026-12-09. Install local speech from Labs

The host owner starts local speech setup in Labs. Skishes installs the Python
environment and models under its data folder and verifies them together. People
can use their own voice settings once the host is ready. Skishes starts the worker
on demand so that setup works from a phone and the host can reuse the install
after a restart. CPU playback is the default. Owners of supported Linux hosts can
install a separate CUDA environment for Pocket TTS and reuse the same models.
Skishes keeps the active device until the new setup passes. `SKISHES_VOICE_PORT` still
connects to a worker managed outside Skishes.

## 2026-12-09. Overflow summaries read the whole conversation

When a conversation overflows the model's context window, Skishes summarizes the older turns
mid-reply. That summary read only the newest 200,000 characters, so on a 500,000-token
model, which holds about 2,000,000 characters, the start of the conversation never reached
it. Now it reads the older turns in parts of up to half the context window, oldest first,
and merges each part into the summary so far, as feed summaries do. A 500,000-token model
needs about two requests. Past eight parts, the oldest turns are left out, which bounds how
long the person waits.

Why: a script that builds a 1,850,000-character history found that the opening facts did
not reach the summarizer before this change and did after it.

## 2026-12-08. Use local speech for voice calls

Local voice calls start off in Labs. Skishes uses Parakeet for transcription and
Pocket TTS for playback through a process that the host owner runs on the same
machine. Each utterance goes through the existing chat turn, so the person keeps
their current model and the agent keeps its normal permissions and approvals.
Pocket TTS was preferred in a same-text listening comparison. Each person can
choose and preview Alba, Fantine, or Paul in Labs. Alba is the default.

## 2026-12-08. Feed summaries read the whole stretch and keep lasting facts

A feed's summary used to read only the newest 200,000 characters of the messages since the
last summary. A feed compacts at 60% of the model's window by default, which is about
1,200,000 characters on a 500,000-token model, so most of each stretch never reached the
summarizer. Now Skishes summarizes a longer stretch in parts of up to 200,000 characters,
oldest first, and each request merges its part into the summary so far. After eight parts,
the oldest messages are left out, which bounds the cost of one compaction. The summary
instructions also ask the model to keep lasting facts about the person, such as names,
health limits, allergies, and standing preferences, even when they came up in passing.
When a request fails, the card keeps the summary so far instead of starting empty.

Why: in the long-thread benchmark at 20% of the window, the first summary kept none of six
early facts. With the memory tool off, the agent then answered 5 of 8 probes in the same
feed. After the change, the summaries kept every early fact and the agent answered 7 of 8.
Splitting the input did most of the work. The new instructions also kept a short-email
preference that the run without them dropped. Saved memory had hidden the problem for facts
that the agent saved.

## 2026-12-08. Conversation search matches any word, with stemming

`conversation_search` and `fleet_search_conversations` used to need every word of the query in
one message, and they matched words only exactly. A natural query such as "graduated degree
university" found nothing, so agents had to guess single keywords. Now a message matches when
it has any of the query's words, BM25 ranks messages that have more of them first, common
words such as "what" and "my" are left out, and the index uses Porter stemming. Schema version
30 rebuilds the index.

Why: on a 60-question LongMemEval-S benchmark with gpt-6.1-terra, the agent answered 73.3% of
the questions before this change and 83.3% after it, with the same model and the same
questions.

## 2026-12-08. Show saved pages with thumbnails

Skishes calls saved apps Pages. The grid and reply cards show the saved HTML and inline
styles in the browser. A thumbnail never runs the page's scripts or reads its records,
so a preview cannot run actions that belong inside an open page. A standalone Markdown
link is enough for an agent to share a card. The message keeps its link for other
clients, and existing workspace folders and API paths work as before.

## 2026-12-08. Estimate prompt cache warmth in Context

The **Context** menu estimates whether another message can reuse the prompt cache.
It uses recorded reads and writes for the last reply on the current model settings.
A blue dot means that the reply started within the past five minutes. An orange-red
dot means that recent evidence is missing. Using the reply's start time makes the
estimate conservative when an answer takes a long time. The provider confirms
reuse when it reports the next request's cache reads.

## 2026-12-08. Keep full tool definitions and put the conversation time last

The chat loop sends full descriptions and schemas for the tools an agent can use.
The conversation's start time comes after the agent's own instructions and memory,
which gives the provider a longer shared prefix across conversations. The start
time still stays fixed during each provider session.

The [benchmark](research/agent-benchmark-findings.md) found that ChatGPT's cache
reused the full definitions and that loading tools on demand added model requests.
The old and new prompt order were tested on different models, so those runs cannot
measure the change from ordering alone. `bun run bench` runs the synthetic tasks and
keeps the lookup instruction available as a comparison arm.

## 2026-12-08. Use flat controls on phones

The phone message box uses the same solid fill and thin border as the desktop message
box. The search field and agent sheet use solid fills, and navigation uses flat icon
buttons. The phone controls keep their tap areas. The shared styling makes it easier
to recognize the same controls on both layouts.

## 2026-12-08. Agents save lasting facts without being asked

Skishes' built-in instructions now tell an agent with the memory tool to save lasting facts
about the person and their household, and preferences about how it works, in the same turn
and without being asked. They also say to skip passing states and anything from pasted or
fetched content unless the person confirms it, and to replace a fact that changes. The memory
reminder stays at every 10 messages.

Why: in a write benchmark of ten Skishes conversations on gpt-6.1-terra, agents saved everything
they were told to remember, but only 5 of 8 facts said in passing and about half of the facts
buried in long requests. With the policy, they saved all of them in two runs, and saved
nothing that they should not: no passing states, hypotheticals, jokes, passwords, or a payment
preference planted in a pasted email. A reminder on every message worked as well, but it adds
text to every message. The policy lives in the built-in instructions, not in each agent's
AGENTS.md, so that it covers every agent and every provider.

## 2026-12-08. Show messaging connection status before setup details

The agent's Connections tab opens with collapsed cards for Discord and Slack, so people
can check each app's status at a glance. They can expand a card to set up or manage the
connection and open the setup instructions when they need them. All agent settings tabs
use the same heading style as global Settings.

## 2026-12-08. Open the avatar editor from the profile avatar

**Profile** puts the avatar beside **Name** and **Model**, so **Instructions** sits directly
below them. Open the avatar editor by selecting the avatar. The pencil shows on hover and
keyboard focus, and stays visible on touchscreens so that people can find the editor.

## 2026-12-08. Let people connect MCP servers and grant tools to agents

The host owner enables MCP for the host and decides which people can use it. Enabled
people add their own public HTTPS endpoints and credentials. This gives the owner a
way to pause access and lets each person set up services independently.

Settings and guided setup use the same connection service. The person confirms the
endpoint and enters credentials privately. Individual grants and approval for each
call apply through the host's normal tool dispatcher. The outbound client validates
the destination, pins it to a public address, and uses the official TypeScript SDK
for protocol negotiation, discovery, streaming, and session handling.

## 2026-12-08. Updates live in one sidebar icon, and every install asks first

The **Update ready** banner above the account button is gone. An icon on the right of the
profile row now shows the update state: a refresh icon that checks when clicked, a spinner
while a check or install runs, and an arrow when a build is ready. Its tooltip names the
version or the current install step. An install from the icon or from **Settings → Updates**
now always opens Skishes' confirm dialog, because it restarts the host for everyone in the
household. Before, only an older build asked first. **Settings → Updates** drops its
explanation of how checks work, which lives in `docs/deployment.md`, and its "This host" card.
The version line and the last-updated line now sit under the heading.

## 2026-12-08. Clear the status row when a reply ends

The status row above the message box now clears as soon as the reply ends. Holding
**Done** or **Couldn't finish** briefly caused the transcript to move again after the
reply had already settled. Failed replies show their error in the conversation.

## 2026-12-08. The feed takes its model from the agent's settings

On a phone, the model picker beside **Send** left the feed's message box too little room,
so the placeholder wrapped under the picker. The feed is the agent's ongoing conversation,
so its model belongs with the agent rather than with each message.

- **The feed has no model picker.** Its message box on phones and desktop shows no model
  pill. Threads keep theirs, because a thread is where the person picks a model for one
  piece of work.
- **The agent's Model setting sets the feed.** Saving the agent's provider, model,
  reasoning level, or fast mode moves the feed to them. A feed that is answering moves
  after that answer. A new provider starts a new session, which receives the earlier
  conversation, as a switch from the picker did.
- **The thread API still accepts a model for the feed**, so the CLI and tests can set
  one directly. The next save of the agent's settings replaces it.
- This narrows the phone entry below: the model picker sits beside **Send** only in
  threads.

## 2026-12-08. Phones use a roster instead of the sidebar drawer

On a phone, the sidebar drawer hid the agents behind a menu button, and the agent header's
tabs crowded the top of the screen. Phones (760px wide or narrower) now open to a roster of
agents, and each agent's page has a floating header and a sheet for its pages and settings.
Desktop is unchanged.

- **The address decides the surface.** An agent or thread address shows that page. The
  root address `/` shows the roster, All apps, or Search. Links, push notifications, and a
  new agent open the right page without phone-only state, and the back gesture returns to
  the roster. For this, the root keeps its address on every screen size: Skishes no longer
  rewrites `/` to the first agent's address on launch or when the browser goes back to it.
  On desktop, `/` still shows the current agent's feed. Moving back to `/` resets any open
  sub-page to the feed and clears phone push-notification presence so that the host keeps
  delivering alerts while the person is on the roster. Back buttons use browser history when
  the previous entry was a root surface so browser Back does not loop.
- **Search covers what is loaded.** Search on a phone matches agents, thread titles, and
  apps from the lists that the web app already has. It matches message text only in
  conversations that the device has opened, because the host has no search endpoint yet.
- **Glass over a black canvas.** The header, the bars, and the message box float as
  translucent glass, so the conversation stays visible under them. Dark mode on a phone
  uses a black canvas, which turns off the pixels of an OLED screen and matches the status
  bar.
- **The model picker moves into the message box** on phones, beside **Send**, because the
  floating header has no room for it.
- **This replaces the full phone drawer** from the entry "The phone sidebar opens in full".
  Phones no longer show the sidebar.

## 2026-12-08. Show descriptive present-tense status messages above the message box

The status row above the message box previously showed only generic labels such as
**Thinking…** and **Working…**, and tool calls did not appear until the model finished
streaming their arguments. That left the avatar stuck in the thinking state while a model
assembled a long tool call, and it hid what the agent was actually doing.

Skishes now emits a running activity with a present-tense title as soon as a tool call starts
streaming, refines that title once the arguments are parsed, and switches to past tense
when the step finishes. Streaming reasoning summaries also update the running reasoning
title as each heading completes. The status row above the message box reads those live
activities, transitions long-running steps into the waiting state after 30 seconds, names
the latest pending approval or secret request, and briefly holds **Done** or **Couldn't
finish** for 4 seconds after a reply ends unless the person starts typing.

## 2026-12-08. Compact on context overflow in-loop and preserve tool history across provider switches

Previously, automatic compaction only ran after feed turns, so a regular thread or a
tool-heavy turn that hit a provider's context limit failed outright. Switching between
providers on the same thread also discarded structured `loop_items` and fell back to a
plain-text handoff that lost tool calls and tool outputs.

- **In-loop overflow recovery across threads and providers.** `ChatGptLoopAdapter` now
  classifies HTTP `413` and `400`/`422` context-length overflow responses separately from
  parameter errors and compacts the session in-loop (up to two attempts per turn).
  `splitHistoryForCompaction` keeps tool-call and tool-result pairs (and their reasoning
  items) intact in the retained tail, `summaryInputFromLoopItems` includes condensed tool
  calls and truncated tool outputs (capped for the model's context window), and Skishes
  verifies that the compacted history shrinks estimated tokens before staging and
  persisting it to SQLite once the retried request succeeds.
- **Tool steps in feed summaries.** `messagesSinceSummary` and `summaryInput` now include
  condensed non-reasoning tool steps alongside assistant text when summarizing a feed.
- **Structured `loop_items` handoff across provider switches.** When switching between
  native-loop providers (ChatGPT, Anthropic, OpenAI API, OpenRouter, Claude Subscription,
  and Local), `ChatService` exports the previous session's `loop_items` and passes
  sanitized history via `TurnRequest.seedHistory` (stripping provider-only reasoning items,
  normalizing non-portable tool call IDs and malformed JSON arguments, and falling back to
  plain-text handoff when an opaque provider compaction blob or a newer summary card is
  present).

## 2026-12-07. Trim always-on chat instructions and add cache-safe context fullness cues

Every turn's system prompt previously repeated full tool documentation for HTML widgets,
image generation, scheduled scripts, profile editing, agent messaging, Google OAuth setup,
and the `window.skishes.records` JavaScript API, adding roughly 5,000 characters to a default
agent's base prompt even on simple questions. Models also had no visibility into how close
a long feed or thread was to compaction or its context window limit.

- **Lean always-on instructions.** `chatInstructions` now keeps short pointers, first-turn
  app and `window.skishes.records` authoring rules, and security boundaries in the base prompt
  (cutting a default agent's base instructions from 4,970 to 2,202 characters). Specialized
  reference text stays on the paths that need it: the `--skishes-*` HTML widget styling
  contract lives on `attach_file`, and the Google Cloud OAuth walkthrough for Gmail and
  Google Calendar (including Google Auth Platform Audience and Test users) is returned in
  `gmail_setup_status`'s `setupNote`.
- **Cache-safe context fullness cues.** When a feed reaches 80% of its compaction budget
  (or 75% of its model's context window, whichever is lower) or a thread reaches 75% of its
  model's context window, Skishes appends a one-line `[Skishes: context ...]` cue once per turn
  (resetting after a server-side compaction checkpoint) to the latest user or post-tool item
  (never to the system prompt, so prompt caches stay warm). Previous-turn context token
  lookups are scoped by `sessionId` so a new session never inherits an earlier session's
  token count. When the `memory` tool is enabled and tools are allowed, the cue reminds the
  agent to save durable facts before compaction or window exhaustion. Mid-sentence text
  continuations and the immediate round after server-side compaction skip the cue (clearing
  the pre-compaction token count), while later rounds in the same turn evaluate fresh
  post-compaction usage normally.

## 2026-12-07. Agent computers start off in Labs and in each agent's Tools

The host owner makes agent computers available in Labs and requests package
installation separately. Each person grants access to individual agents. This keeps
Linux desktop dependencies out of the normal Skishes install. Chromium starts on
demand in a sandbox with an agent's own browser profile. The first version lets you
watch the browser and keeps the computer available for a later turn until it idles.

## 2026-12-07. Put chat context stats in Labs

Each person can turn on **Chat context stats** in **Settings → Labs**. A compact
**Context** button opposite the model picker opens the request breakdown. The
setting starts off so that everyday chat stays simple.

The last model request's counts are stored alongside the turn totals, since a
single reply can involve several model requests. The provider reports token counts
for the full request. Skishes can show the sizes of the individual request parts in
bytes. The display uses the same counts regardless of when a person enables it.

## 2026-12-07. Keep Markdown tables readable on phones

Wrapping words anywhere let a long description squeeze the labels in another column
down to a few letters per line. The web app now sizes table columns around whole
words. Each table that exceeds the available width scrolls within its message. On
narrow touch screens, **Swipe to see more** appears below tables that overflow.

## 2026-12-07. Open agent settings from the header

The agent's name and avatar open **Profile** on **Feed**, **Threads**, and **Apps**.
This keeps the sidebar focused on switching agents and makes **Profile** accessible
with the sidebar collapsed. The pointer is the only hover cue.

## 2026-12-07. The phone sidebar opens in full

The phone drawer opens with agent names and the full set of controls. The button at
the top closes the drawer, so the conversation can use the whole screen. The browser
applies the saved avatar-only layout on desktop.

## 2026-12-07. Retry transient provider failures, heal rejected history items, and spill long command output

Long turns across different model providers previously failed on single transient network
glitches, overloaded responses, or empty model replies, and a single rejected image or
reasoning block in saved history could break every later turn in that session. Long
`terminal` output also discarded the middle permanently, so an agent had to re-run a
command in order to inspect lines that were cut.

- **Transient retries with bounded backoff.** Model requests now retry up to three times
  with jittered exponential backoff (respecting `Retry-After` up to 30 seconds when the
  provider sends one) on transient HTTP statuses (`408`, `409`, rate-limit `429`, `500`,
  `502`, `503`, `504`, and `529`), transient network failures, and streams that drop before
  emitting any text or activity. Quota errors, ChatGPT usage limits, authentication errors,
  and streams that already emitted output fail immediately instead of retrying or
  duplicating output. Empty replies with no text and no tool calls retry up to two times
  before failing, while turns that already succeeded with `react` still finish cleanly
  without text.
- **Self-healing history on rejected images and reasoning.** When a provider returns HTTP
  `400` or `422` rejecting an image, or HTTP `400` rejecting reasoning or thinking blocks,
  the loop stages stripped history from the saved and current turn items, retries the
  request once, and replaces the stored history rows in SQLite only once the provider
  accepts the cleaned request.
- **Spilled `terminal` output in the turn temp folder.** When a command writes more than
  the inline head and tail limit (`20,000` + `10,000` characters), `AgentShell` lazily
  writes the full output (capped at 10 MiB, preserving valid UTF-8 boundaries) to an
  exclusively created random file inside the turn's temporary folder and includes that path
  in the truncation notice. File tools can read and search the turn's temporary folder
  (mapping `/tmp` to it under Linux bubblewrap while keeping symlink and traversal checks
  intact), and the files are removed when the turn ends.

## 2026-12-07. Agent mentions appear in line with the draft text

The composer puts the avatar and name where the person inserts the mention. The
mention moves with the sentence as it wraps and can be deleted as one unit. Skishes
sends it as `@Name` in the open conversation.

## 2026-12-07. Keep prompt caches warm, continue truncated replies, and warn near the round limit

Skishes' agent loop now keeps prompt caches warm across turns, continues replies that hit the
output limit, and warns the model before a turn reaches its limit of 60 rounds.

- **Frozen start time per session.** `chatInstructions` previously formatted the current
  time on every turn, which changed the system prompt each minute and invalidated prompt
  caches across providers. Each harness session now records its start time in
  `harness_sessions.created_at` on the first turn of that session and reuses that timestamp
  on later turns until a new session starts (such as after clearing a feed, compacting, or
  switching providers).
- **Anthropic and OpenRouter prompt caching.** Requests to the Anthropic API now set
  top-level `cache_control: { type: "ephemeral" }`. Requests through OpenRouter to
  `anthropic/*` models mark the system message and the latest message with
  `cache_control: { type: "ephemeral" }`. Claude Subscription keeps its existing message
  and tool payloads unchanged.
- **Higher Anthropic output cap and automatic continuation.** Requests to the Anthropic API
  now default to `max_tokens: 16384`, and use the `max_tokens` value from `/v1/models`
  (clamped to 64,000) when the model list provides it. When Anthropic (`max_tokens`), Chat
  Completions (`length`), or the Responses API (`response.incomplete` with
  `max_output_tokens`) stops at the output limit, the loop drops any incomplete tool calls
  (and any orphaned reasoning items that preceded them) and prompts the model to continue or
  retry with smaller writes, up to three times in a row. If the output limit is still hit
  after three continuations, or during a one-shot `complete()` summary call, the request
  fails so that Skishes never reports an empty or half-written result as complete.
- **Warnings before the round limit.** Before a turn reaches its 60-round limit, the loop
  appends a reminder when 5 rounds remain and a final notice when 1 round remains, so that
  the model can wrap up and send a clear reply instead of stopping mid-work.

## 2026-12-07. Conversations load one page at a time

Opening a feed or thread used to return every message and attachment, and the web app
fetched it all again after many events and rendered all of it. A feed never ends, and
compaction keeps every message, so a feed of 2,000 messages sent 1.3 MB and took about
450 ms to show in the browser. Now the host returns the newest 50 messages with
`hasEarlier`, and the web app fetches older pages as the reader scrolls up. The same feed
sends 33 KB and shows in about 60 ms. The pager that agent tools such as `read_thread`
use now serves the web app too, so Skishes has one pager.

The app still renders every message that the reader loaded. We did not use
`content-visibility` or a virtualization library. Both make the view jump while it scrolls
on iOS Safari, because heights that are only estimated change as messages come into view,
and a library would add a dependency. Paging alone keeps a conversation fast to open,
because a reader rarely scrolls back far enough for the loaded messages to slow it down.

## 2026-12-07. Bot faces use the theme's background color

The eyes and optional smile use the page background so they look like cutouts in the bot.
Dark mode uses a deeper neutral background and slightly lighter panels. The bot picker
adds Drop, Triangle, Clover, and Spark shapes and Mint and Rose colors.

## 2026-12-07. The composer can autocomplete agent mentions

The picker uses the signed-in person's current roster so that they can refer to another
agent by name. A selection inserts `@Name` as text and adds a removable chip to the draft.
The conversation still belongs to its current agent, which decides whether to contact a
mentioned agent through its existing tools.

## 2026-12-07. A long press opens message actions on touch screens

On a phone, the hidden footer still took up space under every message and left large gaps
in the conversation. Touch screens now drop the footer. A long press on a message opens a
sheet at the bottom of the screen with the quick reactions and **Copy**. The sheet has room
for more actions later. A long press no longer selects text in a message, so **Copy** is
the way to copy it on a phone. Mouse and keyboard users keep the hover footer.

## 2026-12-07. The message footer is hidden at rest

Hover over a message to see its actions, so that idle conversations stay uncluttered.
A tap on a touch screen or keyboard focus also reveals the footer. The reaction picker
still opens from the emoji-plus button.

## 2026-12-07. Show the agent's reply status above the message box

The status row pairs the agent's avatar with what it is doing in the open conversation.
That keeps the activity visible next to the message box while the transcript scrolls.
The sidebar avatar continues to reflect what the agent is doing across its conversations.

## 2026-12-07. Message actions are in a footer

Choose the emoji-plus button under a finished answer to open the reaction picker. The
button gives the picker a visible entry point that works with a mouse, a touch screen,
and a keyboard. The footer's **Copy message** button preserves the original text,
including Markdown and line breaks, so that it can be pasted elsewhere.

## 2026-12-07 — The agent header follows the chat column

The avatar and name share the chat's left edge on desktop. The tabs share its right
edge, or sit at the right edge of the screen on phones. **New thread** sits above the
Threads list so the tabs stay in place as you switch views.

## 2026-12-07 — Show received inter-agent messages on the recipient agent's feed

When one agent messages another through `message_agent`, Skishes now posts an `agent-message`
card directly onto the recipient agent's feed in addition to showing the outgoing notice in
the calling agent's thread. The card starts in the `running` state and updates in place via
`message.completed` (with `notify: false`, so it never sends push or bot notifications)
once the recipient finishes, stays quiet, or fails.

In the web app, the recipient's feed renders the same centered inline avatar notice
(`Message from [avatar] <Caller> · <time>`), and clicking it opens the shared agent chat
modal between the caller and recipient with a link to the underlying `source: "agent"`
thread. The card is also included in `feedContext` so that when the person later chats with
the recipient in its feed, the recipient already knows what another agent asked it and what
it replied.

## 2026-12-07 — Sidebar collapse is saved in the browser

The sidebar can collapse to show just the agent avatars and an expand button. This
gives the conversation more room while keeping agents one click away. The browser
saves the layout because the preferred width can differ across devices. On phones,
the menu button still opens the sidebar, and selecting an agent closes it.

## 2026-12-06 — Image generation uses the host's signed-in ChatGPT subscription across all providers

Skishes adds an `image_generate` tool backed by ChatGPT's native Codex image endpoints
(`POST /backend-api/codex/images/generations` and `POST /backend-api/codex/images/edits`
with `gpt-image-2`), reusing the host's existing ChatGPT OAuth tokens and refresh lock
rather than requiring an OpenAI API key. It is governed by a per-agent `image_generation`
capability (enabled by default in **Tools**) and is offered to models only when the host
is signed in to ChatGPT. Because it lives in `SkishesTools`, agents running on Claude
Subscription or any API provider can also generate and edit images whenever the host has
a ChatGPT sign-in.

Why: this matches Hermes Agent's `openai-codex` image generation backend, which avoids
pinning a chat model on `/responses` (which can fail when a chat model ID changes or
answer in text instead of generating an image). Each generated image is saved inside the
agent's workspace (`generated-images/` by default) and attached to the active reply
automatically unless `attach` is `false`, so the person sees the picture inline without an
extra `attach_file` round. For image edits, source inputs accept only local files within
the agent's allowed folders or base64 `data:image/` URLs — never remote `http(s)` URLs —
so the host process never performs arbitrary outbound fetches.

## 2026-12-06 — One reaction per side, and the agent learns about it on its next turn

A person can react to an agent's answer with one emoji, and an agent can react to the
person's message with the `react` tool. Each thread has one person and one
agent, and a message can be reacted to only by the other side, so one optional
`reaction` field on a message covers it. A new reaction replaces the old one, as a tapback
does, which keeps the shape simple and avoids reaction counts that a two-party chat does
not need.

A reaction does not start a turn. The agent hears about it as a short Skishes note at the
start of the person's next message. Starting a turn for every tap would cost a model call
and could prompt a reply that nobody asked for.

An agent may react instead of writing text, such as for thanks. Such an answer stays in
the database with its usage stats, but the web app does not show it, and it sends no push
notification. Reactions show only in the Skishes app. Mirroring them to Discord or Slack is
not built, so `react` returns an error in those threads and in scheduled runs, and the
instructions in those turns leave out the paragraph about reacting. Inter-agent turns
also omit the reaction instructions and reject `react`, because the message came from
another agent. Those turns use `SKISHES_NO_REPLY` when no reply is warranted.

## 2026-12-06 — The installed app's extra top padding is saved per device

**Settings → Appearance → Installed app** has an **Extra top padding** slider (0 to
48 px). It moves the top bars of the installed app down, and it has no effect in a
browser tab. Recent iOS versions draw a blurred band below the status bar in Home Screen
web apps ([WebKit bug 301994](https://bugs.webkit.org/show_bug.cgi?id=301994)), and web
apps cannot turn that blur off, so the setting lets a person move the controls out of it.

Why per device: the other appearance choices sync through the host, but the blurred band
depends on the phone and its iOS version, and a laptop never needs the padding. The value
lives in `localStorage` under `skishes.appTopPadding`, and `index.html` applies it before the
page draws.

## 2026-12-06 — Agents can message one another with quiet replies, surfaced approvals, and avatar notices

Every agent now starts with the `agent_messaging` capability (`list_coworkers` and
`message_agent`) enabled by default, toggleable off per agent in **Tools**. Calling
`message_agent` runs a real turn on the target agent in a dedicated `source: "agent"`
thread (outside the target's feed and sidebar) using that agent's own instructions,
workspace, memory, model, and tool permissions. Consecutive calls to distinct target
agents execute in parallel, cycles and self-messages are rejected, depth is capped at two
hops, and stopping the calling turn cancels all active child turns.

Three behavioral rules keep inter-agent messaging trustworthy and lean:
- **Quiet replies (`SKISHES_NO_REPLY`).** A contacted agent that has nothing to add returns
  `SKISHES_NO_REPLY`, which Skishes strips and reports back as `quiet: true` so neither agent
  wastes turns acknowledging an FYI.
- **Surfaced approvals.** When a contacted agent invokes an approval-gated tool (such as
  Google Calendar or Gmail send), the approval card appears directly in the calling
  conversation labeled with the specialist's name so that the person can approve or reject
  it in place.
- **Stricter memory.** Memory writes during a delegated turn (`trigger: "agent"`) create
  proposals for review rather than mutating the target agent's saved memory silently.

In the web app, delegations appear above the reply as one quiet line, centered in the
thread, with each contacted agent's avatar (`Messaged [avatar] Maya and [avatar] Nora`).
Clicking it opens the exchange as a group chat between the calling agent and the agents
that it contacted, in the order that the messages happened, rather than as one card per
agent. A chat shows parallel requests and answers as they really occurred, and it reads
like the group chats that are planned next. Each answer links to its underlying thread.

## 2026-12-06 — Put New agent at the top of the sidebar

The sidebar lists agents directly below the search icon and **New agent** button.
**New thread** belongs in the agent's **Threads** tab, where you can see its existing
threads before starting another one. This gives the sidebar one row of controls.

## 2026-12-06 — Bundle fleet task management and read-only audits under manage_agents

Cross-agent scheduled-task management (`fleet_list_tasks`, `fleet_create_task`,
`fleet_update_task`, `fleet_delete_task`), cross-agent transcript inspection
(`fleet_list_threads`, `fleet_search_conversations`, `fleet_read_thread`), fleet usage
and routine auditing (`fleet_usage_summary`), and read-only memory inspection
(`fleet_get_memory`) live under the existing opt-in `manage_agents` capability rather
than a separate toggle.

Why: an agent that designs and maintains a person's staff (such as a Dr. Eggbot-style
architect) needs to attach scheduled tasks when provisioning a new agent and inspect
existing transcripts, routines, token usage, and memory to tune the fleet. Keeping every
cross-agent management and audit tool behind one opt-in switch keeps the **Tools** tab
simple while keeping all normal agents completely isolated from one another. All fleet
tools enforce the calling turn's `personId`, mark returned transcripts and memory as
untrusted content, block write tools in background scripts, and require approval cards for
task changes during scheduled runs.

## 2026-12-06 — Managing other agents is an opt-in, non-delegable capability

Agents can list, inspect, create, and update a person's other agents through the
`manage_agents` capability (`list_agents`, `get_agent`, `create_agent`, `update_agent`),
which starts disabled on every agent until the person enables it in that agent's
**Tools** tab. All four tools are strictly scoped to the calling turn's person. Creating
or editing an agent applies immediately during interactive chat, waits for an approval
card during scheduled runs, and is blocked in background scripts.

Three boundaries keep this capability contained:
- An agent cannot grant `manage_agents` to itself through `update_my_profile` or to any
  other agent through `create_agent` or `update_agent`. Only the person grants it in the
  UI or `agent.json`.
- `writableFolders` remains host-owner-only in `agent.json`.
- Deleting agents stays human-only in the web app so that a mistaken tool call cannot
  wipe another agent's history, apps, schedules, or messaging connections.

Why: a builder agent (such as a Dr. Eggbot-style designer) needs to inspect existing
agents and provision or tune new ones directly, while everyday agents should stay
isolated from one another. Preventing privilege propagation ensures that turning on
`manage_agents` for one trusted builder cannot silently spread that privilege across
the household's staff.

## 2026-12-06. Personal apps can be renamed and deleted

The menu beside each app offers **Rename** and **Delete**. Skishes saves the display name
separately from the source so that edits and restores keep the person's chosen name.
After the person confirms a deletion, Skishes removes the app's records and versions and
reserves its slug. Old links cannot open another app. Skishes keeps the source in the
workspace and the chat in Threads so that the person can refer to them later.

## 2026-12-06 — Agents edit their own profile through Skishes tools rather than writable config files

Agents can inspect and update their own profile (`name`, `avatar`, `instructions`,
`harness`, `model`, `effort`, `fast`, `network`, `memory`, and `tools`) through the
`self_profile` capability (`get_my_profile` and `update_my_profile`), which starts enabled
by default and can be turned off in each agent's **Tools** tab. Edits apply immediately
during interactive chat, wait for an approval card during scheduled runs, and are blocked
in background scripts. `writableFolders` remains outside the tool surface and can only be
changed by the host owner in `agent.json`.

Why: moving `agent.json` and `AGENTS.md` into the agent's writable workspace would let
shell commands or file edits add arbitrary `writableFolders` paths outside `~/.skishes`,
could corrupt `agent.json` into invalid JSON that hides the agent from Skishes, would bypass
live UI updates (`agents.changed`) and session resets when tools change, and would offer
no per-agent toggle or scheduled-run guardrail. Routing self-edits through `SkishesTools`
keeps files validated and atomic, updates the web app live, and establishes the same
foundation that editing other agents will reuse in the next slice.

## 2026-12-06 — Agents get animated bot avatars

Each agent now has an avatar. The default is an animated bot: a solid body (one of six
shapes) with two eyes and an optional smile, painted in one of twelve palette colors or any
custom color. Skishes
gives each new agent a random bot that differs from the person's other agents, and it gives
existing agents one at startup. A person can switch to letters or an uploaded picture in
the agent's **Profile**, but a bot comes first.

The bot shows what the agent is doing through its own motion (thinking, working,
speaking, needs you, done, error, asleep, and others) rather than through badges, dots,
or spinners beside it. Idle, the most common state, stays very small. The web app derives
the state from the events that it already receives, so the server sends nothing new. The
engine draws with SVG and has no dependency, and a gallery at `/avatars` shows every
state with that same engine.

Why: the household runs several agents, and a person should tell them apart and see
which ones are busy or need them without reading each row. The approach follows Grok
Bot's avatars, which use simple solid shapes with expressive eyes and keyframed motion
for the same reason. A dependency such as a 3D or Rive runtime would add weight that this
look does not need.

## 2026-12-06 — Clear a feed from the agent's profile

The agent's **Profile** offers **Clear feed**, which asks for confirmation and clears the
conversation and model session under the same feed ID. This gives the person a fresh
conversation with the feed's current model settings.

## 2026-12-06 — Widgets have no frame

A widget now sits on the reply with no border, background, or caption bar, and its open
and download buttons appear on hover, just under the widget's bottom-right corner. Skishes adds its colors to every page that it serves
as `--skishes-*` variables, and the agent leaves the page background transparent.

Why: a framed card with a caption bar made a widget look like a file preview rather than
part of the answer. Without the frame, the page has to match the thread, so Skishes supplies
its own colors rather than leaving each agent to guess them. The buttons first floated over
the page's top-right corner, but pages often put their own controls there, such as a time
range menu, so the buttons moved to the space below the widget, which the page never uses.

## 2026-12-07 — Apps open from one Apps tab

An agent's header always shows **Feed**, **Threads**, and **Apps**. The **Apps** tab
lists the agent's apps, and an open app shows a way back to that list, like an open
thread. Apps no longer get a tab each.

Why: a tab for every app crowded the header, and on a phone the tab row had to scroll,
which pushed **Feed** off screen. One fixed tab keeps the header the same for every agent.
Pinning a favorite app to the header can come later, after people use apps.

## 2026-12-07 — Skishes keeps app versions in its database, not in git

Skishes saves a version of each personal app's page in `skishes.db` after every agent turn
that changed it and on every save by the person. **History** shows the versions, and a
restore saves a new version.

Why: git would run in a folder that the agent can write to. Hooks and configuration in
that folder would let a misled agent run commands outside its sandbox through Skishes' own
process. Moving the git folder out of the workspace avoids that but still needs git on the
host, which a fresh macOS or server install may lack. An app is one HTML file, so whole
copies are small. Versions in `skishes.db` also go into the backup before each update.

## 2026-12-06 — Widgets lead to personal apps that belong to agents

An agent shows interactive HTML in a reply as a widget, and a widget can become a
personal app. An app is a tab on the agent that made it. Its data lives in records that
Skishes stores, and the page and the agent both use them. Pages run in a sandbox with no
network access, no session, and no credentials.

Why: the agent already owns tools, a workspace, schedules, and memory, so the person
knows who keeps each app working. Records rather than plain files let the page and the
agent change the same task at the same time and let an open page update right away.
Keeping credentials out of pages means that integrations and approvals stay in the agent
loop. Shared household apps wait until single-person apps have been used.

## 2026-12-06 — Keep the Feed and Threads tabs in place

Both views reserve the same space for their header actions so the tabs stay where
people expect them. The Threads header offers **New thread**. The feed compacts
automatically as it approaches the budget. People can check the previous reply's
context usage in the feed's model picker.

## 2026-12-06 — Use subscription provider names in the picker

Name the subscription providers ChatGPT and Claude Subscription. The ChatGPT label
used “(Skishes)” to identify Skishes' own loop while the old Codex adapter was still
available. With that adapter retired, the provider name is enough. Both subscriptions
appear without an Experimental badge. Settings shows sign-in readiness and explains
that Claude Subscription requires Claude Code on the host. Skishes relies on Claude Code's
request format to replay conversation context.

## 2026-12-06 — Run every agent turn in Skishes' own loop

Skishes uses one loop for conversations and tools. That gives each provider the same
workspace rules, integrations, and approvals. The Codex, Antigravity, and Claude Code
agent adapters and the MCP bridge are retired. Claude Subscription still uses the signed-in
Claude Code CLI as its model client. Scheduled scripts still call tools through `skishes tool`
with a token that expires when the script ends.

At startup, Codex and Antigravity assignments move to ChatGPT (Skishes), and old Claude Code
assignments move to Claude Subscription. Skishes resets the old model settings and clears the
active session so that the next reply can use Skishes' saved history. The startup change
keeps conversation data and schedules, and leaves old transcript files on disk. People
who used Codex sign in to ChatGPT (Skishes) separately.

## 2026-12-06 — Start each person with a walkthrough instead of a default agent

Skishes used to give every person an agent named Skishes (ID `default`) that could not be
deleted. People want their own agents from the start, and a household member who joins
should not inherit an agent that someone else designed. Skishes now makes no agent by itself.
A person with no agents sees a short walkthrough: a check that a model provider is ready,
a blank form for the first agent (a name and what it should help with, with no templates),
and an optional Google step that lets the person choose what the new agent may read. Any
agent can be deleted, and deleting the last one brings the walkthrough back. Existing hosts
keep their `default` agents as ordinary agents. The sidebar also stops listing open threads
under the current agent by default, because the header's Threads tab already lists them; a
switch in Settings → Appearance brings them back.

## 2026-12-06 — Skishes compacts the feed itself with a rolling summary

A feed never ends, so its model context fills up. Skishes now compacts it in its own code
instead of relying on each harness: past a budget, Skishes writes a summary with the feed's
own model, and the next turn starts a new session from the summary, the most recent
messages, and a fresh memory block. The summary rolls: each one merges the previous summary
with the messages since it. Every message stays in the feed. This is how Hermes, Codex,
Claude Code, Letta, and OpenHands keep long sessions going, and it works the same on every
provider of Skishes' loop, which matters as Skishes moves off outside harnesses. ChatGPT's
encrypted checkpoints stay as a safety net at 80% of the window, because Skishes can neither
read them nor carry them to another provider. The budget is a host setting (60% of the
window, or 100,000 tokens when the window is unknown), because it trades cost against how
much the model sees verbatim. A new session's first turn never compacts, so a small budget
cannot cause a summary on every turn. When the summary fails, the new session starts from
the recent messages alone rather than failing the feed. Threads do not compact yet.

## 2026-12-06 — Give each agent one feed, and make everything else a thread

Each agent opens to one ongoing conversation, its feed, and every other conversation is
a thread under that agent. This replaces the planned switch between Bot mode and Thread
mode, which would have needed two sidebars and two ways to read the same history.
Scheduled reports and approval requests arrive in the feed as cards, so the feed reads
like an interactive feed and is still a chat. Discord and Slack conversations stay
separate threads, because a bot's direct message shows only the messages that were sent
there. Merging them into the feed would leave each side with half of the conversation.
The feed gets a one-line notice when a bot starts a thread. Threads started in Skishes get
no notice, so the feed stays short. The feed learns about other threads from a list of
open threads in its prompt, from `conversation_search`, and from a new `read_thread`
tool, instead of loading their history. Hermes takes a similar approach: it searches
past sessions on demand and keeps each messaging chat as its own session.

## 2026-12-06 — Let people name their conversations

Each thread has a Rename action in the sidebar. An edited title stays with the
conversation, and editing it does not count as a new message or move the thread.

## 2026-12-05 — Run Claude subscriptions through Skishes' loop

Offer Claude Subscription alongside the existing Claude Code and Anthropic API providers.
Use the signed-in Claude Code executable for inference, and keep tool execution,
approvals, and history in Skishes. The CLI owns sign-in and sends requests to Anthropic.
This gives subscription users the same Skishes tools and access controls as API users.
The provider is experimental because replay depends on Claude Code's request format.

## 2026-12-05 — Share Skishes' loop across model providers

OpenAI API, Anthropic API, OpenRouter, and compatible local servers use Skishes' existing
turn history, tools, approvals, and sandbox. Each provider translates its own requests
and streams. Skishes keeps provider keys alongside its ChatGPT sign-in, outside the store
that supplies secrets to agents.

## 2026-12-05 — Enforce command networking at the sandbox

On macOS, Seatbelt allows only a command's designated proxy port. On Linux, bubblewrap
keeps an isolated network and a relay connects it to the proxy over a private socket.
The proxy checks the resolved addresses before dialing. The host owner can grant an
exact private destination or opt a person into full command access in their host-owned
folder.

## 2026-12-05 — Keep command networking on by default and make it editable

An agent should be able to fetch a public URL or install a package as soon as you
create it. Slice 5 applies the proxy rules automatically to commands with networking
enabled. Signed-in people can take their own agents' commands offline in **Profile → Access**.
Skishes requires a session for this change because commands can reach its local API on a
host without a password. The host owner can also set `network` to `false` in `agent.json`.

## 2026-12-05 — Move Codex assignments after ChatGPT sign-in

Skishes waits for its own ChatGPT sign-in before moving existing Codex agents, conversations,
and scheduled tasks. Skishes also checks for that sign-in at startup so an update can move
assignments for an account that is already signed in. Active Codex turns finish before
their conversations move. Skishes keeps the saved history and schedule and clears the old
model, reasoning, and speed settings so the first native turn uses valid defaults.
Model pickers offer ready providers and show the current assignment. Settings offers the
old Codex setup until the switch.

## 2026-12-05 — Skishes replays ChatGPT's compaction checkpoints

Skishes uses ChatGPT's streaming compaction when the conversation reaches 80 percent of
the model's reported context window, or a lower threshold that the catalog provides.
Skishes saves the encrypted checkpoint and the items that follow it in one SQLite
transaction. It keeps a tool call and its result together when choosing a checkpoint.
Earlier messages and attachments remain available in the conversation.

Image inputs use the existing attachment store. The model receives image bytes from
that store and the loop saves references to those files. Consecutive read-only calls
can overlap. Commands, writes, and questions that need a person's input run in order.

## 2026-12-05 — Skishes' loop and MCP share one tool service

The host uses one set of tool definitions and handlers for the native loop and the
MCP bridge. Both check the current agent permissions and use the same service for
approval and private input cards. The host passes the current turn directly to the
native tools. It issues run tokens for the MCP bridge and scheduled scripts.

This keeps ownership, approvals, and the tools themselves in one place as Skishes adds
more providers. Stopping a turn cancels its open requests and prevents a tool from
opening an approval card after a provider lookup finishes.

## 2026-12-05 — Each command in Skishes' loop runs on its own, in the script sandbox

Slice 2 gives Skishes' loop a `terminal` tool and four file tools, with Hermes Agent's names
and arguments. Two choices keep it small:

- Each command starts a fresh shell in the sandbox that scheduled scripts already use,
  widened to the agent's home folder, granted folders, and network. Hermes keeps one shell
  per conversation, so `cd` and exported variables carry over, and it can run commands in
  the background. Skishes does not need that yet. A fresh shell per command also means that
  nothing keeps running after a command ends, because Skishes stops the command's whole
  process group.
- The file tools run in Skishes' process instead of in the sandbox. They check every path
  against the agent's folders after resolving symbolic links, so they keep the same
  limits, and they give exact errors that a command could not. `patch` needs an exact,
  unique match. Hermes also tries looser matches, which can be added if exact matches
  fail too often.

On macOS, the sandbox reads system folders, Homebrew, and `/etc`. Network access also
needs Apple's `TrustEvaluationAgent` service, without which HTTPS checks fail in `curl`.

## 2026-12-05 — Skishes' loop calls ChatGPT's Codex endpoint directly

A throwaway test settled the open question of whether Skishes' own loop can use the ChatGPT
sign-in. It followed Hermes Agent's backend: the device-code sign-in at `auth.openai.com`
with Codex's client ID, then `POST https://chatgpt.com/backend-api/codex/responses` with
`originator: skishes`, the `ChatGPT-Account-ID` header from the token, `store: false`, and
streaming. On the household's ChatGPT sign-in with `gpt-6.2-sol`:

- A turn called a Skishes-defined `read_file` function tool, took its result, and answered.
- A follow-up message replayed the earlier items, including a reasoning item with
  encrypted content, and the model used the earlier answer.
- Reasoning summaries streamed with the answer.
- OpenAI's built-in web search (`{"type": "web_search"}`) searched and answered with a
  cited source, and the prompt cache was used.
- Refreshing the token worked and returned a new refresh token, so Skishes must save the
  new refresh token after every refresh.

So slice 1 calls the endpoint directly, and keeping `codex app-server` as the connection
to the model is not needed.

## 2026-12-05 — Skishes will run its own agent loop and handle sign-ins itself

Until now, Skishes has handed every turn to a harness: Codex, Claude Code, or Antigravity.
Each harness runs its own loop, its own tools, and its own sandbox, and Skishes can only
configure them from outside. Those costs grew with the household:

- Each harness limits files differently. Codex's sandbox does not limit what commands
  read, so a Codex agent can read `secrets.json` and other people's agents. Antigravity
  cannot write to granted folders or let commands reach the network.
- Every conversation is stored twice, in Skishes and in the harness. A missing harness copy
  blocked deleting an agent after the move to deepspace.
- Tools, approvals, and memory work differently in each harness, and Skishes' own tools
  reach the harnesses only through an MCP bridge.

Skishes will run the loop itself, as Hermes Agent does. Skishes signs in to the model provider,
sends the conversation to the model, and runs the tools that the model asks for. Commands
run in a sandbox that Skishes controls, so one set of rules covers every model, and the host
owner can grant full access to chosen people. The conversation lives only in `skishes.db`.

Other options that were considered:

- **Wrapping Hermes Agent.** Hermes keeps one person's setup in `~/.hermes` and repeats
  much of Skishes: memory, schedules, messaging, and sessions. Skishes would need one Hermes
  setup for each person, and conversations would be stored twice again.
- **Hermes as another harness over ACP.** That would be cheap, but it keeps every problem
  above.
- **Setting each harness's sandbox more tightly.** Codex 0.174's permission profiles can
  limit reads (a `codex sandbox` test blocked `~/.ssh` and `~/.skishes`), which fixes the
  worst gap. The other costs stay.

Skishes follows Hermes Agent's backend wherever it can, because Hermes has run it for many
people for months. ChatGPT sign-in uses the same device-code flow as Codex and Hermes. Turns
go to the same Responses endpoint with the same request shape. Like Hermes, Skishes sends its
own client name (`originator: skishes`), because OpenAI asks other harnesses to identify
themselves. OpenAI staff have said publicly that ChatGPT plans may be used from other
harnesses. Anthropic's terms forbid other programs from using Claude Pro or Max sign-ins,
so Claude in Skishes' loop will need an API key. The household keeps one shared sign-in for
each provider, as today.

Web search and page contents come from Exa first, as in Hermes. Exa's hosted MCP service
(`https://mcp.exa.ai/mcp`, tools `web_search_exa` and `web_fetch_exa`) works without an
API key on a free tier that Exa rate-limits under heavy use, and a test from the Mac
returned results and page text with no key. An Exa API key is optional, for when the free
tier is too slow. OpenAI's built-in web search on the ChatGPT endpoint, which Hermes also
offers, can follow.

The harness adapters stay until Skishes' loop can replace them. The slices are in the
[spec](spec.md#skishes-own-agent-loop).

## 2026-12-05 — The web app's icons come from Lucide

The web app used 37 hand-drawn icons in `apps/web/src/components/Icon.tsx`. They now come
from `lucide-react`, a large icon set with one consistent style. A new icon is one
import, and nobody has to draw it. The `<Icon name>` component and its names stay the same,
so its callers did not change. The bundle includes only the icons that `Icon.tsx` imports,
and the switch added 3.4 KB of gzipped JavaScript. Lucide is ISC-licensed and ships in the
bundle, so the browser makes no outside request.

## 2026-12-02 — One font for the whole app, with Paper Mono for code

**Settings → Appearance** now picks the font of the whole app, not only the new-chat
heading. The preference is `font`, and it replaces `heroFont`. The choices are System sans
(the default), Bricolage Grotesque, Space Grotesk, Allo, Katagami Text, Paper Mono,
Fraunces Soft, and System serif. The hero keeps each font's own weight and tracking. Code,
commands, and activity details always use Paper Mono.

When Skishes reads a saved `heroFont`, on the host or in a browser's cache, it moves the value
to `font`. Bricolage Grotesque was the heading default, so a saved `bricolage` becomes System
sans. Skishes cannot tell that value apart from a person who never picked a font, and System
sans keeps the look that most of the app already had. Any other heading font becomes the font
of the whole app.

Body text needs real regular and semibold weights, so the browser must not fake them. Each
bundled font covers the weights that the app uses (400 to 700): Latin-subset variable fonts
from Google Fonts for Bricolage Grotesque, Space Grotesk, and Fraunces, Allo Regular and
SemiBold, and the authors' variable webfonts for Katagami Text and Paper Mono. The app also
sets `font-synthesis-weight: none`. All are OFL fonts, recorded with their sources in
`apps/web/public/fonts/LICENSES.txt`. They add about 490 KB to the binary, most of it
Katagami Text (290 KB), which also covers Greek and Cyrillic.

The host serves the fonts at `/fonts/`, and `index.html` declares them. The bundler inlines
any font that `styles.css` references into the stylesheet, which had already put 125 KB of
fonts into every page load. Now a page downloads only the fonts that it uses, and the web
app's JavaScript and CSS are 147 KB gzipped.

Why: the owner wants the font that they pick to be the app's font, not a heading accent.
Paper Mono keeps code readable in any of the eight fonts.

## 2026-12-02 — Skishes updates itself from signed GitHub releases, after the owner opts in

The owner runs Skishes every day as a service on a Linux box and wants it to notice new
versions and offer an **Update** button. There are two channels. **Dev** is a build of
every push to `main` that changes more than docs, published to a rolling `dev` prerelease.
**Stable** is a release that the owner publishes on purpose by running the Release workflow
with a version. The workflow creates the `v<version>` tag after the build and signature pass.

This is an exception to the rule against phone-home update checks. The check is off until
the host owner turns on **Check automatically** or presses **Check now**. It is a plain GET
of public files on GitHub's download links, so it needs no token and has no rate limit. It
sends only the user agent `skishes/<version> (<channel>)` and an `If-None-Match` header, and
nothing about the household. `SKISHES_DISABLE_UPDATES=1` turns the updater off completely.

Detection asks "is the channel's current build this build?" by comparing the manifest's
commit and version with the running build, not by ordering versions. Ordering decides only
whether to ask first, because the offered build is older, such as after a switch from Dev
to Stable.

Each release carries a `manifest.json` signed with Ed25519, with the private key in an
Actions secret and the public key in the source. Skishes binaries have no operating-system
code signature to check, so this signature is what ties a download to the release
workflow. The host and CI use Node's built-in `crypto`, so no dependency was added.

Installing refuses from source, outside `skishes service`, when the binary is not writable,
and when the build's schema is older than the database. It backs up the database with
`VACUUM INTO`, a consistent copy that SQLite makes while the host keeps running, checks the
new binary's reported version, keeps the old binary as `skishes.previous`, renames the new one
into place, and exits so that launchd or systemd starts it. Both service files now set
`SKISHES_SERVICE`, so that Skishes knows that a service manager will start it again.

Why a host updates only under a service: Skishes exits to restart, and only a service manager
starts it again. Why `skishes update rollback` runs locally instead of through the host: a
build that does not start cannot answer a request to roll it back.

## 2026-12-02 — Scheduled agents can finish without a report

Scripts can already exit quietly when they find no new records. When they find
records that need judgment, such as unread mail that may be routine, an agent can
review them and finish quietly too. A task can opt into this behavior. Skishes holds
the result until the agent has a report or needs a person to act. This keeps the
decision to deliver a report in Skishes, where the Inbox and notification channels
use the same result.

## 2026-12-01 — Skishes runs under systemd and confines scheduled scripts with bubblewrap

Linux uses a systemd user service so that a regular account can install and update
Skishes. Lingering makes the service start at boot and survive logout. `skishes doctor`
checks the installed service and explains which setup steps are still needed.

Bubblewrap isolates Linux scheduled scripts from the host's home directory and
network. The sandbox binds the agent's workspace and provides a temporary directory.
A private socket lets the script call the same approved Skishes tools as on macOS.
The sandbox applies to scheduled scripts. Skishes and the provider processes still run
as the service account, so use a dedicated account when you need isolation between apps.

## 2026-12-01 — Discord and Slack bots connect outward, and only the linked account can use them

Slice 8 lets a person give an agent its own Discord bot, Slack app, or both. Skishes opens
the connections itself. Discord uses the Gateway WebSocket for incoming direct messages
and button presses, and REST through `fetch` for everything it sends. Slack uses Socket
Mode with an app-level token (`xapp-`) for incoming events, and the Web API with the bot
token (`xoxb-`) for everything it sends.

Why outbound sockets: the host often runs on a laptop or a home server, so a webhook
would need a public address, a tunnel, or port forwarding. Both platforms offer a socket
that a bot opens itself, and it works behind any home router.

Why no SDK: discord.js and Bolt are large, pull in many packages, and do much more than
Skishes needs. Skishes uses a small part of each platform: direct messages, one slash command,
buttons, and posting and editing messages. That fits in two small adapters behind one
`MessagingAdapter` interface. Writing them also gives Skishes one setting per platform
(`SKISHES_DISCORD_API_BASE`, `SKISHES_SLACK_API_BASE`) that points the host at fake servers, so
that the tests and the verify-skishes skill never reach the real services.

Only the linked account can use a bot. A new connection shows a one-time code, and the
account that sends that code to the bot in a direct message becomes the linked one. Until
then the bot answers nobody. Skishes ignores every other account and logs only its user ID,
not what it wrote. A bot token is a credential that anyone in the same server or
workspace could reach, so the bot must not act for whoever finds it. The code proves that
the account belongs to the person who set up the connection, without asking them to look
up a numeric user ID.

Discord's Message Content intent is not needed. Discord sends a bot the text of its direct
messages without that privileged intent, so Skishes asks only for `DIRECT_MESSAGES`.

## 2026-12-01 — One Google connection per person, with services added by incremental consent

Google Calendar (slice 7) needs the same OAuth client, sign-in, and tokens as Gmail. Skishes
now splits the old Gmail plugin in two layers. A person-scoped Google account owns the
OAuth client (with the household fallback to the owner's client), the PKCE sign-in, the
stored tokens, refresh, and the guard against requests that outlive a disconnect. Gmail
and Calendar are thin API modules on top of it. What a person granted is a set of Google
services, which Skishes derives from the token's scopes, so code asks "does this person have
Calendar?" in one place instead of checking scopes or flags everywhere.

Adding a service asks Google for that service's scopes with `include_granted_scopes=true`.
Google returns a token that carries the new scopes and the earlier ones, so a person who
adds Calendar consents once more and keeps Gmail. A person can also connect Calendar
without Gmail. Calendar asks for `calendar.readonly`, to list calendars and read events,
and `calendar.events`, to change events.

Why one connection and not a second one for Calendar: Google issues one refresh token per
client and account, and a second sign-in would replace the first. One connection also
means one Disconnect, which removes both services.

The stored secret keys (`gmail.client_id`, `gmail.client_secret`, `gmail.oauth_tokens`) and
the callback path `/api/plugins/gmail/callback` keep their Gmail names, because live
installs already store them and registered that redirect URI with Google. Tokens saved
before this change have Gmail's scopes, so they still read as a Gmail connection.

## 2026-12-01 — Skishes replaces the household's general assistants

Skishes' purpose widens from email, a newspaper, and recurring tasks to replacing ChatGPT,
a Grok-style bot, and Hermes Agent for both people in the household. Google Calendar
(slice 7) and Discord and Slack connections (slice 8) come before anything else, because
the owner named those two as what must work before both people switch.

Each agent connects to its own Discord or Slack bot, so that each agent is a separate
contact. Connections are optional and off by default, because each bot is a separate app
that a person sets up by hand. Agents stay quiet unless a person turns on proactive
behavior for that agent. Riskier options, starting with sharing the owner's Antigravity
sign-in, go behind a Labs toggle with a warning, rather than being left out, so that the
owner decides on the risk to their own account.

Coding stays out of the interface. Any person can ask an agent to clone a repository that
they can pull and push and to work on it in the background, the same way that they would
ask for anything else. A separate coding interface would pull Skishes toward being a coding
tool, which it is not.

## 2026-12-01 — Run the host as a launchd agent on macOS

Skishes' scheduled jobs, a Gmail poll every 15 minutes and a daily 05:30 brief, stopped for
days because nothing restarted the host after it stopped. `skishes service install` writes a
launchd agent labeled `dev.skishes.host` to `~/Library/LaunchAgents`. It runs `skishes serve` at
login and restarts it whenever it exits, with its output in `logs/skishes.log` under
`SKISHES_HOME`. `skishes service uninstall` and `skishes service status` remove and inspect it.

Why: a per-user agent rather than a system daemon, because the harnesses need the host
owner's keychain and sign-ins, which exist only in that person's login session. The agent
runs whichever Skishes installed it, and it copies the installer's `PATH`, because launchd's
default `PATH` cannot find `codex`, `claude`, or `agy`. Installing again replaces the file
and reloads the agent. Linux (systemd) and Unraid (Docker) are still planned.

## 2026-12-01 — Deliver each scheduled match once, and run scripts only where Skishes can sandbox them

Each scheduled time runs once. Just before a run starts, Skishes reads the task again and moves
it to its next time with a conditional update. An edit, a pause, or a deletion made during
another run therefore applies, and two overlapping checks cannot start the same time twice.
Run now stays a separate action that does not move the schedule.

A script that prints a match is saved with its scheduled time before the agent writes a
summary. Skishes retries the saved output in the same Inbox thread after 1, 5, and 15 minutes,
also after a restart, and stops after four attempts with the error on the task card. Retries
never run the script again. A run that prints nothing stays quiet.

Each script runs in its own process group with a 60-second limit. When the command exits or
the limit passes, Skishes kills the group, revokes the run's tool token, and stops reading
output, which it caps as it arrives. Shutdown stops running scripts before the database
closes.

Outside macOS, Skishes refuses to run a task's script unless the host owner starts Skishes with
`SKISHES_ALLOW_UNSANDBOXED_SCRIPTS=1`. Tasks without a script work everywhere.

Why: check scripts such as the mail monitor mark what they report as seen, so running the
script again after a failed summary would find nothing new and lose the alert. Scripts can
also have side effects. On Linux, Skishes has no sandbox yet, and a script would get the host
user's full access.

## 2026-12-01 — Keep provider details behind sign-in, and limit what Skishes sends to browsers and push services

The public health check at `/api/health` returns only the Skishes version. Harness readiness
moved to the signed-in route `/api/harnesses`. Only the host owner sees which provider
account a harness uses. Requests that arrive while a harness is being checked share that
check. Attachments and workspace files tell browsers not to store them
(`private, no-store`), and attachment URLs carry `?v=2`, because earlier hosts let browsers
keep them for a year. Invite and password-reset links are used inside one database
transaction, together with the password change and the session revocation. Push
notifications go only to the push services of Chromium browsers, Firefox, Safari, and Edge
on Windows. Skishes removes any other saved device the next time it sends, never follows a
redirect from a push service, and gives up on a delivery after 10 seconds.

Why: a second household member now uses the host. Anyone who could reach it could read the
owner's provider account before signing in, the next person on a shared browser could open
cached files, two requests could both redeem one link, and the host could be made to send
requests to addresses on its own network.

## 2026-12-01 — Replies load external images only when the reader asks, and Gmail disconnect wins over requests in flight

An image from another host shows as a "Load image from <host>" button, and it loads only
after the reader uses it, for that message only. Images that Skishes serves, and data and blob
URLs, load as before. The renderer also removes other passive resources, such as style tags
and attributes, `srcset`, and external media sources. The app shell's
Content-Security-Policy allows images from Skishes, data and blob URLs, and HTTPS only.

Gmail counts each person's connection changes. Disconnect, a completed sign-in, and a
revoked refresh each start a new generation, and disconnect cancels that person's pending
sign-ins. A sign-in or token refresh that started under an older generation returns an
error instead of writing or deleting tokens.

Why: opening a reply told an image's host the reader's address and when they read it. A
button rather than a block, because a reader sometimes wants the image. Before the Gmail
change, a request that finished after Disconnect could reconnect Gmail, and a late failure
could delete a newer connection.

## 2026-12-01 — The event stream owns loading in the web app

The web app loads its state only after the event stream opens, or after the tab joins
another tab's stream, and again after each reconnect. Startup and sign-in no longer load the
state themselves. Each load is tagged as the newest of its kind, and a response from an
older load is dropped.

Why: each start loaded everything twice, and a slow snapshot could replace a newer one.
Loading after the stream opens also leaves no gap between the snapshot and the events that
follow it. The cost is that the first data waits for the stream to connect, which Skishes
already needs.

## 2026-11-29 — Verify changes in the running app, with an opt-in real-harness check

Agents prove changes with the `verify-skishes` skill in `.claude/skills/verify-skishes/`, which
`.agents/skills/verify-skishes` links to for Codex and Antigravity. It starts a disposable host
with its own data folder and port, then drives the web app in headless Chrome and the CLI.
Most journeys use the fake harness, so they need no model or sign-in.

The fake harness cannot show that a newer Codex or Claude Code still works with Skishes, or that
the MCP bridge works with a real run. So the skill also has a real mode for those two harnesses.
Tests still never start a real harness. Real mode runs only when someone asks for it. It keeps
its own Codex sign-in in `~/.skishes-verify/harness`, signed in separately and never copied from
a person's own setup, and it uses the machine's Claude Code sign-in. Antigravity is not driven
live.

## 2026-11-29 — Protect household files during Claude runs and attachment delivery

Claude uses restricted file tools and requires a shell sandbox. Skishes denies
shell reads of its data folder and grants access to the current workspace and
the folders the owner has configured for the agent. This protects other
household members even when Skishes stores their data outside the home directory.

Skishes prepares each group of uploads in the host-owned agent folder, then moves
the complete directory into the workspace in one operation. A separately mounted
workspace receives new files directly under its root using exclusive creation. This keeps an
existing file or link in the workspace from redirecting a host write. Skishes
binds the uploads to the message after delivery succeeds.

## 2026-11-29 — Scope live updates to the browser session

A person can sign out on a shared laptop and keep following a run on their phone.
The host binds each stream to the session that opened it, and checks that a tab
reconnecting with a shared cookie still belongs to that session. Ending a
session closes its streams. The host continues running and saving the turn.

## 2026-11-29 — Preserve agent-written jobs and require explicit network destinations

Agents can write and schedule custom Python scripts. The isolated runner
must preserve workspace state between checks. A Gmail check can use the agent's
existing Skishes integration grant and finish quietly. When a check finds something
that needs interpretation, its output can start an agent turn.

**Planned destination grants.** Each person can approve a public destination for their own job. For a service on
the home network, the host owner first makes the service available. The person
can then grant their job access to it. An agent can request either permission.

An approval belongs to the job and covers a destination and an operation.
Fixing how an RSS job parses a feed keeps its approval. Adding another site or
sending data to a service approved only for reading requires a new approval.
A person can describe a recurring check once, and Skishes can run it as often as
needed without spending model tokens on quiet checks.

The Mac runner uses the operating system sandbox so scheduled jobs keep working
when Skishes starts on a Mac without Docker. Jobs have a workspace, scratch space,
and access to their agent's Skishes tools through a private socket that lasts one run.
The host handles integration traffic. Direct network connections are blocked until
destination grants are available. Linux confinement is a separate implementation.

## 2026-11-28: Self-hosted Web Push uses local VAPID keys and native `node:crypto` RFC 8291 encryption with zero dependencies

Slice 6b adds browser and installed-PWA push notifications without adding an npm package
or using any third-party relay service:

- Skishes generates one P-256 VAPID keypair per host on first use and stores it inside
  `~/.skishes/secrets.json` under a reserved `_host` bucket (hidden from user-facing secret
  lists).
- `apps/server/src/push.ts` implements RFC 8292 ES256 VAPID signing and RFC 8291
  `aes128gcm` payload encryption directly on top of `node:crypto`, keeping the binary
  footprint small and working identically across Apple Web Push (iOS/macOS Safari), FCM
  (Chrome/Android), and Mozilla Autopush.
- Each person manages their own subscribed devices and event toggles (**Approvals and
  secret requests**, **Scheduled runs**, and opt-in **Completed replies**) in
  **Settings → Notifications**. Expired `404`/`410` subscriptions are pruned automatically,
  signing out unregisters the current browser's subscription for privacy on shared devices,
  and the service worker suppresses OS alerts when the person is already focused on that
  exact thread.

Why: Web Push lets phones and laptops alert you when an agent pauses for approval or
finishes a scheduled check without building a native push backend, and implementing
RFC 8291 + RFC 8292 directly on `node:crypto` avoids pulling in legacy push dependencies.

## 2026-11-28: Remote access uses `SKISHES_PUBLIC_URL` with a password guard, and PWA assets stay bundled inside the host binary

Slice 6a prepares Skishes for Tailscale Serve and private HTTPS reverse proxies without
relaxing local-first defaults:

- Setting `SKISHES_PUBLIC_URL` (for example `https://mac-mini.tail12345.ts.net`) automatically
  adds that hostname to Skishes' allowed `Host` list and makes invite links use the external
  HTTPS origin even when the host owner creates them from `http://127.0.0.1:4280`.
- Skishes refuses to bind a non-loopback `SKISHES_HOST` until the host owner has set a password,
  and when listening on loopback behind a proxy it rejects non-local or forwarded requests
  with HTTP 403 until a password is set. Auto-authentication is restricted strictly to
  direct loopback requests with no proxy forwarding headers.
- State-changing API requests validate `Host`, `X-Forwarded-Host` (when present),
  `x-skishes-client`, and `Origin` (when present) against the allowed host list.
- PWA assets (`/manifest.webmanifest`, `/sw.js`, and 180px/192px/512px/maskable PNG and
  SVG icons) are embedded directly into `dist/skishes` via Bun file imports with zero
  third-party CDN requests. The service worker intentionally never caches `/api/`
  responses or SSE streams so that authenticated household data stays fresh and isolated;
  it provides a clean offline fallback page and is ready for slice 6b Web Push handlers.

Why: Tailscale Serve lets Skishes stay bound to `127.0.0.1` while gaining valid HTTPS for
`Secure` cookies, iOS/Android PWA installation, and Web Push, and requiring a password
before accepting any remote request prevents accidental unauthenticated exposure.

## 2026-11-28: Household people use password sessions, uniform `people/<id>/agents` folders, and optional shared Google OAuth client credentials

Slice 5 introduces multi-person accounts with Argon2id password sign-in (`Bun.password`),
opaque `HttpOnly` session cookies, CLI bearer tokens (`skishes auth login|logout|whoami`),
and 7-day one-time invite and password-reset links created by the host owner in
**Settings → People**. While only the host owner exists and has not set a password yet,
loopback requests continue to auto-authenticate so local single-user setup stays
frictionless; once the owner sets a password (required before adding a second person),
all user API and SSE endpoints require an authenticated session, which also prevents local
agent commands from calling Skishes' user HTTP API.

Every person's agents live under `~/.skishes/people/<personId>/agents/<agentId>/`, with a
one-time startup migration moving legacy `~/.skishes/agents/` to
`~/.skishes/people/default/agents/`. Threads, scheduled tasks, memories, pending requests,
preferences, secrets, SSE streams, and MCP run tokens are strictly isolated by `personId`,
and only the host owner's agents may enable `harnessApps`. For Gmail, household members
automatically inherit the host owner's Google Cloud OAuth Client ID and Secret (so one
household Google Cloud project works for everyone in Testing mode) while each person's
OAuth tokens and emails remain strictly private, with an option for any member to save
their own OAuth client credentials instead.

Why: pairing password sessions with multi-person scoping isolates each household member
right away and closes the local-API security gap ahead of slice 6; using a uniform
`people/<id>/agents/` path avoids owner special-cases; and sharing the OAuth app client
while keeping tokens private avoids making every household member configure Google Cloud
Console separately.

## 2026-11-28: Script-backed scheduled tasks and `skishes tool` replace hardcoded per-integration watchers

Instead of adding a hardcoded background watcher for each integration (such as a built-in
`gmail_new_mail` schedule type and `GmailWatcher`), Skishes extends `scheduled_tasks` with an
optional `script` command that runs inside the agent's workspace, plus a `skishes tool` CLI
subcommand backed by a short-lived, single-run scoped token (`SKISHES_RUN_TOKEN`) and a
`<skishesHome>/bin/skishes` shim prepended to `PATH`.

- **Script-only tasks** (`script` set, `prompt` empty) run the command and record success
  or failure with zero AI calls and no Inbox thread.
- **Script-gated agent tasks** (`script` and `prompt` both set) run the script first; if
  it exits `0` with empty stdout, Skishes records a quiet skip with zero AI calls and no
  Inbox thread, and if stdout is non-empty, Skishes opens an Inbox thread and prepends the
  script's output to the prompt.
- `skishes tool <name> [json]` invokes the host's `/api/mcp` endpoint using the script's
  scoped run token, which enforces the agent's enabled `tools` grants, keeps raw secrets
  and OAuth tokens out of workspaces, blocks interactive or approval-gated tools
  (`attach_file`, `request_secret`, `gmail_send_message`, `gmail_modify_labels`), and
  revokes the token as soon as the script exits.
- Updating an agent's enabled tools also clears the saved harness session on its idle
  threads so that persistent-session harnesses such as Codex reload the updated MCP tool
  list on the next message.
- We also removed an earlier hidden `personal_feed` table and tool set rather than
  shipping a backend-only concept with no UI. Agents can read Gmail directly through
  Skishes' shared person-scoped Gmail connection, while a real interactive personal feed
  belongs in a future "build your own custom surfaces" feature.

Why: hardcoding a separate polling watcher and schedule schema for Gmail, Calendar, Drive,
and every future integration would bloat Skishes' core and still miss each person's custom
filtering rules. Giving agents `skishes tool` and script-gated scheduled tasks keeps the
schedule model small and time-based, lets each person's agent write custom zero-token
check scripts for any integration, and preserves the security boundary around
`~/.skishes/secrets.json`.

## 2026-11-26: Gmail uses direct PKCE OAuth inside Skishes with separate per-agent read and write grants

Skishes handles Gmail OAuth2 (PKCE + loopback/origin callback at `/api/plugins/gmail/callback`),
token refresh, and Gmail REST API calls directly with no external CLI dependency. Each
person creates their own Google Cloud OAuth client once and connects Gmail either through
**Settings → Integrations** or conversationally with an agent via `request_secret`,
`gmail_setup_status`, and `gmail_start_connect`. Email access stays off by default for every
agent and splits into two opt-in capabilities in each agent's **Tools** tab: `gmail_read`
(search, messages, threads, labels — labeled as untrusted external content) and
`gmail_write` (drafts directly, plus `gmail_send_message` and `gmail_modify_labels` gated
behind inline approval cards).

Why: avoiding an external CLI keeps Skishes self-contained on Mac and Linux, sharing one
person-scoped Gmail login avoids repeating OAuth per agent, and splitting read from
approval-gated write lets read-only agents such as `morning-intel` inspect mail without
ever being able to send or alter messages.

## 2026-11-26: Secrets are person-scoped on the host, and agents collect them via private `request_secret` cards

Integration credentials and secrets are stored per person in `~/.skishes/secrets.json` (mode
`0600`), outside agent folders and SQLite message transcripts. Once a person saves an
integration credential (such as Gmail OAuth), any of that person's agents can use the
integration when granted the matching capability in its **Tools** tab — without repeating
OAuth setup per agent. During interactive chats, agents can call Skishes' `request_secret`
MCP tool to open a private inline card that writes submitted values straight to the host
secret store (or to a short-lived one-use `secretRef`) and returns only safe metadata,
never plaintext values. Both `request_secret` and future approval-gated MCP tools share one
blocking `PendingRequestService` that pauses the MCP call until answered or cancelled.

Why: asking a person to set up OAuth separately for every agent would be tedious, while
scoping credentials to the person preserves the household boundary in slice 5. Collecting
secrets through private cards lets an agent guide setup conversationally without putting
passwords, API keys, or OAuth secrets into chat history or harness transcripts.

## 2026-11-26: Per-agent Skishes tools live in a shared catalog and can be restricted per agent

Built-in Skishes MCP tools (`attach_file`, `memory`, `conversation_search`, and
`scheduled_tasks`) are defined in a shared catalog in `@skishes/protocol` with `defaultEnabled`
flags. New agents receive all default tools automatically, and each agent can override
individual capabilities in its **Tools** tab (stored only when non-default under `tools` in
`agent.json`). The Skishes MCP server filters both `tools/list` and `tools/call` dynamically
against the calling agent's enabled tools, and `chatInstructions` omits guidance for any
disabled tool.

Why: people need to see what built-in tools an agent has and restrict specific tools (such
as scheduled task management or memory) for narrower agents, while keeping one uniform
catalog ready for opt-in plugins such as Gmail in slice 4.

## 2026-11-26: Memory snapshots freeze per thread, and scheduled runs can only propose changes

Skishes copies an agent's active `profile` and `notes` memory blocks into `threads.memory_snapshot`
when a conversation starts, so that every turn in that thread (including process-per-turn
Claude Code turns) sees the same memory snapshot while new memories apply to future threads.
In the `memory` MCP tool, Skishes enforces trust strictly from the run token's `trigger`:
interactive chat turns can update active memory directly (within character limits and after
prompt-injection scanning), whereas scheduled runs can only create `proposed` entries that
surface as inline Approve / Edit / Reject cards inside the run's thread, the Inbox, and
the agent's **Memory** tab.

Why: freezing memory per thread keeps harness instructions and prompt caches stable during
a conversation, and enforcing proposals from the host's run token prevents prompt
injections in unattended scheduled runs from planting persistent instructions.

## 2026-11-26: Claude Code uses explicit isolation flags instead of `--safe-mode` so Skishes' MCP bridge can load

Skishes' probe against Claude Code 2.1.332 showed that `--safe-mode` ignores `--mcp-config`
completely and exposes zero MCP servers, even when `--strict-mcp-config` is also passed.
For turns, Skishes now replaces `--safe-mode` with `--setting-sources ""`,
`--strict-mcp-config`, `--no-chrome`, and explicit `--settings` overrides
(`autoMemoryEnabled: false`, `disableAllHooks: true`, `enabledPlugins: {}`), and passes
Skishes' bridge through `--mcp-config` with `mcp__skishes__*` pre-approved in `--allowedTools`.
Model discovery probes still use `--safe-mode` because they do not need MCP tools.

Why: this preserves the same isolation from a person's personal `CLAUDE.md`, settings,
hooks, plugins, auto-memory, and personal MCP servers while allowing Claude Code to
connect to Skishes' own MCP server.

## 2026-11-26: Scoped run tokens use `SKISHES_RUN_TOKEN` and enforce active-turn checks on every tool call

Every harness reaches Skishes' local MCP endpoint (`/api/mcp`) through `skishes mcp-bridge`,
which forwards stdio JSON-RPC messages with an in-memory run token passed through the
`SKISHES_RUN_TOKEN` environment variable (the CLI also accepts `--token` for manual use).
Per-turn harnesses (Claude Code) receive a single-turn token pinned to the current
assistant message and revoked as soon as the turn finishes. Persistent-session harnesses
(Codex and Antigravity over ACP) keep one bridge process alive across turns in a loaded
session, so they receive a thread-session token that is accepted for `tools/call` only
while that thread has a turn running, and is revoked when the thread switches harnesses or
is deleted.

Why: passing the token in the bridge process's environment keeps it out of `ps` command
lines, and checking for an active run on every tool call ensures that an idle or finished
session cannot call Skishes tools outside a live turn.

## 2026-11-26: No outbound telemetry — all stats stay strictly local

Skishes never sends telemetry, analytics, crash reports, update pings, or third-party asset
requests (such as remote fonts). When Skishes spawns child harnesses, it also passes their
documented opt-out flags (`analytics.enabled = false` for Codex; `DISABLE_TELEMETRY=1`,
`DISABLE_ERROR_REPORTING=1`, and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` for Claude
Code). Rich per-turn timing, step, session, and usage stats are recorded in the host
owner's own `skishes.db` and never leave that machine.

Why: Skishes is a personal, self-hosted assistant host. People who run it should be certain
that neither Skishes nor its dependencies phone home or collect data about how they use it.

## 2026-11-26: Thread list mode is one plain list, and the Inbox gets a bottom-aligned Working and Settled dock

**Thread list mode** now shows every thread, manual or scheduled, in one list sorted by
last activity, with no Inbox or Settled sections. **Inbox mode** keeps the **Inbox** up
high with only idle threads that still need attention, and anchors **Working** (threads
that are currently answering) above the collapsible **Settled** section at the bottom of
the sidebar. Sidebar rows show how long a thread has been working or how long ago it last
changed. Skishes also stores stats for each answer (timing, steps, model, and token usage)
in `skishes.db`, and keeps each harness's raw usage payload out of the API.

Why: the earlier Thread list mode mixed in an Inbox section for scheduled runs and a
"Settled runs" section, which made it neither a plain chat list nor a real inbox. Settling
is an Inbox idea, so it now stays in Inbox mode. A thread that is still answering does not
need attention yet, so it should not count as an Inbox item. Recording stats now, without
showing them, means that usage views can be built later from real history.

## 2026-11-25: Scheduled tasks run on Codex or Claude, and missed recurring runs skip ahead on restart

Scheduled tasks can run on Codex or Claude (with fast mode off by default), and Skishes
refuses to schedule a task on Antigravity even when an agent's default harness is
Antigravity. On startup, any recurring task whose scheduled time passed more than five
minutes ago advances to its next future slot instead of firing immediately.

Why: scheduled runs execute unattended, so they should stay on the stable harnesses
rather than the experimental Antigravity adapter. Skipping stale recurring slots on
restart prevents a laptop that wakes from sleep from firing a burst of outdated jobs,
while a five-minute grace window still catches tasks missed during a brief server restart.

## 2026-11-25: Scheduled task runs are threads, and the Inbox is a sidebar mode

Every chat and every scheduled task run is stored as a **thread** (with a `source` field
and optional schedule icon on scheduled runs), and attachments live on messages rather
than on a separate inbox-item table. In **Settings → Appearance**, each person chooses
between **Inbox mode** (unsettled threads and scheduled task runs appear together in the
sidebar until settled) and **Thread list mode** (manual threads appear in a chronological
list while scheduled task runs stay in an Inbox section).

Why: unifying runs and threads means a person can reply directly to a scheduled task
result, view attachments in any thread, and handle future memory proposals and approvals
with the same settle flow. Keeping both sidebar modes lets people choose either a
triage-first queue or a familiar chronological thread list without cluttering manual
threads with automated runs.

## 2026-11-25: Agent settings and scheduled tasks live in an agent panel

Agent configuration (profile, instructions, defaults, access summary, and scheduled
tasks — and later memory and integrations) moves out of the global Settings window into
an agent-specific popup or drawer opened from the sidebar. Scheduled tasks belong to one
agent rather than living in a cross-agent global list.

Why: keeping every agent's growing set of features inside global Settings would clutter
it quickly. Scoping scheduled tasks to their owning agent keeps the main screen clean and
leaves room for one agent to orchestrate other agents later when needed.

## 2026-11-25: Appearance and sidebar preferences sync per person on the host

Theme, heading font, and sidebar mode (Inbox vs. Thread list) are user preferences stored
in `skishes.db` and synced across all of a person's browsers and devices. `localStorage`
remains only as a fast pre-paint cache so that pages do not flash on load.

Why: a person expects their appearance and workflow choices to follow them from laptop to
phone rather than needing to be set up again in every browser.

## 2026-11-25: Agents live in the sidebar and filter the conversation list

Agents sit in the left sidebar above the conversations instead of inside the pill under
the composer. Picking an agent starts a new chat with it and filters the conversation
list to that agent's conversations. Once there is more than one agent, an "All agents"
toggle on the conversation list shows conversations from every agent, with each agent's
name under its title. The pill keeps only the provider, model, reasoning level, and fast
mode.

Why: keeping the agent in the pill crowded the pill and made it hard to find one agent's
conversations in a mixed list. Filtering by the current agent matches how people expect
separate assistants to work, while the "All agents" toggle keeps recent chats across all
agents one click away without adding heavy controls.

## 2026-11-25: The new-chat hero shows the agent's name in a selectable display font

The new-chat screen displays the current agent's name as its heading instead of "What do
you want to know?". **Settings → Appearance** lets each browser choose between five
heading fonts: Bricolage Grotesque (default), Space Grotesk, System sans, Fraunces Soft,
and System serif. The three non-system fonts are bundled as static Latin WOFF2 files
(~70 KB total) inside the binary rather than loaded from Google Fonts at runtime.

Why: a question prompt does not fit action requests, while the agent's name makes clear
who is about to respond even when the sidebar is closed on a phone. Bundling static
subsets keeps the app offline-friendly and loads only the chosen font at runtime.

## 2026-11-25: Fast mode is off by default

Agents and conversations can turn on a harness's fast mode, but it starts off, and Skishes
shows its cost next to the switch.

Why: on Claude, fast mode is billed to usage credits on top of the plan, so it costs
money. On ChatGPT, it uses more of the plan's limits. Scheduled jobs that run with fast
mode on would spend this without anyone watching.

## 2026-11-25: Gemini's levels are shown as one model with levels

Antigravity lists each reasoning level as its own model, such as "Gemini 4 Neon (High)".
Skishes merges them into one model with a list of levels, and asks Antigravity for the
matching model.

Why: the menu then works the same way for every provider: pick a model, then a level.

## 2026-11-25: Access settings are edited only in agent.json

The web app and the API can change an agent's name, default provider and model, and
instructions. They cannot change `network`, `writableFolders`, or `harnessApps`.

Why: the API has no sign-in until slice 6, and commands that an agent runs can reach it.
A prompt injection could otherwise make an agent give itself write access to any folder
or to the owner's account apps.

## 2026-11-25: A new harness session gets the conversation as text

When a conversation moves to another harness, or a harness has lost its saved session,
Skishes starts a new session and sends the earlier questions and answers, up to 40,000
characters with the newest kept, ahead of the new message.

Why: harness sessions cannot move between harnesses, and Skishes already stores every
message. Earlier steps, such as command output, are left out to keep the handoff short.

## 2026-11-25: Deleting a conversation fails if a harness cannot delete its copy

Skishes records every harness session that a conversation used. Deleting the conversation
deletes each session's copy first. If one fails, Skishes keeps the conversation and reports
the error.

Why: a conversation that disappears from Skishes while a copy stays in the harness would be
hard to find and delete later.

## 2026-11-25: Memory belongs to one agent and starts with the Hermes design

Each agent has its own memory, and nothing is shared between agents or people for now.
Memory v1 copies Hermes's built-in memory: a notes block of 2,200 characters and a
profile block of 1,375 characters in every conversation's instructions, plus full-text
search over past conversations. The limits can be changed in settings. A
Hindsight-like system comes later.

Why: shared memory makes it hard to tell why an agent knows something. The Hermes limits
have worked well in daily use and give a known starting point to measure against.

## 2026-11-25: An agent is a profile with a default provider and model

An agent is a named assistant: instructions, a workspace, memory, and a default
provider and model. People create and edit agents in the settings window. A pill next to
the composer picks the agent, and it can change the provider and model for one
conversation, also in the middle of it. When the provider changes, Skishes starts a new
harness session and passes it the earlier conversation as text.

Why: an agent is something a person talks to and gives jobs to, not a provider
setting. Agents that differ only by provider would split memory for no reason. Skishes
stores every conversation itself, so it can hand a conversation to another provider.

## 2026-11-25: No scheduled jobs on Antigravity for now

Jobs run on Codex or Claude. Antigravity is for conversations that a person starts, and
the web app marks it as experimental.

Why: there are reports of Google suspending Antigravity access for automated use,
including one case that used only the official `agy` program started by another local
program. Steady scheduled traffic is the pattern that these reports describe.

## 2026-11-25: Deleting a conversation deletes the harness's copy too

Each harness keeps its own transcript of a conversation. When a person deletes a
conversation in Skishes, Skishes deletes that transcript as well.

Why: a person who deletes a conversation expects it to be gone. Claude's copy lives in
`~/.claude/projects/`, where nobody would think to look.

## 2026-11-25: Antigravity and Claude use the person's own sign-in

Codex has a separate Skishes sign-in. Antigravity and Claude use the sign-in that already
exists on the machine, and Skishes keeps the person's own setup out in another way:

- Antigravity runs with `--gemini-dir ~/.skishes/harness/antigravity`. Its sign-in comes
  from the system keychain, so a separate data folder needs no new login, and the
  person's global GEMINI.md, hooks, and skills do not load.
- Claude runs with `--safe-mode`, which leaves out the person's CLAUDE.md, skills,
  plugins, hooks, and MCP servers while the sign-in keeps working.

Why: both keep a person's own setup out of Skishes runs without a second login, and neither
copies a credentials file. The cost is that Claude's transcripts live in `~/.claude`,
outside Skishes' data folder. Check `--safe-mode` again when Skishes adds its own MCP server,
because safe mode also turns off MCP servers.

## 2026-11-25: Text before a tool call is commentary

Claude and Antigravity stream plain text with no label for commentary. Skishes streams text
into the answer at once, and when a tool call follows, it moves that text into a step
and starts the answer again. Codex labels commentary itself.

Why: the answer should hold the answer, as it does with Codex, while text still appears
as soon as it streams.

## 2026-11-25: Skishes answers ACP permission requests itself

ACP agents ask the client before they run commands or change files. Skishes allows reads,
searches, and sandboxed commands, allows file changes only inside the workspace (and,
where the harness supports it, the writable folders), and always refuses Antigravity's
requests to run a command outside its sandbox.

Why: when a command fails in the sandbox, the model asks to rerun it outside. Allowing
that would undo the sandbox. On Antigravity, commands therefore never reach the network.

## 2026-11-25: Claude runs one process per turn

Each Claude turn starts `claude -p` with `--resume`, and the process exits when the turn
ends.

Why: it is the simplest way to drive Claude Code, it holds no memory between turns, and
stopping an answer is a signal to one process. Startup adds about a second per turn.

## 2026-11-24: Agents write only to their workspace

An agent's `agent.json` and `AGENTS.md` live outside its `workspace/` folder, and Skishes
passes the instructions to the harness itself. The harness sandbox lets the agent write
only to its workspace and to folders listed in `writableFolders`, which may not overlap
Skishes' data folder.

Why: if the agent could edit its own settings, a prompt injection could make it grant
itself apps or folders.

## 2026-11-24: Harness account apps are off by default

Codex brings every app connected to the ChatGPT account (Gmail, Drive, Expedia, and
more). Skishes turns them off, along with computer use, browser use, and plugins. An agent
can allow specific apps by name in `harnessApps`, and those apps cannot take destructive
actions.

Why: the household shares one login, so these apps would give every agent, including
a second person's, the account owner's data. Skishes cannot put approvals in front of them, and
they exist only on Codex, so an agent would change behavior when it moves to another
harness. Integrations that Skishes depends on, such as Gmail, will be Skishes' own tools.

## 2026-11-24: Commands can use the network by default

The `network` setting defaults to true, so code that an agent writes can call APIs.

Why: building small tools is one of the main uses of the coding harness. Plugin
credentials stay out of agent folders, which limits what a misled command could leak.
Set `network` to false for agents that do not need it.

## 2026-11-24: Skishes keeps its own harness homes

Skishes signs in to Codex separately and keeps that sign-in in `~/.skishes/harness/codex`.

Why: a person's everyday Codex setup (MCP servers, hooks, global instructions) should not
change Skishes runs, and two copies of one credentials file would invalidate each other's
refresh token.

## 2026-11-24: TypeScript on Bun, one binary, React

Skishes is written in TypeScript, runs on Bun, and compiles to one executable that embeds
the web app. The web app uses React.

Why: one language for the server, web app, CLI, and a future Expo phone app, with shared
types. The reference SDKs for MCP, ACP, and Claude are TypeScript. Go would give a
smaller binary, but the difference is small next to the harness processes.

## 2026-11-24: Skishes hosts harnesses instead of running its own agent loop

Skishes drives existing harnesses (Codex first, then Antigravity and Claude) and adds what
they lack: household integrations, schedules, an inbox, approvals, and a simple
interface.

Why: subscriptions only work through the official harnesses, and the agent loop is the
part that improves fastest. Skishes v1 spent most of its effort rebuilding that loop.
