import { callTool } from "./fixtures/skishes-tools.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkishesClient } from "@skishes/protocol";
import { type App } from "../src/app.ts";
import { createTestApp } from "./fixtures/test-app.ts";
import { resolvePaths } from "../src/config.ts";
import type { HarnessAdapter, TurnOutcome, TurnRequest } from "../src/harness/types.ts";
import { TEST_SCRIPT_RUNNER } from "./fixtures/script-runner.ts";

const apps: App[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.stop()));
});

class GateHarness implements HarnessAdapter {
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
    if (!request.sessionId) request.emit({ type: "session", sessionId: "sess-gmail" });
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

interface FakeGoogleCall {
  url: string;
  method: string;
  body: string | null;
}

function createFakeGoogleFetch() {
  const calls: FakeGoogleCall[] = [];
  let tokenCounter = 0;

  const handler = async (input: string, init?: RequestInit): Promise<Response> => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? init.body : null;
    calls.push({ url: input, method, body });

    if (input === "https://oauth2.googleapis.com/token") {
      tokenCounter++;
      const params = new URLSearchParams(body ?? "");
      if (params.get("grant_type") === "authorization_code") {
        return Response.json({
          access_token: `access-${tokenCounter}`,
          refresh_token: "refresh-token-xyz",
          expires_in: 3600,
          scope: "https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/gmail.send",
        });
      }
      if (params.get("grant_type") === "refresh_token") {
        return Response.json({
          access_token: `refreshed-${tokenCounter}`,
          expires_in: 3600,
        });
      }
    }

    if (input === "https://gmail.googleapis.com/gmail/v1/users/me/profile") {
      return Response.json({ emailAddress: "alex@example.com", historyId: "1000" });
    }

    if (input === "https://gmail.googleapis.com/gmail/v1/users/me/labels") {
      return Response.json({
        labels: [
          { id: "INBOX", name: "INBOX", type: "system", messagesUnread: 2 },
          { id: "Label_1", name: "Newsletters", type: "user" },
        ],
      });
    }

    if (input.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/messages?")) {
      return Response.json({
        messages: [{ id: "msg-1", threadId: "thr-1" }],
        resultSizeEstimate: 1,
      });
    }

    if (input.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/messages/msg-1?format=metadata")) {
      return Response.json({
        id: "msg-1",
        threadId: "thr-1",
        labelIds: ["INBOX", "UNREAD"],
        snippet: "Flight confirmation &amp; boarding info",
        payload: {
          headers: [
            { name: "From", value: "Airlines <noreply@air.example>" },
            { name: "To", value: "alex@example.com" },
            { name: "Subject", value: "Your flight tomorrow" },
            { name: "Date", value: "Thu, 26 Nov 2026 09:00:00 -0500" },
          ],
        },
      });
    }

    if (input.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/messages/msg-1?format=full")) {
      const encodedBody = Buffer.from("Hello Alex,\nYour gate is B12.", "utf8").toString("base64url");
      return Response.json({
        id: "msg-1",
        threadId: "thr-1",
        labelIds: ["INBOX", "UNREAD"],
        snippet: "Hello Alex, Your gate is B12.",
        payload: {
          mimeType: "multipart/mixed",
          headers: [
            { name: "From", value: "Airlines <noreply@air.example>" },
            { name: "To", value: "alex@example.com" },
            { name: "Subject", value: "Your flight tomorrow" },
            { name: "Message-ID", value: "<flight-1@air.example>" },
          ],
          parts: [
            { mimeType: "text/plain", body: { data: encodedBody } },
            { filename: "boarding-pass.pdf", mimeType: "application/pdf", body: { size: 42000 } },
          ],
        },
      });
    }

    if (input === "https://gmail.googleapis.com/gmail/v1/users/me/drafts" && method === "POST") {
      return Response.json({
        id: "draft-1",
        message: { id: "msg-draft-1", threadId: "thr-1" },
      });
    }

    if (input === "https://gmail.googleapis.com/gmail/v1/users/me/messages/send" && method === "POST") {
      return Response.json({ id: "msg-sent-1", threadId: "thr-1" });
    }

    if (input === "https://gmail.googleapis.com/gmail/v1/users/me/messages/msg-1/modify" && method === "POST") {
      return Response.json({ id: "msg-1", labelIds: [] });
    }

    return Response.json({ error: { message: `Unhandled fake Google URL: ${method} ${input}` } }, { status: 404 });
  };

  return { calls, handler };
}

function startApp(googleFetch: (input: string, init?: RequestInit) => Promise<Response>) {
  const harness = new GateHarness();
  const home = mkdtempSync(join(tmpdir(), "skishes-gmail-"));
  const paths = resolvePaths({ SKISHES_HOME: home });
  const app = createTestApp({
    paths,
    hostname: "127.0.0.1",
    port: 0,
    harnesses: [harness],
    googleFetch,
    scriptRunner: TEST_SCRIPT_RUNNER,
  });
  apps.push(app);
  const url = app.url.href.replace(/\/$/, "");
  return { app, paths, harness, url, client: new SkishesClient(url) };
}

describe("Gmail integration (slice 4b)", () => {
  test("direct OAuth PKCE connect flow shares one person-scoped login across multiple agents", async () => {
    const fakeGoogle = createFakeGoogleFetch();
    const { app, harness, url, client } = startApp(fakeGoogle.handler);

    // Initially unconfigured.
    const initial = await client.getIntegrations();
    expect(initial.google.configured).toBe(false);
    expect(initial.google.connected).toBe(false);

    // Save credentials via Settings API (never exposed back in plaintext).
    const configured = await client.saveGoogleCredentials({
      clientId: "test-oauth-client-id-12345",
      clientSecret: "test-oauth-secret-gmail-9999",
    });
    expect(configured.configured).toBe(true);
    expect(configured.connected).toBe(false);
    expect(configured.clientSecretHint).toBe("••••9999");
    expect(JSON.stringify(configured)).not.toContain("test-oauth-secret-gmail-9999");

    // Start OAuth and simulate Google's callback redirect.
    const started = await client.startGoogleConnect();
    const authUrl = new URL(started.url);
    expect(authUrl.origin).toBe("https://accounts.google.com");
    const state = authUrl.searchParams.get("state")!;
    expect(state).toBeTruthy();
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");

    const callbackRes = await fetch(
      `${url}/api/plugins/gmail/callback?code=auth-code-123&state=${encodeURIComponent(state)}`,
    );
    expect(callbackRes.status).toBe(200);
    expect(await callbackRes.text()).toContain("alex@example.com");

    // State cannot be replayed.
    const replay = await fetch(
      `${url}/api/plugins/gmail/callback?code=auth-code-123&state=${encodeURIComponent(state)}`,
    );
    expect(replay.status).toBe(400);

    const status = await client.getIntegrations();
    expect(status.google.connected).toBe(true);
    expect(status.google.email).toBe("alex@example.com");

    // Default agent does NOT have gmail_read enabled yet.
    const tDefault = await client.createThread({ agentId: "default" });
    const pDefault = harness.nextTurn();
    await client.sendMessage(tDefault.id, "Check my mail");
    const turnDefault = await pDefault;

    const blockedSearch = await callTool(turnDefault, "gmail_search", { query: "flight" });
    expect(blockedSearch.isError).toBe(true);
    expect(blockedSearch.text).toContain("disabled for this agent");

    // Setup status works on default agent without granting email access and reports agentAccess.
    const setupStatus = await callTool(turnDefault, "gmail_setup_status");
    expect(setupStatus.isError).toBe(false);
    const setupData = setupStatus.data;
    expect(setupData.connected).toBe(true);
    expect(setupData.agentAccess).toEqual({ read: false, write: false });
    expect(setupData.setupNote).toContain("turned off for this agent");

    harness.release();
    await app.chat.idle();

    // Second agent opts in to gmail_read and immediately uses the same person-scoped Gmail connection!
    const reader = await client.createAgent({
      name: "Briefing Reader",
      harness: "codex",
      model: null,
      effort: null,
      fast: false,
      instructions: "",
      tools: { gmail_read: true },
    });
    const tReader = await client.createThread({ agentId: reader.id });
    const pReader = harness.nextTurn();
    await client.sendMessage(tReader.id, "Find my flight email");
    const turnReader = await pReader;

    const searchRes = await callTool(turnReader, "gmail_search", { query: "flight" });
    expect(searchRes.isError).toBe(false);
    const searchData = searchRes.data;
    expect(searchData._untrustedExternalContent).toContain("prompt injection");
    expect(searchData.messages).toHaveLength(1);
    expect(searchData.messages[0].subject).toBe("Your flight tomorrow");

    const msgRes = await callTool(turnReader, "gmail_get_message", { messageId: "msg-1" });
    expect(msgRes.isError).toBe(false);
    const msgData = msgRes.data;
    expect(msgData.message.body).toContain("gate is B12");
    expect(msgData.message.attachments).toEqual([
      { filename: "boarding-pass.pdf", mimeType: "application/pdf", sizeBytes: 42000 },
    ]);

    const labelsRes = await callTool(turnReader, "gmail_list_labels");
    expect(labelsRes.isError).toBe(false);
    expect(labelsRes.data.count).toBe(2);

    harness.release();
    await app.chat.idle();

    // Disconnect keeps credentials when clearCredentials=false.
    const disconnected = await client.disconnectGoogle(false);
    expect(disconnected.connected).toBe(false);
    expect(disconnected.configured).toBe(true);

    const tAfterDisconnect = await client.createThread({ agentId: "default" });
    const pAfterDisconnect = harness.nextTurn();
    await client.sendMessage(tAfterDisconnect.id, "Check Google setup");
    const turnAfterDisconnect = await pAfterDisconnect;
    const savedCredsStatus = await callTool(turnAfterDisconnect, "gmail_setup_status");
    expect(savedCredsStatus.isError).toBe(false);
    expect(savedCredsStatus.data.setupNote).toContain("credentials are saved");
    expect(savedCredsStatus.data.setupNote).toContain('service "calendar"');
    harness.release();
    await app.chat.idle();

    await client.disconnectGoogle(true);
    const tUnconfigured = await client.createThread({ agentId: "default" });
    const pUnconfigured = harness.nextTurn();
    await client.sendMessage(tUnconfigured.id, "Set up Google");
    const turnUnconfigured = await pUnconfigured;
    const unconfiguredStatus = await callTool(turnUnconfigured, "gmail_setup_status");
    expect(unconfiguredStatus.isError).toBe(false);
    expect(unconfiguredStatus.data.setupNote).toContain("Google Cloud");
    expect(unconfiguredStatus.data.setupNote).toContain("Google Calendar API");
    expect(unconfiguredStatus.data.setupNote).toContain("Google Auth Platform");
    expect(unconfiguredStatus.data.setupNote).toContain("Test users");
    expect(unconfiguredStatus.data.setupNote).toContain("gmail.client_id");
    expect(unconfiguredStatus.data.setupNote).toContain("request_secret");
    harness.release();
    await app.chat.idle();
  });

  test("gmail_send_message and gmail_modify_labels enforce inline approvals while gmail_create_draft runs directly", async () => {
    const fakeGoogle = createFakeGoogleFetch();
    const { app, harness, url, client } = startApp(fakeGoogle.handler);

    // Connect Gmail once.
    await client.saveGoogleCredentials({
      clientId: "test-oauth-client-id-12345",
      clientSecret: "test-oauth-secret-gmail-9999",
    });
    const started = await client.startGoogleConnect();
    const state = new URL(started.url).searchParams.get("state")!;
    await fetch(`${url}/api/plugins/gmail/callback?code=code-1&state=${encodeURIComponent(state)}`);

    // Enable gmail_read + gmail_write on default agent.
    await client.updateAgent("default", { tools: { gmail_read: true, gmail_write: true } });

    const thread = await client.createThread({ agentId: "default" });
    const turnPromise = harness.nextTurn();
    await client.sendMessage(thread.id, "Draft and send a reply");
    const turn = await turnPromise;

    // 1. Draft creation runs without blocking approval.
    const draftRes = await callTool(turn, "gmail_create_draft", {
      to: "friend@example.com",
      subject: "Quick note",
      body: "See you at 7!",
      replyToMessageId: "msg-1",
    });
    expect(draftRes.isError).toBe(false);
    expect(draftRes.data).toMatchObject({
      created: true,
      draftId: "draft-1",
      threadId: "thr-1",
    });

    // 2. Sending an email pauses for approval; rejecting sends nothing.
    const rejectedCall = callTool(turn, "gmail_send_message", {
      to: "boss@example.com",
      subject: "Day off",
      body: "Taking Friday off.",
    });
    await new Promise((r) => setTimeout(r, 40));
    const pending1 = (await client.getThread(thread.id)).pendingRequests!.find((r) => r.status === "pending")!;
    expect(pending1.kind).toBe("approval");
    expect(pending1.title).toBe("Send email");
    await client.rejectPendingRequest(pending1.id, { note: "Not yet" });

    const rejectedRes = await rejectedCall;
    expect(rejectedRes.isError).toBe(false);
    expect(rejectedRes.data).toMatchObject({
      sent: false,
      approved: false,
      decision: "rejected",
    });
    expect(fakeGoogle.calls.some((c) => c.url.endsWith("/messages/send"))).toBe(false);

    // 3. Approving sends the email through Gmail API.
    const approvedCall = callTool(turn, "gmail_send_message", {
      to: "friend@example.com",
      subject: "Dinner",
      body: "See you at 7!",
    });
    await new Promise((r) => setTimeout(r, 40));
    const pending2 = (await client.getThread(thread.id)).pendingRequests!.find((r) => r.status === "pending")!;
    await client.approvePendingRequest(pending2.id);

    const approvedRes = await approvedCall;
    expect(approvedRes.isError).toBe(false);
    expect(approvedRes.data).toMatchObject({
      sent: true,
      approved: true,
      messageId: "msg-sent-1",
    });
    expect(fakeGoogle.calls.some((c) => c.url.endsWith("/messages/send"))).toBe(true);

    // 4. Modifying labels also requires approval.
    const labelCall = callTool(turn, "gmail_modify_labels", {
      messageIds: ["msg-1"],
      removeLabelIds: ["INBOX", "UNREAD"],
    });
    await new Promise((r) => setTimeout(r, 40));
    const pending3 = (await client.getThread(thread.id)).pendingRequests!.find((r) => r.status === "pending")!;
    expect(pending3.title).toBe("Update Gmail labels");
    await client.approvePendingRequest(pending3.id);

    const labelRes = await labelCall;
    expect(labelRes.isError).toBe(false);
    expect(labelRes.data).toMatchObject({
      modified: true,
      approved: true,
      modifiedCount: 1,
    });

    harness.release();
    await app.chat.idle();
  });

  test("script-only and script-gated scheduled tasks use skishes tool safely, revoke tokens, block write tools, and reset idle sessions on tool changes", async () => {
    const fake = createFakeGoogleFetch();
    const { app, paths, harness, url, client } = startApp(fake.handler);

    // Connect Gmail.
    await client.saveGoogleCredentials({
      clientId: "test-oauth-client-id-12345",
      clientSecret: "test-oauth-secret-gmail-9999",
    });
    const started = await client.startGoogleConnect();
    const state = new URL(started.url).searchParams.get("state")!;
    await fetch(`${url}/api/plugins/gmail/callback?code=c1&state=${encodeURIComponent(state)}`);

    // Create an agent with Gmail read + write enabled.
    const monitor = await client.createAgent({
      name: "Inbox Monitor",
      harness: "codex",
      model: null,
      effort: null,
      fast: false,
      instructions: "",
      tools: { gmail_read: true, gmail_write: true },
    });
    const monitorWorkspace = join(paths.people, "default", "agents", monitor.id, "workspace");
    const scriptsDir = join(monitorWorkspace, "scripts");
    mkdirSync(scriptsDir, { recursive: true });

    // 1) Script-only task calls `skishes tool gmail_search` via the PATH shim and saves the output + token.
    const fetchScript = join(scriptsDir, "fetch-mail.sh");
    writeFileSync(
      fetchScript,
      [
        "#!/bin/sh",
        "set -eu",
        'printf "%s" "$SKISHES_RUN_TOKEN" > last-token.txt',
        `skishes tool gmail_search '{"query":"is:unread","maxResults":5}' > fetched.json`,
      ].join("\n") + "\n",
      { mode: 0o755 },
    );
    chmodSync(fetchScript, 0o755);

    const scriptOnlyTask = await client.createScheduledTask(monitor.id, {
      name: "Sync unread snapshot",
      script: "scripts/fetch-mail.sh",
      schedule: { type: "interval", everyMinutes: 15 },
    });
    expect(scriptOnlyTask.script).toBe("scripts/fetch-mail.sh");
    expect(scriptOnlyTask.prompt).toBe("");

    const scriptOnlyRes = await client.runScheduledTask(scriptOnlyTask.id);
    expect(scriptOnlyRes.thread).toBeNull();
    expect((await client.listThreads()).filter((t) => t.agentId === monitor.id)).toHaveLength(0);

    const fetched = JSON.parse(readFileSync(join(monitorWorkspace, "fetched.json"), "utf8"));
    expect(fetched.messages).toHaveLength(1);
    expect(fetched.messages[0].subject).toBe("Your flight tomorrow");

    // Token used by the script must be revoked immediately after exit.
    const leakedToken = readFileSync(join(monitorWorkspace, "last-token.txt"), "utf8");
    expect(leakedToken).toStartWith("skishes_run_");
    const postExit = await fetch(`${url}/api/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${leakedToken}`,
        "x-skishes-client": "skishes-tool",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(postExit.status).toBe(401);

    // 2) Script-gated agent task: quiet skip when stdout is empty, wakes agent when stdout is non-empty.
    const checkScript = join(scriptsDir, "check-mail.sh");
    writeFileSync(
      checkScript,
      [
        "#!/bin/sh",
        "set -eu",
        'if [ -f trigger.flag ]; then',
        `  skishes tool gmail_search '{"query":"is:unread"}'`,
        "fi",
      ].join("\n") + "\n",
      { mode: 0o755 },
    );
    chmodSync(checkScript, 0o755);

    const gatedTask = await client.createScheduledTask(monitor.id, {
      name: "Important mail check",
      script: "scripts/check-mail.sh",
      prompt: "Summarize what arrived in the check output.",
      schedule: { type: "interval", everyMinutes: 15 },
    });

    // Empty stdout -> quiet skip, zero threads created.
    const quietRes = await client.runScheduledTask(gatedTask.id);
    expect(quietRes.thread).toBeNull();
    expect((await client.listThreads()).filter((t) => t.agentId === monitor.id)).toHaveLength(0);
    const afterQuiet = (await client.listScheduledTasks(monitor.id)).find((t) => t.id === gatedTask.id)!;
    expect(afterQuiet.lastRunStatus).toBe("complete");
    expect(afterQuiet.lastRunError).toBeNull();

    // Non-empty stdout -> opens Inbox thread and prepends script stdout to the prompt.
    writeFileSync(join(monitorWorkspace, "trigger.flag"), "1");
    const turnPromise = harness.nextTurn();
    const awakeRes = await client.runScheduledTask(gatedTask.id);
    expect(awakeRes.thread).not.toBeNull();
    const turn = await turnPromise;
    expect(turn.input).toContain("[Scheduled check script output]");
    expect(turn.input).toContain("Your flight tomorrow");
    expect(turn.input).toContain("Summarize what arrived in the check output.");
    harness.release();
    await app.scheduler.idle();

    // 3) Blocked interactive/write tools (gmail_send_message) fail cleanly without waking the agent.
    const sendScript = join(scriptsDir, "try-send.sh");
    writeFileSync(
      sendScript,
      [
        "#!/bin/sh",
        "set -eu",
        `skishes tool gmail_send_message '{"to":"bob@example.com","subject":"Hi","body":"No"}'`,
      ].join("\n") + "\n",
      { mode: 0o755 },
    );
    chmodSync(sendScript, 0o755);

    const blockedTask = await client.createScheduledTask(monitor.id, {
      name: "Attempt blocked send",
      script: "scripts/try-send.sh",
      prompt: "Should never wake up.",
      schedule: { type: "interval", everyMinutes: 15 },
    });
    const blockedRes = await client.runScheduledTask(blockedTask.id);
    expect(blockedRes.thread).toBeNull();
    const afterBlocked = (await client.listScheduledTasks(monitor.id)).find((t) => t.id === blockedTask.id)!;
    expect(afterBlocked.lastRunStatus).toBe("failed");
    expect(afterBlocked.lastRunError).toContain("cannot be called from a background script");

    // 4) Updating tools on an agent resets saved sessionId on idle threads so the next turn gets the updated tool list.
    const briefing = await client.createAgent({
      name: "Morning Intel",
      harness: "codex",
      model: null,
      effort: null,
      fast: false,
      instructions: "",
    });
    const tBrief = await client.createThread({ agentId: briefing.id });
    const briefTurnP = harness.nextTurn();
    await client.sendMessage(tBrief.id, "Hello");
    await briefTurnP;
    harness.release();
    await app.chat.idle();

    expect(app.store.getThread(tBrief.id)?.sessionId).not.toBeNull();
    await client.updateAgent(briefing.id, { tools: { gmail_read: true } });
    expect(app.store.getThread(tBrief.id)?.sessionId).toBeNull();
  });
});
