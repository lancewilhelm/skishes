import type { AgentSummary } from "@skishes/protocol";
import type { MouseEvent, ReactNode } from "react";
import { mentionStyle } from "../accent.ts";
import { placeFromHref } from "../links.ts";
import { openPlace } from "../store.ts";
import { feedView, pathForView } from "../view.ts";

/**
 * Opens the place that a clicked link names, in this tab. A link out of Skishes, and a click
 * that asks for a new tab or window, stay with the browser.
 */
export function followPlace(event: MouseEvent): void {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = (event.target as Element).closest("a[href]");
  const place = link && placeFromHref(link.getAttribute("href")!);
  if (!place) return;
  event.preventDefault();
  openPlace(place);
}

/** An agent that a conversation names, in its own color. It opens the agent's feed. */
export function AgentLink({ agent, className, children }: {
  agent: Pick<AgentSummary, "id" | "avatar">;
  className: string;
  children: ReactNode;
}) {
  return (
    <a className={`agent-mention ${className}`} href={pathForView(feedView(agent.id))} style={mentionStyle(agent.avatar)} onClick={followPlace}>
      {children}
    </a>
  );
}
