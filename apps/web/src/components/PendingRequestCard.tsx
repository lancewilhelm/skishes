import type { PendingRequest, QuestionPendingRequest, SecretPendingRequest } from "@skishes/protocol";
import { useState, type FormEvent } from "react";
import {
  approvePendingRequest,
  cancelPendingRequest,
  rejectPendingRequest,
  submitSecretRequest,
} from "../store.ts";
import { answerText } from "../question-dock.ts";
import { Icon } from "./Icon.tsx";

export function PendingRequestCard({ request }: { request: PendingRequest }) {
  if (request.kind === "question") {
    // A pending question docks on the message box, so the conversation shows only the answers.
    if (request.status === "pending") return null;
    return request.status === "submitted" ? <QuestionRecord request={request} /> : <ResolvedRequestBanner request={request} />;
  }
  if (request.status !== "pending") {
    return <ResolvedRequestBanner request={request} />;
  }
  if (request.kind === "secret") {
    return <SecretRequestForm request={request} />;
  }
  return <ApprovalRequestCard request={request} />;
}

function ApprovalRequestCard({ request }: { request: Extract<PendingRequest, { kind: "approval" }> }) {
  const [busy, setBusy] = useState(false);

  const decide = async (approved: boolean) => {
    setBusy(true);
    if (approved) await approvePendingRequest(request);
    else await rejectPendingRequest(request);
    setBusy(false);
  };

  return (
    <article className="proposal-card request-card request-approval">
      <div className="proposal-head">
        <span className="proposal-title">
          <Icon name="shield" size={14} />
          <span>{request.title}</span>
          <span className="proposal-pill request-pill">Approval needed</span>
        </span>
      </div>

      {request.summary && <p className="proposal-text">{request.summary}</p>}

      {request.expiresAt && (
        <p className="field-note">
          If nobody answers by{" "}
          {new Date(request.expiresAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}, this
          expires and nothing is done.
        </p>
      )}

      {request.link && (
        <p className="proposal-text">
          <a className="button proposal-btn request-open-link" href={request.link.url} target="_blank" rel="noopener noreferrer">
            {request.link.label}
            <Icon name="external" size={12} />
          </a>
        </p>
      )}

      {request.details.length > 0 && (
        <dl className="request-details">
          {request.details.map((row, index) => (
            <div key={`${row.label}-${index}`} className="request-detail-row">
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      )}

      <div className="proposal-actions">
        <button
          type="button"
          className="button primary proposal-btn"
          disabled={busy}
          onClick={() => void decide(true)}
        >
          <Icon name="check" size={13} />
          {request.link ? "Done" : "Approve"}
        </button>
        <button type="button" className="button proposal-btn" disabled={busy} onClick={() => void decide(false)}>
          {request.link ? "Decline" : "Reject"}
        </button>
      </div>
    </article>
  );
}

function SecretRequestForm({ request }: { request: SecretPendingRequest }) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(request.fields.map((field) => [field.name, ""])),
  );
  const [busy, setBusy] = useState(false);

  const allFilled = request.fields.every((field) => field.optional || Boolean(values[field.name]?.trim()));
  const isMcpConnect = request.toolName === "mcp_connect";
  const savesPersistently = request.fields.some((field) => Boolean(field.saveAs));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!allFilled || busy) return;
    setBusy(true);
    const ok = await submitSecretRequest(request, values);
    setBusy(false);
    if (ok) {
      // Clear local component state immediately after sending to the host.
      setValues(Object.fromEntries(request.fields.map((field) => [field.name, ""])));
    }
  };

  const cancel = async () => {
    setBusy(true);
    await cancelPendingRequest(request);
    setBusy(false);
  };

  return (
    <form className="proposal-card request-card request-secret" onSubmit={(event) => void submit(event)}>
      <div className="proposal-head">
        <span className="proposal-title">
          <Icon name="lock" size={14} />
          <span>{request.title}</span>
          <span className="proposal-pill request-pill">Private</span>
        </span>
        {request.url && (
          <a
            className="link request-setup-link"
            href={request.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open setup page
            <Icon name="external" size={12} />
          </a>
        )}
      </div>

      {request.reason && <p className="proposal-text">{request.reason}</p>}

      <div className="secret-fields">
        {request.fields.map((field, index) => (
          <label key={field.name} className="secret-field">
            <span className="secret-field-label">{field.label}</span>
            <input
              type={field.secret ? "password" : "text"}
              value={values[field.name] ?? ""}
              placeholder={field.placeholder ?? ""}
              autoComplete="off"
              spellCheck={false}
              autoFocus={index === 0}
              disabled={busy}
              onChange={(event) =>
                setValues((prev) => ({ ...prev, [field.name]: event.target.value }))
              }
            />
            <span className="secret-field-dest">
              {field.saveAs ? (
                <>
                  Saves to Skishes secret store as <code>{field.saveAs}</code>
                </>
              ) : isMcpConnect ? (
                "Skishes saves the token for this connection after testing the server."
              ) : (
                "One-time use only — not saved permanently"
              )}
            </span>
          </label>
        ))}
      </div>

      <p className="secret-privacy-note">
        <Icon name="lock" size={12} />
        <span>
          Values go directly to Skishes on your machine and are never added to chat messages or sent to the AI model.
        </span>
      </p>

      <div className="proposal-actions">
        <button type="submit" className="button primary proposal-btn" disabled={busy || !allFilled}>
          <Icon name="check" size={13} />
          {isMcpConnect ? (busy ? "Connecting…" : "Connect") : savesPersistently ? "Save privately" : "Submit privately"}
        </button>
        <button type="button" className="button proposal-btn" disabled={busy} onClick={() => void cancel()}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** The person's answers to a question request, kept in the conversation on their side. */
function QuestionRecord({ request }: { request: QuestionPendingRequest }) {
  const count = request.questions.length;
  return (
    <div className="question-record">
      <div className="question-record-bubble">
        <span className="question-record-tag">
          <Icon name="chat" size={12} />
          {count === 1 ? "Answered a question" : `Answered ${count} questions`}
        </span>
        <dl>
          {request.questions.map((question) => {
            const text = answerText(question, request.answers?.[question.id]);
            return (
              <div key={question.id} className="question-record-row">
                <dt title={question.question}>{question.header}</dt>
                <dd className={text === null ? "skipped" : undefined}>{text ?? "Skipped"}</dd>
              </div>
            );
          })}
        </dl>
      </div>
    </div>
  );
}

function ResolvedRequestBanner({ request }: { request: PendingRequest }) {
  const icon = request.kind === "secret" ? "lock" : request.kind === "question" ? "chat" : "shield";
  let label = "";
  let tone = "neutral";

  if (request.status === "approved") {
    label = `Approved · ${request.title}`;
    tone = "ok";
  } else if (request.status === "rejected") {
    label = `Rejected · ${request.title}`;
    tone = "muted";
  } else if (request.status === "submitted") {
    const keys = request.kind === "secret" && request.savedKeys?.length ? ` (${request.savedKeys.join(", ")})` : "";
    label = request.toolName === "mcp_connect" ? "Connection request submitted" : `Saved privately · ${request.title}${keys}`;
    tone = "ok";
  } else if (request.status === "expired") {
    label = `Expired, nobody answered · ${request.title}`;
    tone = "muted";
  } else {
    label = `Cancelled · ${request.title}`;
    tone = "muted";
  }

  return (
    <div className={`request-resolved ${tone}`}>
      <Icon name={icon} size={13} />
      <span>{label}</span>
    </div>
  );
}
