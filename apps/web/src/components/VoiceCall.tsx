import type { AgentSummary, Message } from "@skishes/protocol";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { LocalVoiceCall, type CallStatus } from "../voice-call.ts";
import type { AvatarState } from "../avatar/engine.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { useNow } from "../hooks.ts";
import { useVoiceTranscript, VoiceTranscriptDialog } from "./VoiceTranscript.tsx";
import { Icon, type IconName } from "./Icon.tsx";
import { useStore } from "../store.ts";

type Display = { kind: "idle" } | { kind: "call"; status: CallStatus } | { kind: "error"; message: string };

export const HeaderCallSlot = createContext<{ element: HTMLDivElement | null } | null>(null);

export function VoiceCall({ threadId, agent, messages, running, onReviewRequest, isPhone, onActiveCall }: {
  threadId: string;
  messages: readonly Message[];
  running: boolean;
  onReviewRequest: (() => void) | undefined;
  agent: AgentSummary;
  isPhone: boolean;
  onActiveCall: (callId: string | null) => void;
}) {
  const slot = useContext(HeaderCallSlot);
  const active = useRef<LocalVoiceCall | null>(null);
  const [display, setDisplay] = useState<Display>({ kind: "idle" });

  const startButton = useRef<HTMLButtonElement>(null);

  function close() {
    if (!active.current) return;
    active.current.close();
    active.current = null;
    onActiveCall(null);
  }

  function end() {
    close();
    setDisplay({ kind: "idle" });
    requestAnimationFrame(() => startButton.current?.focus());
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
      setDisplay({ kind: "error", message: "Open Skishes over HTTPS or on localhost to use the microphone." });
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
      const call = new LocalVoiceCall(threadId, agent.id, onStatus, onError);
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

  if (display.kind === "call" && active.current) {
    return <ActiveCall call={active.current} status={display.status} agent={agent} threadId={threadId}
      messages={messages} onReviewRequest={onReviewRequest} onEnd={end} />;
  }

  const label = `Call ${agent.name}`;
  const handset = (
    <button type="button" ref={startButton} className={isPhone ? "icon-button mobile-icon-button" : "icon-button"}
      aria-label={label} title={label} disabled={running} onClick={start}>
      <Icon name="call" size={20} />
    </button>
  );
  return <>
    {slot ? slot.element && createPortal(handset, slot.element) : handset}
    {display.kind === "error" && <p className="voice-call-error" role="alert">{display.message}</p>}
  </>;
}

function CallDuration({ startedAt }: { startedAt: number }) {
  const now = useNow(1000);
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  return <span className="call-duration">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>;
}

function ActiveCall({ call, status, agent, threadId, messages, onReviewRequest, onEnd }: {
  call: LocalVoiceCall;
  status: CallStatus;
  agent: AgentSummary;
  threadId: string;
  messages: readonly Message[];
  onReviewRequest: (() => void) | undefined;
  onEnd: () => void;
}) {
  const [compact, setCompact] = useState(false);
  const [muted, setMuted] = useState(false);
  const [showTranscript, setShowTranscript] = useState(false);
  const tapToStop = useStore((s) => s.preferences.voiceInterruption === "tap");
  useEffect(() => call.setReviewNeeded(!!onReviewRequest), [call, !!onReviewRequest]);
  const transcript = useVoiceTranscript(threadId, call.id, messages.filter((m) => m.voiceCallId === call.id), showTranscript);
  const resize = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { resize.current?.focus({ preventScroll: true }); }, [compact]);

  const states = {
    Connecting: ["Connecting…", "Opening the microphone.", "idle", "clock"],
    Listening: muted ? ["Microphone muted", "Unmute to speak.", "idle", "muted"]
      : ["Listening to you", "Speak when you’re ready.", "listening", "audio"],
    Transcribing: ["Transcribing…", "Turning your words into text.", "working", "note"],
    "Waiting for reply": [`${agent.name} is thinking`, "Waiting for a reply.", "thinking", "more"],
    Speaking: [`${agent.name} is speaking`, muted ? "Your microphone is muted." : tapToStop ? "Tap Stop to interrupt." : "Speak or tap Stop to interrupt.", "speaking", "audio"],
  } satisfies Record<CallStatus, [string, string, AvatarState, IconName]>;
  const [label, hint, mood, icon] = states[status];
  const statusLine = <div className="call-status" role="status"><Icon name={icon} size={18} />{label}</div>;
  const avatar = <div className="call-orbit"><AgentAvatar agent={agent} size={compact ? 34 : 84} state={mood} /></div>;
  const clock = <span className="call-session"><Icon name="call" size={15} />Voice call · <CallDuration startedAt={call.startedAt} /></span>;
  const resizeLabel = compact ? "Expand call" : "Minimize";
  const resizeButton = <button className="call-resize" ref={resize} type="button" onClick={() => setCompact(!compact)}
    aria-label={resizeLabel} title={resizeLabel}><Icon name={compact ? "external" : "down"} size={18} />{!compact && resizeLabel}</button>;
  function control(name: string, glyph: IconName, click: () => void, extra = "", disabled = false) {
    return <button className={`call-control ${extra}`} type="button" onClick={click} aria-label={name} title={name} disabled={disabled}>
      <span><Icon name={glyph} size={21} /></span>{(!compact || extra === "hang-up") && name}
    </button>;
  }
  const controls = <div className="call-controls">
    {control(muted ? "Unmute" : "Mute", muted ? "muted" : "mic", () => {
      call.setMuted(!muted);
      setMuted(!muted);
    }, muted ? "is-muted" : "", status === "Connecting")}
    {compact && status === "Speaking" && control("Stop", "stop", () => call.interrupt())}
    {compact ? resizeButton : control("Transcript", "note", () => setShowTranscript(true))}
    {control("End call", "end-call", onEnd, "hang-up")}
  </div>;
  return (
    <section className={compact ? "call-dock" : "call-screen"} aria-label={`Voice call with ${agent.name}`}>
      {compact ? <>
        {avatar}<div className="call-dock-status">{clock}{statusLine}</div>
      </> : <>
        <div className="call-top">{clock}{resizeButton}</div>
        <div className="call-center">
          {avatar}<h1>{agent.name}</h1>{statusLine}<p>{hint}</p>
          {status === "Speaking" && <button className="button call-stop" type="button" onClick={() => call.interrupt()}>
            <Icon name="stop" size={16} />Stop
          </button>}
          {onReviewRequest && <button className="button" type="button" onClick={() => {
            setCompact(true);
            onReviewRequest();
          }}>Review request in chat</button>}
        </div>
      </>}
      {controls}
      {showTranscript && <VoiceTranscriptDialog transcript={transcript} agentName={agent.name}
        onClose={() => setShowTranscript(false)} />}
    </section>
  );
}
