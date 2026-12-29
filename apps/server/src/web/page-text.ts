import { Defuddle } from "defuddle/node";
import { parseHTML } from "linkedom";
import { join } from "node:path";

// A page's HTML comes from a stranger, and a strange enough page can keep the parser busy for minutes. So the
// parser runs in a process of its own, which Skishes can end. It never runs a page's scripts.

export interface PageText {
  title: string;
  markdown: string;
}

const TIMEOUT_MS = 10_000;

/** The main text of an HTML page as Markdown, without its menus, ads, and pictures. */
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
  return {
    title: page.title?.trim() ?? "",
    markdown: page.content.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[\s*\]\([^)]*\)/g, "").replace(/\n{3,}/g, "\n\n").trim(),
  };
}

export async function runPageText([url]: string[]): Promise<number> {
  if (!url) return 2;
  const text = await extractText(await Bun.stdin.text(), url);
  await Bun.write(Bun.stdout, JSON.stringify(text));
  return 0;
}

if (import.meta.main) process.exit(await runPageText(process.argv.slice(2)));
