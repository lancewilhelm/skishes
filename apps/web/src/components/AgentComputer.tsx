import type { AgentComputer, AgentSummary } from "@skishes/protocol";
import { Monitor } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../store.ts";
import { Switch } from "./ConnectionsPane.tsx";

export function ComputerPermission({ agent }: { agent: AgentSummary }) {
  const [status, setStatus] = useState<AgentComputer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    void api.agentComputer(agent.id).then(
      (next) => { if (current) setStatus(next); },
      (failure: Error) => { if (current) setError(failure.message); },
    );
    return () => { current = false; };
  }, [agent.id, agent.computerEnabled]);

  const enabled = status?.enabled ?? Boolean(agent.computerEnabled);
  async function toggle() {
    setBusy(true);
    setError("");
    try {
      setStatus(await api.setAgentComputer(agent.id, !enabled));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="tool-card">
      <Switch on={enabled} disabled={busy || (!enabled && !status?.available)} label="Computer" onChange={() => void toggle()}>
          <h4>Computer</h4>
          <p className="tool-card-desc">Let this agent browse public websites in its own browser. You can watch it from the conversation.</p>
          {status && !status.available && <p className="field-note">The host owner needs to enable and set up Agent computers in Labs.</p>}
          {status?.available && !agent.network && <p className="field-note">This agent also needs network access in its profile.</p>}
          {error && <p className="field-note" role="alert">{error}</p>}
      </Switch>
    </article>
  );
}

export function WatchComputer({ agent }: { agent: AgentSummary }) {
  const [running, setRunning] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let current = true;
    async function check() {
      if (document.hidden) return;
      const status = await api.agentComputer(agent.id).catch(() => null);
      if (current) setRunning(Boolean(status?.running));
    }
    void check();
    const id = setInterval(() => void check(), 2_000);
    return () => { current = false; clearInterval(id); };
  }, [agent.id]);

  if (!running && !open) return null;
  return (
    <div className="computer-watch">
      {running && <button className="button" type="button" onClick={() => setOpen(true)}><Monitor size={15} aria-hidden="true" /> Watch computer</button>}
      {open && <ComputerViewer agent={agent} onClose={() => setOpen(false)} />}
    </div>
  );
}

function ComputerViewer({ agent, onClose }: { agent: AgentSummary; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [image, setImage] = useState("");
  const [message, setMessage] = useState("Connecting to the computer…");

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let objectUrl = "";
    async function tick() {
      if (!document.hidden) {
        try {
          const frame = await api.agentComputerFrame(agent.id, abort.signal);
          if (abort.signal.aborted) return;
          const next = URL.createObjectURL(frame);
          if (objectUrl) URL.revokeObjectURL(objectUrl);
          objectUrl = next;
          setImage(next);
          setMessage("");
        } catch {
          if (abort.signal.aborted) return;
          if (objectUrl) URL.revokeObjectURL(objectUrl);
          objectUrl = "";
          setImage("");
          setMessage("Waiting for the agent’s browser…");
        }
      }
      timer = setTimeout(() => void tick(), 750);
    }
    void tick();
    return () => {
      abort.abort();
      clearTimeout(timer);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [agent.id]);

  return (
    <dialog ref={dialog} className="computer-viewer" aria-labelledby="computer-viewer-title" onClose={onClose}>
      <header className="computer-viewer-head">
        <h2 id="computer-viewer-title">{agent.name}’s computer</h2>
        <form method="dialog"><button type="submit" className="button">Close</button></form>
      </header>
      <div className="computer-viewer-screen">
        {image ? <img src={image} alt={`Live view of ${agent.name}’s browser`} /> : <p role="status">{message}</p>}
      </div>
    </dialog>
  );
}
