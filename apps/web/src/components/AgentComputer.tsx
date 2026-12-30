import { COMPUTER_KEYS, SkishesApiError, type AgentComputer, type AgentSummary, type ComputerInput, type ComputerKey } from "@skishes/protocol";
import { ArrowLeft, Delete, Monitor, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent } from "react";
import { confirmAction } from "../confirm.ts";
import { api } from "../store.ts";
import { Switch } from "./Switch.tsx";
import { errorMessage } from "../errors.ts";

export function ComputerPermission({ agent }: { agent: AgentSummary }) {
  const [status, setStatus] = useState<AgentComputer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let current = true;
    void api.agentComputer(agent.id).then(
      (next) => { if (current) setStatus(next); },
      (failure: Error) => { if (current) setError(failure.message); },
    );
    return () => { current = false; };
  }, [agent.id, agent.computerEnabled]);

  const enabled = status?.enabled ?? Boolean(agent.computerEnabled);
  async function change(action: () => Promise<AgentComputer>) {
    setBusy(true);
    setError("");
    try {
      setStatus(await action());
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  async function clear() {
    const confirmed = await confirmAction({
      title: "Clear sign-ins?",
      body: `${agent.name}’s browser forgets its sign-ins, history, and everything that sites saved in it.`,
      confirmLabel: "Clear",
      danger: true,
    });
    if (confirmed) await change(() => api.clearAgentComputer(agent.id));
  }

  return (
    <article className="tool-card">
      <Switch on={enabled} disabled={busy || (!enabled && !status?.available)} label="Computer" onChange={() => void change(() => api.setAgentComputer(agent.id, !enabled))}>
          <h4>Computer</h4>
          <p className="tool-card-desc">Browses public websites in its own browser, which you can watch and sign in to sites with. Asks before it presses a button or types.</p>
          {agent.locked && <p className="field-note">The browser’s sign-ins and history stay on this host as plain files, outside the private space.</p>}
          {status && !status.available && <p className="field-note">The host owner needs to set up Skish computers in Settings → Host features.</p>}
          {status?.available && !agent.network && <p className="field-note">Needs Internet for commands, under Access.</p>}
          {error && <p className="field-note" role="alert">{error}</p>}
      </Switch>
      <div className="computer-actions">
        {enabled && status?.available && agent.network && <button type="button" className="button" disabled={busy} onClick={() => setOpen(true)}>Open browser</button>}
        {status?.saved && <button type="button" className="button" disabled={busy} onClick={() => void clear()}>Clear sign-ins</button>}
      </div>
      {open && <ComputerViewer agent={agent} control onClose={() => { setOpen(false); void change(() => api.agentComputer(agent.id)); }} />}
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
      {open && <ComputerViewer agent={agent} control={false} onClose={() => setOpen(false)} />}
    </div>
  );
}

const KEYS: ReadonlySet<string> = new Set(COMPUTER_KEYS);
/** Narrower than this, the browser takes a phone's shape, so that its text is large enough to read. */
const NARROW = "(max-width: 700px)";

function ComputerViewer({ agent, control, onClose }: { agent: AgentSummary; control: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [image, setImage] = useState("");
  const [message, setMessage] = useState("Connecting to the computer…");
  const [controlled, setControlled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const setControl = useCallback(async (next: boolean) => {
    setBusy(true);
    setError("");
    try {
      const status = await api.controlAgentComputer(agent.id, next);
      if (next && matchMedia(NARROW).matches) await api.sendComputerInput(agent.id, [{ type: "shape", narrow: true }]);
      setControlled(status.controlled);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }, [agent.id]);

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => { if (control) void setControl(true); }, [control, setControl]);
  useEffect(() => {
    if (!controlled) return;
    return () => { void api.controlAgentComputer(agent.id, false).catch(() => {}); };
  }, [agent.id, controlled]);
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
          setMessage("Waiting for the Skish’s browser…");
        }
      }
      timer = setTimeout(() => void tick(), controlled ? 150 : 750);
    }
    void tick();
    return () => {
      abort.abort();
      clearTimeout(timer);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [agent.id, controlled]);

  return (
    <dialog ref={dialog} className="computer-viewer" aria-labelledby="computer-viewer-title" onClose={onClose}>
      <header className="computer-viewer-head">
        <h2 id="computer-viewer-title">{agent.name}’s computer</h2>
        <div className="computer-actions">
          <button type="button" className={`button${controlled ? " primary" : ""}`} disabled={busy} onClick={() => void setControl(!controlled)}>
            {controlled ? "Give back control" : "Take control"}
          </button>
          <form method="dialog"><button type="submit" className="icon-button" aria-label="Close"><X size={18} aria-hidden="true" /></button></form>
        </div>
      </header>
      {error && <p className="field-note" role="alert">{error}</p>}
      {controlled
        ? <ControlledScreen agent={agent} image={image} message={message} onLost={() => setControlled(false)} />
        : <div className="computer-viewer-screen">
            {image ? <img src={image} alt={`Live view of ${agent.name}’s browser`} /> : <p role="status">{message}</p>}
          </div>}
    </dialog>
  );
}

/** The browser while the person uses it. Their mouse, touches, and keys go to the page in the order in which they made them. */
function ControlledScreen({ agent, image, message, onLost }: { agent: AgentSummary; image: string; message: string; onLost: () => void }) {
  const screen = useRef<HTMLDivElement>(null);
  const waiting = useRef<ComputerInput[]>([]);
  const sending = useRef(false);
  const touch = useRef<{ x: number; y: number; scrolled: boolean } | null>(null);
  const [address, setAddress] = useState("");
  /** The address that the person is writing, while it differs from the page's. */
  const [draft, setDraft] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [password, setPassword] = useState(false);
  const [error, setError] = useState("");

  const send = useCallback(async (...events: ComputerInput[]) => {
    const queue = waiting.current;
    for (const event of events) {
      // Only the newest place of the mouse matters while the last request is on its way.
      if (event.type === "move" && queue.at(-1)?.type === "move") queue.pop();
      queue.push(event);
    }
    if (sending.current) return;
    sending.current = true;
    try {
      while (queue.length) {
        const result = await api.sendComputerInput(agent.id, queue.splice(0, 50));
        setPassword(result.password);
        setAddress(result.url === "about:blank" ? "" : result.url);
        setError("");
      }
    } catch (failure) {
      queue.length = 0;
      setError(errorMessage(failure));
      if (failure instanceof SkishesApiError && failure.status === 409) onLost();
    } finally {
      sending.current = false;
    }
  }, [agent.id, onLost]);

  const place = (event: { clientX: number; clientY: number }) => {
    const box = screen.current!.querySelector("img")?.getBoundingClientRect();
    if (!box?.width || !box.height) return null;
    const within = (value: number) => Math.min(1, Math.max(0, value));
    return { x: within((event.clientX - box.left) / box.width), y: within((event.clientY - box.top) / box.height) };
  };

  useEffect(() => {
    const element = screen.current!;
    // React's own wheel listener cannot keep the dialog from scrolling too.
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const at = place(event);
      if (at) void send({ type: "wheel", ...at, by: Math.max(-2_000, Math.min(2_000, event.deltaY * (event.deltaMode === 1 ? 40 : 1))) });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [send]);

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    const at = place(event);
    if (!at || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    if (event.pointerType === "touch") touch.current = { x: event.clientX, y: event.clientY, scrolled: false };
    else void send({ type: "down", ...at });
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const at = place(event);
    if (!at) return;
    const start = touch.current;
    if (!start) {
      if (event.pointerType !== "touch" && event.buttons === 1) void send({ type: "move", ...at });
      return;
    }
    const by = start.y - event.clientY;
    if (!start.scrolled && Math.abs(by) < 10) return;
    touch.current = { x: event.clientX, y: event.clientY, scrolled: true };
    if (by) void send({ type: "wheel", ...at, by: by * 1.5 });
  }

  function onPointerUp(event: PointerEvent<HTMLDivElement>) {
    const at = place(event);
    const start = touch.current;
    touch.current = null;
    if (!at || event.button !== 0) return;
    if (event.pointerType !== "touch") void send({ type: "up", ...at });
    else if (start && !start.scrolled) void send({ type: "down", ...at }, { type: "up", ...at });
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    const command = event.ctrlKey || event.metaKey;
    if (command && event.key.toLowerCase() === "a") void send({ type: "key", key: "SelectAll" });
    else if (command) return;
    else if (KEYS.has(event.key)) void send({ type: "key", key: event.key as ComputerKey, shift: event.shiftKey });
    else if ([...event.key].length === 1) void send({ type: "text", text: event.key });
    else return;
    event.preventDefault();
  }

  function open(event: FormEvent) {
    event.preventDefault();
    const url = (draft ?? address).trim();
    if (url) void send({ type: "open", url: /^https?:\/\//i.test(url) ? url : `https://${url}` });
    setDraft(null);
    screen.current?.focus();
  }

  function type(event: FormEvent) {
    event.preventDefault();
    if (typed) void send({ type: "text", text: typed });
    setTyped("");
  }

  return (
    <>
      <form className="computer-bar" onSubmit={open}>
        <button type="button" className="button" aria-label="Back" onClick={() => void send({ type: "back" })}><ArrowLeft size={15} aria-hidden="true" /></button>
        <input
          type="text" inputMode="url" value={draft ?? address} aria-label="Address" placeholder="reddit.com" autoComplete="off" autoCapitalize="none"
          autoCorrect="off" spellCheck={false} onChange={(event) => setDraft(event.target.value)} onBlur={() => { if (draft === address) setDraft(null); }}
        />
        <button type="submit" className="button">Go</button>
      </form>
      {error && <p className="field-note" role="alert">{error}</p>}
      <div
        ref={screen} className="computer-viewer-screen controlled" tabIndex={0} role="application" aria-label={`${agent.name}’s browser. Click and type here.`}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => { touch.current = null; }}
        onKeyDown={onKeyDown} onPaste={(event) => {
          event.preventDefault();
          const text = event.clipboardData.getData("text").slice(0, 2_000);
          if (text) void send({ type: "text", text });
        }}
      >
        {image ? <img src={image} alt="" draggable={false} /> : <p role="status">{message}</p>}
      </div>
      <form className="computer-bar" onSubmit={type}>
        <input
          type={password ? "password" : "text"} value={typed} aria-label="Type into the page" placeholder={password ? "Password" : "Type into the page"}
          autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={2_000} onChange={(event) => setTyped(event.target.value)}
        />
        <button type="submit" className="button">Type</button>
        <button type="button" className="button" aria-label="Delete a character" onClick={() => void send({ type: "key", key: "Backspace" })}><Delete size={15} aria-hidden="true" /></button>
        <button type="button" className="button" onClick={() => void send({ type: "key", key: "Enter" })}>Enter</button>
      </form>
      <p className="field-note">{agent.name} cannot see this or use the browser until you give back control. Sign-ins stay in this browser, and {agent.name} can use them.</p>
    </>
  );
}
