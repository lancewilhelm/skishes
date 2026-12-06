import {
  COMPACTION_FALLBACK_RANGE,
  COMPACTION_PERCENT_RANGE,
  type CompactionSettings,
  type CompactionSettingsPatch,
} from "@staf/protocol";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "../store.ts";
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
          Each agent's feed is one long conversation. When the model's context fills up, Staf writes a summary with the
          feed's own model, and the next message starts a fresh session from the summary and the most recent messages.
          Every message stays in the feed, and anyone can press Start fresh in a feed's ⋯ menu to do this sooner.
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
            <span className="field-note">Staf checks after each answer. Threads are not compacted.</span>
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
              <span>Tokens to compact at when Staf does not know the window</span>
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
              Staf uses the window when the provider reports it, as ChatGPT and OpenRouter do. Otherwise it uses the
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
    </div>
  );
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
