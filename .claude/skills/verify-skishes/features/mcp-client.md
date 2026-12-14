# MCP servers

Feature ID `mcp-client`. Start with `$V up --mcp`. This starts Skishes with two MCP server
fixtures. Skishes maps only `https://mcp-fixture.example/mcp` (bearer tokens) and
`https://mcp-oauth.example/mcp` (OAuth) to them in this run.
Run `$V up --real --mcp` to test model tool selection with a verification sign-in.

1. Open **Settings → Integrations** and turn on **Enable MCP for this host**. Check
   that your account still needs access. Open **People** and turn on MCP for **Owner**.
2. In fake mode, send `fake mcp mcp_connect {"name":"Account fixture","endpoint":"https://mcp-fixture.example/mcp"}`.
   In real mode, ask the agent to connect that server and open the private setup card.
   Check the destination. Confirm that `evidence/mcp-requests.jsonl` is empty before
   clicking **Connect**. Enter the synthetic token `fixture-alice-token` in the card.
3. Confirm that the response lists `current_account` and that **Integrations** shows
   the connection. Ask the agent to grant that tool in real mode. In fake mode, read
   the connection ID from `/api/integrations/mcp` and send
   `fake mcp mcp_grant_tools {"connectionId":"<id>","tools":["current_account"]}`.
   Approve the grant. Confirm the tool is selected under the agent's **Tools**.
4. Ask the agent which account is connected. In fake mode, read the tool alias from
   the connection and send `fake mcp <alias> {}`. Approve the call. The reply and
   fixture log should identify Alice, with one `tools/call` recorded. Run `$V cli threads`
   to confirm that the conversation is visible from the CLI.
5. Ask for the same call again. With the card open, turn off MCP for the person or
   host, return to the card, and approve it. The fixture log should record no new tool
   call. Re-enable access and check that the connection and selected tools are still there.

6. **OAuth.** In **Integrations**, click **Add MCP server**, enter `https://mcp-oauth.example/mcp`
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

9. **Command servers.** In **Integrations**, open **Add MCP server**: with **Allow command MCP
   servers** off, the form has no **Command** choice. Turn the switch on, choose **Command**,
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

Save before-and-after accessibility snapshots for setup, grant, and call under
`$SKISHES_VERIFY_RUN/evidence/mcp-client/`. Run `$V down` when finished. It preserves
the fixture request log, which contains method names and synthetic account names.
