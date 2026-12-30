import {
  COMPACTION_FALLBACK_RANGE,
  COMPACTION_PERCENT_RANGE,
  type CompactionSettings,
  type CompactionSettingsPatch,
  defaultModelChoice,
  type FollowUpMode,
  type TitleSettings,
  type TitleSettingsPatch,
} from "@skishes/protocol";
import { useEffect, useState, type FormEvent } from "react";
import { api, loadHarnesses, updatePreferences, useHarnesses, useStore } from "../store.ts";
import { ModelPickerField } from "./ModelPicker.tsx";
import { Switch } from "./Switch.tsx";
import { WebPermissionDefault } from "./WebPermissionChoice.tsx";
import { errorMessage } from "../errors.ts";
import { Loading } from "./EmptyState.tsx";

/**
 * Settings → Defaults. Everyone chooses what their messages do during an answer, and
 * whether their Skishes ask before they open web addresses of their own making. Only the
 * host owner sees feed compaction and thread titles, which apply to the whole host.
 */
export function ConversationsPane({ isOwner }: { isOwner: boolean }) {
  return (
    <div className="secrets-pane">
      <FollowUpChoice />
      <WebPermissionDefault />
      {isOwner && <FeedCompaction />}
      {isOwner && <ThreadTitles />}
    </div>
  );
}

const FOLLOW_UPS: { id: FollowUpMode; label: string; hint: string }[] = [
  { id: "steer", label: "Steer", hint: "Read at the next step" },
  { id: "queue", label: "Queue", hint: "Answered after the current answer" },
];

/** What a message that the person sends during an answer does. */
function FollowUpChoice() {
  const followUp = useStore((s) => s.preferences.followUp);
  return (
    <section className="follow-up-settings" aria-labelledby="follow-up-settings-heading">
      <h4 id="follow-up-settings-heading" className="settings-group-heading">Messages sent while a Skish works</h4>
      <div className="theme-options follow-up-options" role="radiogroup" aria-label="Messages sent while a Skish works">
        {FOLLOW_UPS.map((option) => (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={followUp === option.id}
            className={`theme-option${followUp === option.id ? " selected" : ""}`}
            onClick={() => void updatePreferences({ followUp: option.id })}
          >
            <span className="theme-label">{option.label}</span>
            <span className="theme-hint">{option.hint}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

/** When Skishes summarizes a long feed. */
function FeedCompaction() {
  const [settings, setSettings] = useState<CompactionSettings | null>(null);
  const [percent, setPercent] = useState("");
  const [fallback, setFallback] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const show = (next: CompactionSettings) => {
    setSettings(next);
    setPercent(String(next.percent));
    setFallback(String(next.fallbackTokens));
  };

  useEffect(() => {
    api.getCompactionSettings().then(show, (err: unknown) => setError(errorMessage(err)));
  }, []);

  async function save(patch: CompactionSettingsPatch) {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      show(await api.updateCompactionSettings(patch));
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void save({ percent: Number(percent), fallbackTokens: Number(fallback.replaceAll(",", "")) });
  };

  const changed = settings !== null && (percent !== String(settings.percent) || fallback !== String(settings.fallbackTokens));

  return (
    <section className="compaction-settings" aria-labelledby="compaction-settings-heading">
      <h4 id="compaction-settings-heading" className="settings-group-heading">Long feeds</h4>

      {error && (
        <p className="field-note error" role="alert">
          {error}
        </p>
      )}

      {!settings ? (
        !error && <Loading />
      ) : (
        <>
          <Switch
            label="Summarize older messages for the model"
            on={settings.enabled}
            disabled={busy}
            onChange={(on) => void save({ enabled: on })}
          >
            <strong>Summarize older messages for the model</strong>
          </Switch>

          <form className="compaction-form" onSubmit={submit}>
            <label className="field">
              <span>Summarize at this share of the context window (%)</span>
              <input
                type="number"
                inputMode="numeric"
                min={COMPACTION_PERCENT_RANGE.min}
                max={COMPACTION_PERCENT_RANGE.max}
                step={1}
                required
                disabled={busy}
                value={percent}
                onChange={(event) => setPercent(event.target.value)}
              />
            </label>
            <label className="field">
              <span>Summarize at this many tokens if the window is unknown</span>
              <input
                type="number"
                inputMode="numeric"
                min={COMPACTION_FALLBACK_RANGE.min}
                max={COMPACTION_FALLBACK_RANGE.max}
                step={1}
                required
                disabled={busy}
                value={fallback}
                onChange={(event) => setFallback(event.target.value)}
              />
            </label>
            <div className="compaction-actions">
              <button type="submit" className="button primary" disabled={busy || !changed}>
                {busy ? "Saving…" : "Save"}
              </button>
              {saved && !changed && <span className="field-note" role="status">Saved.</span>}
            </div>
          </form>
        </>
      )}
    </section>
  );
}

/**
 * The title model: off, so that each thread is named after the start of its first message, or
 * a provider and model that write a short title after the first answer.
 */
function ThreadTitles() {
  const [settings, setSettings] = useState<TitleSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const harnesses = useHarnesses();
  const loaded = useStore((s) => s.harnesses !== null);
  const writers = harnesses.filter((harness) => harness.writesTitles && (harness.ready || harness.id === settings?.harness));

  useEffect(() => {
    api.getTitleSettings().then(setSettings, (err: unknown) => setError(errorMessage(err)));
    if (!loaded) void loadHarnesses();
  }, [loaded]);

  async function save(patch: TitleSettingsPatch) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      setSettings(await api.updateTitleSettings(patch));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="title-settings" aria-labelledby="title-settings-heading">
      <h4 id="title-settings-heading" className="settings-group-heading">Thread titles</h4>
      {error && (
        <p className="field-note error" role="alert">
          {error}
        </p>
      )}
      {settings && (
        <div className="title-settings-fields">
          <Switch
            label="Write titles with a model"
            on={settings.harness !== null}
            disabled={busy || (settings.harness === null && writers.length === 0)}
            onChange={(on) => void save({ harness: on ? defaultModelChoice(writers, null).harness : null, model: null })}
          >
            <strong>Write titles with a model</strong>
            <span className="field-note">
              {writers.length === 0
                ? "No provider that can write titles is ready. Set one up in Settings → Providers."
                : "Sends the first message and the start of the answer to the model's provider."}
            </span>
          </Switch>
          {settings.harness && (
            <div className="field">
              <span>Title model</span>
              <ModelPickerField
                value={{ harness: settings.harness, model: settings.model, effort: null, fast: false }}
                providers={writers}
                modelOnly
                onChange={({ harness, model }) => void save({ ...(harness === undefined ? {} : { harness }), ...(model === undefined ? {} : { model }) })}
              />
            </div>
          )}
        </div>
      )}
    </section>
  );
}
