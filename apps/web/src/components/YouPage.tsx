import { useEffect, useState, type FormEvent, type InputHTMLAttributes } from "react";
import {
  loadIntegrations,
  loadMcpSettings,
  loadPushStatus,
  loadSecrets,
  loadSkills,
  openAgentSettings,
  openAgentPanel,
  openSettings,
  sendTestPush,
  subscribePushDevice,
  unsubscribePushDevice,
  updateMyAccount,
  updatePushPreferences,
  useAuth,
  useIntegrations,
  useMcpSettings,
  usePush,
  useSecrets,
  useStore,
} from "../store.ts";
import { personInitial } from "../person.ts";
import { AboutYouPane } from "./AboutYouPane.tsx";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { Icon } from "./Icon.tsx";
import { Switch } from "./Switch.tsx";

/**
 * The You page: who the person is and what is theirs. The left column holds their account,
 * their notifications, and About you. The right column sums up their Skishes, connections, and
 * skills, with links to where each one changes. How the app looks and behaves stays in Settings.
 */
export function YouPage() {
  const auth = useAuth();
  const person = auth?.person ?? null;
  const agentCount = useStore((s) => s.agents.length);
  if (!person) return null;

  const details = [
    `@${person.username}`,
    person.role === "owner" ? "host owner" : null,
    `${agentCount} ${agentCount === 1 ? "Skish" : "Skishes"}`,
  ].filter(Boolean).join(" · ");

  return (
    <div className="profile-page you-page">
      <div className="profile-hero">
        <span className="person-avatar profile-hero-avatar" aria-hidden="true">{personInitial(person.name)}</span>
        <div className="profile-hero-text">
          <h2 className="profile-hero-name">{person.name}</h2>
          <p className="profile-hero-sub">{details}</p>
        </div>
      </div>

      <div className="profile-columns">
        <div className="profile-column">
          <div className="profile-column-label">Your account</div>
          <ProfileCard />
          <PasswordCard />
          <NotificationsCard />
          <section className="profile-card" aria-labelledby="about-you-heading">
            <div className="profile-card-head">
              <h3 id="about-you-heading">About you</h3>
            </div>
            <div className="profile-card-body">
              <AboutYouPane />
            </div>
          </section>
        </div>

        <div className="profile-column">
          <div className="profile-column-label">What you have</div>
          <YourSkishesCard />
          <ConnectionsSummaryCard />
          <SkillsSummaryCard />
          <p className="field-note profile-footnote">
            How the app looks, defaults for your Skishes, providers, and host settings stay in{" "}
            <button type="button" className="link" onClick={() => openSettings()}>Settings</button>.
          </p>
        </div>
      </div>
    </div>
  );
}

function Field({ label, ...input }: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="secret-field">
      <span className="secret-field-label">{label}</span>
      <input {...input} />
    </label>
  );
}

type Status = { kind: "ok" | "error"; text: string } | null;

function StatusNotice({ status }: { status: Status }) {
  if (!status) return null;
  return (
    <div className={`notice ${status.kind === "error" ? "error" : "account-ok"}`} role={status.kind === "error" ? "alert" : "status"}>
      <Icon name={status.kind === "error" ? "alert" : "check"} size={16} />
      <span>{status.text}</span>
    </div>
  );
}

// Account

function ProfileCard() {
  const person = useAuth()?.person ?? null;
  const [name, setName] = useState(person?.name ?? "");
  const [username, setUsername] = useState(person?.username ?? "");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);

  useEffect(() => {
    if (!person) return;
    setName(person.name);
    setUsername(person.username);
  }, [person?.id, person?.name, person?.username]);

  if (!person) return null;
  const unchanged = name.trim() === person.name && username.trim().toLowerCase() === person.username;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setStatus(null);
    const res = await updateMyAccount({ name: name.trim(), username: username.trim().toLowerCase() });
    setBusy(false);
    setStatus(res.ok ? { kind: "ok", text: "Account details saved." } : { kind: "error", text: res.error });
  };

  return (
    <section className="profile-card" aria-labelledby="profile-heading">
      <div className="profile-card-head">
        <h3 id="profile-heading">Profile</h3>
      </div>
      <form className="profile-card-body profile-form" onSubmit={(e) => void save(e)}>
        <div className="secret-add-row">
          <Field label="Display name" type="text" value={name} maxLength={60} disabled={busy} required
            onChange={(e) => setName(e.target.value)} />
          <Field label="Username" type="text" value={username} autoCapitalize="none" autoCorrect="off" spellCheck={false}
            maxLength={32} disabled={busy} required onChange={(e) => setUsername(e.target.value)} />
        </div>
        <StatusNotice status={status} />
        {!unchanged && (
          <div className="proposal-actions">
            <button type="submit" className="button primary" disabled={busy}>Save profile</button>
          </div>
        )}
      </form>
    </section>
  );
}

function PasswordCard() {
  const person = useAuth()?.person ?? null;
  const [editing, setEditing] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);

  if (!person) return null;
  const open = editing || !person.hasPassword;

  const close = () => {
    setEditing(false);
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (newPassword.length < 8) {
      setStatus({ kind: "error", text: "Choose a password that is at least 8 characters long." });
      return;
    }
    if (newPassword !== confirmPassword) {
      setStatus({ kind: "error", text: "The two new passwords do not match." });
      return;
    }
    setBusy(true);
    setStatus(null);
    const res = await updateMyAccount({ ...(person.hasPassword ? { currentPassword } : {}), newPassword });
    setBusy(false);
    if (!res.ok) {
      setStatus({ kind: "error", text: res.error });
      return;
    }
    setStatus({
      kind: "ok",
      text: person.hasPassword
        ? "Password updated."
        : "Password saved. Sign-in is now active on Skishes and you stay signed in on this browser.",
    });
    close();
  };

  return (
    <section className="profile-card" aria-labelledby="password-heading">
      <div className="profile-card-head">
        <h3 id="password-heading">Password</h3>
      </div>
      {!open ? (
        <div className="profile-row">
          <div>
            Password is set
            <div className="field-note">Sign-in is on for this host.</div>
          </div>
          <button type="button" className="button" onClick={() => { setStatus(null); setEditing(true); }}>
            Change password
          </button>
        </div>
      ) : (
        <form className="profile-card-body profile-form" onSubmit={(e) => void save(e)}>
          {!person.hasPassword && (
            <p className="field-note">
              Setting a password turns on sign-in for the web app, keeps commands that Skishes run on this computer out of
              the user API, and lets you add other household members.
            </p>
          )}
          {person.hasPassword && (
            <Field label="Current password" type="password" autoComplete="current-password" value={currentPassword}
              disabled={busy} required onChange={(e) => setCurrentPassword(e.target.value)} />
          )}
          <div className="secret-add-row">
            <Field label="New password" type="password" autoComplete="new-password" value={newPassword}
              placeholder="At least 8 characters" minLength={8} disabled={busy} required
              onChange={(e) => setNewPassword(e.target.value)} />
            <Field label="Confirm new password" type="password" autoComplete="new-password" value={confirmPassword}
              minLength={8} disabled={busy} required onChange={(e) => setConfirmPassword(e.target.value)} />
          </div>
          <div className="proposal-actions">
            <button type="submit" className="button primary"
              disabled={busy || !newPassword || !confirmPassword || (person.hasPassword && !currentPassword)}>
              {person.hasPassword ? "Update password" : "Set password"}
            </button>
            {person.hasPassword && <button type="button" className="button" disabled={busy} onClick={close}>Cancel</button>}
          </div>
        </form>
      )}
      {status && <div className="profile-card-body"><StatusNotice status={status} /></div>}
    </section>
  );
}

// Notifications

function base64UrlToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function detectDeviceLabel(): string {
  const ua = navigator.userAgent;
  const platform = /iPhone/i.test(ua)
    ? "iPhone"
    : /iPad/i.test(ua)
      ? "iPad"
      : /Android/i.test(ua)
        ? "Android"
        : /Macintosh|Mac OS/i.test(ua)
          ? "Mac"
          : /Windows/i.test(ua)
            ? "Windows"
            : /Linux/i.test(ua)
              ? "Linux"
              : "Device";
  const browser = /Edg\//i.test(ua)
    ? "Edge"
    : /Firefox\//i.test(ua)
      ? "Firefox"
      : /Chrome\/|CriOS\//i.test(ua)
        ? "Chrome"
        : /Safari\//i.test(ua)
          ? "Safari"
          : "Browser";
  return `${platform} · ${browser}`;
}

function endpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return "Push endpoint";
  }
}

const PUSH_KINDS = [
  { id: "approvals", label: "Approvals and secret requests", hint: "When a Skish pauses for your approval or a private credential." },
  { id: "scheduled", label: "Scheduled runs", hint: "When a scheduled task finishes and posts a report to a Skish's feed." },
  { id: "replies", label: "Completed replies", hint: "When a chat answer finishes while you are away from the thread." },
] as const;

/**
 * Web Push for the person's devices. Skishes sends encrypted notifications straight from this
 * host with a local keypair, without a third-party push service.
 */
function NotificationsCard() {
  const push = usePush();
  const [currentEndpoint, setCurrentEndpoint] = useState<string | null>(null);
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">(() =>
    typeof Notification === "undefined" ? "unsupported" : Notification.permission,
  );
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const supportsPush =
    typeof window !== "undefined" &&
    window.isSecureContext &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    typeof Notification !== "undefined";
  const isIosNotStandalone =
    typeof navigator !== "undefined" &&
    /iPhone|iPad|iPod/i.test(navigator.userAgent) &&
    !window.matchMedia("(display-mode: standalone)").matches;

  useEffect(() => {
    void loadPushStatus();
    if (!supportsPush) return;
    let active = true;
    void navigator.serviceWorker.ready
      .then((reg) => reg.pushManager.getSubscription())
      .then((sub) => {
        if (active) setCurrentEndpoint(sub?.endpoint ?? null);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [supportsPush]);

  const currentRegistered =
    Boolean(currentEndpoint) && Boolean(push?.subscriptions.some((sub) => sub.endpoint === currentEndpoint));

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setFeedback(null);
    setError(null);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  }

  const enableThisDevice = () => run(async () => {
    if (!push || !supportsPush) return;
    try {
      const nextPermission = await Notification.requestPermission();
      setPermission(nextPermission);
      if (nextPermission !== "granted") {
        setError("Notification permission was not granted.");
        return;
      }
      const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: base64UrlToUint8Array(push.vapidPublicKey),
        });
      }
      const json = sub.toJSON();
      if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
        throw new Error("This browser did not return valid push subscription keys.");
      }
      const ok = await subscribePushDevice({
        endpoint: json.endpoint,
        keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
        label: detectDeviceLabel(),
      });
      if (ok) {
        setCurrentEndpoint(json.endpoint);
        setFeedback("Notifications are on for this device.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not turn on push notifications.");
    }
  });

  const disableThisDevice = () => run(async () => {
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager?.getSubscription();
      const endpoint = sub?.endpoint ?? currentEndpoint;
      if (sub) await sub.unsubscribe().catch(() => {});
      if (endpoint) await unsubscribePushDevice({ endpoint });
      setCurrentEndpoint(null);
      setFeedback("Notifications are off for this device.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not turn off push notifications.");
    }
  });

  const removeDevice = (id: string, endpoint: string) => run(async () => {
    if (endpoint === currentEndpoint && "serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager?.getSubscription();
      if (sub && sub.endpoint === endpoint) await sub.unsubscribe().catch(() => {});
      setCurrentEndpoint(null);
    }
    await unsubscribePushDevice({ id });
  });

  const sendTest = () => run(async () => {
    const result = await sendTestPush();
    if (!result) return;
    const parts: string[] = [];
    if (result.sent > 0) parts.push(`Sent to ${result.sent} ${result.sent === 1 ? "device" : "devices"}.`);
    if (result.removed > 0) parts.push(`Removed ${result.removed} expired subscription.`);
    if (result.failed > 0) parts.push(`${result.failed} failed to deliver.`);
    if (parts.length === 0) parts.push("No devices are subscribed yet.");
    setFeedback(parts.join(" "));
  });

  const thisDeviceNote = !window.isSecureContext
    ? "Open Skishes over HTTPS (such as Tailscale Serve) or localhost to turn on notifications."
    : isIosNotStandalone && !supportsPush
      ? "On iPhone and iPad, tap Share → Add to Home Screen, open Skishes from your Home Screen, and then turn on notifications here."
      : !supportsPush
        ? "This browser does not support Web Push notifications."
        : permission === "denied"
          ? "Notifications are blocked in this browser. Allow them in your browser or system settings, then try again."
          : currentRegistered
            ? "This device gets notifications."
            : "This device does not get notifications yet.";

  return (
    <section className="profile-card" aria-labelledby="notifications-heading">
      <div className="profile-card-head">
        <h3 id="notifications-heading">Notifications</h3>
        {push && push.subscriptions.length > 0 && (
          <button type="button" className="link" disabled={busy} onClick={() => void sendTest()}>Send a test</button>
        )}
      </div>
      {push && PUSH_KINDS.map((kind) => (
        <div key={kind.id} className="profile-row">
          <Switch
            label={kind.label}
            on={push.preferences[kind.id]}
            onChange={(on) => void updatePushPreferences({ [kind.id]: on })}
          >
            <span>{kind.label}</span>
            <span className="field-note">{kind.hint}</span>
          </Switch>
        </div>
      ))}

      <div className="profile-subhead">Devices that get them</div>
      <div className="profile-row">
        <div>
          This device
          <div className="field-note">{thisDeviceNote}</div>
        </div>
        {supportsPush && permission !== "denied" && (
          <button
            type="button"
            className={currentRegistered ? "button" : "button primary"}
            disabled={busy || !push}
            onClick={() => void (currentRegistered ? disableThisDevice() : enableThisDevice())}
          >
            {currentRegistered ? "Turn off" : "Turn on"}
          </button>
        )}
      </div>
      {push?.subscriptions
        .filter((sub) => sub.endpoint !== currentEndpoint)
        .map((sub) => (
          <div key={sub.id} className="profile-row">
            <div>
              {sub.label ?? endpointHost(sub.endpoint)}
              <div className="field-note">{endpointHost(sub.endpoint)}</div>
            </div>
            <button type="button" className="button" disabled={busy} onClick={() => void removeDevice(sub.id, sub.endpoint)}>
              Remove
            </button>
          </div>
        ))}
      {(error || feedback) && (
        <div className="profile-card-body">
          {error && <p className="field-note error" role="alert">{error}</p>}
          {feedback && <p className="field-note" role="status">{feedback}</p>}
        </div>
      )}
    </section>
  );
}

// What you have

function YourSkishesCard() {
  const agents = useStore((s) => s.agents);
  return (
    <section className="profile-card" aria-labelledby="your-skishes-heading">
      <div className="profile-card-head">
        <h3 id="your-skishes-heading">Your Skishes</h3>
        <button type="button" className="link" onClick={() => openAgentPanel({ mode: "create" })}>New Skish</button>
      </div>
      {agents.map((agent) => (
        <button key={agent.id} type="button" className="profile-row profile-row-link" onClick={() => openAgentSettings(agent.id)}>
          <span className="profile-row-lead">
            <AgentAvatar agent={agent} size={26} />
            {agent.name}
          </span>
          <span className="field-note">{agent.harnessLabel}</span>
        </button>
      ))}
    </section>
  );
}

function ConnectionsSummaryCard() {
  const integrations = useIntegrations();
  const mcp = useMcpSettings();
  const secrets = useSecrets();

  useEffect(() => {
    void loadIntegrations();
    void loadMcpSettings();
    void loadSecrets();
  }, []);

  const google = integrations?.google ?? null;
  const mcpCount = mcp?.connections.length ?? 0;

  return (
    <section className="profile-card" aria-labelledby="your-connections-heading">
      <div className="profile-card-head">
        <h3 id="your-connections-heading">Connections</h3>
        <button type="button" className="link" onClick={() => openSettings({ section: "google" })}>Manage in Settings</button>
      </div>
      <button type="button" className="profile-row profile-row-link" onClick={() => openSettings({ section: "google" })}>
        <span>
          Google
          {google?.connected && google.email && <span className="field-note profile-row-note">{google.email}</span>}
        </span>
        <span className={`status ${google?.connected ? "ok" : "neutral"}`}>{google?.connected ? "Connected" : "Not connected"}</span>
      </button>
      <button type="button" className="profile-row profile-row-link" onClick={() => openSettings({ section: "mcp" })}>
        <span>MCP servers</span>
        <span className="field-note">{mcpCount === 0 ? "None" : `${mcpCount} connected`}</span>
      </button>
      <button type="button" className="profile-row profile-row-link" onClick={() => openSettings({ section: "secrets" })}>
        <span>Secrets</span>
        <span className="field-note">{secrets.length === 0 ? "None" : `${secrets.length} saved`}</span>
      </button>
    </section>
  );
}

function SkillsSummaryCard() {
  const skills = useStore((s) => s.skills);
  useEffect(() => {
    void loadSkills();
  }, []);
  return (
    <section className="profile-card" aria-labelledby="your-skills-heading">
      <div className="profile-card-head">
        <h3 id="your-skills-heading">Skills</h3>
        <button type="button" className="link" onClick={() => openSettings({ section: "skills" })}>Browse</button>
      </div>
      <div className="profile-row">
        <span>
          {skills.length === 0 ? "No skills installed" : `${skills.length} installed`}
          {skills.length > 0 && (
            <span className="field-note profile-row-note">{skills.slice(0, 3).map((skill) => skill.name).join(", ")}</span>
          )}
        </span>
      </div>
    </section>
  );
}
