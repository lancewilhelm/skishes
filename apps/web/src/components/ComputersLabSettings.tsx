import type { ComputerLab } from "@staf/protocol";
import { useEffect, useState } from "react";
import { api } from "../store.ts";
import { Switch } from "./ConnectionsPane.tsx";

export function ComputersLabSettings() {
  const [lab, setLab] = useState<ComputerLab | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const installing = lab?.setup.state === "installing";

  const check = () => api.computerLab().then(setLab, (failure: Error) => setError(failure.message));
  useEffect(() => { void check(); }, []);
  useEffect(() => {
    if (!installing) return;
    const id = setInterval(() => void check(), 1_500);
    return () => clearInterval(id);
  }, [installing]);

  async function change(action: () => Promise<ComputerLab>) {
    setBusy(true);
    setError("");
    try {
      setLab(await action());
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  const setup = lab?.setup;
  return (
    <div className="computers-lab-settings">
      {error && <p role="alert" className="field-note">{error}</p>}
      {!lab && !error && <p role="status">Checking this host…</p>}
      {lab && (
        <article className="tool-card">
          <Switch on={lab.enabled} disabled={busy} label="Agent computers" onChange={(enabled) => void change(() => api.setComputerLab(enabled))}>
            <h3>Agent computers</h3>
            <p className="tool-card-desc">Give selected agents a Linux browser that you can watch live. Each agent needs its own permission in Tools.</p>
          </Switch>
          {setup?.state === "unsupported" && <p className="field-note">{setup.reason}</p>}
          {lab.enabled && setup?.state === "ready" && (
            <p role="status" className="field-note">Packages are installed. Enable Computer in an agent’s Tools settings.</p>
          )}
          {lab.enabled && setup && "packages" in setup && (
            <div className="computer-setup">
              <p className="field-note">Staf installs these packages on the host. {setup.packages.join(", ")}.</p>
              {setup.state === "failed" && <p className="field-note" role="alert">{setup.reason}</p>}
              <div className="computer-actions">
                <button className="button" type="button" disabled={busy || installing} onClick={() => void change(() => api.installComputer())}>
                  {installing ? "Installing packages…" : "Download and install packages"}
                </button>
                {!installing && <button className="button" type="button" disabled={busy} onClick={() => void change(() => api.computerLab())}>Check packages</button>}
              </div>
              {setup.state !== "installing" && (
                <p className="field-note">If the host needs administrator approval, run <code>staf computer install</code> in a terminal on that host.</p>
              )}
            </div>
          )}
        </article>
      )}
    </div>
  );
}
