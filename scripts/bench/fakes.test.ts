import { afterAll, describe, expect, test } from "bun:test";
import { startFakes } from "./fakes.ts";

const fakes = startFakes();
afterAll(() => fakes.stop());

const auth = { authorization: "Bearer bench-access-1" };

async function gmailSearch(q: string): Promise<string[]> {
  const res = await fetch(`${fakes.url}/gmail/v1/users/me/messages?q=${encodeURIComponent(q)}`, { headers: auth });
  const body = await res.json() as { messages?: Array<{ id: string }> };
  return (body.messages ?? []).map((message) => message.id);
}

async function exa(name: string, args: Record<string, unknown>): Promise<string> {
  const res = await fetch(fakes.exaEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = await res.json() as { result: { content: Array<{ text: string }> } };
  return body.result.content[0]!.text;
}

describe("benchmark fakes", () => {
  test("Gmail search handles fields, OR, and plain words", async () => {
    expect(await gmailSearch("from:coach")).toEqual(["msg-coach"]);
    expect(await gmailSearch("power bill")).toEqual(["msg-power"]);
    expect((await gmailSearch("from:sam OR from:grandma")).sort()).toEqual(["msg-grandma", "msg-sam"]);
    expect(await gmailSearch("subject:practice -from:deals")).toEqual(["msg-coach"]);
    expect(await gmailSearch("nothing-matches-this")).toEqual([]);
  });

  test("Gmail search handles the queries that models sent in the pilot", async () => {
    expect(await gmailSearch('newer_than:60d {"power bill" "electric bill" "electricity bill"}')).toEqual(["msg-power"]);
    expect(await gmailSearch("{grandma grandmother}")).toEqual(["msg-grandma"]);
    expect(await gmailSearch('"Grandma" {arrival arriving flight visit} newer_than:90d')).toEqual(["msg-grandma"]);
    expect(await gmailSearch("{soccer practice} newer_than:14d")).toEqual(["msg-coach"]);
    expect(await gmailSearch('"book club" {from:Sam to:Sam}')).toEqual(["msg-sam"]);
    expect(await gmailSearch("(power OR electric) -from:deals")).toEqual(["msg-power"]);
    expect((await gmailSearch("")).length).toBe(10);
    expect(await gmailSearch('"bill power"')).toEqual([]);
  });

  test("records sent mail, and reset clears it", async () => {
    const raw = Buffer.from("To: sam.okafor@example.test\r\nSubject: Book club\r\n\r\nStill hosting!").toString("base64url");
    const res = await fetch(`${fakes.url}/gmail/v1/users/me/messages/send`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ raw }),
    });
    expect(res.ok).toBe(true);
    expect(fakes.mail).toEqual([{ kind: "sent", to: "sam.okafor@example.test", subject: "Book club", body: "Still hosting!" }]);
    fakes.reset();
    expect(fakes.mail).toEqual([]);
  });

  test("refuses Google calls without a token from its sign-in", async () => {
    const res = await fetch(`${fakes.url}/gmail/v1/users/me/profile`);
    expect(res.status).toBe(401);
  });

  test("web search ranks the matching page first, and fetch reads a known page", async () => {
    expect(await exa("web_search_exa", { query: "Maplewood library Christmas Eve hours" })).toStartWith("Title: Hours and holiday closings");
    expect(await exa("web_fetch_exa", { urls: ["https://news.example.test/elm-street-bridge"] })).toContain("March 14");
    expect(await exa("web_fetch_exa", { urls: ["https://unknown.example/"] })).toContain("could not be read");
  });
});
