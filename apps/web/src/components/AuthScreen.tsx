import type { PersonInviteInfo } from "@skishes/protocol";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { acceptInviteAndSignIn, api, dismissInviteToken, loginWithPassword } from "../store.ts";
import { Icon } from "./Icon.tsx";
import { SkishIcon } from "./SkishIcon.tsx";
import { errorMessage } from "../errors.ts";
import { Loading } from "./EmptyState.tsx";

export function AuthScreen({ inviteToken }: { inviteToken?: string | null }) {
  if (inviteToken) {
    return <InviteSetupScreen token={inviteToken} />;
  }
  return <LoginScreen />;
}

/** The centered card under Skishes' icon that sign-in and the first-run walkthrough share. */
export function AuthCard({
  title,
  intro,
  className = "auth-card",
  children,
}: {
  title: string;
  intro: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className="auth-shell">
      <div className={className}>
        <div className="auth-brand">
          <SkishIcon size={64} />
          <h1>{title}</h1>
          {intro}
        </div>

        {children}
      </div>
    </div>
  );
}

/** An error, with an optional button beside it. */
export function ErrorNotice({ error, children }: { error: string; children?: ReactNode }) {
  return (
    <div className="notice error">
      <Icon name="alert" size={16} />
      <span>{error}</span>
      {children}
    </div>
  );
}

function LoginScreen() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!username.trim() || !password || busy) return;
    setBusy(true);
    setError(null);
    const err = await loginWithPassword(username.trim(), password);
    setBusy(false);
    if (err) setError(err);
  };

  return (
    <AuthCard
      title="Skishes"
      intro={<p className="field-note">Sign in with your household account to open your workspace.</p>}
    >
      <form className="auth-form" onSubmit={(e) => void submit(e)}>
        <label className="field">
          <span>Username</span>
          <input
            type="text"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="owner"
            autoFocus
            required
          />
        </label>
        <label className="field">
          <span>Password</span>
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </label>
        {error && <ErrorNotice error={error} />}
        <button type="submit" className="button primary auth-submit" disabled={busy || !username.trim() || !password}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </AuthCard>
  );
}

function InviteSetupScreen({ token }: { token: string }) {
  const [invite, setInvite] = useState<PersonInviteInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setInvite(null);
    setLoadError(null);
    void api
      .getInvite(token)
      .then((info) => {
        if (!active) return;
        setInvite(info);
        setName(info.name);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setLoadError(errorMessage(err, "That invite link is not valid."));
      });
    return () => {
      active = false;
    };
  }, [token]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!invite || busy) return;
    if (password.length < 8) {
      setError("Choose a password that is at least 8 characters long.");
      return;
    }
    if (password !== confirmPassword) {
      setError("The two passwords do not match.");
      return;
    }
    setBusy(true);
    setError(null);
    const err = await acceptInviteAndSignIn(token, password, invite.kind === "invite" ? name : undefined);
    setBusy(false);
    if (err) setError(err);
  };

  return (
    <AuthCard
      title="Skishes"
      intro={
        loadError ? (
          <p className="field-note error">{loadError}</p>
        ) : !invite ? (
          <Loading>Checking your invite link…</Loading>
        ) : invite.kind === "reset" ? (
          <p className="field-note">
            Set a new password for <strong>{invite.name}</strong> (<code>@{invite.username}</code>).
          </p>
        ) : (
          <p className="field-note">
            Finish setting up your account for <code>@{invite.username}</code>. Nobody else here sees your Skishes, threads,
            memory, or integrations.
          </p>
        )
      }
    >
      {loadError && (
        <button type="button" className="button auth-submit" onClick={dismissInviteToken}>
          Go to sign in
        </button>
      )}

      {invite && (
        <form className="auth-form" onSubmit={(e) => void submit(e)}>
          {invite.kind === "invite" && (
            <label className="field">
              <span>Display name</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={60}
                required
              />
            </label>
          )}
          <label className="field">
            <span>New password</span>
            <input
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              minLength={8}
              placeholder="At least 8 characters"
              autoFocus
              required
            />
          </label>
          <label className="field">
            <span>Confirm password</span>
            <input
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              minLength={8}
              required
            />
          </label>
          {error && <ErrorNotice error={error} />}
          <button type="submit" className="button primary auth-submit" disabled={busy || !password || !confirmPassword}>
            {busy ? "Saving…" : invite.kind === "reset" ? "Save password & sign in" : "Create account & sign in"}
          </button>
        </form>
      )}
    </AuthCard>
  );
}
