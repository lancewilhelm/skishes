import type { Message } from "@staf/protocol";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { LocalVoiceCall, type CallStatus } from "../voice-call.ts";
import { Icon } from "./Icon.tsx";

type Display = { kind: "idle" } | { kind: "call"; status: CallStatus } | { kind: "error"; message: string };

export const HeaderCallSlot = createContext<{ element: HTMLDivElement | null } | null>(null);

export function VoiceCall({ threadId, messages, running, isPhone, onActiveCall }: {
  threadId: string;
  messages: readonly Message[];
  running: boolean;
  isPhone: boolean;
  onActiveCall: (callId: string | null) => void;
}) {
  const slot = useContext(HeaderCallSlot);
  const active = useRef<LocalVoiceCall | null>(null);
  const [display, setDisplay] = useState<Display>({ kind: "idle" });

  function close() {
    if (!active.current) return;
    active.current.close();
    active.current = null;
    onActiveCall(null);
  }

  function end() {
    close();
    setDisplay({ kind: "idle" });
  }

  useEffect(() => {
    window.addEventListener("pagehide", end);
    return () => {
      window.removeEventListener("pagehide", end);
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
      onActiveCall(call.id);
      setDisplay({ kind: "call", status: "Connecting" });
      void call.start().catch((error) => {
        if (active.current === call) onError(error);
      });
    } catch (error) {
      onError(error);
    }
  }

  const headerButtonClass = isPhone ? "icon-button mobile-icon-button" : "icon-button";
  const startButton = (
    <button type="button" className={slot ? headerButtonClass : "chat-pill"}
      aria-label="Start call" title={slot ? "Start call" : undefined}
      disabled={running || display.kind === "call"} onClick={start}>
      <Icon name="call" size={slot ? 20 : 15} />{!slot && " Start call"}
    </button>
  );
  return (
    <>
      {slot?.element && createPortal(startButton, slot.element)}
      {!isPhone && display.kind === "call" ? (
        <section className="feed-card active-voice-call" aria-label="Voice call">
          <span className="active-voice-call-icon"><Icon name="call" size={24} /></span>
          <div className="active-voice-call-details">
            <div className="active-voice-call-title">
              {display.status === "Connecting" ? "Starting voice call" : "Call in progress"}
            </div>
            <div className="active-voice-call-status" role="status">{display.status}</div>
          </div>
          <button type="button" className="button danger end-call" onClick={end}>
            <Icon name="end-call" size={16} /> End call
          </button>
        </section>
      ) : (!slot || display.kind !== "idle") && (
        <div className={`voice-call${slot && display.kind === "call" ? " mobile-call-active" : ""}`}>
          {display.kind === "call" ? (
            <>
              <button type="button" className="chat-pill end-call" onClick={end}>
                <Icon name="end-call" size={15} /> End call
              </button>
              <span className="field-note" role="status">{display.status}</span>
            </>
          ) : !slot && startButton}
          {display.kind === "error" && <span className="field-note" role="alert">{display.message}</span>}
        </div>
      )}
    </>
  );
}
