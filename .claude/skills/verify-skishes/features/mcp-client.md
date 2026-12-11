# MCP servers

Feature ID `mcp-client`. Start with `$V up --mcp`. This starts Skishes with an MCP server
fixture. Skishes maps only `https://mcp-fixture.example/mcp` to the fixture in this run.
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

Save before-and-after accessibility snapshots for setup, grant, and call under
`$SKISHES_VERIFY_RUN/evidence/mcp-client/`. Run `$V down` when finished. It preserves
the fixture request log, which contains method names and synthetic account names.
