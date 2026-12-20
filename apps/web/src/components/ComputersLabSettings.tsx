import type { ComputerLab } from "@skishes/protocol";
import { useEffect, useState } from "react";
import { api } from "../store.ts";
import { Switch } from "./Switch.tsx";
import { errorMessage } from "../errors.ts";
import { Loading } from "./EmptyState.tsx";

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
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  const setup = lab?.setup;
  return (
    <div className="lab-settings">
      {error && <p role="alert" className="field-note">{error}</p>}
      {!lab && !error && <Loading>Checking this host…</Loading>}
      {lab && (
        <>
          <Switch on={lab.enabled} disabled={busy} label="Skish computers" onChange={(enabled) => void change(() => api.setComputerLab(enabled))}>
            <strong>Skish computers</strong>
            <span className="field-note">Give selected Skishes a Linux browser that you can watch live. Each Skish needs its own permission in Tools.</span>
          </Switch>
          {setup?.state === "unsupported" && <p className="field-note">{setup.reason}</p>}
          {lab.enabled && setup?.state === "ready" && (
            <p role="status" className="field-note">Packages are installed. Enable Computer in a Skish’s Tools settings.</p>
          )}
          {lab.enabled && setup && "packages" in setup && (
            <div className="lab-settings">
              <p className="field-note">Skishes installs these packages on the host. {setup.packages.join(", ")}.</p>
              {setup.state === "failed" && <p className="field-note" role="alert">{setup.reason}</p>}
              <div className="computer-actions">
                <button className="button" type="button" disabled={busy || installing} onClick={() => void change(() => api.installComputer())}>
                  {installing ? "Installing packages…" : "Download and install packages"}
                </button>
                {!installing && <button className="button" type="button" disabled={busy} onClick={() => void change(() => api.computerLab())}>Check packages</button>}
              </div>
              {setup.state !== "installing" && (
                <p className="field-note">If the host needs administrator approval, run <code>skishes computer install</code> in a terminal on that host.</p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
