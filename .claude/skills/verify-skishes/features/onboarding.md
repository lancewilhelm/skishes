# Onboarding

A person with no agents sees a first-run walkthrough instead of the app. It checks that a model
provider is ready, makes their first agent from a name and "What should it help with?", and then
offers Google, where they choose what the new agent may read. Finishing opens the agent's feed.
Skishes makes no agent by itself, so every new person, including an invited member, starts here, and
deleting the last agent brings the walkthrough back. Settings → Appearance holds the switch that
lists open threads under the current agent in the sidebar, which is off by default.

## Sub-features

- `onboarding-provider` shows `Connect a model provider` while no provider is ready. The host
  owner gets `Open provider settings`. A member is asked to have the host owner connect one, with
  `Check again`. The step moves on by itself once a provider is ready.
- `onboarding-agent` makes the first agent from `Name` and `What should it help with?`, whose text
  becomes the agent's `AGENTS.md`. The agent uses the first ready provider, ChatGPT when it is
  ready, with the provider's default model.
- `onboarding-google` offers `Connect Google`, which opens Settings → Integrations over the
  walkthrough, and `Skip for now`. Once Google is connected, it shows `Let <agent> read Gmail` and
  `Let <agent> read your calendar` for each granted service, and `Open <agent>` saves the checked
  ones as the agent's read tools. The step survives a page reload in the same tab.
- `onboarding-delete-last` returns to the walkthrough at `/` after the last agent is deleted.
- `onboarding-member` shows the walkthrough to a member right after they accept their invite,
  even when the browser last opened another person's agent.
- `onboarding-sidebar-threads` turns on Settings → Appearance → `Show open threads in the
  sidebar`, which shows `group: <agent>'s open threads` with `All threads · N` under the current
  agent's row. It is off by default, and the header's `Threads` tab always lists the threads.

## How to get to it (user POV)

- Open Skishes as a person with no agents: a new host, a new member after their invite, or anyone
  after they delete their last agent.
- `Owner` (the account button) → `Settings` → `Appearance` → `Sidebar`.

## Driving it with skishes-verify

Preconditions:

- A run started with `$V up --empty <run-id>`, so the owner has no agents and every default
  setting. Then `$V google start`, `$V doctor`, `$V browser start`, and `$V browser open /`.
- Load the run's address with `. "$SKISHES_VERIFY_RUN/state.env"` for the second views.
- In fake mode the fake harness is ready, so the walkthrough opens on its second step. The
  provider step needs a host with no ready provider, which the fake mode cannot give.

- **Walkthrough.** Run `$V browser wait --text "Make your first Skish"`. The snapshot has
  `heading: Welcome, Owner`, `list: Setup steps` with `Model provider`, `First Skish`, and
  `Google`, `textbox: Name`, `textbox: What should it help with?`, and `button: Create agent`.
  `$V browser eval 'location.pathname'` prints `/`. Second view: `curl -s "$SKISHES_BASE_URL/api/agents"`
  prints `[]`.
- **First agent.** Fill `--role textbox --name Name` with `Juniper` and
  `--role textbox --name "What should it help with?"` with `Plan meals and keep the grocery list.`,
  then click `--role button --name "Create Skish"`. Run `$V browser wait --text "Connect Google"`.
  Second view: `$SKISHES_HOME_DIR/people/default/agents/juniper/AGENTS.md` reads
  `Plan meals and keep the grocery list.`
- **Connect Google.** Click `--role button --name "Connect Google"`. `dialog: Settings` opens on
  Integrations, over the walkthrough. Save the OAuth client and connect Gmail and then Calendar as
  in [Google Calendar](./calendar.md), closing each consent tab with `$V browser eval 'window.close()'`.
  Click `--role button --name "Close settings"`. The step now reads
  `Google is connected as owner@example.test`, with `checkbox: Let Juniper read Gmail`,
  `checkbox: Let Juniper read your calendar`, both checked, and `button: Open Juniper`.
- **Reload.** Run `$V browser eval 'location.reload()'` and wait for
  `Google is connected as` again. The walkthrough is still on the Google step.
- **Choose and finish.** Click `--role checkbox --name "Let Juniper read Gmail"` to clear it, then
  `--role button --name "Open Juniper"`. The app opens at `/a/juniper` with `textbox: Message`.
  Second view: `"tools"` in `people/default/agents/juniper/agent.json` is
  `{"calendar_read": true}`.
- **Sidebar threads.** The sidebar has no `All threads · 0` button. Open `Owner` → `Settings` →
  `Appearance`, click `--role switch --name "Show open threads in the sidebar"`, and close
  Settings. `$V browser find --role group --name "Juniper's open threads"` prints `1`. Second
  view: `curl -s "$SKISHES_BASE_URL/api/preferences"` has `"sidebarThreads":true`.
- **Delete the last agent.** Click `--role button --name "Edit Juniper"`, then
  `--role button --name Delete` twice (the second answers `dialog: Delete Juniper?`). Run
  `$V browser wait --text "Make your first Skish"`. The address is `/`.
- **Member.** Make an agent again so the owner has one. Then make a member with an invite, for
  example with a short Bun script in the repo that uses `SkishesClient`: `updateAccount` with a new
  password, `login` with `mode: "cli"`, `setToken`, and `createPerson({ name: "Sam", username: "sam" })`,
  which prints `inviteUrl`. Setting the password turns on sign-in for the rest of the run.
  `$V browser open "/?invite=<token>"`, fill `New password` and `Confirm password`, and click
  `Create account & sign in`. Run `$V browser wait --text "Make your first Skish"`. The heading is
  `Welcome, Sam`, and `button: Sign out` shows. Make `Pip`, click `Skip for now`, fill
  `--role textbox --name Message` with `hello pip`, press Enter, and wait for `You said:`.

## Gotchas

- Every other recipe starts from `$V up` without `--empty`, which seeds the `Skish` agent and turns
  the sidebar's open threads on. Do not run this recipe on such a run.
- The dev host reloads changed web modules in place. After you edit the web app mid-run, reload
  the page with `$V browser eval 'location.reload()'` before you trust what it shows.
- `Connect Gmail` and `Add Google Calendar` open a new tab, and the browser commands drive the
  newest tab. Close it before the next step.
- Setting a password in the member step turns on sign-in, so run that step last.
