import { useEffect, useRef } from "react";
import { answerConfirm, useConfirmRequest } from "../confirm.ts";

export function ConfirmDialog() {
  const request = useConfirmRequest();
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (request && element && !element.open) element.showModal();
  }, [request]);

  if (!request) return null;

  return (
    <dialog
      ref={dialog}
      className="confirm-dialog"
      aria-labelledby="confirm-title"
      aria-describedby={request.body ? "confirm-body" : undefined}
      onCancel={(event) => {
        event.preventDefault();
        answerConfirm(false);
      }}
      // Settings and the New Skish dialog close on Escape. Keep this dialog's keys from reaching them.
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        if (event.target === event.currentTarget) answerConfirm(false);
      }}
    >
      <div className="confirm-content">
        <h2 id="confirm-title">{request.title}</h2>
        {request.body && <p id="confirm-body">{request.body}</p>}
        <div className="confirm-actions">
          <button type="button" className="button" autoFocus={request.danger} onClick={() => answerConfirm(false)}>
            Cancel
          </button>
          <button
            type="button"
            className={`button primary${request.danger ? " danger" : ""}`}
            autoFocus={!request.danger}
            onClick={() => answerConfirm(true)}
          >
            {request.confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}
