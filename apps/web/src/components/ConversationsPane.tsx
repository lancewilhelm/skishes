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
  { id: "steer", label: "Steer", hint: "The Skish reads your message at its next step and changes course" },
  { id: "queue", label: "Queue", hint: "Your message waits, and the Skish answers it after the current answer" },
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
      <p className="field-note">
        Waiting messages show above the message box, where you can switch one or take it back. When you stop an answer,
        Skishes sends the next waiting message right away. This choice syncs across your devices.
      </p>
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
      <p className="field-note">
          When a feed reaches its context budget, Skishes can write a summary. The next reply uses that summary and the
          most recent messages. Every message stays in the feed. The model picker shows the last reply's context
          usage when the provider reports it.
      </p>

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
            label="Compact long feeds"
            on={settings.enabled}
            disabled={busy}
            onChange={(on) => void save({ enabled: on })}
          >
            <strong>Compact long feeds</strong>
            <span className="field-note">Skishes checks after each answer. Threads are not compacted.</span>
          </Switch>

          <form className="compaction-form" onSubmit={submit}>
            <label className="field">
              <span>Compact at this share of the model's context window (%)</span>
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
              <span>Tokens to compact at when Skishes does not know the window</span>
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
            <p className="field-note">
              Skishes uses the window when the provider reports it, as ChatGPT and OpenRouter do. Otherwise it uses the
              tokens. Set them below the smallest window among your models.
            </p>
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
      <p className="field-note">
        Without a title model, Skishes names each thread after the start of its first message. With one, Skishes asks it for a
        short title after the first answer. It sends the first message and the start of the answer to that provider.
        Scheduled runs keep their task names, and a title that you edit stays. Threads with a private Skish are never sent.
      </p>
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
            {writers.length === 0 && <span className="field-note">No provider that can write titles is ready. Set one up in Settings → Providers.</span>}
          </Switch>
          {settings.harness && (
            <div className="field">
              <span>Title model</span>
              <ModelPickerField
                value={{ harness: settings.harness, model: settings.model, effort: null, fast: false }}
                providers={writers}
                modelOnly
                onChange={({ harness, model }) => void save({ ...(harness === undefined ? {} : { harness }), ...(model === undefined ? {} : { model }) })}
                note="Pick a small, fast model. A title is a few words."
              />
            </div>
          )}
        </div>
      )}
    </section>
  );
}
