import type { ComputerLab } from "@skishes/protocol";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "../store.ts";
import { Switch } from "./Switch.tsx";
import { errorMessage } from "../errors.ts";
import { Loading } from "./EmptyState.tsx";

export function ComputersLabSettings() {
  const [lab, setLab] = useState<ComputerLab | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState("");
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
  function installWithPassword(event: FormEvent) {
    event.preventDefault();
    setPassword("");
    void change(() => api.installComputer(password));
  }
  return (
    <div className="lab-settings">
      {error && <p role="alert" className="field-note">{error}</p>}
      {!lab && !error && <Loading>Checking this host…</Loading>}
      {lab && (
        <>
          <Switch on={lab.enabled} disabled={busy} label="Skish computers" onChange={(enabled) => void change(() => api.setComputerLab(enabled))}>
            <strong>Skish computers</strong>
            <span className="field-note">A browser for each Skish, which you can watch live.</span>
          </Switch>
          {setup?.state === "unsupported" && <p className="field-note">{setup.reason}</p>}
          {lab.enabled && setup?.state === "ready" && (
            <p role="status" className="field-note">Installed. Turn on Computer under Tools in a Skish’s settings.</p>
          )}
          {lab.enabled && setup && "packages" in setup && (
            <div className="lab-settings">
              <p className="field-note">Packages: {setup.packages.join(", ")}</p>
              {setup.state === "failed" && <p className="field-note" role="alert">{setup.reason}</p>}
              {setup.state === "password" && (window.isSecureContext ? (
                <form className="lab-settings" onSubmit={installWithPassword}>
                  <label className="field">
                    <span>Password for {setup.account} on the host computer</span>
                    <input type="password" value={password} autoComplete="off" required maxLength={1000} onChange={(event) => setPassword(event.target.value)} />
                  </label>
                  {setup.reason && <p className="field-note" role="alert">{setup.reason}</p>}
                  <p className="field-note">Installing packages needs it. Skishes uses it once and does not save it.</p>
                  <div className="computer-actions"><button className="button primary" type="submit" disabled={busy || !password}>Install</button></div>
                </form>
              ) : (
                <p className="field-note" role="alert">
                  Installing needs a password, and this page’s connection is not encrypted. Open Skishes over HTTPS or on the host itself, or run <code>skishes computer install</code> in a terminal on the host.
                </p>
              ))}
              {setup.state !== "password" && <div className="computer-actions">
                <button className="button" type="button" disabled={busy || installing} onClick={() => void change(() => api.installComputer())}>
                  {installing ? "Installing packages…" : "Download and install packages"}
                </button>
                {!installing && <button className="button" type="button" disabled={busy} onClick={() => void change(() => api.computerLab())}>Check packages</button>}
              </div>}
              {setup.state === "failed" && (
                <p className="field-note">You can also run <code>skishes computer install</code> in a terminal on the host.</p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
