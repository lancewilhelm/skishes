import type { ReleaseChannel, UpdatePhase, UpdateStatus } from "@staf/protocol";
import { useEffect, useRef, useState } from "react";
import { api, reopenSettingsAfterReload } from "../store.ts";
import { Switch } from "./ConnectionsPane.tsx";
import { Icon } from "./Icon.tsx";
import { confirmAction } from "../confirm.ts";

const CHANNELS: { id: ReleaseChannel; label: string; hint: string }[] = [
  { id: "stable", label: "Stable", hint: "Releases that the owner publishes on purpose." },
  { id: "dev", label: "Dev", hint: "A build of every change to main. Newest, and least tested." },
];

const STEPS: Record<Exclude<UpdatePhase, "failed">, string> = {
  checking: "Reading the release",
  downloading: "Downloading",
  "backing-up": "Backing up the database",
  verifying: "Checking the new build",
  installing: "Installing",
  restarting: "Restarting Staf",
};

/** Where an install started from this page is. "reconnecting" waits for the restarted host. */
type Install = { version: string; step: Exclude<UpdatePhase, "failed"> | "reconnecting" } | null;

/** Settings → Updates, which only the host owner sees. */
export function UpdatesPane() {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [install, setInstall] = useState<Install>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    api.getUpdates().then(setStatus, (err: unknown) => setError(message(err)));
    return () => {
      mounted.current = false;
    };
  }, []);

  async function run(action: () => Promise<UpdateStatus>) {
    setBusy(true);
    setError(null);
    try {
      setStatus(await action());
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  async function startInstall() {
    const available = status?.available;
    if (!status || !available) return;
    if (available.older) {
      const verb =
        status.settings.channel !== status.build.channel ? `Switch to ${channelLabel(status.settings.channel)}` : "This";
      const ok = await confirmAction({
        title: "Install an older build?",
        body: `${verb} installs ${available.version}, which is older than this build (${status.build.version}).`,
        confirmLabel: "Install",
      });
      if (!ok) return;
    }
    setError(null);
    setInstall({ version: available.version, step: "checking" });
    try {
      setStatus(await api.applyUpdate({ allowOlder: available.older }));
    } catch (err) {
      setInstall(null);
      setError(message(err));
      return;
    }
    // Follow the install until the host stops, then wait for the new build to answer.
    for (;;) {
      await sleep(1000);
      if (!mounted.current) return;
      const next = await api.getUpdates().catch(() => null);
      if (!next) break;
      setStatus(next);
      const progress = next.progress;
      if (progress?.phase === "failed") {
        setInstall(null);
        setError(progress.error);
        return;
      }
      if (progress) setInstall({ version: available.version, step: progress.phase });
      if (progress?.phase === "restarting") break;
    }
    setInstall({ version: available.version, step: "reconnecting" });
    for (;;) {
      await sleep(1000);
      if (!mounted.current) return;
      const health = await api.health().catch(() => null);
      if (health?.version === available.version) break;
    }
    // Load the new build's web app, and open this page again to show the result.
    reopenSettingsAfterReload("updates");
    location.reload();
  }

  if (!status) {
    return (
      <div className="secrets-pane">
        <Intro />
        {error ? <p className="secret-error">{error}</p> : <p className="field-note">Loading…</p>}
      </div>
    );
  }

  const { build, settings, available } = status;
  const justUpdated = status.lastApplied?.to === build.version ? status.lastApplied : null;
  const switching = available?.older && settings.channel !== build.channel;

  return (
    <div className="secrets-pane updates-pane">
      <Intro />

      <div className="push-device-box">
        <strong>This host</strong>
        <dl className="update-facts">
          <dt>Version</dt>
          <dd>{build.version}</dd>
          <dt>Channel</dt>
          <dd>{build.channel === "source" ? "Running from source" : channelLabel(build.channel)}</dd>
          <dt>Commit</dt>
          <dd>{build.commit ? <code>{build.commit.slice(0, 12)}</code> : "None"}</dd>
        </dl>
        {justUpdated && (
          <div className="notice account-ok update-done" role="status">
            <Icon name="check" size={16} />
            <span>
              Updated to {justUpdated.to} from {justUpdated.from} on {new Date(justUpdated.at).toLocaleString()}.
            </span>
          </div>
        )}
      </div>

      {error && (
        <p className="secret-error" role="alert">
          {error}
        </p>
      )}

      {status.disabled ? (
        <div className="notice warn">
          <Icon name="alert" size={16} />
          <span>{status.disabled}</span>
        </div>
      ) : (
        <>
          <div className="update-channels" role="radiogroup" aria-label="Update channel">
            {CHANNELS.map((channel) => (
              <button
                key={channel.id}
                type="button"
                role="radio"
                aria-checked={settings.channel === channel.id}
                className={`theme-option${settings.channel === channel.id ? " selected" : ""}`}
                disabled={busy || install !== null}
                onClick={() => void run(() => api.updateUpdateSettings({ channel: channel.id }))}
              >
                <span className="theme-label">{channel.label}</span>
                <span className="theme-hint">{channel.hint}</span>
              </button>
            ))}
          </div>

          <Switch
            label="Check automatically"
            on={settings.autoCheck}
            disabled={busy || install !== null}
            onChange={(on) => void run(() => api.updateUpdateSettings({ autoCheck: on }))}
          >
            <strong>Check automatically</strong>
            <span className="field-note">
              Off until you turn it on. Staf then checks GitHub every hour on Stable, or every 15 minutes on Dev.
            </span>
          </Switch>

          <div className="update-check-row">
            <button
              type="button"
              className="button"
              disabled={busy || install !== null}
              onClick={() => void run(() => api.checkForUpdates())}
            >
              {status.checking || busy ? "Checking…" : "Check now"}
            </button>
            <span className="field-note">{lastCheckText(status)}</span>
          </div>

          {available && (
            <div className="push-device-box update-available">
              <div className="push-device-head">
                <div>
                  <strong>
                    {available.older ? `${available.version} is older than this build` : `${available.version} is available`}
                  </strong>
                  <div className="field-note">
                    {channelLabel(available.channel)} build from {new Date(available.publishedAt).toLocaleString()}.{" "}
                    <a href={available.releaseUrl} target="_blank" rel="noopener noreferrer" className="link">
                      Release notes
                    </a>
                  </div>
                </div>
                {!status.cannotInstall && (
                  <button
                    type="button"
                    className="button primary"
                    disabled={busy || install !== null}
                    onClick={() => void startInstall()}
                  >
                    {switching ? `Switch to ${channelLabel(settings.channel)}` : "Update and restart"}
                  </button>
                )}
              </div>
              {status.cannotInstall && <p className="field-note">{status.cannotInstall}</p>}
              {install && (
                <p className="update-progress" role="status">
                  {install.step === "reconnecting"
                    ? `Waiting for Staf to come back on ${install.version}…`
                    : `${STEPS[install.step]} ${install.version}…`}
                </p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Intro() {
  return (
    <div className="secrets-intro">
      <h3>Updates</h3>
      <p className="field-note">
        Staf asks GitHub for new builds only after you turn on automatic checks or press Check now. Each check is a plain
        download of a public file that names this version and channel, and nothing about your household.
      </p>
    </div>
  );
}

function lastCheckText(status: UpdateStatus): string {
  const check = status.lastCheck;
  if (!check) return "Not checked yet.";
  if (check.error) return check.error;
  const when = new Date(check.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return status.available ? `Checked at ${when}.` : `Up to date. Checked at ${when}.`;
}

function channelLabel(channel: ReleaseChannel): string {
  return channel === "dev" ? "Dev" : "Stable";
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
