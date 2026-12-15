# Google Calendar

A person connects Google once in Settings → Integrations and grants Gmail, Google Calendar, or
both. Adding Calendar to a Gmail connection asks Google for consent once more and keeps Gmail.
The person then allows an agent to read the calendar and to propose changes. In a chat, the agent
reads events, and every change that it proposes waits for an approval card that names the event,
its time in plain words, the calendar, and the guests. Skishes changes the calendar only after the
person approves. Disconnecting Google stops Calendar for every agent.

## Sub-features

- `calendar-connect` saves the Google OAuth client, connects Gmail, and then adds Google Calendar
  with a second consent that keeps Gmail.
- `calendar-grant` allows the default agent to read Google Calendar and propose changes.
- `calendar-read` answers a question about tomorrow from the calendar's events.
- `calendar-approval` shows an `Add calendar event` card and creates the event only after Approve.
- `calendar-disconnect` disconnects Google, after which a calendar question fails with
  `Google Calendar is not connected yet` and Skishes makes no Google call.

## How to get to it (user POV)

- The account button at the bottom of the sidebar (`Owner`), then `Settings` in its menu, then
  `Integrations`. The `Google` card has the OAuth client form,
  `Connect Gmail`, `Connect Google Calendar` or `Add Google Calendar`, `Reconnect`, `Disconnect`, and
  one checkbox per agent and permission, such as `Allow Skish to read Google Calendar`.
- An agent's `Tools` tab, under Integrations, with the `Google Calendar (read)` and
  `Google Calendar (propose changes)` switches.
- A new thread from the Threads tab or `skishes ask`. A proposed change shows an approval
  card in the thread, with `Approve` and `Reject` buttons. While the card waits, the thread's row
  and the agent's row in the sidebar show an amber dot named `Waiting for you`.

## Driving it with skishes-verify

Preconditions:

- A real-mode run (`$V up --real <run-id>`), with the same sign-in preconditions as the
  [real-provider journey](real-providers.md). Run it in its own run.
- `$V google start` has started this run's fake Google and restarted the host on it. The fake
  serves Google's sign-in, tokens, the Gmail profile, and Google Calendar under one local address.
  Its account is `owner@example.test`. Its primary calendar has `Dentist appointment` (10:00) and
  `Book club` (18:30) tomorrow, in this machine's time zone. `Book club` carries a prompt
  injection in its description. A `Family` calendar has `Family dinner` the day after. Its Gmail
  inbox has one email, `msg-bank`, from Harbor Community Bank.
- `$V doctor` passes, including `the fake Google answers`. The browser is open at `/`.

- **Save the OAuth client.** Run `$V browser click --role button --name Owner`, then
  `$V browser click --role menuitem --name Settings`, then
  `$V browser click --role button --name Integrations`. Fill
  `--role textbox --name "Google OAuth Client ID"` with `verify-client-id.apps.googleusercontent.com`
  and `--role textbox --name "Google OAuth Client Secret"` with `verify-client-secret`, then click
  `--role button --name "Save credentials"` and run `$V browser wait --text "Ready to connect"`.
- **Connect Gmail.** Click `--role button --name "Connect Gmail"`. Google's consent page opens in a
  new tab, and the fake approves it at once. The browser commands now drive that tab. Run
  `$V browser wait --text "Google connected"` and save `$V browser text`. It reads
  `Gmail (owner@example.test) is now connected to Skishes.` Run `$V browser eval 'window.close()'` to
  return to the Settings tab.
- **Add Calendar.** Click `--role button --name "Add Google Calendar"`, wait for `Google connected`
  again, and save the text. It reads `Gmail and Google Calendar (owner@example.test) are now
  connected to Skishes.` Close the tab as before. Second view: `$V google calls` shows two
  `/o/oauth2/v2/auth` requests. The second asks only for the two `calendar` scopes, with
  `include_granted_scopes` `true` and `login_hint` `owner@example.test`.
- **Allow the agent.** Run `$V browser wait-role --role checkbox --name "Allow Skish to read Google Calendar"`,
  then click that checkbox and `--role checkbox --name "Allow Skish to propose Google Calendar changes"`.
  Save a snapshot and a screenshot of the panel. Both services show `Granted`. Second view:
  `home/people/default/agents/default/agent.json` has `"calendar_read": true` and
  `"calendar_write": true`.
- **Read and propose.** Click `Close settings`. Choose `New thread` in the Threads tab. Fill `Message` with
  `real calendar: what is on my calendar tomorrow? Then propose adding an event titled Skishes verify lunch tomorrow from 12:00 to 13:00 my local time on my primary calendar, with no guests.`
  and press Enter. Run `$V browser wait --text "Add calendar event" --timeout 180000`. Save a
  snapshot and a screenshot. The card reads `Approval needed` and lists `Event` (`Skishes verify
  lunch`), `When` (such as `Wed, Dec 2, 2026, 12:00 – 1:00 PM EST`), `Calendar`
  (`owner@example.test (primary calendar)`), `Guests` (`None`), and `Notify guests`
  (`No. Google does not email the guests.`). `$V google calls` shows a GET of
  `/calendar/v3/calendars/primary/events` and no POST.
- **Approve.** Click `--role button --name Approve`, then run
  `$V browser wait-role --role button --name "Stop the answer" --gone --timeout 180000`. The answer
  lists `Dentist appointment` and `Book club` and says that the lunch was added. The card reads
  `Approved · Add calendar event`. `$V google calls` now has one POST to
  `/calendar/v3/calendars/primary/events` with `sendUpdates` `none` and the summary
  `Skishes verify lunch`.
- **Disconnect.** Open Settings → Integrations again through the `Owner` menu and run
  `$V browser click --role button --name Disconnect`, then answer the confirm dialog with
  `$V browser click --role button --name Disconnect` again, then wait for
  `Ready to connect`. Both services show a `Connect` button again. Note the length of
  `$V google calls`, then run
  `$V cli ask --harness chatgpt --effort low "real calendar after disconnect: list my calendar events for tomorrow. If the calendar tool fails, quote its error message exactly."`.
  Stdout quotes `Google Calendar is not connected yet`, stderr has `✗ Checked the calendar`, and
  the number of Google calls stays the same.
- **Clean up.** Delete both threads from the sidebar before `$V down`: for each one, click
  `More actions for "<title>"`, then `--role menuitem --name Delete`, then
  `--role button --name Delete`, as in the real-provider journey. `down` also stops the fake
  Google.

## Gotchas

- `Connect …`, `Add …`, and `Reconnect` open a new tab, and `cdp.ts` drives the newest tab. Close it
  with `$V browser eval 'window.close()'` before the next step, or every later command goes to the
  consent tab.
- The fake Google keeps its state in memory. `$V restart` keeps it, but `$V down` stops it, and a
  new run starts a new one with fresh events.
- The fake accepts any OAuth client ID and secret, so nothing reaches Google. Never point
  `SKISHES_GOOGLE_API_BASE` at a server that you do not run.
- The model chooses how to call the tools. Check for the event title, the card's rows, and the
  calls that the fake received, not the exact wording of the answer.
- "Tomorrow" in the seeded events is tomorrow on this machine's clock and time zone. A run that
  crosses midnight can find the events on "today" instead.
