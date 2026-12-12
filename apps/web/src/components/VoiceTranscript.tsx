import type { Message } from "@skishes/protocol";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { formatElapsedVerbose } from "../sidebar.ts";
import { api } from "../store.ts";
import { Icon } from "./Icon.tsx";
import { MessageView } from "./MessageView.tsx";

export function useVoiceTranscript(threadId: string, callId: string, messages: readonly Message[], open: boolean) {
  const [stored, setStored] = useState<Message[] | null>(null);
  const [error, setError] = useState("");
  const hasMessages = messages.length > 0;

  useEffect(() => {
    if (!open || !hasMessages) return;
    setError("");
    let closed = false;
    void api.getVoiceTranscript(threadId, callId).then((result) => {
      if (!closed) setStored(result);
    }, () => {
      if (!closed) setError("Skishes could not load the full transcript.");
    });
    return () => { closed = true; };
  }, [threadId, callId, open, hasMessages]);

  const latest = new Map(stored?.map((message) => [message.id, message]));
  for (const message of messages) latest.set(message.id, message);
  return { turns: [...latest.values()], loading: hasMessages && !error && !stored, error };
}

export function VoiceTranscriptCard({ threadId, callId, messages, agentName, onContinue }: {
  threadId: string;
  callId: string;
  messages: readonly Message[];
  agentName: string;
  onContinue: () => void;
}) {
  const [open, setOpen] = useState(false);
  const transcript = useVoiceTranscript(threadId, callId, messages, open);
  const first = transcript.turns[0];
  const last = transcript.turns.at(-1);
  if (!first || !last) return null;
  const spoken = transcript.turns.find((message) => message.role === "user")?.text ?? "";
  const elapsed = (last.completedAt ?? last.createdAt) - first.createdAt;
  const date = new Date(first.createdAt);
  const time = new Date().toDateString() === date.toDateString()
    ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const details = elapsed >= 1000 ? `${time} · ${formatElapsedVerbose(elapsed)}` : time;

  return (
    <>
      <article className="message feed-card voice-transcript-card">
        <div className="voice-transcript-card-head">
          <span className="voice-transcript-icon"><Icon name="call" size={16} /></span>
          <div>
            <div className="voice-transcript-title">Voice call</div>
            <span className="feed-card-time">{details}</span>
          </div>
          <button type="button" className="icon-button feed-card-open" onClick={() => setOpen(true)}
            title="Open transcript" aria-label="Open transcript">
            <Icon name="open" size={16} />
          </button>
        </div>
        {spoken && <p className="voice-transcript-preview">{spoken}</p>}
      </article>
      {open && <VoiceTranscriptDialog transcript={transcript}
        agentName={agentName} details={details} onClose={() => setOpen(false)} onContinue={onContinue} />}
    </>
  );
}

export function VoiceTranscriptDialog({ transcript, agentName, details, onClose, onContinue }: {
  transcript: ReturnType<typeof useVoiceTranscript>;
  agentName: string;
  details?: string;
  onClose: () => void;
  onContinue?: () => void;
}) {
  const heading = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const live = !onContinue;
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  useLayoutEffect(() => {
    if (live && follow.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [live, transcript.turns]);

  return (
    <dialog className="voice-transcript" ref={dialog} aria-labelledby={heading} onClose={onClose}>
      <header className="voice-transcript-head">
        <div>
          <h2 id={heading}>{live ? "Live transcript" : "Voice transcript"}</h2>
          {details && <span className="feed-card-time">{details}</span>}
        </div>
        <button type="button" className="icon-button" aria-label="Close transcript" onClick={() => dialog.current?.close()}>
          <Icon name="close" size={18} />
        </button>
      </header>
      <div className="voice-transcript-messages" ref={list} onScroll={({ currentTarget: el }) => {
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      }}>
        {transcript.error && <p className="field-note" role="alert">{transcript.error}</p>}
        {!transcript.turns.length && <p className="field-note">Your words will appear here after you speak.</p>}
        {transcript.loading && <p className="field-note" role="status">Loading transcript…</p>}
        {transcript.turns.map((message) => (
          <section className="voice-transcript-turn" key={message.id}>
            <span className="voice-transcript-speaker">{message.role === "user" ? "You" : agentName}</span>
            <MessageView message={message} />
          </section>
        ))}
      </div>
      <footer className="voice-transcript-footer">
        <button type="button" className="button" onClick={() => { dialog.current?.close(); onContinue?.(); }}>
          {live ? "Back to call" : "Continue in chat"}
        </button>
      </footer>
    </dialog>
  );
}
