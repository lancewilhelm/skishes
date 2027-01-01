import { mkdirSync } from "node:fs";
import { startCommandRelay } from "../command-relay.ts";
import { startChromium, type Devtools } from "../computers/cdp.ts";
import { hostGone, MAC_CHROMIUM_FLAGS, readMacArgs } from "../computers/mac-worker.ts";
import { isPlaceholderText, SHELL_TEXT } from "./page-shell.ts";

const LINUX_PROFILE = "/home/skishes/chromium";
const PROXY_PORT = 3128;
const PAGE_MS = 15_000;
const MAX_HTML = 5 * 1024 * 1024;

/** One page as Chromium shows it, on a line of its own. */
export type BrowserPage = { url: string } & ({ status: number; html: string } | { error: string });

/** Opens pages in Chromium without a screen, inside the sandbox, and prints each as one line of JSON. */
export async function runPageBrowser(args: string[]): Promise<number> {
  const mac = readMacArgs(args);
  const [chromium, ...urls] = mac ? [mac.chromium, ...mac.rest] : args;
  if (!chromium || urls.length === 0) return 2;
  const profile = mac ? `${mac.home}/chromium` : LINUX_PROFILE;
  const relay = mac ? null : await startCommandRelay("/run/skishes-computer/proxy.sock", PROXY_PORT);
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  const { browser, devtools } = await startChromium({ chromium, profile, pipe: mac !== null, stderr: "ignore", flags: [
    "--headless=new", ...(mac ? MAC_CHROMIUM_FLAGS : ["--disable-setuid-sandbox"]),
    "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
    "--disable-sync", "--disable-extensions", "--disable-component-update", "--disable-dev-shm-usage", "--disable-gpu",
    "--window-size=1280,1600", "--disable-quic", "--mute-audio", `--proxy-server=http://127.0.0.1:${mac?.proxyPort ?? PROXY_PORT}`,
    "--proxy-bypass-list=<-loopback>", "about:blank",
  ] });
  if (mac) void hostGone().then(() => { browser.kill("SIGKILL"); process.exit(1); });
  try {
    await Promise.all(urls.map(async (url) => {
      const page = await open(devtools, url).catch((error: unknown) => ({ error: error instanceof Error ? error.message : "Chromium could not open the page." }));
      await Bun.write(Bun.stdout, `${JSON.stringify({ url, ...page } satisfies BrowserPage)}\n`);
    }));
    return 0;
  } finally {
    devtools.close();
    browser.kill("SIGKILL");
    relay?.close();
  }
}

/** What a page shows at one moment. `text` is its start, which is all of it when the page is short. */
export interface PageMoment { ready: boolean; length: number; text: string; status: number }

/** Whether a page shows its real content, and as much of it as a moment ago. */
export function isSettled(now: PageMoment, lastLength: number): boolean {
  return now.ready && now.length === lastLength && now.length > 200 && now.status < 400 && !isPlaceholderText(now.text);
}

async function open(devtools: Devtools, url: string): Promise<{ status: number; html: string }> {
  const signal = AbortSignal.timeout(PAGE_MS + 3_000);
  const page = await devtools.openPage(signal);
  const evaluate = async (expression: string): Promise<unknown> => {
    const { result } = await devtools.send(page, "Runtime.evaluate", { expression, returnByValue: true }, signal) as { result?: { value?: unknown } };
    return result?.value;
  };
  const { errorText } = await devtools.send(page, "Page.navigate", { url }, signal);
  if (errorText) throw new Error("Chromium could not open the page.");
  // A page is done when its text has stopped growing. A page that checks its visitor first answers with an error or
  // with almost no text, and then loads the real one. A page that scripts write may first show only "Loading…" or a
  // request to turn scripts on. Those get the whole time.
  const until = Date.now() + PAGE_MS;
  let last = -1;
  let status = 0;
  while (Date.now() < until) {
    await Bun.sleep(400);
    const now = await evaluate(`(() => {
      const text = document.body?.innerText ?? "";
      return { ready: document.readyState === "complete", length: text.length, text: text.slice(0, ${SHELL_TEXT}),
        status: performance.getEntriesByType("navigation")[0]?.responseStatus ?? 0 };
    })()`).catch(() => null) as PageMoment | null;
    if (!now) continue; // The page is loading another one.
    status = now.status;
    if (isSettled(now, last)) break;
    last = now.length;
  }
  const html = await evaluate(`document.documentElement.outerHTML.slice(0, ${MAX_HTML})`);
  if (typeof html !== "string") throw new Error("Chromium could not read the page.");
  return { status, html };
}

if (import.meta.main) process.exit(await runPageBrowser(process.argv.slice(2)));
