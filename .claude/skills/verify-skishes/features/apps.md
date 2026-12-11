# Pages

An agent's app is a page in its workspace, `apps/<slug>/index.html`, named after the page's
`<title>`. The agent's header always shows **Feed**, **Threads**, and **Pages**, and **Pages** lists
the agent's apps. An open app shows `Back to pages`, its name, and **Chat**, **Source**, and
**History**. The page runs in the same sandbox as
a widget and fills the main pane. Skishes saves a version whenever an agent turn changes the page,
with the request as its note. **History** lists the versions, shows an old one in the frame, and
restores it as a new version. An open app reloads when a turn changes it, and the page goes back
to the Pages grid when the app's folder goes away.

## Sub-features

- `apps-list` shows `tab: Pages` for every agent. With no apps it says `No pages yet.`, and with
  pages it shows a thumbnail and a `button: <title>` for each one.
- `apps-open` opens an app from the list at `/a/<agent>/pages/<slug>`, with
  `button: Back to pages`, `heading: <title>`, and the page in `Iframe: <title>`.
- `apps-rename` changes the name in the list and the app header. The link, versions, and
  records stay with the app.
- `apps-delete` asks for confirmation, then removes the app, versions, and records.
  Its chat and workspace file remain. The old app address stays retired.
- `apps-version-after-turn` saves version 1 for a new app and one more version for each turn
  that changed the page, with the turn's request as the note.
- `apps-history` lists `Version N, current` first, then older versions, each with its author
  and note.
- `apps-view-version` shows `Viewing version N · Restore · Back to current` above the frame.
- `apps-restore` writes the old page back and adds `You · Restored version N`.
- `apps-live-reload` shows a changed page in an open app without a page reload.
- `apps-removed` returns to the Pages grid when the open app's folder is removed.
- `apps-chat` opens `button: Chat` as a panel whose first message starts a thread with
  `"app": "<slug>"`. The agent's answer streams there, and the app reloads after it.
- `apps-source` opens `button: Source` as `form: Source` with `textbox: Page source`.
  **Save** adds `You · Edited the source`.
- `apps-source-conflict` refuses a save when a turn changed the page after the editor opened.
  The editor keeps the text and shows `The agent changed this page while you were editing.`
- `apps-keep` adds `Keep <file name> as a page` to a widget. It makes a new app on the thread's
  agent at version 1, `You · Kept from a reply`, and opens it.
- `apps-data` lets the page list, add, change, and delete records through `skishes.records`.
  A write from the page, the API, or the agent's `app_records` tools reaches an open page
  without a reload, and the records outlast a page reload.
- `apps-data-old-version` refuses page writes while History shows an old version, with
  `This is an old version, so it can only read data.`
- `apps-phone` keeps the Pages grid and an open app free of sideways scroll at 375 pixels and
  shows **History** as a full-width sheet.

## How to get to it (user POV)

- Ask the agent to build an app that you can keep. It appears under **Pages** after the turn.
- The **Pages** tab in the agent's header (`/a/<agent>/pages`), or the address
  `/a/<agent>/pages/<slug>`.
- `button: History` in the header while an app is open.

## Driving it with skishes-verify

Preconditions:

- Baseline state, with `$V doctor` passing and the browser open at `/`.
- Load the run's address with `. "$SKISHES_VERIFY_RUN/state.env"`. The agent's workspace is
  `$SKISHES_VERIFY_RUN/home/people/default/agents/default/workspace`.
- The fake harness writes no files, so this recipe writes the page itself and then runs a fake
  turn, which saves the version.

- **Make an app.** Write `apps/budget/index.html` in the workspace with
  `<title>Budget calculator</title>` and a heading `Monthly budget`. Run
  `$V cli ask "Build me a budget calculator"`. Second view:
  `curl -s "$SKISHES_BASE_URL/api/agents/default/apps"` lists `"slug":"budget"`,
  `"name":"Budget calculator"`, and `"version":1`.
- **Pages grid.** Run `$V browser open /a/default/pages` and
  `$V browser wait-role --role button --name "Budget calculator"`. The snapshot has `tab: Feed`,
  `tab: Threads`, and `tab: Pages`, and the list `Skishes' pages`.
- **Open it.** Click `--role button --name "Budget calculator"`. The address is
  `/a/default/pages/budget`, and the header has `button: Back to pages`,
  `heading: Budget calculator`, `button: Chat`, `button: Source`, and `button: History`.
  `Back to pages` returns to `/a/default/pages`. Open `/a/default/apps/budget` to check old links.
- **Reply card.** Ask the agent to share the saved page in a feed and in a thread. A
  paragraph containing only `[Budget calculator](/a/default/pages/budget)` produces a
  card with the thumbnail and a link named after the page. Click the card and check that
  it opens the page. Rename the page and check the existing card for the new name.
- **Rename.** In the Pages grid click `--role button --name 'More actions for "Budget calculator"'`.
  Choose `--role menuitem --name Rename`. Fill the `Page name` textbox with `Household budget`
  and click **Save**. Check that the app opens at `/a/default/pages/budget` with the new name.
  Check that the source and versions are the same. Rename it back before continuing.
- **Change it.** With the app open, change the heading in the file to `Monthly budget v2` and
  run `$V cli ask "Add a savings row"`. The frame shows the new heading without a reload.
  `curl -s "$SKISHES_BASE_URL/api/agents/default/apps/budget/versions"` lists version 2 first, with
  the note `Add a savings row`.
- **History.** Click `--role button --name History`. The panel `History` has
  `button: Version 2, current` and `button: Version 1`.
- **View version 1.** Click `--role button --name "Version 1"`. The bar reads
  `Viewing version 1`, and the frame shows `Monthly budget` without `v2`.
- **Restore.** Click `--role button --name Restore`. The list now starts with
  `Version 3, current`, described as `You · Restored version 1`. Second view: the file in the
  workspace has the version 1 heading again.
- **Chat.** Click `--role button --name Chat`, fill `--role textbox --name Message` with
  `Make the heading green`, and press Enter. Wait for `You said: Make the heading green` in the
  panel. Second view: `curl -s "$SKISHES_BASE_URL/api/threads" | jq '.[] | select(.app == "budget") | .title'`
  prints the message.
- **Source.** Click `--role button --name Source`, fill `--role textbox --name "Page source"` with
  a page whose heading is `My edit`, and click `--role button --name Save`. The frame shows
  `My edit`, and History starts with `Version N, current`, described as `You · Edited the source`.
- **Conflict.** Open Source again and change the text. Change the file on disk, then run
  `curl -s "$SKISHES_BASE_URL/api/agents/default/apps"`, which saves the disk change as a version.
  Click Save. The editor shows `The agent changed this page while you were editing.` above the
  text, and the file keeps the disk change.
- **Keep as a page.** Attach `scripts/widget-probe.html` to a reply as in [Widgets](./widgets.md)
  and open that thread. Hover with `$V browser hover --role Iframe --name widget-probe.html`.
  Click with `$V browser click --role button --name "Keep widget-probe.html as a page"`. The
  address becomes `/a/default/pages/pantry-widget`, at version 1, `You · Kept from a reply`.
  Keeping it again makes `pantry-widget-2`.
- **App data.** Write `apps/board/index.html` as a small Kanban board that keeps cards in the
  `cards` collection with `skishes.records` and redraws on `skishes.records.onChange`, and run a fake
  turn. Open it. The browser commands cannot reach inside the frame, so drive it with
  `bun .claude/skills/verify-skishes/scripts/app-frame.ts`: `type 'input' 'Pay taxes'` adds a card,
  and `drag 'article' 'section:nth-of-type(2)'` moves it. Second view:
  `curl -s "$SKISHES_BASE_URL/api/agents/default/apps/board/records/cards"` shows the change.
- **Outside write.** Set a marker with `$V browser eval 'window.__marker = 1'`. Then run
  `curl -s -X PUT -H "x-skishes-client: verify" -H "content-type: application/json" -d '{"data":{"title":"Renew passport","column":"todo"}}' "$SKISHES_BASE_URL/api/agents/default/apps/board/records/cards/passport"`.
  `app-frame.ts text` shows `Renew passport`, and `window.__marker` is still `1`, so the page
  did not reload. Reload the page, and the cards are still there.
- **Old version.** View version 1 from History and try to add a card. The page reports
  `This is an old version, so it can only read data.`, and the records do not change.
- **Removed app.** Move `apps/budget` out of `apps/` and run `$V cli ask "tidy up"`. The
  address becomes `/a/default/pages`, and the list no longer has the app.
- **Delete.** After testing app data, open the Pages grid and choose **Delete** from the board's
  menu. Cancel once and check that the board is still there. Repeat and confirm **Delete**.
  The board disappears from the list. Reopen its old address and check that Skishes returns to
  the Pages grid. Read back the records and versions routes. Both return 404, and the original
  workspace file still exists.
- **Phone.** Repeat **Pages grid**, **Open it**, and **History** with a 375-pixel viewport. Check
  `document.documentElement.scrollWidth <= innerWidth` with `$V browser eval`, and take
  screenshots into `evidence/apps/`.
- **Real model.** In a `$V up --real` run, ask ChatGPT with
  `$V cli ask --harness chatgpt --effort low` to "build me an app I can keep: a tip calculator".
  Then ask for a change in the same thread with `--thread <id>`. The apps list shows the app,
  its versions list has two entries with the two requests as notes, and the replies tell the
  person to open it from **Pages** instead of attaching the page. Then open the app's Chat panel in the
  browser and ask for a change. The agent edits `apps/<slug>/index.html`, and a new version has
  the request as its note.
  Then ask in the same run for "a Kanban board app with To do, Doing, and Done, starting with two
  cards". The agent writes the page and adds the cards with `app_records_put`. Drag a card with
  `app-frame.ts`, then ask in the Chat panel "What's in Doing? Move <card> to Done." The answer
  names the dragged card, the board shows the move without a reload, and the page keeps its
  version, because the agent changed records rather than the file.

## Gotchas

- A version is saved at the end of a turn, not when the file changes. A file edited by hand
  shows in History only after the next turn, a restore, or a fresh list of the apps.
- Slugs use lowercase letters, digits, and hyphens. A folder such as `My App` is not an app,
  and neither is a folder whose `index.html` is a symbolic link or larger than 5 MB.
- `app-frame.ts` finds the frame by an address that contains `/apps/`. After the page goes to
  another address, such as a `data:` page, the script cannot reach it.
- The browser window cannot shrink below 500 pixels. Hold a 375-pixel device-metrics override
  over CDP for the phone step, and confirm it with `innerWidth`.
