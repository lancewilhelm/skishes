import type { AgentSummary, ConnectionSummary, MessagingPlatform } from "@staf/protocol";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import {
  createConnection,
  loadAgentConnections,
  relinkConnection,
  removeConnection,
  updateConnection,
  useAgentConnections,
} from "../store.ts";
import { confirmAction } from "../confirm.ts";

const PLATFORMS: Array<{ id: MessagingPlatform; name: string; app: string }> = [
  { id: "discord", name: "Discord", app: "bot" },
  { id: "slack", name: "Slack", app: "app" },
];

/** An agent's own Discord bot and Slack app: setup steps, linking, and settings. */
export function ConnectionsPane({ agent }: { agent: AgentSummary }) {
  const connections = useAgentConnections(agent.id);

  useEffect(() => {
    void loadAgentConnections(agent.id);
  }, [agent.id]);

  return (
    <div className="drawer-scroll tools-pane">
      <section className="tools-section">
        <div className="tools-head">
          <div>
            <h3 className="tools-section-title">Connections</h3>
            <p className="tasks-intro">
              Talk to {agent.name} in a direct message with its own Discord bot or Slack app. Nothing is connected until
              you set one up, and each bot answers only the account that you link.
            </p>
          </div>
        </div>
        {PLATFORMS.map((platform) => (
          <PlatformCard
            key={platform.id}
            agent={agent}
            platform={platform}
            connection={connections.find((c) => c.platform === platform.id) ?? null}
          />
        ))}
      </section>
    </div>
  );
}

function PlatformCard({
  agent,
  platform,
  connection,
}: {
  agent: AgentSummary;
  platform: (typeof PLATFORMS)[number];
  connection: ConnectionSummary | null;
}) {
  const [busy, setBusy] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const status = statusOf(connection);
  const run = async (action: () => Promise<boolean>) => {
    setBusy(true);
    const ok = await action();
    setBusy(false);
    return ok;
  };

  return (
    <article className="provider integration-card connection-card">
      <header>
        <div>
          <h3>{platform.name}</h3>
          <p className="provider-sub">
            {connection?.botName ? `${connection.botName} · ` : ""}
            Direct messages with {agent.name}&apos;s own {platform.name} {platform.app}
          </p>
        </div>
        <span className={`status ${status.tone}`}>{status.label}</span>
      </header>

      {connection?.error && <p className="field-note error">{connection.error}</p>}

      {connection ? (
        <>
          {connection.linkedUserId === null ? (
            <div className="connection-link">
              <p>
                Send this code to the {platform.app} in a direct message. Until then, it answers nobody.
              </p>
              <code className="connection-code" aria-label={`${platform.name} link code`}>
                {connection.linkCode}
              </code>
            </div>
          ) : (
            <p className="field-note">
              Linked to {platform.name} user <code>{connection.linkedUserId}</code>. The {platform.app} ignores
              everyone else.
            </p>
          )}

          <Switch
            label={`${platform.name} ${platform.app} is on`}
            on={connection.enabled}
            disabled={busy}
            onChange={(enabled) => void run(() => updateConnection(connection, { enabled }))}
          >
            <strong>On</strong>
            <span className="field-note">Turn it off to stop the {platform.app} and keep its settings.</span>
          </Switch>
          <Switch
            label={`Send scheduled task results to ${platform.name}`}
            on={connection.deliverScheduled}
            disabled={busy}
            onChange={(deliverScheduled) => void run(() => updateConnection(connection, { deliverScheduled }))}
          >
            <strong>Send scheduled task results here</strong>
            <span className="field-note">
              Each finished scheduled task also arrives as a direct message. Off by default.
            </span>
          </Switch>

          {replacing ? (
            <TokenForm
              platform={platform.id}
              submitLabel="Save tokens"
              busy={busy}
              onCancel={() => setReplacing(false)}
              onSubmit={async (tokens) => {
                if (await run(() => updateConnection(connection, tokens))) setReplacing(false);
              }}
            />
          ) : (
            <div className="integration-actions connection-actions">
              <button type="button" className="button" disabled={busy} onClick={() => setReplacing(true)}>
                Replace tokens
              </button>
              {connection.linkedUserId !== null && (
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={async () => {
                    const ok = await confirmAction({
                      title: `Unlink your ${platform.name} account?`,
                      body: `The ${platform.app} answers nobody until you send it the new code.`,
                      confirmLabel: "Unlink",
                      danger: true,
                    });
                    if (ok) void run(() => relinkConnection(connection));
                  }}
                >
                  Link another account
                </button>
              )}
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={async () => {
                  const ok = await confirmAction({
                    title: `Disconnect ${agent.name}'s ${platform.name} ${platform.app}?`,
                    body: "Staf forgets its tokens.",
                    confirmLabel: "Disconnect",
                    danger: true,
                  });
                  if (ok) void run(() => removeConnection(connection));
                }}
              >
                Disconnect
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <details className="integration-guide" open>
            <summary>How to create the {platform.name} {platform.app}</summary>
            {platform.id === "discord" ? <DiscordSteps agent={agent.name} /> : <SlackSteps agent={agent.name} />}
          </details>
          <TokenForm
            platform={platform.id}
            submitLabel={`Connect ${platform.name}`}
            busy={busy}
            onSubmit={(tokens) =>
              run(() =>
                createConnection(agent.id, {
                  platform: platform.id,
                  botToken: tokens.botToken ?? "",
                  ...(tokens.appToken ? { appToken: tokens.appToken } : {}),
                }),
              )
            }
          />
        </>
      )}
    </article>
  );
}

function TokenForm({
  platform,
  submitLabel,
  busy,
  onSubmit,
  onCancel,
}: {
  platform: MessagingPlatform;
  submitLabel: string;
  busy: boolean;
  onSubmit: (tokens: { botToken?: string; appToken?: string }) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const [botToken, setBotToken] = useState("");
  const [appToken, setAppToken] = useState("");
  const slack = platform === "slack";
  const ready = botToken.trim() !== "" && (!slack || appToken.trim() !== "");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    await onSubmit({ botToken: botToken.trim(), ...(slack ? { appToken: appToken.trim() } : {}) });
  };

  return (
    <form className="secret-add-form" onSubmit={(event) => void submit(event)}>
      <TokenField
        label={slack ? "Slack bot token" : "Discord bot token"}
        placeholder={slack ? "xoxb-…" : "Paste the token from the Bot page"}
        value={botToken}
        busy={busy}
        onChange={setBotToken}
      />
      {slack && (
        <TokenField label="Slack app-level token" placeholder="xapp-…" value={appToken} busy={busy} onChange={setAppToken} />
      )}
      <p className="field-note">
        Staf keeps the tokens in <code>~/.staf/secrets.json</code> on this computer.
      </p>
      <div className="proposal-actions">
        <button type="submit" className="button primary" disabled={busy || !ready}>
          {submitLabel}
        </button>
        {onCancel && (
          <button type="button" className="button" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

function TokenField(props: { label: string; placeholder: string; value: string; busy: boolean; onChange: (value: string) => void }) {
  return (
    <label className="secret-field">
      <span className="secret-field-label">{props.label}</span>
      <input
        type="password"
        value={props.value}
        placeholder={props.placeholder}
        autoComplete="off"
        spellCheck={false}
        disabled={props.busy}
        onChange={(event) => props.onChange(event.target.value)}
      />
    </label>
  );
}

export function Switch(props: {
  label: string;
  on: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
  children: ReactNode;
}) {
  return (
    <div className="connection-switch">
      <div className="connection-switch-text">{props.children}</div>
      <button
        type="button"
        role="switch"
        aria-checked={props.on}
        aria-label={props.label}
        className="task-switch"
        disabled={props.disabled}
        onClick={() => props.onChange(!props.on)}
      >
        <span className={`toggle${props.on ? " on" : ""}`} aria-hidden="true" />
      </button>
    </div>
  );
}

function statusOf(connection: ConnectionSummary | null): { label: string; tone: string } {
  if (!connection) return { label: "Not connected", tone: "neutral" };
  if (!connection.enabled) return { label: "Off", tone: "neutral" };
  if (connection.state === "error") return { label: "Needs attention", tone: "bad" };
  if (connection.state !== "connected") return { label: "Connecting", tone: "warn" };
  if (connection.linkedUserId === null) return { label: "Waiting for your code", tone: "warn" };
  return { label: "Connected", tone: "ok" };
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="link">
      {children}
    </a>
  );
}

function DiscordSteps({ agent }: { agent: string }) {
  return (
    <ol>
      <li>
        Open the <ExternalLink href="https://discord.com/developers/applications">Discord Developer Portal</ExternalLink>,
        click <strong>New Application</strong>, and name it {agent}.
      </li>
      <li>
        On the <strong>Bot</strong> page, click <strong>Reset Token</strong> and copy the token. Leave the privileged
        intents off. Staf reads only direct messages, which do not need them.
      </li>
      <li>
        On the <strong>Installation</strong> page, keep <strong>Guild Install</strong>, add the scopes{" "}
        <code>bot</code> and <code>applications.commands</code>, and open the install link to add the bot to a server
        that you are in. A private server of your own works.
      </li>
      <li>Paste the token below and click <strong>Connect Discord</strong>.</li>
      <li>
        In Discord, open the bot from the server&apos;s member list, click <strong>Message</strong>, and send it the code
        that Staf shows here. Then talk to {agent} in that direct message. Type <code>/new</code> to start a fresh
        conversation, or reply to an earlier answer to continue it.
      </li>
    </ol>
  );
}

function SlackSteps({ agent }: { agent: string }) {
  return (
    <ol>
      <li>
        Open <ExternalLink href="https://api.slack.com/apps">Slack apps</ExternalLink>, click{" "}
        <strong>Create New App → From scratch</strong>, name it {agent}, and pick your workspace.
      </li>
      <li>
        Under <strong>Socket Mode</strong>, turn on <strong>Enable Socket Mode</strong> and create an app-level token with
        the <code>connections:write</code> scope. Copy it (it starts with <code>xapp-</code>).
      </li>
      <li>
        Under <strong>OAuth &amp; Permissions → Bot Token Scopes</strong>, add <code>chat:write</code>,{" "}
        <code>im:history</code>, <code>im:write</code>, and <code>files:read</code>.
      </li>
      <li>
        Under <strong>Event Subscriptions</strong>, turn events on and subscribe to the bot event <code>message.im</code>.
        Socket Mode needs no request URL.
      </li>
      <li>
        Under <strong>Interactivity &amp; Shortcuts</strong>, turn interactivity on, so that the Approve and Reject buttons
        work.
      </li>
      <li>
        Under <strong>App Home</strong>, turn on the <strong>Messages Tab</strong> and check{" "}
        <strong>Allow users to send Slash commands and messages from the messages tab</strong>.
      </li>
      <li>
        Click <strong>Install App</strong>, install it to the workspace, and copy the <strong>Bot User OAuth Token</strong>{" "}
        (it starts with <code>xoxb-</code>).
      </li>
      <li>Paste both tokens below and click <strong>Connect Slack</strong>.</li>
      <li>
        In Slack, open the app under <strong>Apps</strong>, and send it the code that Staf shows here. A new message
        starts a new conversation, and a reply in its thread continues it.
      </li>
    </ol>
  );
}
