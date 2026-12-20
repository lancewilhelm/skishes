import { useSyncExternalStore } from "react";

export interface ConfirmRequest {
  title: string;
  body?: string;
  confirmLabel: string;
  /** Marks an action that deletes or disconnects something. */
  danger?: boolean;
}

interface Pending extends ConfirmRequest {
  resolve: (confirmed: boolean) => void;
}

let pending: Pending | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function show(next: Pending | null): void {
  pending = next;
  for (const listener of listeners) listener();
}

/** Asks the person to confirm an action in Skishes' own dialog, and resolves to their answer. */
export function confirmAction(request: ConfirmRequest): Promise<boolean> {
  // Only one dialog shows at a time. A new request cancels the one before it.
  pending?.resolve(false);
  return new Promise((resolve) => show({ ...request, resolve }));
}

export function answerConfirm(confirmed: boolean): void {
  const current = pending;
  if (!current) return;
  show(null);
  current.resolve(confirmed);
}

export function useConfirmRequest(): ConfirmRequest | null {
  return useSyncExternalStore(subscribe, () => pending);
}
