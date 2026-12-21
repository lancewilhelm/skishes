# Finishing the MCP client

Research for 2026-12-13. This report looks at the local `feature/mcp-client` branch (`4bafe20`,
five commits on top of `b34555c`) and compares it with `origin/main` (`0b1043f`), which now
includes the tool router. It says what still has to be done before the branch can merge, and
then what should come after it. It also compares four gateways, describes a gateway smoke check,
and lists a first implementation with acceptance criteria.

Nothing in the original worktree or in either branch was changed. All checks ran on copies made
with `git archive` in a scratch folder.

**Evidence labels used below**

- **Observed:** I ran it, and the output is quoted.
- **Read:** I read it in code or in a primary source, which is cited.
- **Inferred:** a conclusion from code or sources that no run confirmed.
- **Untested:** not checked.

## Summary

1. **Main ships only the first slice.** Main has public HTTPS, bearer tokens, one session for
   each request, text results, chat only, a grant for each tool, and approval for each call. The
   branch adds OAuth, local servers and custom headers, kept sessions, rich results, the SSE
   fallback, command (stdio) servers, and elicitation. The spec on the branch marks all six
   slices **Done**.
2. **The branch merges almost cleanly, and its checks pass.** `git merge-tree` reports one
   conflict, in `docs/decisions.md`, where both sides added an entry at the top. The trial merge
   passes typecheck and 727 of 727 tests, and the branch alone passes 718 of 718 (observed). The
   compiled binary grows by 66 KB: 92,512,002 bytes on main and 92,578,050 bytes for the merge
   (observed).
3. **The confirmed blocker is that kept sessions can send an approved call twice.** Three probes
   showed it (observed):
   - a command server that exits during a call is started again, and the call runs again;
   - a JSON-RPC error whose message contains "closed" makes the call run again;
   - new credentials for a connection, such as a refreshed OAuth token, close a session while a
     call is running on it, and the call runs again.

   This breaks the rule that the first plan set and that main's tests enforce: "a timeout,
   expired session, or authentication failure never silently replays it"
   ([mcp-client.md](mcp-client.md#mcp-transport-and-fixture)). It also goes against the
   spec's note that a disconnect is not a cancellation.
4. **Also resolve OAuth account binding before merging. Track the remaining gaps separately.**
   - MCP tools skip the new tool router, so every granted MCP tool still sends its full
     definition in every request.
   - MCP works only in direct chat. Scheduled jobs and apps cannot use it.
   - OAuth has no Client ID Metadata Documents, which the 2026-07-28 spec recommends now that
     dynamic registration is deprecated. It also has no step-up for more scopes and does not
     revoke tokens at the server on disconnect.
   - The `-32042` URL elicitation error is not handled.
5. **A gateway should be an optional MCP connection, not a replacement.**
   - Executor fits best, because it is MIT-licensed, can be hosted locally, gives each person
     their own accounts, and can ask for approval of each action.
   - Its released builds send analytics to the vendor's PostHog until `DO_NOT_TRACK=1` or
     `EXECUTOR_DISABLE_ANALYTICS=1` is set.
   - Docker's gateway is built for one user.
   - Composio and Pipedream route every call through their own clouds, which conflicts with
     Skishes' privacy rules.
6. **The fake gateway smoke check passed against the branch's client (observed).** It covered
   separate accounts, an approval for each underlying write, a decline, a call with nobody there
   to answer, two people at once, and revocation. A grant in Skishes covers a gateway's whole
   `call` tool, though, so least privilege has to be enforced in the gateway. This is the main
   design decision that remains.

## 1. Where the code stands

| | `origin/main` | `feature/mcp-client` |
| --- | --- | --- |
| Transports | Streamable HTTP, one session per request ([client.ts:106](../../apps/server/src/mcp/client.ts)) | Streamable HTTP, then 2024 SSE on 400, 404, or 405, and stdio. Sessions are kept for each `person:connection` and close after 5 idle minutes. |
| Addresses | Public HTTPS only, dialed at the address that was checked ([client.ts:62](../../apps/server/src/mcp/client.ts)) | Also loopback, private networks, and 100.64/10 over HTTP or HTTPS, behind **Allow local MCP servers** |
| Credentials | Bearer token in the secret store | Bearer token, up to 8 custom headers, and OAuth (SDK flow, DCR or a client that the person enters, PKCE, refresh), all stored as one credentials record for each connection |
| Results | Text and `structuredContent`. Other content is dropped. | Images, audio, and blobs become reply attachments (8 files, 20 MB). Resource links and text resources become text. |
| Input during a call | `inputRequired.autoFulfill: false` | 2025 `elicitation/create` and 2026 `input_required` go to the person's question dock or a link card |
| Where it runs | Direct chat only ([connections.ts:68](../../apps/server/src/mcp/connections.ts)) | Same |
| In model requests | Each granted alias as a full definition | Same. The tool router on main does not route MCP aliases. |

Main's `SkishesTools.forTurn` adds each granted MCP tool's full definition
([skishes-tools.ts:1141](../../apps/server/src/skishes-tools.ts)). `routeTools` routes only the
names in `TOOL_GROUPS` ([tool-router.ts:33](../../apps/server/src/harness/chatgpt/tool-router.ts)),
and the spec lists "a group for each MCP connection" as **Planned**. The merged tree keeps that
behavior (read: merged `skishes-tools.ts:1150` and `adapter.ts:359`).

### Checks I ran

All on copies in a scratch folder, with `bun install --frozen-lockfile` against the lockfile
(observed):

| Check | Branch | Trial merge with main |
| --- | --- | --- |
| `bun run typecheck` | clean | clean |
| `bun run test` | 718 pass, 0 fail | 727 pass, 0 fail |
| MCP test files alone | 28 pass (3 files, 4.0 s) | — |
| `bun run build` | — | builds, +66 KB compared with main |

The trial merge's only conflict is the top of `docs/decisions.md`. `skishes-tools.ts`,
`docs/spec.md`, and `docs/agents.md` merge automatically.

### History of the branch

The session that built the branch (Claude session `915ecf3a`, 2026-12-13) built all six slices
in about 50 minutes, from 20:02 to 20:51. It reported live checks for each slice on a disposable
host. It also reported two fixes made late in that session:

- A call that kept reporting progress was cut off at 75 seconds instead of 10 minutes. Each call
  now times its own quiet period.
- The verify harness forwarded only `list` and `call` to the real client, so disconnect left a
  command server running. The harness now forwards `close`, `closeAll`, and `onToolsChanged`
  (`.claude/skills/verify-skishes/scripts/mcp-host.ts`).

The session ended with a question about pushing the branch, and the branch was never pushed.
The replay problems below are new findings. That session did not record them.

## 2. What remains, by area

### 2.1 Kept sessions can send an approved call twice (blocks the merge)

**What the code does (read).** `run()` in the branch's `client.ts` tries a request again once
when the session was reused and `sessionGone(cause)` is true (`client.ts:517-522`).
`sessionGone` matches HTTP 404 and also *any* error whose message matches
`/closed|not connected/i` (`client.ts:624-626`). The guard against repeated calls,
`guardRepeats`, keeps its counters on the session (`client.ts:349-366`), so the new session that
the retry opens starts from zero. `session()` also closes a busy session when a request with a
different fingerprint arrives for the same key (`client.ts:459-460`). The fingerprint includes
the token and the headers (`client.ts:262-265`).

**Probes (observed).** These are in
[mcp-completion-probes/](mcp-completion-probes/). Each one counts how many times one approved
call reached a fake server.

| Probe | Situation | `tools/call` reached the server | Result |
| --- | --- | --- | --- |
| P1 | A command server records the call and exits before it answers, on a kept session | **2 times** | Error "Connection closed". The second process also got the call. |
| P2 | An HTTP stream ends after the server did the work | 1 time | Timeout after the quiet period. This is correct, but the message should say that the outcome is unknown. |
| P3 | A request with new credentials for the same key arrives during a call | **2 times**, both with the old token | The call went out again and returned `done 2` |
| P4 | The owner turns command servers off (`closeAll`) during a call | 1 time | The process finished the call before it exited |
| P5 | The server answers the call with the JSON-RPC error "Ticket 42 is already closed" | **2 times** | A generic error, and a second session was opened |

**Why this matters.** The transport spec requires a new session after a session-specific 404. It does not require replaying the original action. A 2025 server that answers 404 for an
expired session has not run the request, and "the client MUST start a new session"
([2025-11-25 transports](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)).
The same page says that "Disconnection SHOULD NOT be interpreted as the client cancelling its
request", so a closed connection leaves the outcome unknown. The first plan required a fresh
approval in that case, and main's tests check that a call is never replayed.

**What triggers P3 in practice (inferred).** An OAuth access token expires while one call is
running, and a second call refreshes it. `withServer` then sends the new token
(`connections.ts:445-480`), which closes the first call's session. Two agents of one person
that use one connection can produce this.

**Fix to make before the merge.**

- Retry a `tools/call` only on HTTP 404 for a request that carried a session ID, which is the
  one case that the spec defines. Keep the wider retry for `tools/list` and `initialize`, which
  have no side effects.
- Never close a busy session because its fingerprint changed. Mark the session stale, send new
  requests to a new session, and close the old one when its last call ends.
- Keep the repeat guard's counters on the call, not on the session.
- Report a call that ended without an answer as "the outcome is unknown" and ask for a new
  approval, as main does for a timeout.
- Keep P1, P3, and P5 as regression tests.

### 2.2 The test harness

- **The branch encodes the wide retry in a test (read).** "an expired session on the server is
  opened again once" (`mcp-client.test.ts:350`) tests a 404, which is correct. No test covers a
  call that fails after it reached the server on a kept session. P1, P3, and P5 fill that gap.
- **The verify host's fixtures do not keep sessions (read).** In `mcp-host.ts`, the two fixture
  endpoints use transports that do not keep sessions, and only other endpoints use the real
  client ("Only the real client pools sessions"). Steps 1 to 6 of the recipe therefore never use
  kept sessions. Steps 7 to 10 do, through local servers that the checker writes by hand.
  **Suggestion:** have the bearer-token fixture run through the real client against a local
  fixture server, so that every step uses kept sessions.
- **Tests for concurrent calls (observed and read).** G5 below shows that two calls on one HTTP
  session each get their own elicitation. On a command server's shared stdout, a request for
  input during two calls at once is cancelled (`client.ts:325-330`). That is safe, but no test
  covers it.

### 2.3 OAuth

| Item | State |
| --- | --- |
| Discovery, DCR, a client that the person enters, PKCE, refresh, and **Sign in again** that keeps grants | Built and covered by `mcp-connections.test.ts:171` (read, and the test passes) |
| Client ID Metadata Documents | **Missing.** The 2026-07-28 spec says clients "SHOULD support" CIMD, and "Dynamic Client Registration is deprecated as of protocol version 2026-07-28" ([client registration](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration)). The metadata document "MUST" be hosted at an HTTPS URL, which a private host often lacks. **Unresolved decision:** whether to publish a fixed Skishes client document, and which callback URLs it would list. |
| Step-up when the token lacks a scope | **Missing.** `onInsufficientScope: "throw"` (`client.ts:380`) turns a 403 into "denied". The spec says clients "SHOULD" request more scopes through step-up ([authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)). |
| Revocation at the server on disconnect | **Missing.** `disconnect` deletes the local credentials (`connections.ts:348`), and `oauth.ts` has no RFC 7009 call (read: `grep -i revok` finds nothing). The person must also revoke access at the service. |
| Callback bound to the person who started the sign-in | **Not bound.** The callback checks the host address and remote password rules (`http.ts:913`, `checkRequest`) and then trusts `state`. That matches main's Gmail callback. Inferred risk: a household member could send someone a sign-in link that saves the other person's account into the sender's Skishes account. Fix: compare the signed-in person with the sign-in's `personId`. |
| Callback URL on a LAN host over plain HTTP | **Untested.** The redirect URL comes from the request's origin (`http.ts:1768`). Many authorization servers reject plain HTTP redirect URLs other than loopback. The live host's access path decides whether this matters. |
| A restart cancels sign-ins that are waiting | By design. This is recorded in the branch's decision entry. |

### 2.4 Local servers and custom headers

These are built and tested (`mcp-client.test.ts:242`, `:263`; `mcp-connections.test.ts:232`).
Turning **Allow local MCP servers** off calls `closeAll`. A call that is already approved checks
the host and person switches before each request, but not the local switch (`connections.ts:407`
`invoke` → `prepareCall`). A retry inside the client keeps `allowLocal` from the start of the
call (inferred). Once the replay fix narrows retries, this matters much less. No other gaps were
found.

### 2.5 Command (stdio) servers

- **Built:** a host switch that starts off, a sandbox with its own folder, the network through
  the proxy, environment values stored as secrets, idle shutdown, and removal of the folder on
  disconnect (read; `mcp-client.test.ts:452` passes).
- **Replay on a crash:** see P1.
- **Untested:**
  - command servers in the compiled binary, which builds but which I did not run;
  - Linux sandboxing, because the probes ran on macOS;
  - error output that echoes a secret value, which reaches **Settings** and, through
    `mcp_connect`, the model.
- **A limit that is known:** the branch says that a sandboxed server can read only system
  folders and its own folder. Opening more folders is a host owner decision that is still open.

### 2.6 The SSE fallback

The fallback is built and limited to the server's origin (`mcp-client.test.ts:433`). The
2026-07-28 spec says a client "SHOULD inspect the response body before falling back" on a 400,
because modern servers also answer 400 for an unsupported version
([streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)).
`rejectsStreamableHttp` falls back on any 400 (`client.ts:620`). The result is a misleading
error, not a security problem. This is a small follow-up.

### 2.7 Rich results

- **Built:** images, audio, and blobs become attachments (`mcp-client.test.ts:364`).
- **Safe in the browser (read):** inline files get `default-src 'none'` and HTML gets the
  sandboxed widget page (`http.ts:1271-1290`), so an SVG or HTML attachment from a server cannot
  run scripts with the app's privileges.
- **Untested:**
  - whether attachment bytes are checked for secret values (only text is checked, by
    `checkForSecrets`);
  - whether elicitation answers or attachments enter later model input.

### 2.8 Elicitation

- **Built:** form questions with validation and two re-asks, a URL card with **Done** and
  **Decline**, a cancel for scheduled runs and contacted agents, a paused quiet clock, and a
  2026 retry only with fresh answers (`mcp-connections.test.ts:310`,
  `mcp-client.test.ts:491`).
- **Missing:** the 2025 `URLElicitationRequiredError` (`-32042`). The spec says such an error
  "MUST include a list of elicitations that are required to complete before the original can be
  retried" ([2025-11-25 elicitation](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation)).
  Skishes passes the error to the agent. Supporting it means a URL card followed by a *new
  approval* for the retry, so that it does not reopen the replay problem.
- **Risk:** a server can ask for a password in a form, which servers "MUST NOT" do
  ([2026-07-28 elicitation](https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation)).
  The dock should label the form as coming from the server and warn against entering passwords.

### 2.9 Gaps that come from the product

- **Jobs and apps.** `available()` requires `trigger === "chat"` and a direct thread
  (`connections.ts:183`). Scheduled tasks, scripts, and app pages (`window.skishes` reaches only
  its own records, spec "Data") cannot use MCP. The product lets people build their own apps and
  jobs, so this is the largest functional gap. It needs a policy for unattended calls (see
  section 6).
- **The tool router.** Granted MCP tools are never routed (section 1). A connection with 30
  granted tools adds all 30 definitions to every request.

## 3. Gateways compared

All four were checked against primary sources on 2026-12-13.

| | Executor | Docker MCP Toolkit / Gateway | Composio | Pipedream Connect |
| --- | --- | --- | --- | --- |
| License, hosting | MIT ([repo](https://github.com/UsefulSoftwareCo/executor)). Local CLI on `127.0.0.1:4312/mcp`, or a self-hosted container on port 4400 with PGlite ([self-host](https://executor.sh/docs/run/self-host)). Still `2.0.0-beta.*`. | MIT ([repo](https://github.com/docker/mcp-gateway)). Docker Desktop 4.59+, or Engine with a separate plugin install ([gateway](https://docs.docker.com/ai/mcp-catalog-and-toolkit/mcp-gateway/)) | SaaS. BYOC or Helm for Enterprise only ([deployment](https://docs.composio.dev/docs/deployment.md)) | SaaS on AWS `us-east-1` ([security](https://pipedream.com/docs/privacy-and-security.md)) |
| What the agent sees | `skills`, `search`, `describe`, `call`, `execute`, `resume` ([MCP](https://executor.sh/docs/mcp)) | The tools of the enabled servers. `--tools server:tool` filters them. | Session tools for each user over MCP ([sessions](https://docs.composio.dev/docs/sessions-via-mcp.md)) | One MCP server for each app, chosen with `x-pd-app-slug` ([developers](https://pipedream.com/docs/connect/mcp/developers.md)) |
| Accounts for each person | Yes. A `user` requirement "is filled by each caller's own account" ([accounts](https://executor.sh/docs/concepts/providers-and-accounts)). Needs self-host or hosted organizations. | Not documented. One configuration for every client. | `user_id` chooses private accounts, but "is not proof of who is signed in" ([token custody](https://docs.composio.dev/docs/security/token-custody.md)) | `x-pd-external-user-id`, which whoever holds the project key sets |
| Approval of each action | Rules for each tool (`always`, `never`, or a function). `native` mode sends approval forms by MCP form elicitation during `execute`, but a direct `call` "skips a second Executor approval prompt" ([approval modes](https://executor.sh/docs/mcp/approval-modes)). Approvals are not remembered. | None. Approval is left to the client. | Can require approval for tags such as `destructiveHint` ([tool access](https://docs.composio.dev/docs/sessions/tool-access.md)) | Not found |
| Credentials | AES-256-GCM. On self-host the key is in `/app/data` next to the data unless `EXECUTOR_ENCRYPTION_KEY` is set ([credentials](https://executor.sh/docs/security/credentials)) | In the Docker Desktop VM ([FAQ](https://docs.docker.com/ai/mcp-catalog-and-toolkit/faqs/)) | AES-256-GCM, held by Composio | Encrypted with AWS KMS, held by Pipedream |
| Data sent off the host | **Analytics to the vendor's PostHog by default** in released builds. `DO_NOT_TRACK=1` or `EXECUTOR_DISABLE_ANALYTICS=1` turns them off. Tool inputs and outputs are never sent ([analytics](https://executor.sh/docs/run/usage-analytics)). Traces stay local for 7 days. | Not documented | "Tool arguments and results are stored in execution logs by default", for up to one year | "does not store or log request payloads or response bodies" for Connect ([Connect](https://pipedream.com/docs/connect/)) |
| Revocation | Unlinking keeps the account saved. "A revoked grant can return HTTP 401." | `docker mcp oauth revoke` | Not found in the pages read | "Deleting OAuth grants within Pipedream **do not** revoke Pipedream's access" |
| Fit for Skishes | **The best optional gateway.** It must run with analytics off, and as self-host with one Executor member for each Skishes person, or a separate local instance for each person. | Only for the host owner, through a local or command connection | Conflicts with the privacy rules: a vendor cloud and stored payloads | Conflicts with the privacy rules: a vendor cloud, and the key holder can act as any user |

**Notes**

- Executor's README says agents get two tools, while its MCP docs list six. I used the MCP docs.
- The self-host page names both `beta.79` and `beta.89`.
- Docker's FAQ calls its security measures "a best-effort approach".
- I did not find Pipedream's tool modes or its acquisition in the pages that I read.

**Inferred conclusion.** Skishes' direct client already does what makes these gateways
attractive: credentials stay out of the model, each person has their own connections, each tool
is granted, and each call is approved. A gateway adds breadth: a catalog, OpenAPI and GraphQL
imports, and `execute` programs. It should be a connection that a person chooses, and Skishes
should never need one.

## 4. A gateway smoke check

### 4.1 What I ran

This check used a fake gateway against the branch's client. It is
[probe-gateway.test.ts.txt](mcp-completion-probes/probe-gateway.test.ts.txt), a 2025 Streamable
HTTP server in the shape of Executor's `search` and `call`. Each bearer token is one person's
account with its own linked mailbox. A write asks for approval with `elicitation/create` on the
call's own stream before it runs, and a revoked token gets 401. Both tests passed (observed).

| Step | Result |
| --- | --- |
| G1, account separation | Alice's and Bob's `mail.search` ran as `alice@example.test` and `bob@example.test` |
| G2, approval of each underlying write | The prompt "Approve mail.send from alice@example.test?" reached the caller once, and the write ran once |
| G3, decline | `mail.delete` was declined and did not run. A call with no one to answer (no `onElicit`, as in a scheduled run) was cancelled, and nothing ran. |
| Two people at once | Each prompt reached its own caller, and each write used the caller's mailbox |
| G4, revocation | The next call on Alice's kept session failed with `McpAuthRequiredError`, and Bob's call still worked |
| G5, two agents of one person at once | Both calls shared one session, and each got its own prompt and result |
| Ledger | The writes that ran were exactly Alice's two approved sends and Bob's one approved send |

### 4.2 What the fake cannot show

- **Least privilege does not carry through a gateway.** Skishes grants `call` as a single tool.
  That one grant covers every action that the gateway can reach for that account. Skishes'
  approval card shows the arguments, so the action name is visible for `call`. For `execute`,
  the card shows a JavaScript program, which a person cannot review action by action. Least
  privilege therefore has to come from the gateway's own tool rules: Executor's approval rules
  or Docker's `--tools` filter. Skishes should present a gateway connection differently. For
  example, it could grant `search`, `describe`, and `call` but not `execute` by default, and say
  that one grant covers many actions.
- **Approval depends on the gateway.** The fake asks for approval during a write.
  [Executor's native mode](https://executor.sh/docs/mcp/approval-modes) skips a second
  prompt for direct `call`. Skishes must show the actual action and account before the
  person approves it. Test native `execute` separately because it can request input.

### 4.3 Check on a disposable host (designed, not run)

This check uses no real credentials.

1. Run the branch on a disposable host with `$V up --mcp` and turn on **Allow local MCP
   servers**. Start Executor's self-host image bound to `127.0.0.1` with `DO_NOT_TRACK=1`,
   `EXECUTOR_DISABLE_ANALYTICS=1`, and `EXECUTOR_ENCRYPTION_KEY` taken from outside the volume.
   Give it no outbound network, for example with `--network none` plus a loopback port
   mapping, if the image allows it.
2. In Executor, add a custom app (TypeScript or OpenAPI) that points to a local fake service with
   one read and one write, and a `user` requirement filled by a synthetic API key for each
   member. Set the write to `always()` and the read to `never()`. Use `native` approval mode.
3. Create two Executor members and a personal access token for each. In Skishes, two people each
   connect the gateway with their own token.
4. **Least privilege.** Grant one agent only `search`, `describe`, and `call`. Acceptance
   criteria:
   - a guessed `execute` call is refused before any request leaves the host;
   - an agent with no grant sends no MCP request.
5. **Approval of each underlying action.** Ask the agent to make the write. Acceptance criteria:
   - Skishes' approval card names the action;
   - the gateway's form reaches the person's dock;
   - the fake service logs exactly one write after both approvals and none after either decline.
6. **Account separation.** Acceptance criterion: each person's read returns their own synthetic
   key's data in the fake service's log.
7. **Revocation.** Revoke Alice's token in Executor and unlink her account. Acceptance criteria:
   - the next call fails, and no write reaches the fake service;
   - disconnecting in Skishes removes the connection's record from the secret store, which can
     be checked by listing the record names without reading their values;
   - Bob is unaffected.
8. **Privacy.** Capture the host's outbound connections during the run. Acceptance criterion: no
   connection leaves loopback.

## 5. Keeping native tools, direct MCP, and optional gateways

The layers should stay separate and in this order:

1. **Native tools.** These are Gmail, Calendar, and the planned Drive (spec "Product backlog":
   "reusing the Google OAuth client from Gmail and Calendar"). They stay first-class, with
   descriptions that Skishes writes, routing groups, and their own approvals. An MCP server for
   the same service should not replace them.
2. **Direct MCP connections.** Each person adds servers. Skishes grants each tool to each agent,
   approves each call, and stores credentials in the secret store.
3. **An optional gateway.** It is just another direct connection with a `gateway` mark that
   changes how Skishes presents it (section 4.2). Skishes never depends on one. Removing it
   leaves native tools and direct connections untouched.

Rules that keep the three layers apart:

- Aliases already include the connection, which prevents name clashes with native tools (read:
  `catalog()` in `connections.ts`). Keep that.
- When a native tool and an MCP tool cover the same service, the router's group summary should
  name the native tool first. Skishes should not silently choose between them.
- Drive should stay a native plugin on the Google OAuth client, not an MCP connection, so that
  it works in scheduled jobs under the native approval rules.

## 6. First implementation, in priority order

### Slice A: make the branch safe to merge (do first)

- Narrow the retry, drain stale sessions, and keep the repeat guard on each call (section 2.1).
  Add P1, P3, and P5 as tests.
- Resolve the `docs/decisions.md` conflict and merge with main.
- Bind the MCP OAuth callback to the signed-in person.
- Say "the outcome is unknown" for a call that ended without an answer.

**Acceptance criteria**

- P1, P3, and P5 each show one `tools/call`.
- A 404 for an expired session still opens a new session once.
- `bun run test` and `typecheck` pass on the merge.
- The verify recipe's steps 1 to 10 pass on a disposable host, with fixture counters.
- A callback with another person's `state` saves nothing.

**Risk:** an approved call that fails because of a crash now needs a second approval, so people
see more prompts. That is the intended behavior.

### Slice B: MCP groups in the tool router

- Put each connection's granted tools in a `load_tools` group (for example `mcp_<name>`) whose
  summary comes from the connection name that the person chose, not from server text.
- Keep direct calls by alias working.

**Acceptance criteria**

- An agent with grants sends zero MCP definitions until it loads the group.
- `use_tool` with an alias shows the same approval card.
- No benchmark is needed for correctness. A cost benchmark is optional and paid, so it was not
  run here.

### Slice C: gateway-aware connections

- Add a `gateway` mark that a person sets.
- Skip `execute` by default.
- Show the action and its arguments on the approval card.
- Document Executor setup with analytics off in `docs/agents.md`.

**Acceptance criteria:** the steps in section 4.3.

### Later

These follow the first use case, in rough order:

- MCP in jobs and apps;
- the `-32042` error with a fresh approval;
- step-up for more scopes;
- revocation at the server on disconnect;
- CIMD;
- inspecting a 400 before falling back to SSE.

### Unresolved decisions

1. **Unattended calls.** Can a scheduled job or an app call an MCP tool without someone there?
   Options:
   - no;
   - only tools that the person marked as safe to run unattended, with a log and a daily cap;
   - an approval card that the job waits for.

   Remote annotations such as `readOnlyHint` must not decide this. The spec says annotations
   are "untrusted unless they come from trusted servers".
2. **CIMD.** Should the project publish a fixed client metadata document, and which callback
   URLs would it list for hosts on a LAN or a tailnet?
3. **Gateway least privilege.** Should a `gateway` connection allow `execute` at all, and should
   Skishes require the gateway's own approval rules before it grants `call`?
4. **Who may connect a gateway.** One shared Executor for the household needs one member for each
   person. Alternatively, Skishes could allow a gateway only as each person's own instance.
5. **Folders for command servers.** Should the sandbox open more folders, which the branch left
   to the host owner?

## Appendix A: probe files

The files are in [mcp-completion-probes/](mcp-completion-probes/) with a `.txt` suffix, so that
`bun test` and `tsc` ignore them.

**To run them:**

1. Copy `probe-*.test.ts.txt` into `apps/server/test/` of a `feature/mcp-client` checkout and
   drop the `.txt` suffix.
2. Copy `probe-crash-server.ts.txt` and `probe-slow-server.ts.txt` into
   `apps/server/test/fixtures/` and drop the `.txt` suffix.
3. Run `bun test apps/server/test/probe-replay.test.ts apps/server/test/probe-gateway.test.ts`.

**Output on 2026-12-13 (observed):**

```text
P1 tools/call reached the server 2 time(s); error: McpClientError: The MCP server command did not complete the request. Connection closed
P2 tools/call reached the server 1 time(s); result ; error McpClientError: The MCP request timed out.
P3 tools/call reached the server 2 time(s) with ["Bearer old-token","Bearer old-token"]; outcome {"text":"done 2"}; initialize 2
P4 tools/call reached the server 1 time(s) ["call pid=11154"]; outcome {"text":"charged"}
P5 tools/call reached the server 2 time(s); outcome error McpClientError: The server did not complete the MCP request.; sessions opened 2
G5 results ["planner: mail.send ran as alice@example.test","writer: mail.send ran as alice@example.test"] prompts went to ["planner","writer"]
 7 pass
 0 fail
```

The probes "pass" because they record counts and do not assert the correct behavior. The counts
are the finding.

## Appendix B: what was not done

- No real credentials, real MCP servers, or real gateways were used. Executor and Docker were not
  installed or run.
- No model or paid benchmark was run.
- I did not run the verify recipe on a disposable host, the compiled binary's command servers, or
  Linux.
- Nothing was pushed, merged, or changed in the original worktree or in `feature/mcp-client`.
