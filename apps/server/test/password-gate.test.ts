import { describe, expect, test } from "bun:test";
import { DECOY_HASH, PasswordGate } from "../src/password-gate.ts";
import { testHosts } from "./fixtures/test-app.ts";

const hosts = testHosts();
const hash = await Bun.password.hash("right-password");
const START = 1_000_000;

describe("password checks", () => {
  test("make a person wait after five wrong passwords, a little longer each time", async () => {
    const gate = new PasswordGate();
    let now = START;
    for (let i = 0; i < 5; i++) expect(await gate.check("sam", "wrong", hash, now)).toBe(false);
    await expect(gate.check("sam", "right-password", hash, now)).rejects.toMatchObject({ status: 429, message: "Too many wrong passwords. Try again in 1 second." });

    now += 1000;
    expect(await gate.check("sam", "wrong", hash, now)).toBe(false);
    await expect(gate.check("sam", "wrong", hash, now + 1999)).rejects.toMatchObject({ status: 429 });
    // A refused try does not make the wait longer, and the right password ends it.
    now += 2000;
    expect(await gate.check("sam", "right-password", hash, now)).toBe(true);
    for (let i = 0; i < 4; i++) expect(await gate.check("sam", "wrong", hash, now)).toBe(false);
    expect(await gate.check("sam", "right-password", hash, now)).toBe(true);
  });

  test("never wait longer than a minute, and forget wrong passwords after 15 minutes", async () => {
    const gate = new PasswordGate();
    let now = START;
    for (let i = 0; i < 14; i++) {
      await gate.check("sam", "wrong", hash, now);
      now += 60_000;
    }
    await gate.check("sam", "wrong", hash, now);
    await expect(gate.check("sam", "right-password", hash, now)).rejects.toThrow("Try again in 60 seconds.");
    now += 15 * 60_000;
    for (let i = 0; i < 4; i++) await gate.check("sam", "wrong", hash, now);
    expect(await gate.check("sam", "right-password", hash, now)).toBe(true);
  });

  test("hold back only the name that was tried, whether or not it exists", async () => {
    const gate = new PasswordGate();
    const answers = async (name: string, known: string | null) => {
      const seen: unknown[] = [];
      for (let i = 0; i < 6; i++) seen.push(await gate.check(name, "wrong", known, START).catch((error: Error) => error.message));
      return seen;
    };
    expect(await answers("nobody", null)).toEqual(await answers("sam", hash));
    expect(await gate.check("alex", "right-password", hash, START)).toBe(true);
  });

  test("count tries that run at the same time, and run only a few at once", async () => {
    const gate = new PasswordGate();
    const tries = await Promise.allSettled(Array.from({ length: 50 }, () => gate.check("sam", "wrong", hash, START)));
    expect(tries.filter((item) => item.status === "fulfilled")).toHaveLength(4);
    await gate.check("sam", "wrong", hash, START);
    await expect(gate.check("sam", "right-password", hash, START)).rejects.toMatchObject({ status: 429 });
  });

  test("cost the same for a name without an account", async () => {
    const cost = (value: string) => value.split("$").slice(0, 4);
    expect(cost(DECOY_HASH)).toEqual(cost(hash));
  });

  test("an account that has no password never accepts one", async () => {
    const gate = new PasswordGate();
    expect(await gate.check("sam", "", null, START)).toBe(false);
  });
});

test("sign-in answers 429 after repeated wrong passwords, and people who are signed in keep working", async () => {
  const { url, client } = hosts.start({ harnessOverride: "fake" });
  const headers = { "content-type": "application/json", "x-skishes-client": "test" };
  const set = await fetch(`${url}/api/auth/me`, { method: "PATCH", headers, body: JSON.stringify({ newPassword: "owner-password" }) });
  const cookie = set.headers.get("set-cookie")!.split(";")[0]!;
  const answers: string[] = [];
  for (const username of ["owner", "nobody"]) {
    for (let i = 0; i < 5; i++) await client.login({ username, password: "wrong" }).catch(() => {});
    answers.push(await client.login({ username, password: "wrong" }).then(() => "signed in", (error: { status: number }) => `${error.status}`));
  }
  expect(answers).toEqual(["429", "429"]);
  expect((await fetch(`${url}/api/threads`, { headers: { cookie } })).status).toBe(200);
});
