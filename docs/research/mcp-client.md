# MCP client implementation plan

The first release starts with a person who asks an agent to connect one HTTP MCP server,
chooses a tool for that agent, and approves a call in chat. Use the same Skishes
permissions, approval card, and activity in both tool modes.

## Who controls access

| Record | Who controls it | What it stores |
| --- | --- | --- |
| Host setting | Host owner | Whether MCP is available on this host. |
| Person setting | Host owner | Whether this person can set up and use MCP connections. |
| Account connection | Each enabled person | The endpoint URL, display name, credential reference, and the last discovered tools for that account. |
| Agent grant | The person who owns the agent | The agent ID, account connection ID, and explicitly selected tool names and schemas. |

The host owner turns MCP on or off in **Settings → Integrations** and allows each person
to use it in **Settings → People**. Start with both settings off. When both are on,
the person can enter a server URL, connect their account, and test it from **Integrations**.
The person chooses individual tools from an agent's **Tools** tab. New connections
start with zero grants.

Turning off either setting blocks new connections, refreshes, and tool calls for the
people affected. Skishes keeps saved connections and grants so that people can resume
when access returns. People can remove their saved connections while MCP is off.

For example, Alice and Bob can connect separate accounts to the same issue tracker.
Alice can give her planning agent access to search issues while her writing agent has
zero tools from that server. Bob's credentials and available tools belong to his
connection. First-release credentials are individual tokens, or an anonymous connection
when the endpoint supports it. Shared service credentials need a separate product decision.

## Set up a connection in chat

A person can ask an agent to connect a service and tell it what they want to do with
that service. The agent helps find the MCP URL or asks for the missing details. It opens
a Skishes setup card that shows the endpoint and, when required, a private field for a token.
The person confirms the connection in the card. Skishes tests it, discovers the tools, and
saves the connection after the test succeeds. The agent can suggest relevant tools.
The person chooses which ones to grant and can make their first call in the same chat.

Follow Skishes' existing [Google setup in chat](../agents.md#google-calendar). Use the
agent's **Integration setup** permission and the same host service that **Integrations**
uses. Bind the setup card to the person and endpoint. Skishes reads the private field.
The agent receives connection status and tool names. Only the person can confirm the
connection or grant access to tools. The host checks both MCP access settings again
at confirmation and before sending credentials.

## Where the tool call goes

[`SkishesTools.forTurn`](../../apps/server/src/skishes-tools.ts) gives the model loop a list
and a call function. The Tools as commands experiment uses that same pair through a
Unix socket for `skishes tool list`, `skishes tool help`, and `skishes tool <name>`.
The host uses the authenticated run's person and agent to resolve each call. The model
supplies the tool name and arguments.

- Give each tool a stable, provider-safe alias that includes the server's identity.
  Map it to the original MCP tool name. Two servers can then both offer `search`.
- Discover tools during connection or refresh and keep a catalog for each person's
  account. Use the saved catalog when building a model request. Review new tools and
  changed schemas before granting them. Invalidate the catalog and affected grants
  when the endpoint identity or authenticated account changes.
- For the first release, require approval for each call. Show the server, tool, and
  relevant arguments in Skishes' existing approval card. Treat server descriptions,
  results, and labels such as `readOnlyHint` as untrusted. Keep remote annotations
  out of Skishes' read-only execution classification. Recheck both settings, the grant,
  and the connection after approval and before sending arguments.
- Start with direct Skishes chats. Check both the run trigger and the thread source.
  Messaging connections also use the default `chat` trigger. Scheduled turns,
  scripts, relayed chats, and agent-to-agent calls need their own authorization and
  approval design before they can use remote tools.
- Attach credentials inside the host after the access check. Keep connections and
  any remote session state scoped to the person and account connection. Use bounded
  discovery and calls. A timeout can leave the remote outcome unknown, so require a
  fresh approval before making another attempt.
- Accept publicly reachable HTTPS endpoints in the first release. Apply that rule
  to the actual connection and each redirect before sending credentials. Private
  network endpoints need a separate host policy. The integration grant authorizes
  host-side access to the MCP server. An agent's command networking setting governs
  its own processes.

Skishes' inbound [`/api/mcp` service](../../apps/server/src/mcp/server.ts) uses a scoped run
token for script calls. Outbound requests use the person's credential. Both the native
model tool and the experimental command reach the same dispatcher. In the experiment,
Skishes' short tool index can include the granted MCP aliases, and `skishes tool help` can
retrieve the schema on demand. MCP support can ship even if Skishes keeps standard tool
calling as the default.

## Implementation and verification

Transport, person-scoped connections, and guided setup can land together.
Tools as commands uses the same tool dispatcher. See the [verification recipe](../../.claude/skills/verify-skishes/features/mcp-client.md)
for the browser journey.

### MCP transport and fixture

- [ ] Add a small wrapper under `apps/server/src/mcp/` and a local fixture under
  `apps/server/test/`. The official `@modelcontextprotocol/client` is the candidate.
  Verify the compiled Skishes binary and measure the dependency's build impact before
  adopting it. Keep the SDK's types inside the server.
- [ ] Prove discovery and execution over Streamable HTTP with both protocol revisions.
  Cover pagination, JSON and SSE responses, protocol and tool errors, timeout, and
  result limits. Map text and structured results into Skishes' existing tool result.
  Describe unsupported result types without fetching embedded links or resources.
- [ ] Use fixture counters to confirm that one approved call makes one `tools/call`
  request and that a timeout, expired session, or authentication failure never
  silently replays it. The build and stock chat must still run on a disposable host.

### Personal connections and agent grants

- [ ] Add the two owner settings and person-scoped connection routes in `http.ts`.
  Store connection metadata in `store.ts` and keep token values in the host secret
  store. Add grants in the agent settings model, outside the edits that agents can
  make through `self_profile` or `manage_agents`. Wire `skishes-tools.ts` to the transport
  and approval service. Update **Integrations**, **People**, **Tools**, and the Skishes
  guides.
- [ ] With MCP enabled on a disposable host, confirm that an allowed member can add a
  server and that a disallowed member cannot connect or refresh through the API.
  Turn off each setting with an approval card open and verify zero outbound calls
  after approval. Confirm that the host switch applies to every person, the person
  switch applies to that person, and re-enabling access restores the saved grants.
- [ ] On a disposable host, create two people with separate fixture accounts and
  two agents for one person. Verify that only the granted agent lists the tool, that
  the other person gets their own account's result, and that a denied or guessed call
  reaches no remote tool. Confirm that a grant revoked while the approval card is
  open blocks the call. Cover disconnect, credential rotation, and endpoint changes.
- [ ] Confirm that inbound script calls and delegated or scheduled runs cannot use
  the external grant. Check that the credential stays out of API replies, activity,
  model input, and the sandbox. Document the existing trust assumption for full host
  shell access, which runs under Skishes' OS user.
- [ ] Capture the stock chat request and fixture traffic on `main` first. An agent
  with zero grants must still send zero MCP requests and zero MCP definitions.
  Model rounds must add zero discovery requests. Have the host owner and a member
  review the setup and approval flow before merging.

### Guided setup in chat

- [ ] Add a setup action under the existing `integration_setup` permission. Reuse
  the connection service used by Settings and the private input for secrets. Show
  the proposed endpoint before connecting. Let the person grant tools through the
  same permission check as the agent's **Tools** tab.
- [ ] On a disposable host, ask an enabled agent to connect an authenticated fixture
  server. Confirm the URL, enter a token in the private field, grant one tool, and
  approve its first call. Check that the connection appears in **Integrations** and
  that the token stays out of the conversation, model input, and tool output.
- [ ] Test a rejected setup card, a failed connection, and a host or person switch
  turned off while setup is open. Confirm that a cancelled or failed setup leaves
  zero saved connections and grants. Verify through fixture counters that requests
  begin only after confirmation and that normal turns make zero discovery requests.

### Tools as commands verification

- [ ] Use the same fixture account and grant in both modes. Complete setup in chat.
  Run list, help, and a call in command mode. Approve and reject calls in both modes.
  Check that the calls have the same results, activity, and denial behavior. Run
  these checks against the current standard-mode path first.
- [ ] Capture the model requests. Command mode must attach zero MCP function schemas
  to the request and still let the agent retrieve a granted tool's schema on demand.
  Reuse the existing bridge and CLI. Update either one only if the parity tests show
  a gap.

## Prototype evidence and later work

A local Bun probe used `@modelcontextprotocol/client` 2.5.0 with two fixture servers.
The client negotiated the 2026-07-28 protocol and fell back to a session-based 2025
server. Two synthetic bearer tokens produced separate account results from the same
endpoint. The single-tool worktree's actual Unix socket and `skishes tool` commands
returned the same result as a direct call to the sample dispatcher. Revoking the
sample grant stopped both paths before a request reached the fixture. Skishes' real
account isolation, approvals, and compiled build still need the checks above.

OAuth is the next option when the first target service needs interactive sign-in.
Local `stdio` servers need a host-owner installation and an execution policy because
Skishes would launch a process. Resources, prompts, and unattended tool calls can land
after the first use case establishes which of those features people need.

See the MCP specifications for [tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools),
[transports](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports), and
[authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization).
The SDK documents [version negotiation](https://ts.sdk.modelcontextprotocol.io/v2/protocol-versions.html).
