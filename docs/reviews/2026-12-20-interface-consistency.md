# Interface consistency scan, December 20, 2026

This scan looked for controls that do the same job in different ways, after the model picker became
one control in [#120](https://github.com/lancewilhelm/skishes/pull/120). It started at `ebbd01c`.
The scan itself changed nothing. The host owner accepted every recommendation, and all eight
findings were built the same day, as [What was built](#what-was-built) lists.

## How it was done

- **Code.** A search of the 88 components in `apps/web/src/components` for each kind of control:
  on/off choices, single choices, menus, dialogs, search fields, empty, loading, and error messages,
  and dates.
- **Screens.** A script signed in to the demo host (`bun run demo`) and took 113 screenshots in
  Chrome: every page, every Settings section with its lower parts, the New Skish window, search, a
  row menu, a delete confirmation, and the task form, at desktop size (1280 × 860) and phone size
  (390 × 844), in the dark theme.
- **Styles.** On each screen, the script recorded the computed size, color, and spacing of headings,
  buttons, fields, switches, checkboxes, empty and error messages, menus, and dialogs. A style that
  appears in only a few places points to a copy.

## Already consistent

- **Buttons.** Every `.button` has the same height (38 px on a desktop), corners, and type. Only the
  color says whether it is the main action or a dangerous one.
- **Notes under fields.** All 540 use one size and color.
- **Menus, dialogs, and status badges.** Row menus, the delete confirmation, the Settings window, and
  the New Skish window share their corners and shadows. **Ready**, **Not signed in**, and **Not set
  up** share one badge.
- **Model choices** use one picker since #120.

## Findings

The order is by how much each one matters.

### 1. Ten error messages look like ordinary text

Nine messages use the class `secret-error`, and the boot error uses `auth-error`. Neither class has
a style, and neither ever had one in the history of `styles.css`. These errors show in the normal
text color at 16 px. Other errors are red at 12.5 px (`field-note error`). A test page confirmed the
computed colors.

The affected places are the errors in **Settings → Usage** (two), **Defaults** (thread titles and
follow-ups), **Updates** (two), **System prompt** (two), and **Logs**, and the error when the app
cannot start (`App.tsx`).

**Recommendation:** give them the same look as `field-note error`, and remove the two class names.
This is a flaw rather than a choice, but it is visible.

### 2. Empty and loading messages have eight looks

| Where | Class | Look |
|---|---|---|
| Skills, Emoji, Secrets | `secrets-empty` | 13.5 px, gray, left |
| Memory, Artifacts, the workspace browser | `memory-empty` | 13 px, lighter gray, left |
| Threads, Pages | `threads-empty` | 14 px, gray, left, with a margin |
| Scheduled tasks | `tasks-empty` | 16 px, centered, dashed box, with a **Create** button |
| Search | `search-empty` | 14 px, gray, centered |
| Phone list, phone Settings | `mobile-empty`, `phone-settings-empty` | 15 px, gray, left |
| Page history | `app-history-empty` | 13.5 px, gray |
| Many panes | `field-note`, a bare `<p>`, or a `<pre>` | "Loading…" in the size of a note |

"Loading…" and "Searching…" appear in 35 places with five of these looks. Two places show a spinner
instead.

**Recommendation:** one `EmptyState` component with two sizes. The **inline** size goes inside a card
or a list, such as "Nothing saved in Skish notes yet." The **page** size takes a whole page, centered,
with an optional button, as Scheduled tasks does now. "Loading…" uses the inline size everywhere.

### 3. Settings sections start in different ways

Some sections open with a title and a short introduction, and others open straight into their first
group or card:

- **A title and an introduction:** Google, Skills, Secrets ("Saved secrets"), Emoji ("Custom emoji"),
  People ("Household people"), Access ("Host access"), System prompt, Host features, Updates, and
  Usage.
- **No title:** Appearance (starts with "Theme"), Defaults (starts with "New Skishes"), Providers
  (starts with the first provider's card), Voice, Labs, MCP servers, and Logs.

Four sizes of heading mark the parts of a section: 16 px, 15 px at weight 700, 14.5 px, and 14 px,
plus a 13 px gray title in Tools. The sizes depend on which component drew the section, not on the
heading's level.

**Recommendation:** every section starts with its name from the sidebar and one sentence about it.
Inside, there are two heading styles: one for groups, and one for the title of a card.

### 4. Search fields have five looks

| Where | Look |
|---|---|
| Threads | Full width, with a search icon, beside **New thread** |
| Artifacts | Small, right-aligned, "Filter files…", no icon, beside **Refresh** |
| Settings → Skills | A field with a separate **Search** button |
| The Settings sidebar | Small, with an icon |
| Search (⌘K), the emoji picker, the phone list | Each with its own size |

Skills needs a button, because it searches outside the host. The others search as the person types.

**Recommendation:** one search field (an icon, a placeholder, and a clear button) in two sizes: full
width for a page, and compact for a sidebar or a toolbar. Skills keeps its button.

### 5. Dates and times use six formats

| Format | Example | Where |
|---|---|---|
| Time | 6:17 PM | Messages, requests |
| Relative day | Today 6:17 PM, Mon, Dec 7 8:31 AM | Time lines in chats (`time-dividers.ts`) |
| Short date and time | Dec 7, 6:17 PM | Usage, tasks, the workspace browser, voice transcripts |
| Weekday | Mon at 6:17 PM | Plan usage resets |
| The browser's full default | 12/7/2026, 6:17:42 PM | Logs, Updates, a restored backup, the page's tooltip |
| The browser's date | 12/7/2026 | Secrets, Skills |

**Recommendation:** one module with three formats: a time, a day with a time, and a date. Each uses
"Today" and "Yesterday" where they apply, as the time lines do. Logs keep seconds.

### 6. The task form has two back buttons

The scheduled tasks page shows "‹ Atlas settings" at the top. The form for a new or changed task adds
its own "‹ Tasks" row under it, so the form shows two ways back. Memory and Artifacts have only the
top one.

**Recommendation:** the form uses the top row. Its back button returns to the list of tasks.

### 7. One setting that saves at once is a checkbox

Settings that take effect at once use a switch (23 places), and checkboxes appear in forms that save
with a button, such as the task form, and in lists of items, such as the members of a new group or an
MCP server's tools. **Save memory without asking** in Memory is the exception: it saves at once, but
it is a checkbox.

**Recommendation:** make it a switch. Keep the rule: a switch for a choice that takes effect at once,
and a checkbox in a form or a list.

### 8. Smaller differences

- **Buttons that add something.** **New task** uses the accent, and **Add secret**, **Add emoji**,
  **Add** in Memory, **New skill**, and **New thread** do not. Recommendation: none uses the accent,
  because the accent marks the step that finishes a form.
- **Two styles of text field.** Fields in a `.field` label are 39.6 px with 13.5 px text and 9 px
  corners. Other fields are 40.4 px with 14 px text and 10 px corners. Recommendation: one style.
- **Four native lists** (`<select>`): the interval unit of a task, the lead of a group, the Skish in
  System prompt, and the speech device. Recommendation: leave them. They are short, and a phone shows
  its own list for them.

## Gaps

- The screenshots are of the dark theme only, in Chrome only. Safari and a physical phone were not
  used.
- The demo host has no failures, so loading and error messages came from the code and a test page,
  not from screens.
- Some dialogs were not captured on the phone: New Skish, search, and the message menu.
- The voice call screen, the welcome steps, and an app page were not part of the tour.

## How to carry it out

Findings 1, 6, and 7 are small fixes. Findings 2, 4, and 5 each add one shared control or module and
move every caller to it, as #120 did for the model picker. Finding 3 is mostly text and two heading
styles. Each can be its own pull request.

## What was built

The host owner approved the plain fixes as written. For findings 2, 3, and 4, the owner first chose one
of three mockups for each.

| Finding | Pull request |
|---|---|
| 1, 5, 6, 7, and 8: one error style, `dates.ts`, the task form as a page, the memory switch, a plain **New task** button, and one text field style | [#125](https://github.com/lancewilhelm/skishes/pull/125) |
| 3: every Settings section starts with its name and one sentence, with one group heading style | [#129](https://github.com/lancewilhelm/skishes/pull/129) |
| 2: `EmptyState` in a page size and an inline size, and `Loading` with a spinner | [#130](https://github.com/lancewilhelm/skishes/pull/130) |
| 4: `SearchField` in a page size and a compact size, with a clear button | [#131](https://github.com/lancewilhelm/skishes/pull/131) |

Two smaller points are still open:

- **The phone list shows two × buttons while a person searches.** The round one clears the text, and
  the larger **Close search** button leaves search. Both kept their old behavior.
- **The boot screen's title and its Try again button have no style.** This was there before the scan,
  and the scan did not list it.
