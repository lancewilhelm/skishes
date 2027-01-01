import { type AgentSummary, type ConnectionSummary, MAX_SHARED_CHANNELS, type MessagingPlatform } from "@skishes/protocol";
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
import { Icon } from "./Icon.tsx";
import { Switch } from "./Switch.tsx";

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
    <div className="drawer-scroll">
      {PLATFORMS.map((platform) => (
        <PlatformCard
          key={platform.id}
          agent={agent}
          platform={platform}
          connection={connections.find((c) => c.platform === platform.id) ?? null}
        />
      ))}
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
    <details className="provider connection-card">
      <summary>
        <span className="connection-card-name">{platform.name}</span>
        <span className={`status ${status.tone}`}>{status.label}</span>
        <Icon name="chevron" size={16} />
      </summary>

      <div className="integration-card connection-card-body">
        {connection?.botName && <p className="provider-sub">{connection.botName}</p>}
        {connection?.error && <p className="field-note error">{connection.error}</p>}

        {connection ? (
          <>
            {connection.linkedUserId === null ? (
              <div className="connection-link">
                <p>
                  Send this code to the {platform.app} in a direct message.
                </p>
                <code className="connection-code" aria-label={`${platform.name} link code`}>
                  {connection.linkCode}
                </code>
              </div>
            ) : (
              <p className="field-note">
                Linked to {platform.name} user <code>{connection.linkedUserId}</code>
              </p>
            )}

            <Switch
              label={`${platform.name} ${platform.app} is on`}
              on={connection.enabled}
              disabled={busy}
              onChange={(enabled) => void run(() => updateConnection(connection, { enabled }))}
            >
              <strong>On</strong>
            </Switch>
            <Switch
              label={`Send scheduled task results to ${platform.name}`}
              on={connection.deliverScheduled}
              disabled={busy}
              onChange={(deliverScheduled) => void run(() => updateConnection(connection, { deliverScheduled }))}
            >
              <strong>Send scheduled task results here</strong>
            </Switch>
            <SharedChannels
              key={connection.allowedChannelIds.join()}
              agent={agent.name}
              platform={platform}
              connection={connection}
              busy={busy}
              onSave={(patch) => run(() => updateConnection(connection, patch))}
            />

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
                      body: "Skishes forgets its tokens.",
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
            <details className="integration-guide">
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
      </div>
    </details>
  );
}

/** The server channels where anyone may talk to the bot, and whether they have to mention it. */
function SharedChannels({
  agent,
  platform,
  connection,
  busy,
  onSave,
}: {
  agent: string;
  platform: (typeof PLATFORMS)[number];
  connection: ConnectionSummary;
  busy: boolean;
  onSave: (patch: { allowedChannelIds?: string[]; channelMentionOnly?: boolean }) => Promise<unknown>;
}) {
  const saved = connection.allowedChannelIds;
  const [text, setText] = useState(saved.join("\n"));
  const ids = [...new Set(text.split(/[\s,]+/).filter(Boolean))];
  const changed = ids.join() !== saved.join();
  const discord = platform.id === "discord";

  return (
    <>
      <form
        className="secret-add-form"
        onSubmit={(event) => {
          event.preventDefault();
          void onSave({ allowedChannelIds: ids });
        }}
      >
        <label className="field">
          <span>Shared channels (optional)</span>
          <textarea
            value={text}
            rows={2}
            style={{ minHeight: 64 }}
            placeholder={discord ? "123456789012345678" : "C0123456789"}
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <p className="field-note">
          Up to {MAX_SHARED_CHANNELS} channel IDs, separated by commas or new lines. Leave this empty to keep {agent} in your
          direct messages only. Anyone in a channel that you list can talk to {agent} and read its answers, which can use its
          memory and tools. Approval and memory cards still go only to your direct message.
        </p>
        <p className="field-note">
          {discord
            ? "To copy an ID, turn on Developer Mode in Discord's Advanced settings, right-click the channel, and choose Copy Channel ID. The bot needs access to the channel."
            : "The ID is at the bottom of the channel's details in Slack. Add the app to the channel, and give it the app_mentions:read scope and the app_mention event. Add the users:read scope to show people's names."}
        </p>
        {changed && (
          <div className="proposal-actions">
            <button type="submit" className="button primary" disabled={busy || ids.length > MAX_SHARED_CHANNELS}>
              Save channels
            </button>
            <button type="button" className="button" disabled={busy} onClick={() => setText(saved.join("\n"))}>
              Cancel
            </button>
          </div>
        )}
      </form>
      {saved.length > 0 && (
        <Switch
          label={`Reply only when @mentioned on ${platform.name}`}
          on={connection.channelMentionOnly}
          disabled={busy}
          onChange={(channelMentionOnly) => void onSave({ channelMentionOnly })}
        >
          <strong>Reply only when @mentioned</strong>
          <p className="field-note">
            {discord
              ? "Before you turn this off, turn on Message Content Intent on the Bot page in the Developer Portal."
              : "Before you turn this off, add the channels:history scope and the message.channels event, or groups:history and message.groups for a private channel."}
          </p>
        </Switch>
      )}
    </>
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
        intents off. Direct messages and mentions do not need them.
      </li>
      <li>
        On the <strong>Installation</strong> page, keep <strong>Guild Install</strong>, add the scopes{" "}
        <code>bot</code> and <code>applications.commands</code>, and open the install link to add the bot to a server
        that you are in. A private server of your own works.
      </li>
      <li>Paste the token below and click <strong>Connect Discord</strong>.</li>
      <li>
        In Discord, open the bot from the server&apos;s member list, click <strong>Message</strong>, and send it the code
        that Skishes shows here. Then talk to {agent} in that direct message. Type <code>/new</code> to start a fresh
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
        In Slack, open the app under <strong>Apps</strong>, and send it the code that Skishes shows here. A new message
        starts a new conversation, and a reply in its thread continues it.
      </li>
    </ol>
  );
}
