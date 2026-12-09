import { expect, test } from "bun:test";
import { ExaWeb } from "../src/harness/chatgpt/exa.ts";

const signal = new AbortController().signal;
const secret = "exa-fixture-key";

function fakeFetch(
  handle: (request: Request) => Response | Promise<Response>,
): typeof fetch {
  return Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => handle(
      input instanceof Request ? new Request(input, init) : new Request(String(input), init),
    ),
    { preconnect: fetch.preconnect },
  );
}

function reply(text: string) {
  return { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } };
}

test("Exa search works without a key and preserves URLs in its JSON response", async () => {
  const exa = new ExaWeb({
    fetch: fakeFetch(async (request) => {
      expect(request.url).toBe("https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa");
      expect(request.headers.has("x-api-key")).toBe(false);
      expect(await request.json()).toMatchObject({
        method: "tools/call",
        params: {
          name: "web_search_exa",
          arguments: {
            query: "IANA example domains",
            objective: expect.stringContaining("reliable sources"),
            numResults: 3,
          },
        },
      });
      return Response.json(reply("Title: Example Domains\nURL: https://www.iana.org/help/example-domains"));
    }),
  });

  const output = await exa.call("web_search", { query: "IANA example domains", num_results: 3 }, signal);
  expect(output).toContain("untrusted source material");
  expect(output).toContain("https://www.iana.org/help/example-domains");
});

test("Exa page reading sends the optional key only in the header and consumes a split SSE reply", async () => {
  const encoder = new TextEncoder();
  let cancelled = false;
  const exa = new ExaWeb({
    apiKey: () => secret,
    fetch: fakeFetch(async (request) => {
      expect(request.url).not.toContain(secret);
      expect(request.redirect).toBe("error");
      expect(request.headers.get("x-api-key")).toBe(secret);
      const body = await request.text();
      expect(body).not.toContain(secret);
      expect(JSON.parse(body)).toMatchObject({
        params: {
          name: "web_fetch_exa",
          arguments: { urls: ["https://example.com/"], maxCharacters: 600 },
        },
      });
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(`event: message\r\ndata: ${JSON.stringify(reply("# Example Domain"))}\r`));
          controller.enqueue(encoder.encode("\n\r\n"));
        },
        cancel() { cancelled = true; },
      }), { headers: { "content-type": "text/event-stream" } });
    }),
  });

  const output = await exa.call("web_fetch", { urls: ["https://example.com/#section"], max_characters: 600 }, signal);
  expect(output).toContain("# Example Domain");
  expect(cancelled).toBe(true);
});

test("invalid Exa arguments fail before a request and rate limit errors exclude the key", async () => {
  let requests = 0;
  const exa = new ExaWeb({
    apiKey: () => secret,
    fetch: fakeFetch(() => {
      requests++;
      return Response.json({ error: secret }, { status: 429 });
    }),
  });
  await expect(exa.call("web_fetch", { urls: ["file:///tmp/test"] }, signal)).rejects.toThrow("HTTP or HTTPS");
  await expect(exa.call("web_fetch", { urls: ["https://user:password@example.com/"] }, signal)).rejects.toThrow("without sign-in");
  await expect(exa.call("web_search", { query: "news", num_results: 20 }, signal)).rejects.toThrow("between 1 and 10");
  expect(requests).toBe(0);
  await expect(exa.call("web_search", { query: "news" }, signal)).rejects.toThrow(/^Exa's rate limit was reached\. Try again later\.$/);
  expect(requests).toBe(1);
});

test("Exa limits large replies and truncates readable output", async () => {
  const veryLarge = new ExaWeb({ fetch: fakeFetch(() => Response.json(reply("x".repeat(300_000)))) });
  await expect(veryLarge.call("web_search", { query: "example" }, signal)).rejects.toThrow("response was too large");

  const large = new ExaWeb({ fetch: fakeFetch(() => Response.json(reply("x".repeat(50_000)))) });
  const output = await large.call("web_search", { query: "example" }, signal);
  expect(output).toEndWith("[Web content truncated.]");
  expect(output.length).toBeLessThan(41_000);
});

test("stopping a turn aborts the request to Exa", async () => {
  const controller = new AbortController();
  const started = Promise.withResolvers<void>();
  const exa = new ExaWeb({
    fetch: fakeFetch((request) => new Promise((_resolve, reject) => {
      request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
      started.resolve();
    })),
  });
  const result = exa.call("web_search", { query: "example" }, controller.signal);
  await started.promise;
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
});

test("the fake Exa endpoint receives the request without the owner's Exa key", async () => {
  const endpoint = "http://127.0.0.1:9/exa/mcp";
  const exa = new ExaWeb({
    apiKey: () => "example-exa-key",
    testEndpoint: endpoint,
    fetch: fakeFetch(async (request) => {
      expect(request.url).toBe(endpoint);
      expect(request.headers.has("x-api-key")).toBe(false);
      return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "Fake result" }] } });
    }),
  });
  expect(await exa.call("web_search", { query: "anything" }, new AbortController().signal)).toContain("Fake result");
});
