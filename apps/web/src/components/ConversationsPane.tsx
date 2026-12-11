import {
  COMPACTION_FALLBACK_RANGE,
  COMPACTION_PERCENT_RANGE,
  type CompactionSettings,
  type CompactionSettingsPatch,
  type TitleSettings,
  type TitleSettingsPatch,
} from "@skishes/protocol";
import { useEffect, useState, type FormEvent } from "react";
import { api, loadHarnesses, loadModels, useHarnesses, useStore } from "../store.ts";
import { Switch } from "./ConnectionsPane.tsx";

/** Settings → Conversations, which only the host owner sees. */
export function ConversationsPane() {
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
    api.getCompactionSettings().then(show, (err: unknown) => setError(message(err)));
  }, []);

  async function save(patch: CompactionSettingsPatch) {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      show(await api.updateCompactionSettings(patch));
      setSaved(true);
    } catch (err) {
      setError(message(err));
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
    <div className="secrets-pane">
      <div className="secrets-intro">
        <h3>Conversations</h3>
        <p className="field-note">
          When a feed reaches its context budget, Skishes can write a summary. The next reply uses that summary and the
          most recent messages. Every message stays in the feed. The model picker shows the last reply's context
          usage when the provider reports it.
        </p>
      </div>

      {error && (
        <p className="secret-error" role="alert">
          {error}
        </p>
      )}

      {!settings ? (
        !error && <p className="field-note">Loading…</p>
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

      <ThreadTitles />
    </div>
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
  const models = useStore((s) => (settings?.harness ? s.models[settings.harness] : undefined));

  useEffect(() => {
    api.getTitleSettings().then(setSettings, (err: unknown) => setError(message(err)));
    if (!loaded) void loadHarnesses();
  }, [loaded]);

  useEffect(() => {
    if (settings?.harness) void loadModels(settings.harness);
  }, [settings?.harness]);

  async function save(patch: TitleSettingsPatch) {
    setBusy(true);
    setError(null);
    try {
      setSettings(await api.updateTitleSettings(patch));
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="title-settings" aria-labelledby="title-settings-heading">
      <h4 id="title-settings-heading">Thread titles</h4>
      <p className="field-note">
        Without a title model, Skishes names each thread after the start of its first message. With one, Skishes asks it for a
        short title after the first answer. It sends the first message and the start of the answer to that provider.
        Scheduled runs keep their task names, and a title that you edit stays.
      </p>
      {error && (
        <p className="secret-error" role="alert">
          {error}
        </p>
      )}
      {settings && (
        <div className="title-settings-fields">
          <label className="field">
            <span>Title model provider</span>
            <select
              value={settings.harness ?? ""}
              disabled={busy}
              onChange={(event) => void save({ harness: event.target.value || null, model: null })}
            >
              <option value="">Off: use the first message</option>
              {writers.map((harness) => (
                <option key={harness.id} value={harness.id}>
                  {harness.label}
                </option>
              ))}
            </select>
          </label>
          {settings.harness && (
            <label className="field">
              <span>Title model</span>
              <select
                value={settings.model ?? ""}
                disabled={busy || models?.status !== "ready"}
                onChange={(event) => void save({ model: event.target.value || null })}
              >
                <option value="">Provider's default</option>
                {models?.status === "ready" &&
                  models.list.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.name}
                    </option>
                  ))}
                {settings.model && models?.status === "ready" && !models.list.some((model) => model.id === settings.model) && (
                  <option value={settings.model}>{settings.model}</option>
                )}
              </select>
            </label>
          )}
          {settings.harness && models?.status === "error" && <p className="field-note">{models.error}</p>}
          {settings.harness && <p className="field-note">Pick a small, fast model. A title is a few words.</p>}
        </div>
      )}
    </section>
  );
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
