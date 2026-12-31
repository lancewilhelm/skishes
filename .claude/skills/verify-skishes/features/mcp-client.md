# MCP servers

Feature ID `mcp-client`. Start with `$V up --mcp`. This starts Skishes with two MCP server
fixtures. Skishes maps only `https://mcp-fixture.example/mcp` (bearer tokens) and
`https://mcp-oauth.example/mcp` (OAuth) to them in this run.
Run `$V up --real --mcp` to test model tool selection with a verification sign-in.

1. Open **Settings → Access** and turn on **Enable MCP for this host**. Check
   that your account still needs access. Open **People** and turn on MCP for **Owner**.
2. In fake mode, send `fake mcp mcp_connect {"name":"Account fixture","endpoint":"https://mcp-fixture.example/mcp"}`.
   In real mode, ask the agent to connect that server and open the private setup card.
   Check the destination. Confirm that `evidence/mcp-requests.jsonl` is empty before
   clicking **Connect**. Enter the synthetic token `fixture-alice-token` in the card.
3. Confirm that the response lists `current_account` and that **Settings → MCP servers** shows
   the connection. Ask the agent to grant that tool in real mode. In fake mode, read
   the connection ID from `/api/integrations/mcp` and send
   `fake mcp mcp_grant_tools {"connectionId":"<id>","tools":["current_account"]}`.
   Approve the grant. Under the agent's **Tools**, the connection's collapsed row
   says **1 of 1 on** and **Asks before each call**. Open it and confirm the tool is selected.
4. Ask the agent which account is connected. In fake mode, read the tool alias from
   the connection and send `fake mcp <alias> {}`. Approve the call. The reply and
   fixture log should identify Alice, with one `tools/call` recorded. Run `$V cli threads`
   to confirm that the conversation is visible from the CLI.
5. Ask for the same call again. With the card open, turn off MCP for the person or
   host, return to the card, and approve it. The fixture log should record no new tool
   call. Re-enable access and check that the connection and selected tools are still there.

6. **OAuth.** In **MCP servers**, click **Add MCP server**, enter `https://mcp-oauth.example/mcp`
   with no token, and click **Connect server**. The form shows **Sign in to <name>**. A browser
   cannot open the fixture's sign-in page, so play it: read the link's `href` with
   `$V browser eval 'document.querySelector("a.button.primary").href'`, then request
   `<approve page><encoded href>` with curl, where the approve page is the last line of
   `evidence/mcp-oauth-approve.txt`. It redirects to Skishes' callback. Request that URL with
   curl too. The open Settings page then shows the connection with **Signed in with OAuth**.
   Click **Sign in again** and repeat with the link that appears. The connection and its
   grants stay. A `restart` restarts the fixture, which forgets its clients and tokens, so do
   this before any restart. In chat, `fake mcp mcp_connect {"name":"Chat OAuth","endpoint":"https://mcp-oauth.example/mcp"}`
   with an empty token returns `sign_in_required` and the link.

7. **Local servers and headers.** Run a small MCP server on `127.0.0.1` that requires an
   `X-API-Key` header (any port; endpoints other than the two fixtures use the real client).
   Add it with that header while **Allow local MCP servers** is off: the form says to enter an
   HTTPS URL. Turn the switch on and connect again. The connection shows
   `Headers: X-API-Key`, and the server log shows the key on every request. Grant the tool,
   send `fake mcp <alias> {}` in a new thread, and approve the call.

8. **Sessions, images, and SSE.** Add a tool to the local server that returns an `image`
   item, and run a second local server that speaks only the 2024 HTTP+SSE transport (a GET
   stream that sends an `endpoint` event, and 405 for POST). Connect both. The SSE one shows
   **Older SSE transport**. Call its tool twice: the server log shows one new GET stream for
   both calls. Call the image tool: the reply shows the picture as an attachment.

9. **Command servers.** In **MCP servers**, open **Add MCP server**: with **Allow command MCP
   servers** (in **Access**) off, the form has no **Command** choice. Turn the switch on, choose **Command**,
   and add `npx` with the arguments `-y` and `@modelcontextprotocol/server-everything`
   (Homebrew's `npx` is readable in the sandbox; one in your home folder is not). The row shows
   **Runs as a command** and its tools, and setup leaves no process behind. Grant `get-sum`,
   call it in a new thread, and approve: the reply has the sum, and `ps` shows one
   `server-everything` process under the host. A second call uses the same process. Turning the
   switch off stops it, and **Disconnect** removes `home/people/default/mcp/<id>`. A command
   that the sandbox cannot run fails with its error output and a hint about readable folders.

10. **Requests for input.** A command server always runs in the sandbox, which cannot read the
    repo, so the fixture writes itself into the server's own folder. Add it through the API,
    as `stdioFixture` in `apps/server/test/mcp-connections.test.ts` does: command `bun` (its
    full path), arguments `-e` and
    `require("fs").writeFileSync("server.ts", process.env.FIXTURE_SOURCE); await import(require("path").resolve("server.ts"))`,
    and the variable `FIXTURE_SOURCE` set to the contents of
    `apps/server/test/fixtures/mcp-stdio-server.ts`. Grant `sign_up` and `open_page`. Call `sign_up` in a new
    thread and approve it: four questions dock on the message box (Email, Plan, Seats,
    Newsletter). Type a bad email, choose **Pro**, type `3`, and skip Newsletter. The dock asks
    again for the email only. Type a real address: the reply shows `accept` with
    `plan: "pro"`, `seats: 3`, `newsletter: false`, and the email. Call `open_page`: the card
    shows **Open accounts.example** with **Done** and **Decline**. **Decline** returns `decline`.

11. **One delivery for each approval.** Start the counter server:
    `COUNTER_LOG=$SKISHES_VERIFY_RUN/evidence/mcp-client/counter.jsonl PORT=48711 bun .claude/skills/verify-skishes/scripts/mcp-counter.ts`.
    With **Allow local MCP servers** on, add `http://127.0.0.1:48711/mcp` as "Billing" and
    grant `charge` and `drop` on the agent's **Tools** tab, in the **Billing** group. In a new thread, send
    `fake mcp <charge alias> {"amount":5}`. Before you approve, the log has no `tools/call`, and
    the card shows **Connection**, **Tool**, and **Arguments**. After you approve, it has exactly
    one. Send `fake mcp <drop alias> {}` and approve: the log has one `drop` call, and after
    about a minute (the quiet limit) the reply says **Outcome unknown**. Send the same `drop`
    call again: the card warns that an earlier attempt may have run. **Reject** it, and the
    log still has one `drop` call.
12. **A command server that stops mid-call.** Add `apps/server/test/fixtures/mcp-stdio-charge.ts`
    through the API, the way that step 10 adds its fixture, with the variables
    `CHARGE_MODE=crash` and `CHARGE_LOG=charge.log`. Grant `charge`, call it, and approve: the
    reply says **Outcome unknown**, and `home/people/default/mcp/<id>/charge.log` has one line.
    The next card for the same call shows the warning. After you reject it, the log still has
    one line, and `ps` shows no process from the server.
13. **OAuth sign-in for another person.** Run this last, because it sets a password. Set the
    owner's password on the **You page**, and create a second person, Bob, through the
    API. Start an OAuth sign-in as the owner (step 6) and keep the callback URL. Sign in as Bob
    with curl and request the callback: it answers "started by someone else", and Bob's
    connections stay empty. Requesting it again as the owner answers "expired or already used",
    and a callback with no Skishes session asks the browser to sign in to Skishes. Start
    again as the owner and finish in the signed-in browser: the connection is saved.
14. **Restored copy.** Write `home/restored.json` (see `writeRestoredMarker` in `apps/server/src/restored.ts`)
    and `restart`. `/api/integrations/mcp` reports `held: true`, a refresh answers 403,
    **MCP servers** says that the copy contacts no MCP server, and the counter log gets no
    new request.

15. **A server that the agent writes.** With **Allow command MCP servers** on, copy
    `apps/server/test/fixtures/mcp-stdio-agent-server.ts` to
    `home/people/default/agents/default/workspace/service-mcp/server.ts`, and write
    `Hello from the copy.` to `greeting.txt` beside it. Send
    `fake mcp mcp_add_server {"name":"Service","command":"<bun's real path>","args":["server.ts"],"folder":"service-mcp","env":[{"name":"SERVICE_KEY","label":"Service key"}]}`
    (`bun -p process.execPath` prints the path, which the sandbox can read). The **Install
    Service** card shows the command, `You enter next: SERVICE_KEY`, the scan, and both files,
    which open to show their text. **Approve** opens **Keys for Service**. Enter a made-up key
    and click **Connect**. The reply lists the connection with the `whoami` tool, Settings shows
    `SERVICE_KEY=[hidden]` under **Error output**, and `home/people/default/mcp/<id>/` holds the
    two files. Grant `whoami` and call it: the reply says `The key is [hidden].`, and the page
    text never contains the key.
16. **Tools that run without asking.** Add `apps/server/test/fixtures/mcp-stdio-server.ts` the
    same way (folder `stdio-mcp`, no variables), and propose `pid` and `sign_up` with
    `mcp_grant_tools`. The grant card has **Always allow** with an info icon (`What "Always
    allow" allows`), whose popup shows the description on hover or tap. Approve normally, then
    call `pid`. The call card has **Always allow** and **Allow all Stdio tools**, each with its
    own info popup. Click **Always allow**, then call `pid` again: the reply comes with no card. In the Skish's settings, open the connection's group under **MCP tools**. It shows **Run
    without asking** checked under `pid`. Clearing it and **Run both without asking** change
    `GET /api/agents/default/mcp`'s `alwaysAllowed`. For memory, run a scheduled task whose prompt
    ends with `fake memory {...}`, open **Memory** from the Skish's settings, check the info
    popup beside **Always allow** on the proposal, and click **Always allow**. **Save memory without asking** is
    now checked, `agent.json` has `"autoSave": true`, and the next run saves the entry with no
    proposal.

Routing through `load_tools` needs a model that loads tools, so the fake cannot show it. In
real mode, grant tools from two connections and check that the request lists one
`mcp_<name>` group for each connection, and that `use_tool` on a loaded tool still shows the
approval card.

Save before-and-after accessibility snapshots for setup, grant, and call under
`$SKISHES_VERIFY_RUN/evidence/mcp-client/`. Run `$V down` when finished. It preserves
the fixture request log, which contains method names and synthetic account names.
