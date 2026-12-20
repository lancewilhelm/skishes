import type { ReleaseChannel } from "@skishes/protocol";
import { useEffect } from "react";
import {
  checkForUpdates,
  installAvailableUpdate,
  loadUpdateStatus,
  saveUpdateSettings,
  useStore,
} from "../store.ts";
import {
  channelLabel,
  formatBuildVersion,
  formatLastCheck,
  formatLastUpdated,
  updateInstallMessage,
} from "../updates.ts";
import { Switch } from "./Switch.tsx";
import { Icon } from "./Icon.tsx";
import { formatDayTime } from "../dates.ts";

const CHANNELS: { id: ReleaseChannel; label: string; hint: string }[] = [
  { id: "stable", label: "Stable", hint: "Releases that the owner publishes on purpose." },
  { id: "dev", label: "Dev", hint: "A build of every change to main. Newest, and least tested." },
];

/** Settings → Updates, which only the host owner sees. */
export function UpdatesPane() {
  const status = useStore((s) => s.updateStatus);
  const checking = useStore((s) => s.updateChecking);
  const saving = useStore((s) => s.updateSaving);
  const install = useStore((s) => s.updateInstall);
  const error = useStore((s) => s.updateError);

  useEffect(() => {
    void loadUpdateStatus({ reportError: true });
  }, []);

  if (!status) {
    return (
      <div className="secrets-pane updates-pane">
        <div className="updates-header">
          <h3>Updates</h3>
        </div>
        {error ? <p className="field-note error">{error}</p> : <p className="field-note">Loading…</p>}
      </div>
    );
  }

  const { build, settings, available } = status;
  const busy = checking || saving;
  const activeInstall =
    install ??
    (status.progress && status.progress.phase !== "failed"
      ? { version: status.progress.version ?? available?.version ?? "update", step: status.progress.phase }
      : null);
  const justUpdated = status.lastApplied?.to === build.version;
  const lastUpdated = formatLastUpdated(status);
  const switching = available?.older && settings.channel !== build.channel;

  return (
    <div className="secrets-pane updates-pane">
      <div className="updates-header">
        <h3>Updates</h3>
        <p className="update-version">
          Version <code>{formatBuildVersion(build)}</code>
          {status.buildUrl && (
            <>
              {" · "}
              <a href={status.buildUrl} target="_blank" rel="noopener noreferrer" className="link">
                {build.channel === "dev" ? "View commit" : "Release notes"}
              </a>
            </>
          )}
        </p>
        {lastUpdated && (
          <p
            className={`field-note update-last-applied${justUpdated ? " ok" : ""}`}
            role={justUpdated ? "status" : undefined}
          >
            {lastUpdated}
          </p>
        )}
      </div>

      {error && (
        <p className="field-note error" role="alert">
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
                disabled={busy || activeInstall !== null}
                onClick={() => void saveUpdateSettings({ channel: channel.id })}
              >
                <span className="theme-label">{channel.label}</span>
                <span className="theme-hint">{channel.hint}</span>
              </button>
            ))}
          </div>

          <Switch
            label="Check automatically"
            on={settings.autoCheck}
            disabled={busy || activeInstall !== null}
            onChange={(on) => void saveUpdateSettings({ autoCheck: on })}
          >
            <strong>Check automatically</strong>
            <span className="field-note">Checks every hour on Stable, or every 15 minutes on Dev.</span>
          </Switch>

          <div className="update-check-row">
            <button
              type="button"
              className="button"
              disabled={busy || activeInstall !== null}
              onClick={() => void checkForUpdates()}
            >
              {status.checking || checking ? "Checking…" : "Check now"}
            </button>
            <span className="field-note">{formatLastCheck(status)}</span>
          </div>

          {available && (
            <div className="push-device-box update-available">
              <div className="push-device-head">
                <div>
                  <strong>
                    {available.older ? `${available.version} is older than this build` : `${available.version} is available`}
                  </strong>
                  <div className="field-note">
                    {channelLabel(available.channel)} build, published {formatDayTime(Date.parse(available.publishedAt), { inSentence: true })}.{" "}
                    <a href={available.releaseUrl} target="_blank" rel="noopener noreferrer" className="link">
                      Release notes
                    </a>
                  </div>
                </div>
                {!status.cannotInstall && (
                  <button
                    type="button"
                    className="button primary"
                    disabled={busy || activeInstall !== null}
                    onClick={() => void installAvailableUpdate()}
                  >
                    {switching ? `Switch to ${channelLabel(settings.channel)}` : "Update and restart"}
                  </button>
                )}
              </div>
              {status.cannotInstall && <p className="field-note">{status.cannotInstall}</p>}
              {activeInstall && (
                <p className="update-progress" role="status">
                  {updateInstallMessage(activeInstall)}
                </p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
