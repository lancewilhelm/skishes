import { expect, test } from "bun:test";
import { SkishesClient } from "@skishes/protocol";
import { FakeHarness } from "../src/harness/fake.ts";
import { testHosts } from "./fixtures/test-app.ts";

const { apps, start } = testHosts();

test("a host opt-in does not install a computer or grant it to an agent", async () => {
  const options = { harnessOverride: "fake", harnesses: [new FakeHarness()] };
  let { app, home } = start(options);
  const client = () => new SkishesClient(app.url.origin);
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
  apps.pop();
  ({ app } = start(options, home));
  expect((await client().computerLab()).enabled).toBe(true);
  expect((await client().agentComputer("default")).enabled).toBe(false);
});

test("only the host owner changes Labs, and agents are scoped to the signed-in person", async () => {
  const { app } = start({ harnessOverride: "fake", harnesses: [new FakeHarness()] });
  const owner = new SkishesClient(app.url.origin);
  const member = new SkishesClient(app.url.origin);
  await owner.updateAccount({ newPassword: "owner-test-password" });
  owner.setToken((await owner.login({ username: "owner", password: "owner-test-password", mode: "cli" })).token!);
  await owner.createPerson({ name: "Member", username: "member", password: "member-test-password" });
  member.setToken((await member.login({ username: "member", password: "member-test-password", mode: "cli" })).token!);
  await expect(member.computerLab()).rejects.toMatchObject({ status: 403 });
  await expect(member.setComputerLab(true)).rejects.toMatchObject({ status: 403 });
  await expect(member.installComputer()).rejects.toMatchObject({ status: 403 });
  expect(await member.speechSetup()).toEqual(await owner.speechSetup());
  await expect(member.installSpeech("pocket", "cpu")).rejects.toMatchObject({ status: 403 });
  await expect(member.uninstallSpeech("pocket")).rejects.toMatchObject({ status: 403 });
  await expect(member.agentComputer("default")).rejects.toMatchObject({ status: 404 });
  await expect(member.setAgentComputer("default", false)).rejects.toMatchObject({ status: 404 });
  await expect(member.agentComputerFrame("default", new AbortController().signal))
    .rejects.toMatchObject({ status: 404 });
  expect((await owner.computerLab()).enabled).toBe(false);
});
