import type { ApprovalPendingRequest, PendingRequest, QuestionPendingRequest, SecretPendingRequest } from "@skishes/protocol";
import { useState, type FormEvent } from "react";
import {
  approvePendingRequest,
  cancelPendingRequest,
  rejectPendingRequest,
  submitSecretRequest,
} from "../store.ts";
import { answerText } from "../question-dock.ts";
import { lineDiff } from "../line-diff.ts";
import { AlwaysAllowButton } from "./AlwaysAllowButton.tsx";
import { Icon } from "./Icon.tsx";
import { ScanResult } from "./ScanResult.tsx";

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
  const dangerous = request.scan?.verdict === "dangerous";
  const always = request.always ?? [];

  const decide = async (approved: boolean, alwaysId?: string) => {
    setBusy(true);
    if (approved) await approvePendingRequest(request, alwaysId);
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

      {request.scan && (request.toolName === "skill_manage"
        ? <ScanResult scan={request.scan} noun="skill" readFirst="Read it before you approve it." />
        : <ScanResult scan={request.scan} noun="server" readFirst="Read its code before you approve it." />)}

      {request.files && request.files.length > 0 && <RequestFiles files={request.files} />}

      <div className="proposal-actions">
        <button
          type="button"
          className={`button ${dangerous ? "danger" : "primary"} proposal-btn`}
          disabled={busy}
          onClick={() => void decide(true)}
        >
          <Icon name="check" size={13} />
          {request.link ? "Done" : dangerous ? "Approve anyway" : "Approve"}
        </button>
        {always.map((option) => (
          <AlwaysAllowButton key={option.id} option={option} busy={busy} onChoose={(id) => void decide(true, id)} />
        ))}
        <button type="button" className="button proposal-btn" disabled={busy} onClick={() => void decide(false)}>
          {request.link ? "Decline" : "Reject"}
        </button>
      </div>
    </article>
  );
}

/** The files that an approval would install or change, each one opened on its own so that a long list stays readable. */
function RequestFiles({ files }: { files: NonNullable<ApprovalPendingRequest["files"]> }) {
  return (
    <div className="request-files">
      {files.map((file) => (
        <details key={file.path} className="skill-preview-text" open={files.length === 1 || file.path === "SKILL.md"}>
          <summary>
            <span className="request-file-path">{file.path}</span> · {file.change === "remove" ? "removed" : file.change === "replace" ? "changed" : formatSize(file.size)}
          </summary>
          <RequestFileText file={file} />
        </details>
      ))}
    </div>
  );
}

/** A new file's text, or the lines that change in a file that exists already. */
function RequestFileText({ file }: { file: NonNullable<ApprovalPendingRequest["files"]>[number] }) {
  const text = file.change === "remove" ? file.before : file.text;
  if (text === undefined) return <p className="field-note">This file is not text, so Skishes cannot show it.</p>;
  if (file.change !== "replace") return <pre>{text}</pre>;
  if (file.before === undefined) {
    return (
      <>
        <p className="field-note">This replaces a file that is not text.</p>
        <pre>{text}</pre>
      </>
    );
  }
  return (
    <pre className="request-diff">
      {lineDiff(file.before, text).map((line, index) => (
        <span key={index} className={line.kind}>
          {line.kind === "gap" ? "⋯" : <><span className="request-diff-mark">{line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}</span>{line.text}</>}
        </span>
      ))}
    </pre>
  );
}

function formatSize(bytes: number): string {
  return bytes < 1024 ? `${bytes} bytes` : `${Math.round(bytes / 1024)} KB`;
}

function SecretRequestForm({ request }: { request: SecretPendingRequest }) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(request.fields.map((field) => [field.name, ""])),
  );
  const [busy, setBusy] = useState(false);

  const allFilled = request.fields.every((field) => field.optional || Boolean(values[field.name]?.trim()));
  const isMcpConnect = request.toolName === "mcp_connect";
  const isMcpServer = request.toolName === "mcp_add_server";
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
              ) : isMcpServer ? (
                "Skishes saves this for the server after it starts. Only the server can read it."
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
          {isMcpConnect || isMcpServer ? (busy ? "Connecting…" : "Connect") : savesPersistently ? "Save privately" : "Submit privately"}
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
    label = request.toolName === "mcp_connect" || request.toolName === "mcp_add_server" ? "Connection request submitted" : `Saved privately · ${request.title}${keys}`;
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
