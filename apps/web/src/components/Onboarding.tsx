import type { NewAgentModel } from "@skishes/protocol";
import { useState, type FormEvent } from "react";
import { newAgentChoice, providerChoices } from "../providers.ts";
import {
  createFirstAgent,
  finishOnboarding,
  loadHarnesses,
  logoutAccount,
  openSettings,
  saveAgentTools,
  useAuth,
  useHarnesses,
  useStore,
} from "../store.ts";
import { Icon } from "./Icon.tsx";
import { SkishIcon } from "./SkishIcon.tsx";

type Step = "provider" | "agent" | "google";

const STEPS: Array<{ id: Step; label: string }> = [
  { id: "provider", label: "Model provider" },
  { id: "agent", label: "First agent" },
  { id: "google", label: "Google" },
];

/**
 * The first-run walkthrough. It shows while the person has no agents: it checks that a model
 * provider is ready, makes their first agent, and then offers Google.
 */
export function Onboarding() {
  const auth = useAuth();
  const loaded = useStore((s) => s.harnesses !== null);
  const harnesses = useHarnesses();
  const made = useStore((s) => s.onboarding);
  const ready = providerChoices(harnesses);
  const preferred = useStore((s) => s.preferences.newAgentModel);
  const step: Step | null = made ? "google" : !loaded ? null : ready.length === 0 ? "provider" : "agent";
  const current = STEPS.findIndex((item) => item.id === step);
  const name = auth?.person?.name;

  return (
    <div className="auth-shell">
      <div className="auth-card onboarding-card">
        <div className="auth-brand">
          <SkishIcon size={64} />
          <h1>{name ? `Welcome, ${name}` : "Welcome to Skishes"}</h1>
          <p className="field-note">A few steps set up your first agent. Everything here stays private to you.</p>
        </div>

        <ol className="onboarding-steps" aria-label="Setup steps">
          {STEPS.map((item, index) => (
            <li
              key={item.id}
              className={index < current ? "done" : index === current ? "current" : undefined}
              aria-current={index === current ? "step" : undefined}
            >
              <span className="onboarding-step-mark" aria-hidden="true">
                {index < current ? <Icon name="check" size={12} /> : index + 1}
              </span>
              {item.label}
            </li>
          ))}
        </ol>

        {step === null && <p className="field-note">Checking your model providers…</p>}
        {step === "provider" && <ProviderStep isOwner={auth?.person?.role !== "member"} />}
        {step === "agent" && <AgentStep choice={newAgentChoice(harnesses, preferred)} />}
        {step === "google" && made && <GoogleStep agentId={made.agentId} />}

        {auth?.authRequired && (
          <button type="button" className="link onboarding-signout" onClick={() => void logoutAccount()}>
            Sign out
          </button>
        )}
      </div>
    </div>
  );
}

function ProviderStep({ isOwner }: { isOwner: boolean }) {
  const [checking, setChecking] = useState(false);

  const check = async () => {
    setChecking(true);
    await loadHarnesses().catch(() => {});
    setChecking(false);
  };

  return (
    <div className="onboarding-step">
      <h2>Connect a model provider</h2>
      {isOwner ? (
        <>
          <p className="field-note">
            Agents need a model to answer. Sign in with ChatGPT, or add an API key for OpenAI, Anthropic, OpenRouter, or a
            local model. This step moves on by itself once one is ready.
          </p>
          <button type="button" className="button primary auth-submit" onClick={() => openSettings({ section: "providers" })}>
            Open provider settings
          </button>
        </>
      ) : (
        <>
          <p className="field-note">
            Agents need a model to answer, and none is connected yet. Ask the person who runs Skishes to connect one under
            Settings → Providers.
          </p>
          <button type="button" className="button auth-submit" disabled={checking} onClick={() => void check()}>
            {checking ? "Checking…" : "Check again"}
          </button>
        </>
      )}
    </div>
  );
}

function AgentStep({ choice }: { choice: NewAgentModel }) {
  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    const failed = await createFirstAgent({
      name: name.trim(),
      ...choice,
      instructions: purpose.trim(),
    });
    // On success the walkthrough moves to its next step, and this form goes away.
    if (failed) {
      setError(failed);
      setBusy(false);
    }
  };

  return (
    <form className="onboarding-step auth-form" onSubmit={(e) => void submit(e)}>
      <h2>Make your first agent</h2>
      <p className="field-note">
        An agent is someone you talk to in Skishes. You can make more later, each with its own job.
      </p>
      <label className="field">
        <span>Name</span>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={60}
          placeholder="Juniper"
          autoFocus
          required
        />
      </label>
      <label className="field">
        <span>What should it help with?</span>
        <textarea
          value={purpose}
          onChange={(e) => setPurpose(e.target.value)}
          rows={5}
          placeholder="Plan meals for the week, keep track of school events, and answer questions about the house."
        />
      </label>
      <p className="field-note">
        This becomes the agent's instructions. You can change them, and its model and tools, from the agent's settings.
      </p>
      {error && (
        <div className="notice error">
          <Icon name="alert" size={16} />
          <span>{error}</span>
        </div>
      )}
      <button type="submit" className="button primary auth-submit" disabled={busy || !name.trim()}>
        {busy ? "Creating…" : "Create agent"}
      </button>
    </form>
  );
}

function GoogleStep({ agentId }: { agentId: string }) {
  const google = useStore((s) => s.integrations?.google ?? null);
  const agentName = useStore((s) => s.agents.find((agent) => agent.id === agentId)?.name ?? "your agent");
  const [gmail, setGmail] = useState(true);
  const [calendar, setCalendar] = useState(true);
  const [busy, setBusy] = useState(false);
  const connected = google?.connected === true;
  const hasGmail = google?.services.includes("gmail") ?? false;
  const hasCalendar = google?.services.includes("calendar") ?? false;

  const finish = async () => {
    setBusy(true);
    if (connected && ((hasGmail && gmail) || (hasCalendar && calendar))) {
      await saveAgentTools(agentId, {
        ...(hasGmail && gmail ? { gmail_read: true } : {}),
        ...(hasCalendar && calendar ? { calendar_read: true } : {}),
      });
    }
    finishOnboarding();
  };

  return (
    <div className="onboarding-step">
      <h2>Connect Google</h2>
      {connected ? (
        <>
          <p className="field-note">
            Google is connected as <strong>{google.email}</strong>. Choose what {agentName} may read. It can draft mail or
            propose calendar changes only after you turn those on in its Tools, and each change waits for your approval.
          </p>
          {hasGmail && (
            <label className="onboarding-check">
              <input type="checkbox" checked={gmail} onChange={(e) => setGmail(e.target.checked)} />
              <span>Let {agentName} read Gmail</span>
            </label>
          )}
          {hasCalendar && (
            <label className="onboarding-check">
              <input type="checkbox" checked={calendar} onChange={(e) => setCalendar(e.target.checked)} />
              <span>Let {agentName} read your calendar</span>
            </label>
          )}
          <button type="button" className="button primary auth-submit" disabled={busy} onClick={() => void finish()}>
            {busy ? "Saving…" : `Open ${agentName}`}
          </button>
        </>
      ) : (
        <>
          <p className="field-note">
            This step is optional. With Google connected, {agentName} can read your Gmail and calendar when you ask. You
            can also do this later under Settings → Integrations.
          </p>
          <button
            type="button"
            className="button primary auth-submit"
            onClick={() => openSettings({ section: "integrations" })}
          >
            Connect Google
          </button>
          <button type="button" className="button auth-submit" onClick={finishOnboarding}>
            Skip for now
          </button>
        </>
      )}
    </div>
  );
}
