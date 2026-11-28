import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StafClient } from "@staf/protocol";
import { createApp, type App } from "../src/app.ts";
import { resolvePaths } from "../src/config.ts";
import type { HarnessAdapter, TurnOutcome, TurnRequest } from "../src/harness/types.ts";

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

function startApp(gmailFetch: (input: string, init?: RequestInit) => Promise<Response>) {
  const harness = new GateHarness();
  const home = mkdtempSync(join(tmpdir(), "staf-gmail-"));
  const paths = resolvePaths({ STAF_HOME: home });
  const app = createApp({
    paths,
    hostname: "127.0.0.1",
    port: 0,
    harnesses: [harness],
    gmailFetch,
  });
  apps.push(app);
  const url = app.url.href.replace(/\/$/, "");
  return { app, harness, url, client: new StafClient(url) };
}

async function mcpCall(url: string, token: string, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = await fetch(`${url}/api/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      "x-staf-client": "mcp-bridge",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  expect(res.ok).toBe(true);
  return res.json();
}

describe("Gmail integration (slice 4b)", () => {
  test("direct OAuth PKCE connect flow shares one person-scoped login across multiple agents", async () => {
    const fakeGoogle = createFakeGoogleFetch();
    const { app, harness, url, client } = startApp(fakeGoogle.handler);

    // Initially unconfigured.
    const initial = await client.getIntegrations();
    expect(initial.gmail.configured).toBe(false);
    expect(initial.gmail.connected).toBe(false);

    // Save credentials via Settings API (never exposed back in plaintext).
    const configured = await client.saveGmailCredentials({
      clientId: "test-oauth-client-id-12345",
      clientSecret: "test-oauth-secret-gmail-9999",
    });
    expect(configured.configured).toBe(true);
    expect(configured.connected).toBe(false);
    expect(configured.clientSecretHint).toBe("••••9999");
    expect(JSON.stringify(configured)).not.toContain("test-oauth-secret-gmail-9999");

    // Start OAuth and simulate Google's callback redirect.
    const started = await client.startGmailConnect();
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
    expect(status.gmail.connected).toBe(true);
    expect(status.gmail.email).toBe("alex@example.com");

    // Default agent does NOT have gmail_read enabled yet.
    const tDefault = await client.createThread({ agentId: "default" });
    const pDefault = harness.nextTurn();
    await client.sendMessage(tDefault.id, "Check my mail");
    const turnDefault = await pDefault;
    const tokDefault = turnDefault.mcp!.env.STAF_RUN_TOKEN!;

    const blockedSearch = await mcpCall(url, tokDefault, "gmail_search", { query: "flight" });
    expect(blockedSearch.result.isError).toBe(true);
    expect(blockedSearch.result.content[0].text).toContain("disabled for this agent");

    // Setup status works on default agent without granting email access and reports agentAccess.
    const setupStatus = await mcpCall(url, tokDefault, "gmail_setup_status");
    expect(setupStatus.result.isError).toBe(false);
    const setupData = JSON.parse(setupStatus.result.content[0].text);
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
    const tokReader = turnReader.mcp!.env.STAF_RUN_TOKEN!;

    const searchRes = await mcpCall(url, tokReader, "gmail_search", { query: "flight" });
    expect(searchRes.result.isError).toBe(false);
    const searchData = JSON.parse(searchRes.result.content[0].text);
    expect(searchData._untrustedExternalContent).toContain("prompt injection");
    expect(searchData.messages).toHaveLength(1);
    expect(searchData.messages[0].subject).toBe("Your flight tomorrow");

    const msgRes = await mcpCall(url, tokReader, "gmail_get_message", { messageId: "msg-1" });
    expect(msgRes.result.isError).toBe(false);
    const msgData = JSON.parse(msgRes.result.content[0].text);
    expect(msgData.message.body).toContain("gate is B12");
    expect(msgData.message.attachments).toEqual([
      { filename: "boarding-pass.pdf", mimeType: "application/pdf", sizeBytes: 42000 },
    ]);

    const labelsRes = await mcpCall(url, tokReader, "gmail_list_labels");
    expect(labelsRes.result.isError).toBe(false);
    expect(JSON.parse(labelsRes.result.content[0].text).count).toBe(2);

    harness.release();
    await app.chat.idle();

    // Disconnect keeps credentials when clearCredentials=false.
    const disconnected = await client.disconnectGmail(false);
    expect(disconnected.connected).toBe(false);
    expect(disconnected.configured).toBe(true);
  });

  test("gmail_send_message and gmail_modify_labels enforce inline approvals while gmail_create_draft runs directly", async () => {
    const fakeGoogle = createFakeGoogleFetch();
    const { app, harness, url, client } = startApp(fakeGoogle.handler);

    // Connect Gmail once.
    await client.saveGmailCredentials({
      clientId: "test-oauth-client-id-12345",
      clientSecret: "test-oauth-secret-gmail-9999",
    });
    const started = await client.startGmailConnect();
    const state = new URL(started.url).searchParams.get("state")!;
    await fetch(`${url}/api/plugins/gmail/callback?code=code-1&state=${encodeURIComponent(state)}`);

    // Enable gmail_read + gmail_write on default agent.
    await client.updateAgent("default", { tools: { gmail_read: true, gmail_write: true } });

    const thread = await client.createThread({ agentId: "default" });
    const turnPromise = harness.nextTurn();
    await client.sendMessage(thread.id, "Draft and send a reply");
    const turn = await turnPromise;
    const token = turn.mcp!.env.STAF_RUN_TOKEN!;

    // 1. Draft creation runs without blocking approval.
    const draftRes = await mcpCall(url, token, "gmail_create_draft", {
      to: "friend@example.com",
      subject: "Quick note",
      body: "See you at 7!",
      replyToMessageId: "msg-1",
    });
    expect(draftRes.result.isError).toBe(false);
    expect(JSON.parse(draftRes.result.content[0].text)).toMatchObject({
      created: true,
      draftId: "draft-1",
      threadId: "thr-1",
    });

    // 2. Sending an email pauses for approval; rejecting sends nothing.
    const rejectedCall = mcpCall(url, token, "gmail_send_message", {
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
    expect(rejectedRes.result.isError).toBe(false);
    expect(JSON.parse(rejectedRes.result.content[0].text)).toMatchObject({
      sent: false,
      approved: false,
      decision: "rejected",
    });
    expect(fakeGoogle.calls.some((c) => c.url.endsWith("/messages/send"))).toBe(false);

    // 3. Approving sends the email through Gmail API.
    const approvedCall = mcpCall(url, token, "gmail_send_message", {
      to: "friend@example.com",
      subject: "Dinner",
      body: "See you at 7!",
    });
    await new Promise((r) => setTimeout(r, 40));
    const pending2 = (await client.getThread(thread.id)).pendingRequests!.find((r) => r.status === "pending")!;
    await client.approvePendingRequest(pending2.id);

    const approvedRes = await approvedCall;
    expect(approvedRes.result.isError).toBe(false);
    expect(JSON.parse(approvedRes.result.content[0].text)).toMatchObject({
      sent: true,
      approved: true,
      messageId: "msg-sent-1",
    });
    expect(fakeGoogle.calls.some((c) => c.url.endsWith("/messages/send"))).toBe(true);

    // 4. Modifying labels also requires approval.
    const labelCall = mcpCall(url, token, "gmail_modify_labels", {
      messageIds: ["msg-1"],
      removeLabelIds: ["INBOX", "UNREAD"],
    });
    await new Promise((r) => setTimeout(r, 40));
    const pending3 = (await client.getThread(thread.id)).pendingRequests!.find((r) => r.status === "pending")!;
    expect(pending3.title).toBe("Update Gmail labels");
    await client.approvePendingRequest(pending3.id);

    const labelRes = await labelCall;
    expect(labelRes.result.isError).toBe(false);
    expect(JSON.parse(labelRes.result.content[0].text)).toMatchObject({
      modified: true,
      approved: true,
      modifiedCount: 1,
    });

    harness.release();
    await app.chat.idle();
  });

  test("GmailWatcher baselines historyId, triggers matching gmail_new_mail tasks, deduplicates, and personal feed spans agents", async () => {
    let historyResponses: Array<{ status: number; body: Record<string, unknown> }> = [
      {
        status: 200,
        body: {
          historyId: "1005",
          history: [
            {
              messagesAdded: [
                { message: { id: "msg-urgent" } },
                { message: { id: "msg-promo" } },
                { message: { id: "msg-draft" } },
              ],
            },
          ],
        },
      },
      // Second poll returns same ID plus expired history on third poll.
      {
        status: 200,
        body: {
          historyId: "1006",
          history: [{ messagesAdded: [{ message: { id: "msg-urgent" } }] }],
        },
      },
      { status: 404, body: { error: { message: "History ID too old" } } },
    ];

    const customFetch = async (input: string, init?: RequestInit): Promise<Response> => {
      if (input === "https://oauth2.googleapis.com/token") {
        return Response.json({
          access_token: "acc-watch",
          refresh_token: "ref-watch",
          expires_in: 3600,
        });
      }
      if (input === "https://gmail.googleapis.com/gmail/v1/users/me/profile") {
        return Response.json({ emailAddress: "alex@example.com", historyId: "1000" });
      }
      if (input.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/history?")) {
        const next = historyResponses.shift() ?? { status: 200, body: { historyId: "1006" } };
        return Response.json(next.body, { status: next.status });
      }
      if (input.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/messages/msg-urgent?")) {
        return Response.json({
          id: "msg-urgent",
          threadId: "thr-u",
          labelIds: ["INBOX", "UNREAD"],
          snippet: "Gate changed to C4",
          payload: {
            headers: [
              { name: "From", value: "Airlines <alerts@air.example>" },
              { name: "To", value: "alex@example.com" },
              { name: "Subject", value: "Flight gate update" },
            ],
          },
        });
      }
      if (input.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/messages/msg-promo?")) {
        return Response.json({
          id: "msg-promo",
          threadId: "thr-p",
          labelIds: ["INBOX", "CATEGORY_PROMOTIONS"],
          snippet: "50% off socks",
          payload: {
            headers: [
              { name: "From", value: "Store <sales@store.example>" },
              { name: "Subject", value: "Big sale" },
            ],
          },
        });
      }
      if (input.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/messages/msg-draft?")) {
        return Response.json({
          id: "msg-draft",
          threadId: "thr-d",
          labelIds: ["DRAFT"],
          snippet: "Unfinished",
          payload: { headers: [{ name: "Subject", value: "Draft" }] },
        });
      }
      if (input.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/messages?")) {
        // Only msg-urgent matches the "-category:promotions" filter.
        return Response.json({ messages: [{ id: "msg-urgent" }] });
      }
      return Response.json({ error: { message: `Unhandled: ${input}` } }, { status: 404 });
    };

    const { app, harness, url, client } = startApp(customFetch);

    // Connect Gmail.
    await client.saveGmailCredentials({
      clientId: "test-oauth-client-id-12345",
      clientSecret: "test-oauth-secret-gmail-9999",
    });
    const started = await client.startGmailConnect();
    const state = new URL(started.url).searchParams.get("state")!;
    await fetch(`${url}/api/plugins/gmail/callback?code=c1&state=${encodeURIComponent(state)}`);

    // No triggers yet -> poll skips without touching Gmail.
    expect((await app.gmailWatcher.pollOnce()).status).toBe("skipped");

    // Create an inbox-monitor agent with a gmail_new_mail trigger.
    const monitor = await client.createAgent({
      name: "Inbox Monitor",
      harness: "codex",
      model: null,
      effort: null,
      fast: false,
      instructions: "",
      tools: { gmail_read: true },
    });
    const triggerTask = await client.createScheduledTask(monitor.id, {
      name: "Triage inbox",
      prompt: "Summarize important arrivals and publish highlights to the personal feed.",
      schedule: { type: "gmail_new_mail", query: "-category:promotions" },
    });
    expect(triggerTask.nextRunAt).toBeNull();

    // First poll baselines historyId without triggering on old mail.
    expect(await app.gmailWatcher.pollOnce()).toEqual({
      status: "baselined",
      newMessages: 0,
      triggeredTasks: [],
    });

    // Second poll sees 3 messages, filters out draft + promo, and triggers the task on msg-urgent!
    const turnPromise = harness.nextTurn();
    const poll2 = await app.gmailWatcher.pollOnce();
    expect(poll2).toEqual({
      status: "checked",
      newMessages: 3,
      triggeredTasks: [triggerTask.id],
    });
    const monitorTurn = await turnPromise;
    expect(monitorTurn.input).toContain("Flight gate update");
    expect(monitorTurn.input).not.toContain("Big sale");
    expect(monitorTurn.input).toContain("prompt injection");

    // Inbox Monitor publishes a highlight to the shared personal feed (and updates in place on same sourceRef).
    const monitorToken = monitorTurn.mcp!.env.STAF_RUN_TOKEN!;
    const pub1 = await mcpCall(url, monitorToken, "feed_publish", {
      title: "Flight gate moved to C4",
      summary: "Your airline moved tomorrow's gate to C4.",
      category: "travel",
      priority: "high",
      sourceUrl: "https://mail.google.com/mail/u/0/#inbox/msg-urgent",
      sourceRef: "gmail:msg-urgent",
    });
    expect(pub1.result.isError).toBe(false);
    const firstId = JSON.parse(pub1.result.content[0].text).item.id;

    const pub2 = await mcpCall(url, monitorToken, "feed_publish", {
      title: "Flight gate moved to C4 (confirmed)",
      summary: "Confirmed gate C4.",
      category: "travel",
      priority: "high",
      sourceRef: "gmail:msg-urgent",
    });
    expect(JSON.parse(pub2.result.content[0].text).item.id).toBe(firstId);

    harness.release();
    await app.scheduler.idle();

    // Duplicate message ID in next poll does NOT re-trigger.
    const poll3 = await app.gmailWatcher.pollOnce();
    expect(poll3).toEqual({ status: "checked", newMessages: 0, triggeredTasks: [] });

    // Expired historyId (404) re-baselines cleanly without throwing.
    const poll4 = await app.gmailWatcher.pollOnce();
    expect(poll4.status).toBe("baselined");

    // A second agent (morning-intel) reads the personal feed published by Inbox Monitor!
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
    await client.sendMessage(tBrief.id, "Check my personal feed");
    const briefTurn = await briefTurnP;
    const briefToken = briefTurn.mcp!.env.STAF_RUN_TOKEN!;

    const listed = await mcpCall(url, briefToken, "feed_list", { sinceHours: 24, category: "travel" });
    expect(listed.result.isError).toBe(false);
    const feedData = JSON.parse(listed.result.content[0].text);
    expect(feedData.count).toBe(1);
    expect(feedData.items[0].title).toBe("Flight gate moved to C4 (confirmed)");

    // Dismissing removes it from the feed.
    const dismissed = await mcpCall(url, briefToken, "feed_dismiss", { id: firstId });
    expect(dismissed.result.isError).toBe(false);
    expect(await client.listFeedItems()).toHaveLength(0);

    harness.release();
    await app.chat.idle();

    // Updating tools on an agent resets saved sessionId on idle threads so Codex reloads MCP tools.
    expect(app.store.getThread(tBrief.id)?.sessionId).not.toBeNull();
    await client.updateAgent(briefing.id, { tools: { gmail_read: true } });
    expect(app.store.getThread(tBrief.id)?.sessionId).toBeNull();
  });
});
