# Personal apps

An agent's app is a page in its workspace, `apps/<slug>/index.html`, that shows as a tab after
**Feed** and **Threads**, named after the page's `<title>`. The page runs in the same sandbox as
a widget and fills the main pane. Staf saves a version whenever an agent turn changes the page,
with the request as its note. **History** lists the versions, shows an old one in the frame, and
restores it as a new version. An open app reloads when a turn changes it, and its tab goes away
when its folder does.

## Sub-features

- `apps-tab` shows `tab: <title>` in `tablist: <agent>` and the page in `Iframe: <title>`.
- `apps-version-after-turn` saves version 1 for a new app and one more version for each turn
  that changed the page, with the turn's request as the note.
- `apps-history` lists `Version N, current` first, then older versions, each with its author
  and note.
- `apps-view-version` shows `Viewing version N · Restore · Back to current` above the frame.
- `apps-restore` writes the old page back and adds `You · Restored version N`.
- `apps-live-reload` shows a changed page in an open tab without a page reload.
- `apps-removed` returns to the feed when the open app's folder is removed.
- `apps-phone` keeps the page free of sideways scroll at 375 pixels, scrolls the tab row
  instead, and shows **History** as a full-width sheet.

## How to get to it (user POV)

- Ask the agent to build an app that you can keep. Its tab appears after the turn.
- The tab row in the agent's header, or the address `/a/<agent>/apps/<slug>`.
- `button: History` in the header while an app is open.

## Driving it with staf-verify

Preconditions:

- Baseline state, with `$V doctor` passing and the browser open at `/`.
- Load the run's address with `. "$STAF_VERIFY_RUN/state.env"`. The agent's workspace is
  `$STAF_VERIFY_RUN/home/people/default/agents/default/workspace`.
- The fake harness writes no files, so this recipe writes the page itself and then runs a fake
  turn, which saves the version.

- **Make an app.** Write `apps/budget/index.html` in the workspace with
  `<title>Budget calculator</title>` and a heading `Monthly budget`. Run
  `$V cli ask "Build me a budget calculator"`. Second view:
  `curl -s "$STAF_BASE_URL/api/agents/default/apps"` lists `"slug":"budget"`,
  `"name":"Budget calculator"`, and `"version":1`.
- **Open its tab.** Run `$V browser open /a/default/apps/budget` and
  `$V browser wait-role --role tab --name "Budget calculator"`. The snapshot has `tab: Feed`,
  `tab: Threads`, and `tab: Budget calculator`, and `button: History`.
- **Change it.** With the tab open, change the heading in the file to `Monthly budget v2` and
  run `$V cli ask "Add a savings row"`. The frame shows the new heading without a reload.
  `curl -s "$STAF_BASE_URL/api/agents/default/apps/budget/versions"` lists version 2 first, with
  the note `Add a savings row`.
- **History.** Click `--role button --name History`. The panel `History` has
  `button: Version 2, current` and `button: Version 1`.
- **View version 1.** Click `--role button --name "Version 1"`. The bar reads
  `Viewing version 1`, and the frame shows `Monthly budget` without `v2`.
- **Restore.** Click `--role button --name Restore`. The list now starts with
  `Version 3, current`, described as `You · Restored version 1`. Second view: the file in the
  workspace has the version 1 heading again.
- **Removed app.** Move `apps/budget` out of `apps/` and run `$V cli ask "tidy up"`. The
  address becomes `/a/default`, and the tab is gone.
- **Phone.** Repeat **Open its tab** and **History** with a 375-pixel viewport. Check
  `document.documentElement.scrollWidth <= innerWidth` with `$V browser eval`, and take
  screenshots into `evidence/apps/`.
- **Real model.** In a `$V up --real` run, ask ChatGPT with
  `$V cli ask --harness chatgpt --effort low` to "build me an app I can keep: a tip calculator".
  Then ask for a change in the same thread with `--thread <id>`. The apps list shows the app,
  its versions list has two entries with the two requests as notes, and the replies tell the
  person to open the tab instead of attaching the page.

## Gotchas

- A version is saved at the end of a turn, not when the file changes. A file edited by hand
  shows in History only after the next turn, a restore, or a fresh list of the apps.
- Slugs use lowercase letters, digits, and hyphens. A folder such as `My App` is not an app,
  and neither is a folder whose `index.html` is a symbolic link or larger than 5 MB.
- The browser window cannot shrink below 500 pixels. Hold a 375-pixel device-metrics override
  over CDP for the phone step, and confirm it with `innerWidth`.
- On a phone, opening an app tab scrolls the tab row so that the tab is visible, which can
  move **Feed** off screen to the left.
