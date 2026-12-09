import type { Message } from "@staf/protocol";
import { useEffect, useRef, useState } from "react";
import { LocalVoiceCall, type CallStatus } from "../voice-call.ts";
import { Icon } from "./Icon.tsx";

type Display = { kind: "idle" } | { kind: "call"; status: CallStatus } | { kind: "error"; message: string };

export function VoiceCall({ threadId, messages, running }: {
  threadId: string;
  messages: readonly Message[];
  running: boolean;
}) {
  const active = useRef<LocalVoiceCall | null>(null);
  const [display, setDisplay] = useState<Display>({ kind: "idle" });

  function close() {
    active.current?.close();
    active.current = null;
  }

  useEffect(() => {
    window.addEventListener("pagehide", close);
    return () => {
      window.removeEventListener("pagehide", close);
      close();
    };
  }, []);
  useEffect(() => {
    active.current?.update(messages);
  }, [messages]);

  function start() {
    if (active.current) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setDisplay({ kind: "error", message: "Open Staf over HTTPS or on localhost to use the microphone." });
      return;
    }
    if (!("AudioWorkletNode" in window)) {
      setDisplay({ kind: "error", message: "This browser does not support this voice mode. Try Chrome." });
      return;
    }
    const onError = (error: unknown) => {
      close();
      const message = error instanceof Error ? error.message : "The call could not start.";
      setDisplay({ kind: "error", message });
    };
    try {
      const onStatus = (status: CallStatus) => setDisplay({ kind: "call", status });
      const call = new LocalVoiceCall(threadId, onStatus, onError);
      active.current = call;
      setDisplay({ kind: "call", status: "Connecting" });
      void call.start().catch((error) => {
        if (active.current === call) onError(error);
      });
    } catch (error) {
      onError(error);
    }
  }

  return (
    <div className="voice-call">
      {display.kind === "call" ? (
        <button type="button" className="chat-pill" onClick={() => { close(); setDisplay({ kind: "idle" }); }}>
          <Icon name="end-call" size={15} /> End call
        </button>
      ) : (
        <button type="button" className="chat-pill" disabled={running} onClick={start}>
          <Icon name="call" size={15} /> Start call
        </button>
      )}
      {display.kind === "call" && <span className="field-note" role="status">{display.status}</span>}
      {display.kind === "error" && <span className="field-note" role="alert">{display.message}</span>}
    </div>
  );
}
