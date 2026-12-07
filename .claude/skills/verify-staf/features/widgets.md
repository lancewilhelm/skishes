# Widgets

An agent reply that has an HTML attachment shows the page inside the reply, under the
reply text, instead of a download card. The page runs in a sandbox. It cannot read Staf's
session or call Staf's API, even when someone opens its address in a new tab. The frame
grows to fit the page, and the widget is still there after a reload. The widget has no
border or caption. Staf adds its colors to the page as `--staf-*` variables, and buttons
that open the page in a new tab and download the original file appear on hover.

## Sub-features

- `widget-inline` shows an HTML attachment as `Iframe: <file name>` in the reply.
- `widget-sandbox` gives the frame `sandbox="allow-scripts allow-forms"` and an opaque origin, so a
  script in the page cannot read the parent page, the session cookie, or Staf's API.
- `widget-height` sizes the frame to the page's height instead of the 320-pixel start.
- `widget-direct` keeps the sandbox when the page's address is opened in its own tab, and
  the page's own controls still work there.
- `widget-download` downloads the original file as an attachment.
- `widget-theme` adds Staf's `--staf-*` colors to the page and keeps the frame transparent,
  so a page that uses them matches Staf's light or dark theme.
- `widget-reload` keeps the widget with the reply after a page reload.

## How to get to it (user POV)

- Ask an agent for something interactive, such as a filterable table. The agent attaches an
  HTML file to its reply, and the reply shows it.
- Pointing at the widget shows `Open <file name>` (a new tab) and `Download <file name>`
  just under its bottom-right corner, outside the page. On touch screens they always show.

## Driving it with staf-verify

Preconditions:

- Baseline state, with `$V doctor` passing and the browser open at `/`.
- Load the run's address with `. "$STAF_VERIFY_RUN/state.env"`.
- The fake harness attaches nothing, so this recipe attaches the probe page
  `scripts/widget-probe.html` to the agent's reply through the upload route. The probe has
  a filterable table of five pantry items. Its script tries `document.cookie` and
  `fetch("/api/threads")`, writes `fetch <outcome>, cookie <outcome>` on the page, and posts
  the same result to its parent.

- **Make a reply.** Run `$V cli ask "verify widget one"` and read the thread ID from stderr.
  Then run `curl -s "$STAF_BASE_URL/api/threads/<thread id>" | jq -r '.messages[] | select(.role == "assistant") | .id'`
  to get the reply's message ID.
- **Attach the probe.** Run
  `curl -s -H "x-staf-client: verify" -F "file=@.claude/skills/verify-staf/scripts/widget-probe.html;type=text/html" "$STAF_BASE_URL/api/threads/<thread id>/messages/<message id>/attachments"`.
  The JSON response has `"mimeType": "text/html"` and a `url` such as `/api/attachments/<id>?v=2`.
- **See it inline.** Run `$V browser open /t/<thread id>` and
  `$V browser wait-role --role Iframe --name widget-probe.html`. The snapshot has the iframe
  under the reply `You said: verify widget one`, followed by
  `link: Open widget-probe.html` and `link: Download widget-probe.html`. The links stay
  hidden until the pointer is over the widget.
- **Buttons on hover.** Run `$V browser hover --role Iframe --name widget-probe.html`, then
  `$V browser eval 'document.querySelector(".attachment-widget").className'`. It prints
  `attachment-widget pointer-inside`, because the page reported the pointer. Run
  `$V browser hover --role link --name "Open widget-probe.html"`, and the class stays.
  Hover the reply text, and the class goes away. The buttons sit below the frame, so they
  never cover the page's own controls.
- **Check the sandbox.** Run
  `$V browser eval '(() => { const f = document.querySelector("iframe[sandbox]"); return { sandbox: f.getAttribute("sandbox"), parentReadable: f.contentDocument !== null, height: f.getBoundingClientRect().height }; })()'`.
  It prints `"sandbox": "allow-scripts allow-forms"`, `"parentReadable": false`, and a height other
  than `320`.
- **Read the probe from the frame.** Run
  `$V browser eval 'new Promise((done) => { addEventListener("message", (e) => { if (e.data?.type === "staf-verify-probe") done(e.data); }); const f = document.querySelector("iframe[sandbox]"); f.src = f.src; })'`.
  It prints `"fetch": "blocked"` and `"cookie": "blocked"`.
- **Open it directly.** Run `$V browser open <url>`. Fill `--role searchbox --name "Filter rows"`
  with `br`. `$V browser text` shows `1 row` and `Bread`, and `fetch blocked, cookie blocked`.
  Second view: `curl -s -D - -o /dev/null "$STAF_BASE_URL<url>"` shows
  `content-security-policy: sandbox allow-scripts allow-forms; ...` and `content-disposition: inline`.
- **Download.** Run `curl -s -D "$STAF_VERIFY_RUN/evidence/widgets/download.headers" -o "$STAF_VERIFY_RUN/evidence/widgets/download.html" "$STAF_BASE_URL<url>&download=1"`.
  The headers have `content-disposition: attachment`, and
  `cmp .claude/skills/verify-staf/scripts/widget-probe.html "$STAF_VERIFY_RUN/evidence/widgets/download.html"`
  exits `0`.
- **Reload.** Run `$V browser open /t/<thread id>`, then `$V browser eval 'location.reload()'`,
  then `$V browser wait-role --role Iframe --name widget-probe.html`. Take a snapshot and a
  screenshot into `evidence/widgets/`.
- **Theme.** Run `curl -s -X PATCH -H "x-staf-client: verify" -H "content-type: application/json" -d '{"theme":"light"}' "$STAF_BASE_URL/api/preferences"`,
  reload the thread, and take a screenshot. The probe draws dark text on a light page, even
  when the computer uses a dark theme. Set `dark` and check the reverse. The widget shows
  the thread's background, with no border. `curl -s "$STAF_BASE_URL<url>"` ends with a
  `<style>` that defines `--staf-text`, followed by the height script.
- **Real model.** In a `$V up --real` run, ask ChatGPT for "a filterable table of five pantry
  items with their aisle numbers" with `$V cli ask --harness chatgpt --effort low`. The reply
  has an HTML attachment, and the thread shows it as an iframe.

## Gotchas

- The probe reports `fetch blocked, cookie blocked` only when the sandbox works. `allowed`
  or `empty` for either one is a failure, even when the table works.
- The parent page cannot read inside the frame, so the browser's text and role commands do
  not see the table while it is embedded. Open the page's address directly to drive its
  controls.
- Change the theme through the saved preference, not by editing `data-theme` in the page.
  Staf sets the page's `color-scheme` from the saved preference and can undo a direct edit,
  which leaves the widget and the page on different themes.
- The frame loads lazily, so scroll the reply into view before you read the frame's height.
- Ownership of the page's address is the same as for any attachment: only the person who owns
  the thread can load it. `bun test` covers that rule. This recipe does not sign in a second
  person.
