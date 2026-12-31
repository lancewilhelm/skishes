import { Defuddle } from "defuddle/node";
import { parseHTML } from "linkedom";
import { join } from "node:path";
import { errorText, plainDate } from "./provider.ts";

// A page's HTML comes from a stranger, and a strange enough page can keep the parser busy for minutes. So the
// parser runs in a process of its own, which Skishes can end. It never runs a page's scripts.

export interface PageText {
  title: string;
  markdown: string;
  /** The day that the page says it was published, such as "2026-12-29". */
  published?: string;
  author?: string;
}

const TIMEOUT_MS = 10_000;

/** The main text of an HTML page as Markdown, without its menus and ads, and with pictures as their descriptions. */
export async function pageText(html: string, url: string, signal: AbortSignal): Promise<PageText> {
  const compiled = Bun.main.startsWith("/$bunfs/");
  const child = Bun.spawn([process.execPath, ...(compiled ? ["__page-text"] : [join(import.meta.dir, "page-text.ts")]), url], {
    env: {},
    stdin: new Blob([html]),
    stdout: "pipe",
    stderr: "ignore",
    signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    killSignal: "SIGKILL",
  });
  const [code, out] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  signal.throwIfAborted();
  if (code !== 0) throw new Error("Skishes could not find the text of the page.");
  return JSON.parse(out) as PageText;
}

export async function extractText(html: string, url: string): Promise<PageText> {
  const { document } = parseHTML(html);
  if (!document.documentElement) return { title: "", markdown: "" };
  // useAsync would let the library ask other services about some pages.
  const page = await Defuddle(document, url, { markdown: true, useAsync: false });
  const published = plainDate(page.published);
  const author = errorText(page.author).slice(0, 120);
  return {
    title: page.title?.trim() ?? "",
    markdown: cleanMarkdown(page.content),
    ...(published ? { published } : {}),
    ...(author ? { author } : {}),
  };
}

/** A block that is mostly links, such as a menu or a footer's list of policies, when it has at least this share. */
const LINK_SHARE = 0.6;
/** A block that is this long, outside its links, is prose. */
const PROSE = 200;
const COPYRIGHT = /^(?:copyright\b|©|\(c\)\s*\d{4})|all rights reserved/i;
const LINK = /\[([^\]]*)\]\(([^)\s]*)(?:\s+"[^"]*")?\)/g;

/**
 * Tidies the Markdown that the extractor made. Defuddle already resolves relative links and drops skip and
 * permalink links, but it can keep a menu or a copyright line at the edges, and pictures come out as links to them.
 */
export function cleanMarkdown(markdown: string): string {
  const text = markdown
    // A picture becomes its description, so that a reader knows what it shows. Its address is not needed.
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_match, alt: string) => {
      const words = alt.replace(/\s+/g, " ").trim();
      return words && !/^[\w-]+\.(?:png|jpe?g|gif|webp|svg|avif)$/i.test(words) ? `(Image: ${words})` : "";
    })
    .replace(/\[\s*\]\([^)]*\)/g, "")
    // A link to a place on the same page, or to "#", leads nowhere for a reader of the text.
    .replace(LINK, (match, label: string, target: string) => target.startsWith("#") ? label : match);
  const blocks = text.split(/\n{2,}/).map((block) => block.trim()).filter(Boolean);
  // Only a page with real prose loses its edges, so that a page of links stays as it is.
  if (blocks.some((block) => plain(block).length >= PROSE)) {
    while (blocks.length > 1 && isEdge(blocks[0]!)) blocks.shift();
    while (blocks.length > 1 && isEdge(blocks.at(-1)!)) blocks.pop();
  }
  return blocks.join("\n\n").trim();
}

function isEdge(block: string): boolean {
  const words = plain(block);
  if (words.length < PROSE && COPYRIGHT.test(words.replace(/^[-*]\s+/, ""))) return true;
  const linked = [...block.matchAll(LINK)].reduce((sum, match) => sum + match[1]!.replace(/\s+/g, "").length, 0);
  const all = words.replace(/[\s|·•,;:/-]+/g, "").length;
  return all > 0 && linked / all >= LINK_SHARE && !/^#{1,6}\s/.test(block);
}

/** A block's words, without Markdown's link addresses. */
function plain(block: string): string {
  return block.replace(LINK, "$1").replace(/\s+/g, " ").trim();
}

export async function runPageText([url]: string[]): Promise<number> {
  if (!url) return 2;
  const text = await extractText(await Bun.stdin.text(), url);
  await Bun.write(Bun.stdout, JSON.stringify(text));
  return 0;
}

if (import.meta.main) process.exit(await runPageText(process.argv.slice(2)));
