import { mkdirSync } from "node:fs";
import { startCommandRelay } from "../command-relay.ts";
import { cdp, waitFor } from "../computers/cdp.ts";

const PROFILE = "/home/skishes/chromium";
const PROXY_PORT = 3128;
const PAGE_MS = 15_000;
const MAX_HTML = 5 * 1024 * 1024;

/** One page as Chromium shows it, on a line of its own. */
export type BrowserPage = { url: string } & ({ status: number; html: string } | { error: string });

/** Opens pages in Chromium without a screen, inside the sandbox, and prints each as one line of JSON. */
export async function runPageBrowser([chromium, ...urls]: string[]): Promise<number> {
  if (!chromium || urls.length === 0) return 2;
  const relay = await startCommandRelay("/run/skishes-computer/proxy.sock", PROXY_PORT);
  mkdirSync(PROFILE, { recursive: true, mode: 0o700 });
  const browser = Bun.spawn([
    chromium, "--headless=new", `--user-data-dir=${PROFILE}`, "--remote-debugging-port=0", "--disable-setuid-sandbox",
    "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
    "--disable-sync", "--disable-extensions", "--disable-component-update", "--disable-dev-shm-usage", "--disable-gpu",
    "--window-size=1280,1600", "--disable-quic", "--mute-audio", `--proxy-server=http://127.0.0.1:${PROXY_PORT}`,
    "--proxy-bypass-list=<-loopback>", "about:blank",
  ], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  try {
    const portFile = await waitFor(() => Bun.file(`${PROFILE}/DevToolsActivePort`).text(), () => browser.exitCode !== null);
    const port = Number(portFile.split("\n")[0]);
    await Promise.all(urls.map(async (url) => {
      const page = await open(port, url).catch((error: unknown) => ({ error: error instanceof Error ? error.message : "Chromium could not open the page." }));
      await Bun.write(Bun.stdout, `${JSON.stringify({ url, ...page } satisfies BrowserPage)}\n`);
    }));
    return 0;
  } finally {
    browser.kill("SIGKILL");
    relay.close();
  }
}

async function open(port: number, url: string): Promise<{ status: number; html: string }> {
  const signal = AbortSignal.timeout(PAGE_MS + 3_000);
  const created = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT", signal })).json() as { id: string };
  const endpoint = `ws://127.0.0.1:${port}/devtools/page/${created.id}`;
  const evaluate = async (expression: string): Promise<unknown> => {
    const { result } = await cdp(endpoint, "Runtime.evaluate", { expression, returnByValue: true }, signal) as { result?: { value?: unknown } };
    return result?.value;
  };
  const { errorText } = await cdp(endpoint, "Page.navigate", { url }, signal);
  if (errorText) throw new Error("Chromium could not open the page.");
  // A page is done when its text has stopped growing. A page that checks its visitor first answers with an error or
  // with almost no text, and then loads the real one, so those get the whole time.
  const until = Date.now() + PAGE_MS;
  let last = -1;
  let status = 0;
  while (Date.now() < until) {
    await Bun.sleep(400);
    const now = await evaluate(`({ ready: document.readyState === "complete", length: document.body?.innerText.length ?? 0,
      status: performance.getEntriesByType("navigation")[0]?.responseStatus ?? 0 })`).catch(() => null) as { ready: boolean; length: number; status: number } | null;
    if (!now) continue; // The page is loading another one.
    status = now.status;
    if (now.ready && now.length === last && now.length > 200 && status < 400) break;
    last = now.length;
  }
  const html = await evaluate(`document.documentElement.outerHTML.slice(0, ${MAX_HTML})`);
  if (typeof html !== "string") throw new Error("Chromium could not read the page.");
  return { status, html };
}

if (import.meta.main) process.exit(await runPageBrowser(process.argv.slice(2)));
