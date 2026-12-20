import {
  SPEECH_ENGINES,
  speechEngine,
  speechVoices,
  type AgentSummary,
  type LocalSpeechVoice,
  type SpeechEngine,
} from "@skishes/protocol";
import { useEffect, useRef, useState } from "react";
import { api, openSettings, saveAgentVoice } from "../store.ts";
import { Icon } from "./Icon.tsx";
import { errorMessage } from "../errors.ts";

/** Picks the voice that reads this agent's replies in a voice call. It saves on selection. */
export function AgentVoicePane({ agent }: { agent: AgentSummary }) {
  const active = useRef<AbortController | null>(null);
  const [playing, setPlaying] = useState<LocalSpeechVoice | null>(null);
  const [saving, setSaving] = useState<LocalSpeechVoice | null>(null);
  const [error, setError] = useState("");
  /** The engines that are ready on this host, or null until Skishes knows. */
  const [engines, setEngines] = useState<SpeechEngine[] | null>(null);
  const missing = engines?.length && !engines.includes(speechEngine(agent.voice)) ? speechEngine(agent.voice) : null;

  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    let disposed = false;
    api.speechSetup().then((setup) => {
      if (disposed) return;
      const all = Object.keys(SPEECH_ENGINES) as SpeechEngine[];
      setEngines(setup.external ? ["pocket"] : all.filter((engine) => setup.engines[engine].device));
    }, (cause) => {
      if (!disposed) setError(errorMessage(cause, "Could not check speech setup."));
    });
    return () => { disposed = true; };
  }, []);

  function stop() {
    active.current?.abort();
    active.current = null;
    setPlaying(null);
  }

  async function choose(voice: LocalSpeechVoice) {
    if (voice === agent.voice || saving) return;
    setSaving(voice);
    await saveAgentVoice(agent.id, voice);
    setSaving(null);
  }

  async function play(voice: LocalSpeechVoice) {
    stop();
    const session = new AbortController();
    active.current = session;
    setPlaying(voice);
    setError("");
    const player = new Audio();
    let url: string | undefined;
    session.signal.addEventListener("abort", () => {
      player.pause();
      player.removeAttribute("src");
      if (url) URL.revokeObjectURL(url);
    }, { once: true });
    const finish = () => {
      if (active.current === session) stop();
    };
    try {
      const sample = `Hi, I'm ${agent.name}. This is how I'll sound in your Skishes calls.`;
      const clip = await api.synthesizeVoice(sample, voice, session.signal);
      if (session.signal.aborted) return;
      url = URL.createObjectURL(new Blob([clip], { type: "audio/wav" }));
      player.src = url;
      player.addEventListener("ended", finish, { once: true });
      player.addEventListener("error", () => {
        if (!session.signal.aborted) setError("The browser could not play the voice sample.");
        finish();
      }, { once: true });
      await player.play();
    } catch (cause) {
      if (!session.signal.aborted) setError(errorMessage(cause, "The voice sample failed."));
      finish();
    }
  }

  return (
    <div className="drawer-scroll">
      <p className="field-note">
        {agent.name} reads its replies in this voice during a voice call. Play a sample to hear it say its name.
      </p>
      {engines?.length === 0 && <p className="field-note">This host has no voices yet. The host owner can install them.</p>}
      {missing && (
        <p className="field-note" role="status">
          {SPEECH_ENGINES[missing]} is not installed on this host, so calls use {speechVoices(engines![0]!)[0]![1]} until you choose
          another voice.
        </p>
      )}
      <div className="voice-engines" role="radiogroup" aria-label={`${agent.name}'s voice`}>
        {engines?.map((engine) => (
          <div key={engine} className="voice-engine">
            {engines.length > 1 && <h4>{SPEECH_ENGINES[engine]}</h4>}
            <div className={`voice-options ${engine}`}>
              {speechVoices(engine).map(([id, name]) => (
                <div key={id} className={`voice-option${agent.voice === id ? " selected" : ""}`}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={agent.voice === id}
                    className="voice-choose"
                    disabled={saving !== null}
                    onClick={() => void choose(id)}
                  >
                    {name}
                  </button>
                  <button
                    type="button"
                    className="icon-button voice-play"
                    aria-label={playing === id ? `Stop the ${name} sample` : `Play a sample of ${name}`}
                    title={playing === id ? "Stop sample" : "Play sample"}
                    onClick={() => (playing === id ? stop() : void play(id))}
                  >
                    <Icon name={playing === id ? "stop" : "play"} size={14} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      {error && <p className="field-note" role="alert">{error}</p>}
      <p className="field-note">
        Speech setup and how calls behave are in{" "}
        <button type="button" className="link" onClick={() => openSettings({ section: "voice" })}>
          Settings → Voice
        </button>
        .
      </p>
    </div>
  );
}
