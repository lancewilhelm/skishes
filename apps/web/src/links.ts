import { type SettingsSection, settingsSectionFromPath } from "@skishes/protocol";
import { type View, viewFromPath } from "./view.ts";

/** A place in Skishes that a link can open: a page with a view, or the Settings window. */
export type Place = { kind: "view"; view: View } | { kind: "settings"; section: SettingsSection | null };

/** The place that a path names, or null for the root and for a path that names no page. */
export function placeFromPath(path: string): Place | null {
  if (path === "/settings") return { kind: "settings", section: null };
  const section = settingsSectionFromPath(path);
  if (section) return { kind: "settings", section };
  let view: View;
  try {
    view = viewFromPath(path, "");
  } catch {
    // The path has an escape that does not decode.
    return null;
  }
  return view.agentId || view.page.kind === "thread" || view.page.kind === "you" ? { kind: "view", view } : null;
}

/** The place that a link opens, or null when it leads out of this Skishes host or to a file on it. */
export function placeFromHref(href: string): Place | null {
  try {
    const url = new URL(href, window.location.href);
    return url.origin === window.location.origin ? placeFromPath(url.pathname) : null;
  } catch {
    return null;
  }
}

type LinkPart = string | { href: string };

/**
 * Splits plain text at each web address. Punctuation that ends a sentence, and a closing
 * bracket that the address did not open, stay outside the link.
 */
export function splitLinks(text: string): LinkPart[] {
  const parts: LinkPart[] = [];
  let last = 0;
  for (const match of text.matchAll(/(?<![\p{L}\p{N}_])https?:\/\/[^\s<>"`]+/giu)) {
    const href = trimAddress(match[0]);
    if (!URL.canParse(href)) continue;
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push({ href });
    last = match.index + href.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function trimAddress(address: string): string {
  let end = address.length;
  for (; end > 0; end--) {
    const last = address[end - 1]!;
    if (/[.,!?;:'*_~…’”]/u.test(last)) continue;
    const open = { ")": "(", "]": "[", "}": "{" }[last];
    if (!open) break;
    const body = address.slice(0, end);
    if (body.split(open).length >= body.split(last).length) break;
  }
  return address.slice(0, end);
}

/**
 * Whether links in an agent's chat may show website icons. Never in a private Skish's chat,
 * because the host would contact each linked site and save its domain outside the vault. An agent
 * that has not loaded yet may be private, so its links wait.
 */
export function mayShowSiteIcons(agents: readonly { id: string; locked?: boolean }[], agentId: string | null): boolean {
  const agent = agents.find(({ id }) => id === agentId);
  return agent !== undefined && !agent.locked;
}
