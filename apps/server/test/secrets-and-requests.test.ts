import { callTool } from "./fixtures/skishes-tools.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkishesClient, type StreamEvent } from "@skishes/protocol";
import { type App } from "../src/app.ts";
import { createTestApp } from "./fixtures/test-app.ts";
import { resolvePaths } from "../src/config.ts";
import type { HarnessAdapter, TurnOutcome, TurnRequest } from "../src/harness/types.ts";
import { SecretStore } from "../src/secrets.ts";
import { Store } from "../src/store.ts";

const apps: App[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.stop()));
});

class GateHarness implements HarnessAdapter {
  readonly requests: TurnRequest[] = [];
  private gate: (() => void) | null = null;
  private readyResolve: ((req: TurnRequest) => void) | null = null;

  constructor(
    readonly id = "codex",
    readonly label = "Fake Codex",
  ) {}

  async status() {
    return { id: this.id, label: this.label, program: "Fake", signIn: "machine" as const, ready: true };
  }

  async listModels() {
    return [{ id: "fake-1", name: "Fake 1", isDefault: true }];
  }

  async deleteSession() {}
  async close() {
    this.release();
  }

  nextTurn(): Promise<TurnRequest> {
    return new Promise((resolve) => {
      this.readyResolve = resolve;
    });
  }

  release(): void {
    this.gate?.();
    this.gate = null;
  }

  async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    this.requests.push(request);
    if (!request.sessionId) request.emit({ type: "session", sessionId: `sess-${this.requests.length}` });
    this.readyResolve?.(request);
    this.readyResolve = null;
    await new Promise<void>((resolve) => {
      this.gate = resolve;
      request.signal.addEventListener("abort", () => resolve(), { once: true });
    });
    if (request.signal.aborted) return { status: "interrupted" };
    request.emit({ type: "text", text: "Done." });
    return { status: "completed" };
  }
}

function startWith(harnesses: HarnessAdapter[], options: { allowedHosts?: string[] } = {}) {
  const home = mkdtempSync(join(tmpdir(), "skishes-sec-"));
  const paths = resolvePaths({ SKISHES_HOME: home });
  const app = createTestApp({
    paths,
    hostname: "127.0.0.1",
    port: 0,
    harnesses,
    ...(options.allowedHosts ? { allowedHosts: options.allowedHosts } : {}),
  });
  apps.push(app);
  const url = app.url.href.replace(/\/$/, "");
  return { app, paths, url, client: new SkishesClient(url) };
}

describe("SecretStore", () => {
  test("persists secrets with 0600 permissions, redacts hints, and supports one-use ephemeral refs", () => {
    const dir = mkdtempSync(join(tmpdir(), "skishes-secretstore-"));
    const file = join(dir, "secrets.json");
    const store = new SecretStore(file);

    const saved = store.set({
      key: "gmail.client_secret",
      label: "Gmail Client Secret",
      value: "test-oauth-secret-value-9876",
    });
    expect(saved.key).toBe("gmail.client_secret");
    expect(saved.hint).toBe("••••9876");
    expect(existsSync(file)).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);

    // Summaries never include plaintext values.
    const summaries = store.listSummaries();
    expect(summaries).toHaveLength(1);
    expect(JSON.stringify(summaries)).not.toContain("super-secret-value");
    expect(store.getValue("gmail.client_secret")).toBe("test-oauth-secret-value-9876");

    // Ephemeral refs are scoped to one thread and redeemed once.
    const ref = store.issueEphemeralRef({
      threadId: "t-1",
      label: "Temp token",
      value: "ephemeral-secret-abc",
    });
    expect(ref.startsWith("skishes_sec_")).toBe(true);
    expect(store.redeemEphemeralRef(ref, "t-other")).toBeNull();
    expect(store.redeemEphemeralRef(ref, "t-1")).toBe("ephemeral-secret-abc");
    expect(store.redeemEphemeralRef(ref, "t-1")).toBeNull();

    expect(store.delete("gmail.client_secret")).toBe(true);
    expect(store.listSummaries()).toHaveLength(0);
  });
});

describe("Private secret requests and native approvals", () => {
  test("request_secret pauses the tool call, saves privately without leaking plaintext, and resumes with safe metadata", async () => {
    const harness = new GateHarness();
    const { app, client } = startWith([harness]);

    const events: StreamEvent[] = [];
    const sseAbort = new AbortController();
    const sseLoop = (async () => {
      try {
        for await (const event of client.events(sseAbort.signal)) {
          events.push(event);
        }
      } catch {
        // Closed on abort.
      }
    })();

    const thread = await client.createThread({ agentId: "default" });
    const turnPromise = harness.nextTurn();
    await client.sendMessage(thread.id, "Help me set up Gmail.");
    const turn = await turnPromise;

    // The tool call waits until the person submits the private card.
    const secretCallPromise = callTool(turn, "request_secret", {
      title: "Gmail OAuth credentials",
      reason: "Skishes needs your Google Cloud OAuth client ID and secret to connect Gmail.",
      url: "https://console.cloud.google.com/apis/credentials",
      fields: [
        {
          name: "client_id",
          label: "Client ID",
          secret: false,
          saveAs: "gmail.client_id",
        },
        {
          name: "client_secret",
          label: "Client Secret",
          secret: true,
          saveAs: "gmail.client_secret",
        },
        {
          name: "one_time_code",
          label: "One-time verification code",
          secret: true,
        },
      ],
    });

    // Wait briefly for the pending request to be created and broadcast.
    await new Promise((r) => setTimeout(r, 40));

    const detailPending = await client.getThread(thread.id);
    expect(detailPending.thread.pendingRequests).toBe(1);
    expect(detailPending.pendingRequests).toHaveLength(1);
    const pendingReq = detailPending.pendingRequests![0]!;
    expect(pendingReq.kind).toBe("secret");
    expect(pendingReq.status).toBe("pending");

    // Submit the private card values directly to Skishes' host.
    const submitted = await client.submitSecretRequest(pendingReq.id, {
      values: {
        client_id: "test-oauth-client-id-1234567890",
        client_secret: "test-private-gmail-secret-4321",
        one_time_code: "998877",
      },
    });
    expect(submitted.status).toBe("submitted");

    // Now the blocked tool call resolves with ONLY safe metadata and an ephemeral secretRef — NEVER plaintext!
    const toolReply = await secretCallPromise;
    expect(toolReply.isError).toBe(false);
    const toolText = toolReply.text;
    expect(toolText).not.toContain("test-private-gmail-secret-4321");
    expect(toolText).not.toContain("998877");
    const parsed = toolReply.data;
    expect(parsed.status).toBe("submitted");
    expect(parsed.savedKeys).toEqual(["gmail.client_id", "gmail.client_secret"]);
    expect(parsed.fields.client_secret.savedKey).toBe("gmail.client_secret");
    expect(parsed.fields.client_secret.hint).toBe("••••4321");
    expect(parsed.fields.one_time_code.secretRef).toMatch(/^skishes_sec_/);

    // Host secret store has the real values, while API & list_secrets expose only metadata.
    expect(app.secrets.getValue("gmail.client_secret")).toBe("test-private-gmail-secret-4321");
    expect(app.secrets.redeemEphemeralRef(parsed.fields.one_time_code.secretRef, thread.id)).toBe("998877");

    const listedViaApi = await client.listSecrets();
    expect(listedViaApi.map((s) => s.key)).toEqual(["gmail.client_id", "gmail.client_secret"]);
    expect(JSON.stringify(listedViaApi)).not.toContain("test-private-gmail-secret-4321");

    const listedViaTool = await callTool(turn, "list_secrets");
    expect(listedViaTool.isError).toBe(false);
    expect(listedViaTool.text).toContain("gmail.client_secret");
    expect(listedViaTool.text).not.toContain("test-private-gmail-secret-4321");

    // Verify plaintext never entered SQLite thread detail.
    const detailAfter = await client.getThread(thread.id);
    expect(detailAfter.thread.pendingRequests ?? 0).toBe(0);
    expect(JSON.stringify(detailAfter)).not.toContain("test-private-gmail-secret-4321");

    // Verify SSE events emitted without secrets.
    expect(events.some((e) => e.type === "requests.changed" && e.threadId === thread.id)).toBe(true);
    expect(events.some((e) => e.type === "secrets.changed")).toBe(true);
    expect(JSON.stringify(events)).not.toContain("test-private-gmail-secret-4321");

    harness.release();
    await app.chat.idle();
    sseAbort.abort();
    await sseLoop;
  });

  test("request_secret rejects non-HTTPS URLs and blocks scheduled runs", async () => {
    const harness = new GateHarness();
    const { app, client } = startWith([harness]);

    // 1. Non-HTTPS URL rejected during interactive chat.
    const thread = await client.createThread({ agentId: "default" });
    const turnPromise = harness.nextTurn();
    await client.sendMessage(thread.id, "Test URL validation");
    const turn = await turnPromise;

    const badUrl = await callTool(turn, "request_secret", {
      title: "Bad link",
      reason: "Testing link validation",
      url: "javascript:alert(1)",
      fields: [{ name: "key", label: "Key" }],
    });
    expect(badUrl.isError).toBe(true);
    expect(badUrl.text).toContain("https://");

    harness.release();
    await app.chat.idle();

    // 2. Scheduled run cannot call request_secret.
    const task = await client.createScheduledTask("default", {
      name: "Scheduled check",
      prompt: "Check things",
      schedule: { type: "daily", timeOfDay: "06:00" },
    });
    const schedTurnPromise = harness.nextTurn();
    await client.runScheduledTask(task.id);
    const schedTurn = await schedTurnPromise;

    const schedRes = await callTool(schedTurn, "request_secret", {
      title: "Should fail",
      reason: "Scheduled runs cannot ask for secrets",
      fields: [{ name: "key", label: "Key" }],
    });
    expect(schedRes.isError).toBe(true);
    expect(schedRes.text).toContain("interactive chat");

    harness.release();
    await app.chat.idle();
  });

  test("generic approvals pause until approved/rejected and cancel cleanly on interrupt or restart", async () => {
    const harness = new GateHarness();
    const { app, paths, client } = startWith([harness]);

    const thread = await client.createThread({ agentId: "default" });
    const turnPromise = harness.nextTurn();
    await client.sendMessage(thread.id, "Send an email");
    await turnPromise;
    const detail0 = await client.getThread(thread.id);
    const assistantId = detail0.messages.find((m) => m.role === "assistant")!.id;

    // 1. Approve flow.
    const approval1 = app.requests.requestApproval(
      {
        personId: "default",
        agentId: "default",
        threadId: thread.id,
        messageId: assistantId,
        trigger: "chat",
        taskId: null,
      },
      {
        toolName: "gmail_send_message",
        title: "Send email",
        summary: "Send an email via Gmail.",
        details: [
          { label: "To", value: "alex@example.com" },
          { label: "Subject", value: "Dinner tonight" },
        ],
      },
    );

    const detail1 = await client.getThread(thread.id);
    expect(detail1.thread.pendingRequests).toBe(1);
    const req1 = detail1.pendingRequests![0]!;
    await client.approvePendingRequest(req1.id);
    expect(await approval1).toEqual({ decision: "approved", note: null });

    // 2. Interrupting the thread cancels any waiting approval immediately.
    const approval2 = app.requests.requestApproval(
      {
        personId: "default",
        agentId: "default",
        threadId: thread.id,
        messageId: assistantId,
        trigger: "chat",
        taskId: null,
      },
      {
        toolName: "gmail_send_message",
        title: "Send another email",
        summary: "Will be interrupted.",
      },
    );
    await client.interrupt(thread.id);
    const decision2 = await approval2;
    expect(decision2.decision).toBe("cancelled");
    await app.chat.idle();

    // 3. Restart recovery cancels any orphaned pending rows in SQLite.
    app.store.createPendingRequest({
      id: "orphan-req",
      kind: "approval",
      threadId: thread.id,
      messageId: assistantId,
      agentId: "default",
      toolName: "gmail_send_message",
      title: "Orphaned",
      payload: { summary: "Before crash", details: [] },
    });
    const reopen = new Store(paths.db);
    reopen.recoverInterrupted();
    expect(reopen.getPendingRequest("orphan-req")?.status).toBe("cancelled");
    reopen.close();
  });

  test("allowedHosts permits an explicitly configured reverse-proxy Host header once a password is set while rejecting unknown hosts", async () => {
    const harness = new GateHarness();
    const { url } = startWith([harness], { allowedHosts: ["my-mac.tailnet.ts.net"] });

    // Remote requests are blocked until the host owner sets a password.
    const beforePassword = await fetch(`${url}/api/health`, {
      headers: { host: "my-mac.tailnet.ts.net:4280" },
    });
    expect(beforePassword.status).toBe(403);

    const setPassword = await fetch(`${url}/api/auth/me`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-skishes-client": "test" },
      body: JSON.stringify({ newPassword: "owner-test-password" }),
    });
    expect(setPassword.status).toBe(200);

    const allowed = await fetch(`${url}/api/health`, {
      headers: { host: "my-mac.tailnet.ts.net:4280" },
    });
    expect(allowed.status).toBe(200);

    const blocked = await fetch(`${url}/api/health`, {
      headers: { host: "evil.example.com" },
    });
    expect(blocked.status).toBe(403);
  });
});

describe("requests travel with their page of messages", () => {
  test("the newest page leaves out answered requests from older pages, and an older page brings them", async () => {
    const home = mkdtempSync(join(tmpdir(), "skishes-request-pages-"));
    const app = createTestApp({ paths: resolvePaths({ SKISHES_HOME: home }), hostname: "127.0.0.1", port: 0, harnessOverride: "fake" });
    apps.push(app);
    const client = new SkishesClient(app.url.href.replace(/\/$/, ""));
    const thread = await client.createThread();
    const add = (text: string) => app.store.addMessage({ threadId: thread.id, role: "assistant", text, status: "complete" });
    const request = (id: string, messageId: string | null) => app.store.createPendingRequest({
      id, kind: "approval", threadId: thread.id, messageId, agentId: "default", toolName: "calendar_create_event",
      title: id, payload: { summary: id, details: [] },
    });

    const old = add("Old answer");
    request("old-approved", old.id);
    app.store.resolvePendingRequest("old-approved", { status: "approved" });
    request("old-pending", old.id);
    request("no-answer", null);
    for (let i = 0; i < 60; i += 1) add(`Answer ${i}`);
    const recent = app.store.listMessages(thread.id).at(-1)!;
    request("recent-approved", recent.id);
    app.store.resolvePendingRequest("recent-approved", { status: "approved" });

    // The newest page has its own requests, every pending one, and one that no answer raised.
    const detail = await client.getThread(thread.id);
    expect(detail.hasEarlier).toBe(true);
    expect(detail.pendingRequests?.map((r) => r.id).sort()).toEqual(["no-answer", "old-pending", "recent-approved"]);

    // The older page brings the answered request with the answer that raised it.
    const earlier = await client.listMessages(thread.id, { before: detail.messages[0]!.id });
    expect(earlier.messages[0]!.id).toBe(old.id);
    expect(earlier.pendingRequests?.map((r) => r.id)).toEqual(["old-approved", "old-pending"]);

    // An answer to an old request reaches the web app with the request itself.
    const events: StreamEvent[] = [];
    const controller = new AbortController();
    const stream = client.events(controller.signal)[Symbol.asyncIterator]();
    expect((await stream.next()).value).toEqual({ type: "ready" });
    await client.approvePendingRequest("old-pending");
    for (;;) {
      const { value, done } = await stream.next();
      if (done) break;
      events.push(value);
      if (value.type === "requests.changed") break;
    }
    controller.abort();
    expect(events.find((event) => event.type === "requests.changed")).toMatchObject({
      threadId: thread.id,
      requests: [{ id: "old-pending", status: "approved", messageId: old.id }],
    });
    expect((await client.getThread(thread.id)).pendingRequests?.map((r) => r.id).sort()).toEqual(["no-answer", "recent-approved"]);
  });
});
