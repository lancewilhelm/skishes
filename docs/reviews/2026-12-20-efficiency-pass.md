# Efficiency and security pass, December 20, 2026

This pass looked for repeated code, unused code, slow paths, and security flaws in the server, the
web app, and the protocol package. It started at `d67e16f` and ended at `3587bd8`. Flaws with a fix
that keeps the behavior are fixed and merged. Choices that change what people see, or what Skishes
allows, are listed under [Decisions to make](#decisions-to-make). The host owner approved all seven later that
day.

## What changed

| Pull request | Result |
|---|---|
| [#115](https://github.com/lancewilhelm/skishes/pull/115) | Four fixes for security and reliability |
| [#116](https://github.com/lancewilhelm/skishes/pull/116) | Less work for each saved message, and less repeated server code |
| [#117](https://github.com/lancewilhelm/skishes/pull/117) | Less rendering while an answer streams, small bug fixes, and less repeated web code |

### Security and reliability (#115)

- **An agent could reach files outside its folders.** A running command could swap a folder for a
  link after Skishes checked the path and before it opened the file. In a test that did this in a
  loop on macOS, 16,109 of 99,835 reads returned an outside file, and 9 of 71,173 writes landed
  outside. After the fix, none did on macOS or Linux. See the entry in
  [decisions.md](../decisions.md).
- **A malformed HTML mail could stop the host for seconds.** Reading 200 KB of it took 2.3 to 7.0
  seconds. The new code takes time in proportion to the size, and it gave the same text as the old
  code for 400,000 random inputs.
- **An old password could still start a session** when a password reset finished while Skishes was
  checking that password. Sign-in and password changes now check again at the end.
- **A benchmark check failed at random**, because it compared times in milliseconds. It now compares
  the order of the calls.

### Server (#116)

- Saving a message writes its text only when the text changed, so the search index is not rebuilt for
  every step.
- The end of a turn reads only the requests that nobody answered.
- One parser reads every event stream, and one set of functions opens and ends every pending request.

| Median time | Before | After |
|---|---|---|
| Save a step, 2 KB answer | 0.087 ms | 0.014 ms |
| Save a step, 40 KB answer | 0.51 ms | 0.025 ms |
| End a turn, 1,000 old requests | 0.65 ms | 0.002 ms |

### Web app (#117)

- **A streaming answer renders once per frame.** One ChatGPT answer rendered 1,447 times for 1,435
  pieces before the change. A similar one rendered 336 times for 1,309 pieces after it.
- **An answer that started while its thread was loading no longer disappears.** A test failed before
  the fix.
- **An older response no longer replaces a newer one** for secrets, models, plan usage, connections,
  tasks, memory, artifacts, and the Logs and Usage panes.
- **A failed change puts back only what it changed**, not every thread or every preference.
- **The copy buttons in Settings work on plain HTTP.** Before, they did nothing there.
- The segmented choices, labeled inputs, search highlights, card times, and error texts each have one
  definition. Unused styles and one unused function are gone.

### What did not change

`bun run baseline` gives nearly the same numbers before and after. The binary is 88.7 MiB, and the
first load of the web app is 316.7 KiB gzipped, from 316.8. Idle memory is 55.0 MiB, from 55.3, and
memory after 61 turns is 88.3 MiB, from 85.2. Each side ran once, so small differences can be noise.
The line count of the app code also stayed about the same, because the security fix added as much as
the cleanup removed.

## Checks

- The type check passes, and the full test suite gives 1,176 passes, 1 skip, and no failures on macOS.
- The tests for file access, Gmail, and apps pass in a Linux container. The other tests ran only on
  macOS.
- In the running app: opening, previewing, and deleting workspace files; answering, skipping, and
  stopping a question; and one file task each with ChatGPT and Claude.
- The old and new web apps had the same HTML and computed styles in every Settings section, the
  profile page, an agent's settings, the schedule form, and the MCP server form.
- The release build passed after each merge.

These checks have gaps. No physical phone was used, only Chrome's phone mode. The copy buttons for
the Google address and the invite link share the tested code, but nobody pressed them. The older
response fixes rest on the shared guard and its existing tests, not on a test for each list.

## Decisions to make

The order is by how much each one matters. All seven are now built, as recommended:

| Choices | Pull request |
|---|---|
| 1 to 4 | [#119](https://github.com/lancewilhelm/skishes/pull/119) |
| 5 and 6 | [#120](https://github.com/lancewilhelm/skishes/pull/120), with one model picker everywhere |
| 7 | Measured first, then built. See the entry in [decisions.md](../decisions.md) |

1. **Should Skishes refuse to run without a password behind a proxy?** Without a password, Skishes
   signs in any request that looks local. A proxy that removes the forwarding headers and sends a
   local host name makes every visitor look local. The deployment guide already says to set a
   password first. Recommendation: refuse to run without a password once remote access is configured.
2. **Should sign-in limit attempts?** There is no limit on attempts or on checks at the same time,
   and an unknown username gets a faster answer than a known one, which shows which usernames exist.
   Recommendation: add a short delay after repeated failures, and always do the same password work.
3. **Should app pages of an agent without internet access be able to open other addresses?** A page
   can move its own frame to another address and carry data out in it. The spec accepts this because
   the agent has network access anyway, which is not true for an agent with internet access off.
   Recommendation: block it for those agents.
4. **Should skill installs reach private addresses?** A skill address can point to, or redirect to, a
   service in the home network. Blocking that would also block a private skill registry.
   Recommendation: block redirects from a public address to a private one, and allow the rest.
5. **Two styles name colors that do not exist.** The script preview in a scheduled task has no
   background (`var(--pill)`), and the window that shows an agent's computer has no border
   (`var(--border)`). Recommendation: use `--hover` and `--line`. Both are visible changes.
6. **Should the model picker in a scheduled task be the same one as in the chat?** It is a copy with
   small differences. Sharing it removes about 70 lines and changes how it looks a little.
7. **Should avatars outside the visible area stop drawing?** All of them draw on each frame while the
   tab is visible. Stopping them saves work, but an animation that plays once could start late. The
   cost was not measured.

The size of the first load is already in [open-questions.md](../open-questions.md), with the current
number.

## Looked at and left alone

- **Remembering the sidebar's and the chat's lists between renders.** The sidebar's takes 0.02 ms for
  400 threads, so there is nothing to gain. The chat's lists were not measured.
- **Names of files in an outside folder.** The folder swap can still show names, but not contents,
  because Bun has no simple way to list an open folder on macOS.
- **113 exports that only their own file uses.** Removing the keyword gains nothing at run time and
  would conflict with open branches.
- **Reading the skill library and agent folders more than once per turn.** The gain looked small and
  was not measured.
- **A push address belongs to the person who registered it last.** This looks deliberate, for a
  browser that several people share.
- **Full disk sync on each database write.** This is a choice for safety over speed.
