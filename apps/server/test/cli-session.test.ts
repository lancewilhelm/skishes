import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A stand-in host that writes down the token of each request. */
function host() {
  const tokens: Array<string | null> = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => {
    tokens.push(req.headers.get("authorization"));
    const path = new URL(req.url).pathname;
    if (path === "/api/auth/login") return Response.json({ person: { name: "Owner", username: "owner" }, token: "new-token" });
    if (path === "/api/auth/logout") return new Response(null, { status: 204 });
    return Response.json({ ok: true, authenticated: false });
  } });
  return { tokens, url: `http://127.0.0.1:${server.port}`, [Symbol.dispose]: () => void server.stop(true) };
}

async function cli(home: string, url: string, ...args: string[]) {
  const env = { PATH: process.env.PATH!, HOME: home, SKISHES_HOME: home, SKISHES_URL: url };
  const run = Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts"), ...args], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [out, error, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
  return { out, error, code };
}

test("the saved CLI sign-in goes only to the host that gave it", async () => {
  using first = host();
  using second = host();
  const home = mkdtempSync(join(tmpdir(), "skishes-cli-"));
  const file = join(home, "cli-session.json");
  const login = ["auth", "login", "--username", "owner", "--password", "a-password"];

  expect(await cli(home, first.url, ...login)).toMatchObject({ code: 0 });
  expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ token: "new-token", origin: first.url });
  await cli(home, first.url, "auth", "whoami");
  expect(first.tokens.at(-1)).toBe("Bearer new-token");

  // Neither a command nor a sign-in on another host sends it, and signing out there keeps it.
  await cli(home, second.url, "auth", "whoami");
  const refused = await cli(home, second.url, "auth", "logout");
  expect(refused.code).toBe(1);
  expect(refused.error).toContain(`The saved sign-in is for ${first.url}.`);
  await cli(home, second.url, ...login);
  expect(second.tokens.length).toBeGreaterThan(2);
  expect(second.tokens.every((token) => token === null)).toBe(true);
}, 20_000);

test("a sign-in that an older CLI saved, with no host, goes only to this machine", async () => {
  const home = mkdtempSync(join(tmpdir(), "skishes-cli-"));
  writeFileSync(join(home, "cli-session.json"), JSON.stringify({ token: "old-token" }));
  const ask = async (url: string) => {
    const code = `import { cliTokenFor } from ${JSON.stringify(join(import.meta.dir, "../src/cli/commands.ts"))}; console.log(cliTokenFor(${JSON.stringify(url)}));`;
    const run = Bun.spawn([process.execPath, "-e", code], { env: { PATH: process.env.PATH!, HOME: home, SKISHES_HOME: home }, stdout: "pipe", stderr: "inherit" });
    return (await new Response(run.stdout).text()).trim();
  };
  expect(await Promise.all(["http://127.0.0.1:4280", "http://localhost:4280", "https://skishes.example"].map(ask))).toEqual(["old-token", "old-token", "null"]);
}, 20_000);
