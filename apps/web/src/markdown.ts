import DOMPurify from "dompurify";
import { marked } from "marked";
import { splitMentions } from "@skishes/protocol";
import { pageFromLink } from "./view.ts";

marked.setOptions({ gfm: true, breaks: false });

// Links in answers open in a new tab, without access to this page.
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

/** Marks a placeholder for an external image. Its value is the image URL. */
export const EXTERNAL_IMAGE_ATTR = "data-external-image";

const NO_IMAGES: ReadonlySet<string> = new Set();

/**
 * Renders model-written Markdown to sanitized HTML.
 *
 * Opening a reply must not contact another host, because a request reveals the reader's
 * network address and when they read it. An external image becomes a button that loads it,
 * unless its URL is in `loadedImages`. Images that Skishes serves itself load as usual. Other
 * passive resources (styles, `srcset`, media, and `background`) are removed.
 */
export function renderMarkdown(text: string, loadedImages: ReadonlySet<string> = NO_IMAGES): string {
  return markdownBody(text, loadedImages).innerHTML;
}

type ReplyBlock =
  | { kind: "markdown"; html: string }
  | { kind: "page"; agentId: string; slug: string; fallback: string };

/**
 * A paragraph that contains only a Skishes page link can be displayed as a card. Each @name of an
 * agent in `mentions` stands out from the text around it.
 */
export function renderReply(
  text: string,
  loadedImages: ReadonlySet<string>,
  complete: boolean,
  mentions: readonly { name: string }[] = [],
): ReplyBlock[] {
  const body = markdownBody(text, loadedImages);
  if (mentions.length && text.includes("@")) markMentions(body, mentions);
  if (!complete) return [{ kind: "markdown", html: body.innerHTML }];

  const blocks: ReplyBlock[] = [];
  const prose = body.ownerDocument.createElement("div");
  const flush = () => {
    if (prose.innerHTML.trim()) blocks.push({ kind: "markdown", html: prose.innerHTML });
    prose.replaceChildren();
  };
  for (const node of [...body.childNodes]) {
    const link = node instanceof Element && node.tagName === "P" && node.childElementCount === 1
      ? node.firstElementChild
      : null;
    const page = link?.tagName === "A" && node.textContent?.trim() === link.textContent?.trim()
      ? pageFromLink(link.getAttribute("href") ?? "")
      : null;
    if (page && node instanceof Element) {
      flush();
      blocks.push({ kind: "page", ...page, fallback: node.outerHTML });
    } else {
      prose.append(node);
    }
  }
  flush();
  return blocks;
}

/** Wraps each @name in the rendered text, apart from text in code and links. */
function markMentions(body: HTMLElement, agents: readonly { name: string }[]): void {
  const document = body.ownerDocument;
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  for (const node of nodes) {
    if (node.parentElement?.closest("code, pre, a")) continue;
    const parts = splitMentions(node.data, agents);
    if (parts.every((part) => typeof part === "string")) continue;
    node.replaceWith(...parts.map((part) => {
      if (typeof part === "string") return part;
      const mark = document.createElement("span");
      mark.className = "message-mention";
      mark.textContent = part.text;
      return mark;
    }));
  }
}

function markdownBody(text: string, loadedImages: ReadonlySet<string>): HTMLElement {
  const html = DOMPurify.sanitize(marked.parse(text, { async: false }), {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["style"],
    FORBID_ATTR: ["style", "srcset", "background"],
  });
  // DOMParser documents are inert, so nothing here fetches a resource.
  const body = new DOMParser().parseFromString(html, "text/html").body;
  for (const el of body.querySelectorAll("[src], [poster]")) {
    for (const attr of ["src", "poster"]) {
      const url = el.getAttribute(attr);
      const host = url === null ? null : externalHost(url);
      if (url === null || host === null) continue;
      if (el.tagName !== "IMG" || attr !== "src") el.removeAttribute(attr);
      else if (!loadedImages.has(url)) el.replaceWith(imagePlaceholder(el, url, host));
    }
  }
  for (const table of body.querySelectorAll("table")) {
    const wrapper = body.ownerDocument.createElement("div");
    wrapper.className = "markdown-table";
    const scroller = body.ownerDocument.createElement("div");
    scroller.className = "markdown-table-scroll";
    const hint = body.ownerDocument.createElement("div");
    hint.className = "markdown-table-hint";
    hint.textContent = "Swipe to see more";
    hint.setAttribute("aria-hidden", "true");
    table.replaceWith(wrapper);
    scroller.append(table);
    wrapper.append(scroller, hint);
  }
  return body;
}

function imagePlaceholder(img: Element, url: string, host: string): HTMLElement {
  const button = img.ownerDocument.createElement("button");
  button.type = "button";
  button.className = "external-image";
  button.setAttribute(EXTERNAL_IMAGE_ATTR, url);
  const alt = img.getAttribute("alt");
  if (alt) button.title = alt;
  button.textContent = `Load image from ${host}`;
  return button;
}

/** The host that the browser would contact for this URL, or null when Skishes serves it or no host is involved. */
function externalHost(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url, window.location.href);
  } catch {
    return null;
  }
  if (parsed.origin === window.location.origin || parsed.protocol === "data:" || parsed.protocol === "blob:") {
    return null;
  }
  return parsed.host || parsed.protocol;
}
