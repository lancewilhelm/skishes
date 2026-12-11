# Sign-in

The host owner sets a password in Settings → Account. That turns on sign-in for the household.
After that, the web app asks for a username and password, a wrong password is refused, and the
CLI signs in with `skishes auth login`. The browser that set the password stays signed in.

## Sub-features

- `signin-set-password` sets the owner's first password and turns on sign-in.
- `signin-web-signout` signs out from the account menu in the sidebar and shows the sign-in screen.
- `signin-web-reject` refuses a wrong password with "Invalid username or password."
- `signin-web-signin` signs in with the right password and returns to the workspace.
- `signin-cli` signs the CLI in with `skishes auth login`, which `skishes auth whoami` confirms.
- `signin-api-closed` refuses API reads that have no session once sign-in is on.

## How to get to it (user POV)

- The account button at the bottom of the sidebar, named after the person (`Owner` here). It
  opens a menu with `menuitem: Settings` and, once sign-in is on, `menuitem: Sign out`.
- `Settings`, then `Account`, then the "Set your password" form. Once sign-in is on, the Account
  section also has a `Sign out` button.
- The sign-in screen that appears when the browser is signed out.
- `skishes auth login`, `skishes auth whoami`, and `skishes auth logout` in a terminal.
- Settings → People (owner only), which adds a person with a one-time invite link and makes
  password reset links. Not driven yet.
- An invite or reset link, `/?invite=<token>`, which opens a setup screen. Not driven yet.

## Driving it with skishes-verify

Preconditions:

- Baseline state, with `$V doctor` passing and the browser open at `/`. Doctor reports
  `sign-in is off`.
- Run this journey last, or in its own run. It changes the baseline for everything after it.

- **Open Account.** Run `$V browser click --role button --name Owner`, then
  `$V browser click --role menuitem --name Settings`, then
  `$V browser click --role button --name Account`. Before this journey, the account menu has
  no `Sign out` item. The page has `heading: Your account` and a
  form with `New password`, `Confirm new password`, and `Set password`.
- **Set the password.** Run
  `$V browser fill --role textbox --name "New password" --value "verify-pass-123"`, then
  `$V browser fill --role textbox --name "Confirm new password" --value "verify-pass-123"`, then
  `$V browser click --role button --name "Set password"`. Then run
  `$V browser wait --text "Sign-in is now active"`. The form's heading becomes
  "Change password", with a `Current password` field and an `Update password` button.
- **The API is closed.** Run `curl -s -o /dev/null -w '%{http_code}' "$SKISHES_BASE_URL/api/threads"`.
  It prints `401`. `$V cli threads` exits `1` with `Sign in to continue.` (`/api/health` and
  `/api/auth/status` stay open. `/api/health` returns only the version, and `/api/harnesses`
  prints `401`.)
- **Sign in the CLI.** Run `$V cli auth login --username owner --password verify-pass-123`. Stdout
  is `Signed in as Owner (@owner).` Then `$V cli auth whoami` prints
  `Owner (@owner, owner) — signed in`.
- **Sign out on the web.** Run `$V browser click --role button --name "Close settings"`, then
  `$V browser click --role button --name Owner`, then
  `$V browser click --role menuitem --name "Sign out"`. Save a snapshot to
  `evidence/sign-in/signed-out.aria.txt`. It has `textbox: Username`, `textbox: Password`, and
  `button: Sign in`.
- **Wrong password.** Run `$V browser fill --role textbox --name Username --value owner`, then
  `$V browser fill --role textbox --name Password --value wrong-pass`, then
  `$V browser click --role button --name "Sign in"`, then
  `$V browser wait --text "Invalid username or password."`.
- **Sign in on the web.** Run `$V browser fill --role textbox --name Password --value verify-pass-123`,
  then `$V browser press Enter`, then `$V browser wait-role --role button --name Owner`.
- **Proof.** Run `$V browser click --role button --name Owner`. Save a snapshot and a screenshot
  to `evidence/sign-in/`. The open menu has `menuitem: Settings` and `menuitem: Sign out`. The
  CLI transcripts show the login and `whoami`, with the password redacted.

## Gotchas

- Doctor's "sign-in is off" check fails after this journey. That is expected. Do not restart to
  make it pass in the middle of a run.
- Use a password of at least 8 characters. The password fields also have a browser length
  check, so a shorter one may stop at the browser's own message instead of Skishes'.
- `skishes auth login` needs `--username` and `--password` here, because `$V cli` closes stdin and
  the CLI cannot prompt.
- The sidebar has no `Settings` or `Sign out` button. Both are items in the account menu, which
  the `Owner` button opens. The Account section's `Sign out` is a `button`, and the menu's is a
  `menuitem`, so pass the role that matches the one that you mean.
