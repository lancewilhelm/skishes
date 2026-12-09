import type { Message } from "@staf/protocol";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { formatElapsedVerbose } from "../sidebar.ts";
import { api } from "../store.ts";
import { Icon } from "./Icon.tsx";
import { MessageView } from "./MessageView.tsx";

export function VoiceTranscriptCard({ threadId, callId, messages, agentName, onContinue }: {
  threadId: string;
  callId: string;
  messages: readonly Message[];
  agentName: string;
  onContinue: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [open, setOpen] = useState(false);
  const [stored, setStored] = useState<Message[] | null>(null);
  const [error, setError] = useState("");

  useLayoutEffect(() => {
    if (open && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let closed = false;
    void api.getVoiceTranscript(threadId, callId).then((result) => {
      if (!closed) setStored(result);
    }, () => {
      if (!closed) setError("Staf could not load the full transcript.");
    });
    return () => { closed = true; };
  }, [open, threadId, callId]);

  const latest = new Map(stored?.map((message) => [message.id, message]));
  for (const message of messages) latest.set(message.id, message);
  const transcript = [...latest.values()];
  const first = transcript[0];
  const last = transcript.at(-1);
  if (!first || !last) return null;
  const spoken = transcript.find((message) => message.role === "user")?.text ?? "";
  const elapsed = (last.completedAt ?? last.createdAt) - first.createdAt;
  const date = new Date(first.createdAt);
  const time = new Date().toDateString() === date.toDateString()
    ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const details = elapsed >= 1000 ? `${time} · ${formatElapsedVerbose(elapsed)}` : time;

  function show() {
    setStored(null);
    setError("");
    setOpen(true);
  }

  return (
    <>
      <article className="message feed-card voice-transcript-card">
        <div className="voice-transcript-card-head">
          <span className="voice-transcript-icon"><Icon name="call" size={16} /></span>
          <div>
            <div className="voice-transcript-title">Voice call</div>
            <span className="feed-card-time">{details}</span>
          </div>
        </div>
        {spoken && <p className="voice-transcript-preview">{spoken}</p>}
        <div className="feed-card-actions">
          <button className="button" type="button" onClick={show}>Open transcript</button>
        </div>
      </article>
      <dialog className="voice-transcript" ref={dialog} aria-labelledby={heading} onClose={() => setOpen(false)}>
        {open && (
          <>
            <header className="voice-transcript-head">
              <div>
                <h2 id={heading}>Voice transcript</h2>
                <span className="feed-card-time">{details}</span>
              </div>
              <button type="button" className="icon-button" aria-label="Close transcript" onClick={() => dialog.current?.close()}>
                <Icon name="close" size={18} />
              </button>
            </header>
            <div className="voice-transcript-messages">
              {error && <p className="field-note" role="alert">{error}</p>}
              {!error && !stored && <p className="field-note" role="status">Loading transcript…</p>}
              {transcript.map((message) => (
                <section className="voice-transcript-turn" key={message.id}>
                  <span className="voice-transcript-speaker">{message.role === "user" ? "You" : agentName}</span>
                  <MessageView message={message} />
                </section>
              ))}
            </div>
            <footer className="voice-transcript-footer">
              <button type="button" className="button" onClick={() => { dialog.current?.close(); onContinue(); }}>
                Continue in chat
              </button>
            </footer>
          </>
        )}
      </dialog>
    </>
  );
}
