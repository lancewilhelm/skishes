import { describe, expect, test } from "bun:test";
import { join } from "node:path";

interface Outcome {
  requests: Record<string, number>;
  threads: string[];
  messages: string[] | null;
  connection: string;
  error: string | null;
  appsBefore: string[];
  apps: string[];
  authenticated: boolean;
  mcpSettings: unknown;
  mcpGrants: unknown;
}

/** Runs the store in its own process against a scripted host. See fixtures/store-in-browser.ts. */
async function run(scenario: "startup" | "stale" | "arrived" | "streaming" | "mcp-signout" | "private" | "private-relock" | "arrive-root" | "arrive-thread" | "arrive-private"): Promise<Outcome> {
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures", "store-in-browser.ts"), scenario], {
    cwd: join(import.meta.dir, ".."),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`The store fixture exited with ${code}: ${stderr}`);
  return JSON.parse(stdout) as Outcome;
}

const STARTUP_LOADS = [
  "GET /api/threads",
  "GET /api/threads/t1",
  "GET /api/harnesses",
  "GET /api/agents",
  "GET /api/preferences",
  "GET /api/integrations",
  "GET /api/people",
  "GET /api/skills",
  "GET /api/emoji",
];

describe("loading the web app's state", () => {
  test("startup loads each part of the state once", async () => {
    const outcome = await run("startup");
    expect(outcome.requests["GET /api/auth/status"]).toBe(1);
    expect(outcome.requests["GET /api/events"]).toBe(1);
    for (const load of STARTUP_LOADS) expect([load, outcome.requests[load]]).toEqual([load, 1]);
    expect(outcome).toMatchObject({ threads: ["Newer title"], messages: ["newer text"], connection: "open", error: null });
  });

  test("a reconnect loads again, and a late older response does not replace the newer one", async () => {
    const outcome = await run("stale");
    for (const load of STARTUP_LOADS) expect([load, outcome.requests[load]]).toEqual([load, 2]);
    expect(outcome.threads).toEqual(["Newer title"]);
    expect(outcome.messages).toEqual(["newer text"]);
  });

  test("a message that arrives while the thread loads stays when the older response comes in", async () => {
    const outcome = await run("arrived");
    expect(outcome.messages).toEqual(["older text", "The answer."]);
  });

  test("an answer that streams in pieces holds each piece once when the thread loads in the middle", async () => {
    const outcome = await run("streaming");
    expect(outcome.messages).toEqual(["newer text", "One two three four"]);
  });

  test("loading every Skish's apps leaves out a closed private Skish and shows no error", async () => {
    const outcome = await run("private");
    expect(outcome.requests["GET /api/agents/closed/apps"]).toBeUndefined();
    expect(outcome.requests["GET /api/agents/relocked/apps"]).toBe(1);
    expect(outcome).toMatchObject({ apps: ["default"], error: null });
  });

  test("a private Skish that locks itself takes its apps off the page", async () => {
    const outcome = await run("private-relock");
    expect(outcome.appsBefore).toEqual(["default", "relocked"]);
    expect(outcome).toMatchObject({ apps: ["default"], error: null });
  });

  test("a page that loads outside the open private space locks it once", async () => {
    expect((await run("arrive-root")).requests["POST /api/private-space/lock"]).toBe(1);
    expect((await run("arrive-thread")).requests["POST /api/private-space/lock"]).toBe(1);
  });

  test("a page that loads on a private Skish's thread keeps the space open", async () => {
    const outcome = await run("arrive-private");
    expect(outcome.requests["POST /api/private-space/lock"]).toBeUndefined();
    expect(outcome.messages).toEqual(["newer text"]);
  });

  test("an account change discards MCP settings and grants from the old session", async () => {
    const outcome = await run("mcp-signout");
    expect(outcome).toMatchObject({ authenticated: false, mcpSettings: null, mcpGrants: {} });
    expect(outcome.requests["GET /api/integrations/mcp"]).toBe(2);
    expect(outcome.requests["GET /api/agents/default/mcp"]).toBe(2);
  });
});
