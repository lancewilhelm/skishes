import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExaProvider } from "../../src/web/exa.ts";
import { FirecrawlProvider } from "../../src/web/firecrawl.ts";
import type { WebProvider } from "../../src/web/provider.ts";
import { WebSearchConfig } from "../../src/web/settings.ts";
import { WebSearch } from "../../src/web/web.ts";

export function fakeFetch(handle: (request: Request) => Response | Promise<Response>): typeof fetch {
  return Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => handle(
      input instanceof Request ? new Request(input, init) : new Request(String(input), init),
    ),
    { preconnect: fetch.preconnect },
  );
}

const folders: string[] = [];
afterAll(() => folders.splice(0).forEach((folder) => rmSync(folder, { recursive: true, force: true })));

/** Web search settings in a new folder. */
export function tempConfig(): WebSearchConfig & { folder: string } {
  const folder = mkdtempSync(join(tmpdir(), "skishes-web-search-"));
  folders.push(folder);
  return Object.assign(new WebSearchConfig(join(folder, "web-search.json")), { folder });
}

/** Web search whose requests all go to `fetch`. */
export function fakeWeb(options: {
  apiKey?: () => string;
  fetch: typeof fetch;
  testEndpoint?: string;
  config?: WebSearchConfig;
  isPublicHost?: (url: URL) => Promise<boolean>;
  onProblem?: (message: string) => void;
  local?: WebProvider;
  now?: () => number;
  lanForPerson?: (personId: string) => readonly string[];
}): WebSearch {
  const config = options.config ?? tempConfig();
  if (options.apiKey) config.configure("exa", { apiKey: options.apiKey() });
  return new WebSearch({
    config,
    local: () => ({ unavailable: null, installed: false, updateAvailable: false, hasBrowser: false, state: "stopped", reason: null }),
    providers: {
      local: options.local ?? { id: "local", search: async () => [], read: async () => ({ pages: [], unread: [] }) },
      exa: new ExaProvider({
        apiKey: () => config.get("exa").apiKey ?? null,
        fetch: options.fetch,
        ...(options.testEndpoint ? { testEndpoint: options.testEndpoint } : {}),
      }),
      firecrawl: new FirecrawlProvider({
        settings: () => config.get("firecrawl"),
        fetch: options.fetch,
        ...(options.isPublicHost ? { isPublicHost: options.isPublicHost } : {}),
      }),
    },
    ...(options.onProblem ? { onProblem: options.onProblem } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.lanForPerson ? { lanForPerson: options.lanForPerson } : {}),
  });
}
