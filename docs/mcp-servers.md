# Connecting MCP servers

MCP servers provide tools that your agents can use to work with other services, such as an
issue tracker, a notes app, or a calendar. This guide covers how to connect a server, give
its tools to an agent, and what Skishes does to keep each call under your control.

## Before you start

The host owner turns on **Enable MCP for this host** in **Settings → Access** and
turns on **MCP access** for your account in **Settings → People**. Both start off.

Skishes contacts only the servers that you connect. It sends nothing to an MCP server until
you add one, and after that only when you refresh the connection or approve a call. See
[What leaves the host](#what-leaves-the-host).

## Connect a server

Ask your agent in Skishes chat. For example, say "Connect my issue tracker at this MCP URL
so you can search tickets." Confirm the address in the setup card, and enter a bearer token
in its private field if the server needs one. Skishes tests the connection and lists the
tools that the server offers. You can also connect, refresh, or disconnect a server in
**Settings → MCP servers**.

### Servers that sign in with OAuth

Many hosted servers use OAuth instead of a token. Leave the token empty, and Skishes opens
the server's sign-in page: Settings shows a **Sign in** button, and in chat the agent gives
you the link. Skishes saves the connection when you finish signing in.

- **Finish in a browser where you are signed in to Skishes as yourself.** The sign-in belongs
  to the person who started it. If someone else opens your link, or a browser that is not
  signed in to Skishes finishes it, Skishes saves nothing and the link stops working. Start
  again from your own account.
- The link works once and expires after 10 minutes. A restart of Skishes cancels it.
- Skishes registers itself with the server automatically. If the server does not allow that,
  click **Use my own OAuth client** and enter the client ID (and secret, if any) that you
  registered with the server, with the callback URL
  `<your Skishes address>/api/integrations/mcp/oauth/callback`.
- Skishes refreshes the access token on its own. If the server revokes the sign-in, the
  connection shows **Sign-in needed**. Click **Sign in again**, and your grants stay.

### Servers that want a header

Some servers want an API key in a header such as `X-API-Key` instead of a bearer token. Click
**Add a custom header** in the form. You can add up to eight headers. Skishes stores their
values like tokens and shows only the header names.

### Servers on this computer or your network

To connect a server on the host, your local network, or Tailscale (for example
`http://127.0.0.1:8080/mcp` or `http://192.168.1.20:3000/mcp`), the host owner first turns on
**Allow local MCP servers** in **Settings → Access**. Plain HTTP is accepted only for
those addresses. Turning the setting off stops every local connection until it is on again.

### Servers that run as a command

Some servers run as a command instead of at a URL, for example `npx -y @scope/server` or
`uvx some-server`. The host owner first turns on **Allow command MCP servers** in
**Settings → Access**. Then click **Add MCP server**, choose **Command**, and enter the
command, one argument per line, and any environment variables that the server needs, such as
an API key. Skishes stores the variable values like tokens and shows only their names.

The server runs in the same sandbox as your agents' commands, with its own folder, and reaches
the network through Skishes' proxy. By default it can read only system folders, such as
`/usr` and `/opt/homebrew`, and its own folder. When the host owner adds a command server, they
can also list up to 20 extra read-only folders that the server may read (but not change); other
household members and agent-proposed servers cannot add folder grants. A command server always
runs in the sandbox, even when one of your agents has host access, because every agent that you
grant its tools to shares it. To run a server that you wrote and that needs write access or
more of the computer, serve it over HTTP on the host and add it as a local server.

Skishes starts the process for the first tool call and stops it, with any process that it
started, after five idle minutes or when you disconnect, which also removes its folder. If the
server writes errors, Settings shows them under **Error output**.

### Servers that your agent writes

When a service has no MCP server that you can use, your agent can write one. Ask it, for
example, "Connect my Spotify so that you can see my top artists." The host owner must have
turned on **Allow command MCP servers**, and the agent needs **Integration setup**.

1. The agent writes a small server in a folder in its workspace and asks Skishes to install
   it. It can also name a package that `npx` or `uvx` runs instead.
2. A card shows the command, the text of every file, and Skishes' scan of the files. Read
   the code before you approve it. Skishes installs the copy that you read, even if the
   agent changes its folder afterward.
3. If the server needs keys, such as a client ID and secret, a private card asks for them.
   Only the server can read them. Skishes hides them in anything that the server prints or
   returns, but it cannot catch a key that the code disguises, so check what the code does
   with them.
4. Skishes starts the server in the sandbox and lists its tools. The agent then asks you to
   grant the tools that it needs, and you approve each call as usual, or allow the tools that
   you trust (see [Stop asking for a tool](#stop-asking-for-a-tool)).

A server that signs in to a service, such as Spotify, asks you through Skishes during a
call: first a card with a link to the sign-in page, then a question for the code that the
page returns. The server keeps its tokens in its own folder.

To change a server, remove it under **Settings → MCP servers** and ask the agent to add it
again. This also removes anything that the server saved, so you sign in to the service
again.

## Give tools to an agent

New connections start with no tools granted. Choose tools for each agent in its **Tools**
tab, where each connection is a group that you open, or ask that agent to propose a grant in chat and approve it. Each agent sees only the
tools that you granted it, from your own connections. Another person's connection to the same
server is theirs, with their own account and grants.

An agent sees one line for each of your connections that it has tools from, named after the
connection, and loads that connection's tools when it needs them. Many connections therefore
cost little in each request. Loading a connection's tools sends nothing to the server.

Skishes asks you to approve each call. The approval card shows the connection, the tool, and
the arguments that will be sent. Adding servers and granting tools work only in direct Skishes
chats, where you are present. Once granted, MCP tools work in direct chats, your own Discord
and Slack bot threads, and scheduled runs. Scheduled workspace scripts and messages between
agents cannot use MCP tools.

### Stop asking for a tool

A tool that you trust can run without a card for each call. The call card has two more
buttons. Hover over, or tap, the info icon beside each one to read what it would allow:

- **Always allow** lets the agent run that one tool in your chats and scheduled tasks without asking.
- **Allow all <server> tools** covers every tool from that connection that you have granted the
  agent so far. It appears when the agent has other granted tools there that still ask.

The card that grants tools has **Always allow** as well, which grants the tools and stops
asking for them. In the
agent's **Tools** tab, each granted tool has **Run without asking**, and each connection has a
link that turns it on or off for all of its granted tools. While a connection's group is
closed, its row still says how many of its tools run without asking.

An allowed tool runs with any arguments that the agent chooses, including a tool that changes
things, such as one that sends, buys, or deletes. So allow the tools whose worst call you can
live with, and keep the others asking. Skishes still asks first in these cases:

- **The tool changed.** A refresh that changes a tool's definition removes its grant, and a new
  grant asks first.
- **An earlier call may have run.** After a call whose outcome is unknown, the next call of that
  tool in the conversation—or in any later run of the same scheduled task—shows a card with the warning.
- **A tool that you grant later.** Allowing all of a server's tools covers the tools granted at
  that time.

The step for an allowed call says that the agent ran it without asking. A server's requests for
input, such as a sign-in page, still show their cards.

When a tool's definition changes, Skishes removes its grant. Refresh the connection and review
the tool before granting it again. To replace a token or server URL, disconnect and reconnect,
so that you can review the grants for the new connection.

## When a call gets no answer

Skishes sends each approved call to the server at most once. Sometimes a call reaches the
server and no answer comes back: a command server stops partway through, the connection
drops, the call times out, or you stop the turn. The server may have done the work anyway,
so Skishes does not send the call again on its own. The agent is told that the outcome is
unknown and that it should tell you.

If the agent asks to run the same tool again in that conversation, or in a later run of the same
scheduled task, the approval card says
that an earlier attempt reached the server and may have run, even after Skishes restarts.
Approve it only if running it
twice is safe, such as a search. Check the service first for anything that changes data,
such as a payment or a sent message.

Skishes does try once more by itself in two cases where the call did not run: when the server
says that the session expired before it read the call, and when the connection was already
closed before the call left. A server that answers with an error, such as "Ticket 42 is
already closed", gets the call once, and the agent sees the server's error.

## Requests for input during a call

Some servers ask you for more during a call, such as an account detail or a sign-in step. A
form shows up as questions above your message box: choose an option or type the answer.
Skishes checks each answer and asks again if one does not fit, such as an email address
without an `@`. Skip every question to decline. When a server asks you to open a page, the
card shows an **Open** link for the page's address. Open it, finish there, and click **Done**,
or click **Decline**. Your answers go only to that server. Stopping the turn cancels the
request.

## What a call can return

Images, audio, and files that a tool returns appear as attachments on the agent's reply, up
to eight files and 20 MB. A tool call may run for up to 10 minutes while the server reports
progress, and for a minute without progress. Skishes supports servers that use Streamable
HTTP, the older HTTP+SSE transport (Settings marks those **Older SSE transport**), or a command.

## Pauses and restored copies

If the owner pauses MCP, your saved connections and grants are available when access returns.
A restored copy of a host contacts no MCP server until the owner activates it, because the host
that it was copied from may still use the same sign-ins. Then the saved connections work again.

## Gateways

**Planned.** Skishes does not support MCP gateways yet. A gateway, such as Executor, is one
server that holds several of your accounts. If you connect one, Skishes treats it like any
other server, and the approval card cannot tell you which account behind the gateway a call
will use. Do not grant a gateway tool that runs code or chains other tools, such as
`execute`, because one approval would cover every action that the code takes. Executor's own
analytics, update check, and hosted catalog also send requests from your network.

## What leaves the host

Skishes connects only to the MCP servers that people in the household configured, and only
after a person acts: adding or refreshing a connection, signing in, approving a call, or
answering a server's question during a call. For OAuth, it also contacts the authorization
server that the MCP server names, to sign in and to refresh tokens. A command server reaches
the network only through Skishes' proxy, with the same rules as an agent's commands.

Skishes stores tokens, header values, and command variables with your account in its local
secret store, and keeps them out of the model, your agents' folders, and their commands. An
agent that can use everything on the host can read that store only if the host owner turned off
**Block Skishes' own data** for it, or gave it host access before that setting existed.
