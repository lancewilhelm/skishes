import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkishesApiError, SkishesClient, type StreamEvent } from "@skishes/protocol";
import { type AppOptions } from "../src/app.ts";
import { seedDefaultAgent, testHosts } from "./fixtures/test-app.ts";
import { VERSION } from "../src/config.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import { browserClient } from "./fixtures/browser-client.ts";
import { TEST_SCRIPT_RUNNER } from "./fixtures/script-runner.ts";

const hosts = testHosts();

function startApp({
  home,
  harness = new FakeHarness({ id: "codex", delayMs: 5 }),
  ...options
}: Partial<AppOptions> & { home?: string; harness?: FakeHarness } = {}) {
  return hosts.start({ harnesses: [harness], scriptRunner: TEST_SCRIPT_RUNNER, ...options }, home);
}

describe("Slice 5: People, authentication, and strict per-person isolation", () => {
  test("a signed-in person can change command networking for their own agents", async () => {
    const finish = Promise.withResolvers<void>();
    const harness = new class extends FakeHarness {
      override async runTurn(request: Parameters<FakeHarness["runTurn"]>[0]) {
        const outcome = await super.runTurn(request);
        await finish.promise;
        return outcome;
      }
    }({ id: "codex" });
    const input = { name: "Offline", harness: "codex", model: null, effort: null, fast: false, instructions: "", network: false };
    const { app, url, client } = startApp({ harness });
    await expect(client.updateAgent("default", { network: false })).rejects.toMatchObject({ status: 403 });
    await expect(client.createAgent(input)).rejects.toMatchObject({ status: 403 });

    const owner = browserClient(url).client;
    await owner.updateAccount({ newPassword: "owner-password" });
    const offline = await owner.createAgent(input);
    expect(offline.network).toBe(false);
    await expect(owner.updateAgent("default", { network: "false" } as never)).rejects.toMatchObject({ status: 400 });

    const thread = await owner.createThread({ agentId: "default" });
    await owner.sendMessage(thread.id, "First turn");
    try {
      expect(harness.requests[0]?.access.network).toBe(true);
      expect(await owner.updateAgent("default", { network: false })).toMatchObject({ network: false });
      expect((await owner.getThread(thread.id)).thread.status).toBe("running");
    } finally {
      finish.resolve();
    }

    await app.chat.idle();
    await owner.sendMessage(thread.id, "Next turn");
    await app.chat.idle();
    expect(harness.requests[1]).toMatchObject({ access: { network: false }, sessionId: expect.any(String) });

    const created = await owner.createPerson({ name: "Member", username: "member", password: "member-password" });
    expect(app.agents.list(created.person.id)).toEqual([]);
    seedDefaultAgent(app, created.person.id);
    const member = browserClient(url).client;
    await member.login({ username: "member", password: "member-password" });
    await expect(member.updateAgent(offline.id, { network: true })).rejects.toMatchObject({ status: 404 });
    expect(await member.updateAgent("default", { network: false })).toMatchObject({ network: false });
    expect(await owner.updateAgent("default", { network: true })).toMatchObject({ network: true });
    expect((await member.listAgents()).find((agent) => agent.id === "default")?.network).toBe(false);
  });

  test("device sign-out closes its tabs and another device can follow the same run to completion", async () => {
    const gate = Promise.withResolvers<void>();
    const harness = new class extends FakeHarness {
      override async runTurn(request: Parameters<FakeHarness["runTurn"]>[0]) {
        await gate.promise;
        return super.runTurn(request);
      }
    }({ id: "codex" });
    const { app, url } = startApp({ harness });
    const laptop = browserClient(url).client;
    const phone = browserClient(url).client;
    const credentials = { username: "owner", password: "owner-password" };
    const abort = new AbortController();
    try {
      const local = laptop.events(abort.signal);
      expect((await local.next()).value).toEqual({ type: "ready" });
      await laptop.updateAccount({ username: credentials.username, newPassword: credentials.password });
      expect((await local.next()).done).toBe(true);

      await phone.login(credentials);
      const thread = await laptop.createThread({ agentId: "default" });
      await laptop.sendMessage(thread.id, "background check");
      const scope = (await laptop.authStatus()).streamScope!;
      const tabs = [laptop.events(abort.signal, scope), laptop.events(abort.signal, scope)];
      const other = phone.events(abort.signal);
      for (const stream of [...tabs, other]) expect((await stream.next()).value).toEqual({ type: "ready" });

      await laptop.logout();
      for (const stream of tabs) expect((await stream.next()).done).toBe(true);
      expect((await laptop.authStatus()).authenticated).toBe(false);
      expect((await phone.getThread(thread.id)).thread.status).toBe("running");
      gate.resolve();
      let completed = false;
      for await (const event of other) {
        if (event.type === "message.completed" && event.message.threadId === thread.id) {
          completed = true;
          break;
        }
      }
      expect(completed).toBe(true);
      await app.chat.idle();
      await laptop.login(credentials);
      await expect(laptop.events(abort.signal, scope).next()).rejects.toMatchObject({ status: 401 });
      const detail = await laptop.getThread(thread.id);
      expect(detail.thread.status).toBe("idle");
      expect(detail.messages.at(-1)?.text).toBe("You said: **background check**");
    } finally {
      gate.resolve();
      abort.abort();
    }
  });

  test("public health shows liveness only, and harness status needs sign-in and shares one probe", async () => {
    let probes = 0;
    let hold: Promise<void> | null = null;
    const harness = new class extends FakeHarness {
      override async status() {
        probes++;
        if (hold) await hold;
        return { ...(await super.status()), account: "owner@example.com" };
      }
    }({ id: "codex" });
    const { url } = startApp({ harness });
    const owner = browserClient(url).client;
    await owner.updateAccount({ newPassword: "owner-password" });
    await owner.createPerson({ name: "Member", username: "member", password: "member-password" });
    const member = browserClient(url).client;
    await member.login({ username: "member", password: "member-password" });

    const health = await fetch(`${url}/api/health`);
    expect(await health.json()).toEqual({ version: VERSION });
    await expect(new SkishesClient(url).listHarnesses()).rejects.toMatchObject({ status: 401 });
    expect(probes).toBe(0);

    const gate = Promise.withResolvers<void>();
    hold = gate.promise;
    const pending = Promise.all([owner.listHarnesses(), owner.listHarnesses(), member.listHarnesses()]);
    while (probes === 0) await Bun.sleep(5);
    await Bun.sleep(50);
    gate.resolve();
    const [ownerView, , memberView] = await pending;
    expect(probes).toBe(1);
    expect(ownerView).toEqual([expect.objectContaining({ id: "codex", ready: true, account: "owner@example.com" })]);
    expect(memberView).toEqual([{ id: "codex", label: "Fake codex", program: "Fake", signIn: "machine", ready: true, writesTitles: true }]);
  });

  test("two requests that use the same reset link at once cannot both change the password", async () => {
    const { url } = startApp();
    const owner = browserClient(url).client;
    await owner.updateAccount({ newPassword: "owner-password" });
    const alex = await owner.createPerson({ name: "Alex", username: "alex", password: "alex-password-0" });
    const oldDevice = browserClient(url).client;
    await oldDevice.login({ username: "alex", password: "alex-password-0" });
    const reset = await owner.createPersonInvite(alex.person.id);

    const passwords = ["alex-password-1", "alex-password-2"];
    const results = await Promise.allSettled(
      passwords.map((password) => new SkishesClient(url).acceptInvite(reset.inviteToken, { password })),
    );
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(lost.reason).toMatchObject({ status: 404 });

    const winner = passwords[results.findIndex((r) => r.status === "fulfilled")]!;
    const loser = passwords.find((p) => p !== winner)!;
    await expect(new SkishesClient(url).login({ username: "alex", password: loser })).rejects.toMatchObject({ status: 401 });
    await new SkishesClient(url).login({ username: "alex", password: winner });
    expect((await oldDevice.authStatus()).authenticated).toBe(false);
  });

  test("the host owner sets a member's password, which signs them out and cancels their open reset link", async () => {
    const { url } = startApp();
    const owner = browserClient(url).client;
    await owner.updateAccount({ newPassword: "owner-password" });
    const alex = await owner.createPerson({ name: "Alex", username: "alex", password: "alex-password-0" });
    const sam = await owner.createPerson({ name: "Sam", username: "sam", password: "sam-password-0" });
    const alexDevice = browserClient(url).client;
    await alexDevice.login({ username: "alex", password: "alex-password-0" });
    const alexCli = await new SkishesClient(url).login({ username: "alex", password: "alex-password-0", mode: "cli" });
    const reset = await owner.createPersonInvite(alex.person.id);

    // Only the owner may do this, and not for the owner's own account or with a short password.
    await expect(alexDevice.setPersonPassword(sam.person.id, "taken-over-1")).rejects.toMatchObject({ status: 403 });
    const ownerId = (await owner.authStatus()).person!.id;
    await expect(owner.setPersonPassword(ownerId, "owner-password-2")).rejects.toMatchObject({ status: 400 });
    await expect(owner.setPersonPassword(alex.person.id, "short")).rejects.toMatchObject({ status: 400 });
    await expect(owner.setPersonPassword("nobody", "alex-password-1")).rejects.toMatchObject({ status: 404 });

    const updated = await owner.setPersonPassword(alex.person.id, "alex-password-1");
    expect(updated).toMatchObject({ username: "alex", hasPassword: true, activeInviteExpiresAt: null });

    expect((await alexDevice.authStatus()).authenticated).toBe(false);
    expect((await new SkishesClient(url, undefined, { token: alexCli.token! }).authStatus()).authenticated).toBe(false);
    await expect(new SkishesClient(url).getInvite(reset.inviteToken)).rejects.toMatchObject({ status: 404 });
    await expect(new SkishesClient(url).login({ username: "alex", password: "alex-password-0" })).rejects.toMatchObject({ status: 401 });
    await new SkishesClient(url).login({ username: "alex", password: "alex-password-1" });
    // Other people keep their sessions and passwords.
    await new SkishesClient(url).login({ username: "sam", password: "sam-password-0" });
    expect((await owner.authStatus()).authenticated).toBe(true);
  });

  test("changing your own password signs out your other sessions and keeps the one that made the change", async () => {
    const { url } = startApp();
    const owner = browserClient(url).client;
    await owner.updateAccount({ newPassword: "owner-password" });
    const alex = await owner.createPerson({ name: "Alex", username: "alex", password: "alex-password-0" });
    const laptop = browserClient(url).client;
    const phone = browserClient(url).client;
    for (const device of [laptop, phone]) await device.login({ username: "alex", password: "alex-password-0" });
    const cli = await new SkishesClient(url).login({ username: "alex", password: "alex-password-0", mode: "cli" });
    const reset = await owner.createPersonInvite(alex.person.id);
    const abort = new AbortController();
    try {
      const phoneEvents = phone.events(abort.signal);
      expect((await phoneEvents.next()).value).toEqual({ type: "ready" });

      // A new name alone signs nobody out.
      await laptop.updateAccount({ name: "Alexis" });
      expect((await phone.authStatus()).authenticated).toBe(true);

      await laptop.updateAccount({ currentPassword: "alex-password-0", newPassword: "alex-password-1" });
      expect((await laptop.authStatus()).authenticated).toBe(true);
      expect((await phone.authStatus()).authenticated).toBe(false);
      expect((await new SkishesClient(url, undefined, { token: cli.token! }).authStatus()).authenticated).toBe(false);
      let ended = false;
      while (!ended) ended = (await phoneEvents.next()).done === true;
      await expect(new SkishesClient(url).getInvite(reset.inviteToken)).rejects.toMatchObject({ status: 404 });
      expect((await owner.authStatus()).authenticated).toBe(true);
    } finally {
      abort.abort();
    }
  });

  test("a password that the owner replaces during a sign-in or a password change does not win", async () => {
    const { url, app } = startApp();
    const owner = browserClient(url).client;
    await owner.updateAccount({ newPassword: "owner-password" });
    const alex = (await owner.createPerson({ name: "Alex", username: "alex", password: "alex-password-0" })).person;
    const sam = (await owner.createPerson({ name: "Sam", username: "sam", password: "sam-password-0" })).person;
    const hash = await Bun.password.hash("new-password-1");

    // Both calls stop at the password check, so the new password is in place before they go on.
    const signIn = app.auth.login({ username: "alex", password: "alex-password-0" });
    app.store.replacePersonPassword(alex.id, hash);
    await expect(signIn).rejects.toMatchObject({ status: 401 });

    const change = app.auth.updateAccount(sam.id, { currentPassword: "sam-password-0", newPassword: "sam-password-2" }, null);
    app.store.replacePersonPassword(sam.id, hash);
    await expect(change).rejects.toMatchObject({ status: 409 });

    for (const username of ["alex", "sam"]) await new SkishesClient(url).login({ username, password: "new-password-1" });
  });

  test("replacing a shared browser cookie closes the prior stream and rejects its reconnect", async () => {
    const { url } = startApp();
    const client = browserClient(url).client;
    await client.updateAccount({ newPassword: "owner-password" });
    await client.createPerson({ name: "Member", username: "member", password: "member-password" });
    const scope = (await client.authStatus()).streamScope!;
    const abort = new AbortController();
    try {
      const stream = client.events(abort.signal, scope);
      expect((await stream.next()).value).toEqual({ type: "ready" });
      await client.login({ username: "member", password: "member-password" });
      expect((await stream.next()).done).toBe(true);
      expect((await client.authStatus()).person?.username).toBe("member");
      await expect(client.events(abort.signal, scope).next()).rejects.toMatchObject({ status: 401 });
    } finally {
      abort.abort();
    }
  });

  test("an idle event stream closes at session expiry and follows an extension from ordinary activity", async () => {
    const { app, url } = startApp();
    const client = browserClient(url).client;
    await client.updateAccount({ newPassword: "test-password" });
    const id = (await client.authStatus()).streamScope!;
    const now = Date.now();
    app.store.touchAuthSession(id, now, now + 200);
    const abort = new AbortController();
    try {
      const events = client.events(abort.signal, id);
      expect((await events.next()).value).toEqual({ type: "ready" });
      app.store.touchAuthSession(id, now, now + 550);
      await Bun.sleep(275);
      await client.createThread({ agentId: "default" });
      expect((await events.next()).value).toMatchObject({ type: "thread.upserted" });
      expect((await events.next()).done).toBe(true);
      expect((await client.authStatus()).authenticated).toBe(false);
    } finally {
      abort.abort();
    }
  });

  test("migrates legacy ~/.skishes/agents/ to ~/.skishes/people/default/agents/ on startup", async () => {
    const home = mkdtempSync(join(tmpdir(), "skishes-migrate-"));
    const legacyWorkspace = join(home, "agents", "morning-paper", "workspace");
    mkdirSync(legacyWorkspace, { recursive: true });
    writeFileSync(
      join(home, "agents", "morning-paper", "agent.json"),
      JSON.stringify({ name: "Morning Paper", harness: "codex" }),
    );
    writeFileSync(join(legacyWorkspace, "notes.txt"), "keep me");

    const { paths, client } = startApp({ home });

    expect(existsSync(paths.agents)).toBe(false);
    expect(readFileSync(join(paths.people, "default", "agents", "morning-paper", "workspace", "notes.txt"), "utf8")).toBe(
      "keep me",
    );
    const list = await client.listAgents();
    expect(list.map((a) => a.id)).toContain("morning-paper");
  });

  test("enforces password auth, invite onboarding, full data & SSE isolation, and deletion", async () => {
    const { app, paths, url } = startApp();
    const anon = new SkishesClient(url);
    const ownerBrowser = browserClient(url);
    const alexBrowser = browserClient(url);

    // 1) Before any password is set, loopback works in single-user mode.
    const initialAuth = await ownerBrowser.client.authStatus();
    expect(initialAuth.authRequired).toBe(false);
    expect(initialAuth.authenticated).toBe(true);
    expect(initialAuth.ownerHasPassword).toBe(false);
    expect(initialAuth.person?.role).toBe("owner");

    // Cannot add a second person until the owner sets their own password first.
    await expect(
      ownerBrowser.client.createPerson({ name: "Alex", username: "alex" }),
    ).rejects.toThrow("Set your own password");

    // 2) Owner sets password -> browser receives HttpOnly cookie; unauthenticated calls are now 401.
    const updatedOwner = await ownerBrowser.client.updateAccount({
      name: "Lance",
      username: "lance",
      newPassword: "owner-secret-password",
    });
    expect(updatedOwner.name).toBe("Lance");
    expect(updatedOwner.username).toBe("lance");
    expect(updatedOwner.hasPassword).toBe(true);
    expect(ownerBrowser.cookies.has("skishes_session")).toBe(true);

    const anonStatus = await anon.authStatus();
    expect(anonStatus.authRequired).toBe(true);
    expect(anonStatus.authenticated).toBe(false);
    expect(anonStatus.person).toBeNull();
    await expect(anon.listThreads()).rejects.toThrow("Sign in to continue.");

    // 3) Owner creates Alex with a one-time invite link.
    const createdAlex = await ownerBrowser.client.createPerson({ name: "Alex", username: "alex" });
    expect(createdAlex.person.role).toBe("member");
    expect(createdAlex.inviteToken).toBeTruthy();
    expect(createdAlex.inviteUrl).toContain("?invite=");

    // Public invite lookup works; accepting sets Alex's password + session cookie and consumes invite.
    const inviteInfo = await anon.getInvite(createdAlex.inviteToken!);
    expect(inviteInfo).toMatchObject({ valid: true, kind: "invite", name: "Alex", username: "alex" });

    const accepted = await alexBrowser.client.acceptInvite(createdAlex.inviteToken!, {
      password: "alex-secret-password",
    });
    expect(accepted.person.username).toBe("alex");
    expect(alexBrowser.cookies.has("skishes_session")).toBe(true);
    // A new person starts with no agents and makes their first one during onboarding.
    expect(await alexBrowser.client.listAgents()).toEqual([]);
    seedDefaultAgent(app, createdAlex.person.id);
    // Invite cannot be reused.
    await expect(anon.getInvite(createdAlex.inviteToken!)).rejects.toThrow("expired or was already used");

    // CLI bearer token login works too.
    const cliLogin = await anon.login({ username: "alex", password: "alex-secret-password", mode: "cli" });
    expect(cliLogin.token).toBeTruthy();
    const alexCli = new SkishesClient(url, undefined, { token: cliLogin.token! });
    expect((await alexCli.authStatus()).person?.username).toBe("alex");

    // 4) Strict per-person isolation across threads, messages, memory, tasks, secrets, preferences, and SSE!
    const ownerThread = await ownerBrowser.client.createThread({ agentId: "default" });
    await ownerBrowser.client.sendMessage(ownerThread.id, "Owner secret grocery list: saffron");
    await app.chat.idle();
    const ownerMemory = await ownerBrowser.client.createMemory("default", {
      block: "profile",
      text: "Owner lives in Lisbon",
    });
    const ownerTask = await ownerBrowser.client.createScheduledTask("default", {
      name: "Owner morning brief",
      prompt: "Owner only prompt",
      schedule: { type: "daily", timeOfDay: "07:00" },
    });
    await ownerBrowser.client.setSecret({ key: "owner.api_key", value: "super-secret-owner-key" });
    await ownerBrowser.client.updatePreferences({ theme: "dark" });

    // Alex sees NONE of Owner's data even though both have agent "default".
    expect(await alexBrowser.client.listThreads()).toEqual([]);
    expect((await alexBrowser.client.getAgentMemory("default")).active).toEqual([]);
    expect(await alexBrowser.client.listScheduledTasks("default")).toEqual([]);
    expect(await alexBrowser.client.listSecrets()).toEqual([]);
    expect((await alexBrowser.client.getPreferences()).theme).toBe("system");

    // Direct ID access across people returns 404.
    await expect(alexBrowser.client.getThread(ownerThread.id)).rejects.toMatchObject({ status: 404 });
    await expect(alexBrowser.client.updateMemory(ownerMemory.id, { text: "tamper" })).rejects.toMatchObject({ status: 404 });
    await expect(alexBrowser.client.deleteScheduledTask(ownerTask.id)).rejects.toMatchObject({ status: 404 });

    // Non-owner cannot manage household members or shared provider logins.
    await expect(alexBrowser.client.listPeople()).rejects.toMatchObject({ status: 403 });
    await expect(alexBrowser.client.startLogin("codex")).rejects.toMatchObject({ status: 403 });
    await expect(alexBrowser.client.finishLogin("codex", "code")).rejects.toMatchObject({ status: 403 });

    // Live SSE isolation: Alex's SSE stream does NOT receive Owner's thread events.
    const alexEvents: StreamEvent[] = [];
    const sseAbort = new AbortController();
    const alexStream = alexCli.events(sseAbort.signal)[Symbol.asyncIterator]();
    expect((await alexStream.next()).value).toEqual({ type: "ready" });
    const collect = (async () => {
      try {
        for (;;) {
          const next = await alexStream.next();
          if (next.done) break;
          alexEvents.push(next.value);
        }
      } catch {
        // Aborted cleanly.
      }
    })();

    const ownerThread2 = await ownerBrowser.client.createThread({ agentId: "default" });
    const alexThread = await alexBrowser.client.createThread({ agentId: "default" });
    await Bun.sleep(40);
    sseAbort.abort();
    await collect;

    const upsertedIds = alexEvents
      .filter((e): e is Extract<StreamEvent, { type: "thread.upserted" }> => e.type === "thread.upserted")
      .map((e) => e.thread.id);
    expect(upsertedIds).toContain(alexThread.id);
    expect(upsertedIds).not.toContain(ownerThread2.id);

    // 5) Password reset link invalidates Alex's old sessions!
    const beforeReset = alexCli.events();
    expect((await beforeReset.next()).value).toEqual({ type: "ready" });
    const reset = await ownerBrowser.client.createPersonInvite(createdAlex.person.id);
    expect(reset.kind).toBe("reset");
    await alexBrowser.client.acceptInvite(reset.inviteToken, { password: "alex-new-password-2" });
    expect((await beforeReset.next()).done).toBe(true);
    await expect(alexCli.listThreads()).rejects.toBeInstanceOf(SkishesApiError);

    // 6) Deleting Alex removes their data and disk folder while keeping Owner intact.
    const beforeDelete = alexBrowser.client.events();
    expect((await beforeDelete.next()).value).toEqual({ type: "ready" });
    await ownerBrowser.client.deletePerson(createdAlex.person.id);
    // Removing the account deletes its threads before revoking its sessions.
    for await (const event of beforeDelete) expect(event.type).toBe("thread.deleted");
    expect(existsSync(join(paths.people, createdAlex.person.id))).toBe(false);
    expect((await ownerBrowser.client.listPeople()).map((p) => p.username)).toEqual(["lance"]);
    expect((await ownerBrowser.client.listThreads()).length).toBeGreaterThanOrEqual(2);
    const replacement = await ownerBrowser.client.createPerson({ name: "Alex", username: "alex" });
    expect(replacement.person.id).not.toBe(createdAlex.person.id);
  });

  test("shares owner Google OAuth client with household members while keeping Gmail tokens and skishes tool strictly per-person", async () => {
    const customFetch = async (input: string, init?: RequestInit): Promise<Response> => {
      if (input === "https://oauth2.googleapis.com/token") {
        const params = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
        const code = params.get("code");
        return Response.json({
          access_token: code === "code-alex" ? "token-alex" : "token-owner",
          refresh_token: code === "code-alex" ? "refresh-alex" : "refresh-owner",
          expires_in: 3600,
        });
      }
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      const isAlex = auth.includes("token-alex");
      if (input === "https://gmail.googleapis.com/gmail/v1/users/me/profile") {
        return Response.json({ emailAddress: isAlex ? "alex@example.com" : "owner@example.com" });
      }
      if (input.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/messages?")) {
        return Response.json({ messages: [{ id: isAlex ? "msg-alex" : "msg-owner", threadId: "t1" }] });
      }
      if (input.includes("/messages/msg-alex")) {
        return Response.json({
          id: "msg-alex",
          threadId: "t1",
          labelIds: ["INBOX", "UNREAD"],
          snippet: "Alex private mail",
          payload: { headers: [{ name: "Subject", value: "Alex only subject" }] },
        });
      }
      if (input.includes("/messages/msg-owner")) {
        return Response.json({
          id: "msg-owner",
          threadId: "t1",
          labelIds: ["INBOX", "UNREAD"],
          snippet: "Owner private mail",
          payload: { headers: [{ name: "Subject", value: "Owner only subject" }] },
        });
      }
      return Response.json({ error: { message: `Unhandled: ${input}` } }, { status: 404 });
    };

    const { app, paths, url } = startApp({ googleFetch: customFetch });
    const owner = browserClient(url);
    const alex = browserClient(url);

    // Enable auth and onboard Alex.
    await owner.client.updateAccount({ username: "owner", newPassword: "owner-password-1" });
    const createdAlex = await owner.client.createPerson({
      name: "Alex",
      username: "alex",
      password: "alex-password-1",
    });
    seedDefaultAgent(app, createdAlex.person.id);
    await alex.client.login({ username: "alex", password: "alex-password-1" });

    // Owner saves Google OAuth client and connects Owner's Gmail.
    await owner.client.saveGoogleCredentials({
      clientId: "test-household-oauth-id-1234",
      clientSecret: "test-household-oauth-sec-9876",
    });
    // Google sends the person's own browser back, so the callback carries that browser's session.
    const finishGoogle = (browser: ReturnType<typeof browserClient>, code: string, start: { url: string }) =>
      fetch(`${url}/api/plugins/gmail/callback?code=${code}&state=${encodeURIComponent(new URL(start.url).searchParams.get("state")!)}`, {
        headers: { cookie: [...browser.cookies].map(([name, value]) => `${name}=${value}`).join("; ") },
      });

    // A sign-in link that the owner started cannot connect Google for the owner from Alex's browser.
    const stolen = await owner.client.startGoogleConnect();
    expect(await (await finishGoogle(alex, "code-alex", stolen)).text()).toContain("signed in to Skishes as the person");
    expect((await owner.client.getIntegrations()).google.connected).toBe(false);
    expect((await alex.client.getIntegrations()).google.connected).toBe(false);

    const ownerStart = await owner.client.startGoogleConnect();
    await finishGoogle(owner, "code-owner", ownerStart);

    expect((await owner.client.getIntegrations()).google).toMatchObject({
      configured: true,
      connected: true,
      email: "owner@example.com",
      usingSharedClient: false,
      hasOwnCredentials: true,
    });

    // Alex automatically inherits the shared Google OAuth client, but is NOT connected to Owner's Gmail!
    expect((await alex.client.getIntegrations()).google).toMatchObject({
      configured: true,
      connected: false,
      email: null,
      usingSharedClient: true,
      hasOwnCredentials: false,
    });

    // Alex connects their own Gmail using the shared household OAuth client.
    const alexStart = await alex.client.startGoogleConnect();
    await finishGoogle(alex, "code-alex", alexStart);

    expect((await alex.client.getIntegrations()).google).toMatchObject({
      connected: true,
      email: "alex@example.com",
      usingSharedClient: true,
    });
    expect((await owner.client.getIntegrations()).google.email).toBe("owner@example.com");

    // Alex's scheduled workspace script calling `skishes tool gmail_search` hits Alex's Gmail, NEVER Owner's!
    await alex.client.updateAgent("default", { tools: { gmail_read: true } });
    const alexWorkspace = join(paths.people, createdAlex.person.id, "agents", "default", "workspace");
    const scriptPath = join(alexWorkspace, "check.sh");
    writeFileSync(
      scriptPath,
      `#!/bin/sh\nset -eu\nskishes tool gmail_search '{"query":"is:unread"}' > out.json\n`,
      { mode: 0o755 },
    );
    chmodSync(scriptPath, 0o755);

    const task = await alex.client.createScheduledTask("default", {
      name: "Alex mail check",
      script: "./check.sh",
      schedule: { type: "interval", everyMinutes: 15 },
    });
    const run = await alex.client.runScheduledTask(task.id);
    expect(run.task.lastRunStatus).toBe("complete");

    const out = JSON.parse(readFileSync(join(alexWorkspace, "out.json"), "utf8"));
    expect(out.messages).toHaveLength(1);
    expect(out.messages[0].subject).toBe("Alex only subject");
  });
});
