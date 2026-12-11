import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkishesClient } from "@skishes/protocol";
import { resolvePaths } from "../src/config.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import { createTestApp } from "./fixtures/test-app.ts";

test("a host opt-in does not install a computer or grant it to an agent", async () => {
  const home = mkdtempSync(join(tmpdir(), "skishes-computer-test-"));
  const paths = resolvePaths({ SKISHES_HOME: home });
  const options = { paths, hostname: "127.0.0.1", port: 0, harnessOverride: "fake", harnesses: [new FakeHarness()] };
  let app = createTestApp(options);
  const client = () => new SkishesClient(app.url.origin);
  try {
    const before = await client().computerLab();
    expect(before.enabled).toBe(false);
    await expect(client().installComputer()).rejects.toMatchObject({ status: 409 });
    expect(await client().agentComputer("default")).toEqual({ enabled: false, available: false, running: false });
    await expect(client().setAgentComputer("default", true)).rejects.toMatchObject({ status: 409 });
    const after = await client().setComputerLab(true);
    expect(after).toEqual({ enabled: true, setup: before.setup });
    expect(await client().agentComputer("default")).toMatchObject({ enabled: false, running: false });
    const thread = await client().createThread();
    await client().sendMessage(thread.id, "fake computer https://example.com/");
    await app.chat.idle();
    const detail = await client().getThread(thread.id);
    expect(detail.messages.at(-1)?.text).toContain("This agent’s computer is unavailable.");
    await expect(client().agentComputerFrame("default", new AbortController().signal))
      .rejects.toMatchObject({ status: 409 });
    await app.stop();
    app = createTestApp(options);
    expect((await client().computerLab()).enabled).toBe(true);
    expect((await client().agentComputer("default")).enabled).toBe(false);
  } finally {
    await app.stop();
    rmSync(home, { force: true, recursive: true });
  }
});

test("only the host owner changes Labs, and agents are scoped to the signed-in person", async () => {
  const home = mkdtempSync(join(tmpdir(), "skishes-computer-access-"));
  const app = createTestApp({
    paths: resolvePaths({ SKISHES_HOME: home }),
    hostname: "127.0.0.1", port: 0, harnessOverride: "fake", harnesses: [new FakeHarness()],
  });
  const owner = new SkishesClient(app.url.origin);
  const member = new SkishesClient(app.url.origin);
  try {
    await owner.updateAccount({ newPassword: "owner-test-password" });
    owner.setToken((await owner.login({ username: "owner", password: "owner-test-password", mode: "cli" })).token!);
    await owner.createPerson({ name: "Member", username: "member", password: "member-test-password" });
    member.setToken((await member.login({ username: "member", password: "member-test-password", mode: "cli" })).token!);
    await expect(member.computerLab()).rejects.toMatchObject({ status: 403 });
    await expect(member.setComputerLab(true)).rejects.toMatchObject({ status: 403 });
    await expect(member.installComputer()).rejects.toMatchObject({ status: 403 });
    expect(await member.speechSetup()).toEqual(await owner.speechSetup());
    await expect(member.installSpeech("cuda")).rejects.toMatchObject({ status: 403 });
    await expect(member.agentComputer("default")).rejects.toMatchObject({ status: 404 });
    await expect(member.setAgentComputer("default", false)).rejects.toMatchObject({ status: 404 });
    await expect(member.agentComputerFrame("default", new AbortController().signal))
      .rejects.toMatchObject({ status: 404 });
    expect((await owner.computerLab()).enabled).toBe(false);
  } finally {
    await app.stop();
    rmSync(home, { force: true, recursive: true });
  }
});
