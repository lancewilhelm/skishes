import DOMPurify from "dompurify";
import { marked } from "marked";
import { type AgentSummary, type CustomEmoji, customEmojiPath, isLoneEmoji, siteDomain, siteIconPath, splitCustomEmoji, splitMentions } from "@skishes/protocol";
import { mentionColors } from "./accent.ts";
import { placeFromHref } from "./links.ts";
import { feedView, pageFromLink, pathForView } from "./view.ts";

marked.setOptions({ gfm: true, breaks: false });

// Links in answers open in a new tab, without access to this page. A link to a place in Skishes
// opens in this tab (see followPlace in AgentLink.tsx).
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A" && placeFromHref(node.getAttribute("href") ?? "")) {
    node.removeAttribute("target");
  } else if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

// A reply must not hold a working form, because one could ask for a password and send it to another
// site. Only the checkboxes that Markdown makes for a task list stay, and nobody can press those.
DOMPurify.addHook("uponSanitizeElement", (node, data) => {
  if (data.tagName !== "input") return;
  const input = node as Element;
  if (input.getAttribute("type") !== "checkbox" || !input.hasAttribute("disabled")) input.remove();
});

/** Marks a placeholder for an external image. Its value is the image URL. */
export const EXTERNAL_IMAGE_ATTR = "data-external-image";

/** Marks the place for an agent's avatar in a rendered @name. Its value is the agent's ID. */
export const MENTION_AVATAR_ATTR = "data-mention-avatar";

type MentionedAgent = Pick<AgentSummary, "id" | "name" | "avatar">;

type InlineEmoji = Pick<CustomEmoji, "name" | "version">;

const NO_IMAGES: ReadonlySet<string> = new Set();

/**
 * Renders model-written Markdown to sanitized HTML.
 *
 * Opening a reply must not contact another host, because a request reveals the reader's
 * network address and when they read it. An external image becomes a button that loads it,
 * unless its URL is in `loadedImages`. Images that Skishes serves itself load as usual. Other
 * passive resources (styles, `srcset`, media, and `background`) are removed. The name of an
 * emoji in `emoji`, such as ":party-parrot:", becomes its picture. With `emoji`, an emoji that is
 * alone on its line is also large.
 */
export function renderMarkdown(
  text: string,
  loadedImages: ReadonlySet<string> = NO_IMAGES,
  siteIcons = false,
  emoji?: readonly InlineEmoji[],
): string {
  const body = markdownBody(text, loadedImages);
  if (emoji) {
    enlargeLoneEmoji(body, emoji, true);
    drawEmoji(body, emoji);
  }
  if (siteIcons) addSiteIcons(body);
  return body.innerHTML;
}

/**
 * Puts a site's icon in front of each link to a public site. This host serves the icon, so the
 * reader's browser does not contact the site.
 */
function addSiteIcons(body: HTMLElement): void {
  for (const link of body.querySelectorAll("a[href]")) {
    const domain = siteDomain(link.getAttribute("href")!);
    // A link around an image already shows what it is.
    if (!domain || !link.textContent?.trim() || link.querySelector("img, button")) continue;
    link.classList.add("site-link");
    link.setAttribute("style", `--site-icon:url("${siteIconPath(domain)}")`);
  }
}

type ReplyBlock =
  | { kind: "markdown"; html: string }
  | { kind: "page"; agentId: string; slug: string; fallback: string };

/**
 * A paragraph that contains only a Skishes page link can be displayed as a card. Each @name of an
 * agent in `agents` becomes a link to that agent, with a place for its avatar. The name of an
 * emoji in `emoji` becomes its picture, and an emoji that is alone on its line is large.
 */
export function renderReply(
  text: string,
  loadedImages: ReadonlySet<string>,
  complete: boolean,
  agents: readonly MentionedAgent[] = [],
  siteIcons = false,
  emoji: readonly InlineEmoji[] = [],
): ReplyBlock[] {
  const body = markdownBody(text, loadedImages);
  enlargeLoneEmoji(body, emoji, complete);
  drawEmoji(body, emoji);
  if (agents.length && text.includes("@")) linkMentions(body, agents);
  if (siteIcons) addSiteIcons(body);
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

/** The rendered text, apart from text in code and links. */
function plainTextNodes(body: HTMLElement): Text[] {
  const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  return nodes.filter((node) => !node.parentElement?.closest("code, pre, a"));
}

/**
 * Moves each emoji that is alone on its line of a paragraph into a paragraph of its own, which the
 * styles make large. Markdown would otherwise join that line to the one before it. While an answer
 * is still arriving, its last line stays as it is, because more text may follow the emoji.
 */
function enlargeLoneEmoji(body: HTMLElement, emoji: readonly InlineEmoji[], complete: boolean): void {
  const last = body.lastElementChild;
  for (const paragraph of body.querySelectorAll(":scope > p")) {
    const lines = paragraphLines(paragraph);
    const alone = lines.map(({ nodes }, index) =>
      (complete || paragraph !== last || index < lines.length - 1) &&
      nodes.every((node) => node.nodeName === "#text") &&
      isLoneEmoji(nodes.map((node) => node.textContent).join(""), emoji));
    if (!alone.includes(true)) continue;

    const paragraphs: Element[] = [];
    lines.forEach(({ start, nodes }, index) => {
      if (index === 0 || alone[index] || alone[index - 1]) {
        const next = body.ownerDocument.createElement("p");
        if (alone[index]) next.className = "lone-emoji";
        next.append(...nodes);
        paragraphs.push(next);
      } else {
        paragraphs.at(-1)!.append(start!, ...nodes);
      }
    });
    paragraph.replaceWith(...paragraphs);
  }
}

/** The lines of a paragraph as they were written, each with the line break in front of it. */
function paragraphLines(paragraph: Element): { start: Node | null; nodes: Node[] }[] {
  const lines: { start: Node | null; nodes: Node[] }[] = [{ start: null, nodes: [] }];
  for (const node of paragraph.childNodes) {
    if (node.nodeName === "BR") {
      lines.push({ start: node, nodes: [] });
    } else if (node.nodeName === "#text") {
      for (const text of node.textContent!.split(/(\n)/)) {
        const line = lines.at(-1)!;
        const part = paragraph.ownerDocument.createTextNode(text);
        if (text !== "\n") {
          if (text) line.nodes.push(part);
        } else if (line.start?.nodeName !== "BR" || line.nodes.length) {
          // A <br> is already the line break, so a newline right after it does not count.
          lines.push({ start: part, nodes: [] });
        }
      }
    } else {
      lines.at(-1)!.nodes.push(node);
    }
  }
  return lines;
}

/** Turns the name of each custom emoji in the rendered text into its picture. */
function drawEmoji(body: HTMLElement, emoji: readonly InlineEmoji[]): void {
  for (const node of plainTextNodes(body)) {
    const parts = splitCustomEmoji(node.data, emoji);
    if (parts.every((part) => typeof part === "string")) continue;
    node.replaceWith(...parts.map((part) => {
      if (typeof part === "string") return part;
      const image = body.ownerDocument.createElement("img");
      image.className = "inline-emoji";
      image.src = customEmojiPath(part);
      image.alt = image.title = `:${part.name}:`;
      return image;
    }));
  }
}

/** Turns each @name in the rendered text into a link. */
function linkMentions(body: HTMLElement, agents: readonly MentionedAgent[]): void {
  const document = body.ownerDocument;
  for (const node of plainTextNodes(body)) {
    const parts = splitMentions(node.data, agents);
    if (parts.every((part) => typeof part === "string")) continue;
    node.replaceWith(...parts.map((part) => {
      if (typeof part === "string") return part;
      const link = document.createElement("a");
      link.className = "agent-mention message-mention";
      link.href = pathForView(feedView(part.agent.id));
      const colors = mentionColors(part.agent.avatar);
      if (colors) link.setAttribute("style", `--mention-light:${colors.light};--mention-dark:${colors.dark}`);
      const avatar = document.createElement("span");
      avatar.className = "message-mention-avatar";
      avatar.setAttribute(MENTION_AVATAR_ATTR, part.agent.id);
      link.append(avatar, part.agent.name);
      return link;
    }));
  }
}

function markdownBody(text: string, loadedImages: ReadonlySet<string>): HTMLElement {
  const html = DOMPurify.sanitize(marked.parse(text, { async: false }), {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["style", "form", "button", "select", "option", "textarea"],
    FORBID_ATTR: ["style", "srcset", "background", "action", "formaction"],
    // Skishes marks its own elements with data attributes, such as the button that loads an image.
    ALLOW_DATA_ATTR: false,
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
