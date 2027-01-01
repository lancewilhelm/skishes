import { callTool } from "./fixtures/skishes-tools.ts";
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { safeFilename, stripHtml } from "../src/plugins/gmail.ts";
import type { TurnRequest } from "../src/harness/types.ts";
import { FileDeviceKeys } from "../src/vault.ts";
import { CODEX, GateHarness, testHosts } from "./fixtures/test-app.ts";
import { TEST_SCRIPT_RUNNER } from "./fixtures/script-runner.ts";

const { start, startSignedIn, tempHome } = testHosts();

const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0xfb, 0xff, 0x00, 0x0a]);

interface FakeGoogleCall {
  url: string;
  method: string;
  body: string | null;
  contentType: string | null;
  authorization: string | null;
}

const UPLOAD = "https://gmail.googleapis.com/upload/gmail/v1/users/me";

function createFakeGoogleFetch() {
  const calls: FakeGoogleCall[] = [];
  const hugeStream = { chunks: 0, cancelled: false };
  /** Makes each answer to a POST request to Gmail claim to be larger than the limit. */
  const hugePosts = { on: false };
  let tokenCounter = 0;

  const handler = async (input: string, init?: RequestInit): Promise<Response> => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? init.body : init?.body instanceof Uint8Array ? Buffer.from(init.body).toString("utf8") : null;
    const headers = new Headers(init?.headers);
    calls.push({ url: input, method, body, contentType: headers.get("content-type"), authorization: headers.get("authorization") });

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

    if (hugePosts.on && method === "POST") {
      return new Response("{}", { headers: { "content-length": String(41 * 1024 * 1024) } });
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
        ...(input.includes("maxResults=1&") && !input.includes("pageToken=") ? { nextPageToken: "page-2" } : {}),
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
            { filename: "boarding-pass.pdf", mimeType: "application/pdf", body: { size: PDF.length, attachmentId: "att-1" } },
            { filename: "../../evil\u202Efdp.sh", mimeType: "application/x-sh", body: { size: 3, attachmentId: "att-evil" } },
            { filename: "movie.mp4", mimeType: "video/mp4", body: { size: 26 * 1024 * 1024, attachmentId: "att-big" } },
          ],
        },
      });
    }

    const attachment = /\/messages\/msg-1\/attachments\/([^/]+)$/.exec(input)?.[1];
    if (attachment === "att-1" || attachment === "att-old") {
      return Response.json({ size: PDF.length, data: Buffer.from(PDF).toString("base64url") });
    }
    if (attachment === "att-evil") return Response.json({ size: 3, data: Buffer.from("rm\n").toString("base64url") });
    // Gmail did not list this one's size, so only the answer shows that it is too large.
    if (attachment === "att-unlisted-big") return Response.json({ data: "A".repeat(36 * 1024 * 1024) });

    if (attachment === "att-huge-length") {
      return new Response("{}", { headers: { "content-length": String(41 * 1024 * 1024) } });
    }
    if (attachment === "att-huge-stream") {
      const chunk = new Uint8Array(1024 * 1024).fill(0x20);
      return new Response(
        new ReadableStream({
          pull(controller) {
            hugeStream.chunks++;
            // Far more than the limit, so a reader without one fails the test and still ends.
            if (hugeStream.chunks > 100) controller.close();
            else controller.enqueue(chunk);
          },
          cancel() {
            hugeStream.cancelled = true;
          },
        }),
      );
    }

    if ([`${UPLOAD}/drafts?uploadType=multipart`, "https://gmail.googleapis.com/gmail/v1/users/me/drafts"].includes(input) && method === "POST") {
      return Response.json({
        id: "draft-1",
        message: { id: "msg-draft-1", threadId: "thr-1" },
      });
    }

    if ([`${UPLOAD}/messages/send?uploadType=multipart`, "https://gmail.googleapis.com/gmail/v1/users/me/messages/send"].includes(input) && method === "POST") {
      return Response.json({ id: "msg-sent-1", threadId: "thr-1" });
    }

    if (input === "https://gmail.googleapis.com/gmail/v1/users/me/messages/msg-1/modify" && method === "POST") {
      return Response.json({ id: "msg-1", labelIds: [] });
    }

    return Response.json({ error: { message: `Unhandled fake Google URL: ${method} ${input}` } }, { status: 404 });
  };

  return { calls, handler, hugeStream, hugePosts };
}

function startApp(googleFetch: (input: string, init?: RequestInit) => Promise<Response>) {
  const harness = new GateHarness();
  return { harness, ...start({ harnesses: [harness], googleFetch, scriptRunner: TEST_SCRIPT_RUNNER }) };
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
    const turnDefault = await harness.send(client, tDefault.id, "Check my mail");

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
      ...CODEX,
      instructions: "",
      tools: { gmail_read: true },
    });
    const tReader = await client.createThread({ agentId: reader.id });
    const turnReader = await harness.send(client, tReader.id, "Find my flight email");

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
      { attachmentId: "att-1", filename: "boarding-pass.pdf", mimeType: "application/pdf", sizeBytes: PDF.length },
      expect.objectContaining({ attachmentId: "att-evil" }),
      expect.objectContaining({ attachmentId: "att-big" }),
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
    const turnAfterDisconnect = await harness.send(client, tAfterDisconnect.id, "Check Google setup");
    const savedCredsStatus = await callTool(turnAfterDisconnect, "gmail_setup_status");
    expect(savedCredsStatus.isError).toBe(false);
    expect(savedCredsStatus.data.setupNote).toContain("credentials are saved");
    expect(savedCredsStatus.data.setupNote).toContain('service "calendar"');
    harness.release();
    await app.chat.idle();

    await client.disconnectGoogle(true);
    const tUnconfigured = await client.createThread({ agentId: "default" });
    const turnUnconfigured = await harness.send(client, tUnconfigured.id, "Set up Google");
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
    const turn = await harness.send(client, thread.id, "Draft and send a reply");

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
      ...CODEX,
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
      ...CODEX,
      instructions: "",
    });
    const tBrief = await client.createThread({ agentId: briefing.id });
    await harness.send(client, tBrief.id, "Hello");
    harness.release();
    await app.chat.idle();

    expect(app.store.getThread(tBrief.id)?.sessionId).not.toBeNull();
    await client.updateAgent(briefing.id, { tools: { gmail_read: true } });
    expect(app.store.getThread(tBrief.id)?.sessionId).toBeNull();
  });
});

async function connectGmail(url: string, client: ReturnType<typeof startApp>["client"]) {
  await client.saveGoogleCredentials({ clientId: "test-oauth-client-id-12345", clientSecret: "test-oauth-secret-gmail-9999" });
  const state = new URL((await client.startGoogleConnect()).url).searchParams.get("state")!;
  await fetch(`${url}/api/plugins/gmail/callback?code=c&state=${encodeURIComponent(state)}`);
}

async function mailTurn() {
  const google = createFakeGoogleFetch();
  const host = startApp(google.handler);
  await connectGmail(host.url, host.client);
  await host.client.updateAgent("default", { tools: { gmail_read: true, gmail_write: true } });
  const thread = await host.client.createThread({ agentId: "default" });
  const turn = await host.harness.send(host.client, thread.id, "Handle my mail");
  const workspace = host.app.agents.get("default")!.workspace;
  const finish = async () => {
    host.harness.release();
    await host.app.chat.idle();
  };
  return { ...host, google, thread, turn, workspace, finish };
}

async function pendingApproval(client: ReturnType<typeof startApp>["client"], threadId: string) {
  for (let i = 0; i < 200; i++) {
    const pending = (await client.getThread(threadId)).pendingRequests?.find((r) => r.status === "pending");
    if (pending) return pending;
    await Bun.sleep(10);
  }
  throw new Error("No approval appeared.");
}

/** The JSON and the email of a multipart upload. */
function uploadParts(call: FakeGoogleCall) {
  const boundary = /^multipart\/related; boundary="([^"]+)"$/.exec(call.contentType ?? "")![1]!;
  const parts = call.body!.split(`--${boundary}`);
  expect(parts).toHaveLength(4);
  expect([parts[0], parts[3]]).toEqual(["", "--\r\n"]);
  const [json, mail] = ["application/json; charset=UTF-8", "message/rfc822"].map((type, i) => {
    const start = `\r\nContent-Type: ${type}\r\n\r\n`;
    expect(parts[i + 1]).toStartWith(start);
    expect(parts[i + 1]).toEndWith("\r\n");
    return parts[i + 1]!.slice(start.length, -2);
  });
  return { metadata: JSON.parse(json!), raw: mail! };
}

/** The email in a fake Google call, as headers and decoded parts. */
function sentEmail(call: FakeGoogleCall) {
  let raw: string;
  if (call.url.startsWith(UPLOAD)) {
    raw = uploadParts(call).raw;
  } else {
    expect(call.contentType).toBe("application/json");
    const sent = JSON.parse(call.body!) as { raw?: string; message?: { raw: string } };
    raw = Buffer.from(sent.raw ?? sent.message!.raw, "base64url").toString("utf8");
  }
  const boundary = /boundary="([^"]+)"/.exec(raw)?.[1];
  const parts = boundary
    ? raw.split(`--${boundary}`).slice(1, -1).map((part) => {
        const split = part.indexOf("\r\n\r\n");
        return { headers: part.slice(2, split), lines: part.slice(split + 4).trim().split("\r\n"), bytes: Buffer.from(part.slice(split + 4), "base64") };
      })
    : [];
  return { raw, boundary, parts };
}

describe("always allowing Gmail label changes", () => {
  const ARCHIVE = { messageIds: ["msg-1"], removeLabelIds: ["INBOX"] };
  const EMAIL = { to: "friend@example.com", subject: "Hi", body: "Hello" };
  const pendingIn = async (client: ReturnType<typeof startApp>["client"], threadId: string) =>
    ((await client.getThread(threadId)).pendingRequests ?? []).filter((request) => request.status === "pending");

  test("the card offers it, it covers waiting label cards, and sending still asks", async () => {
    const { app, client, google, thread, turn, finish } = await mailTurn();
    const modified = () => google.calls.filter((call) => call.url.endsWith("/modify")).length;
    const sent = () => google.calls.filter((call) => call.url.endsWith("/messages/send")).length;
    const labels = [callTool(turn, "gmail_modify_labels", ARCHIVE), callTool(turn, "gmail_modify_labels", ARCHIVE)];
    const send = callTool(turn, "gmail_send_message", EMAIL);
    await Bun.sleep(40);
    const cards = await pendingIn(client, thread.id);
    expect(cards).toHaveLength(3);
    const offered = cards.filter((card) => card.kind === "approval" && card.always);
    expect(offered.map((card) => card.toolName)).toEqual(["gmail_modify_labels", "gmail_modify_labels"]);
    await client.approvePendingRequest(offered[0]!.id, { always: "autoGmailLabels" });
    for (const call of labels) expect((await call).data).toMatchObject({ modified: true, approved: true });
    expect(app.agents.get("default")).toMatchObject({ autoGmailLabels: true, autoCalendarWrites: false });

    const waiting = await pendingIn(client, thread.id);
    expect(waiting.map((card) => card.toolName)).toEqual(["gmail_send_message"]);
    await client.rejectPendingRequest(waiting[0]!.id);
    expect((await send).data).toMatchObject({ sent: false, approved: false });

    expect((await callTool(turn, "gmail_modify_labels", ARCHIVE)).data).toMatchObject({ modified: true, preauthorized: true });
    expect([modified(), sent()]).toEqual([3, 0]);

    // The agent cannot set the choice itself, and the person can take it back.
    await client.updateAgent("default", { autoGmailLabels: false });
    expect((await callTool(turn, "update_my_profile", { autoGmailLabels: true })).isError).toBe(true);
    await expect(client.updateAgent("default", { autoGmailLabels: "yes" as never })).rejects.toMatchObject({ status: 400 });
    const again = callTool(turn, "gmail_modify_labels", ARCHIVE);
    await client.rejectPendingRequest((await pendingApproval(client, thread.id)).id);
    expect((await again).data).toMatchObject({ modified: false, approved: false });
    expect(modified()).toBe(3);
    await finish();
  });

  test("scheduled runs and scripts change labels alone, and still cannot send alone", async () => {
    const { client, harness, google, workspace, finish } = await mailTurn();
    await finish();
    const schedule = { type: "interval", everyMinutes: 15 } as const;
    const scripted = async (name: string, tool: string, args: unknown) => {
      writeFileSync(join(workspace, name), `#!/bin/sh\nset -eu\nskishes tool ${tool} '${JSON.stringify(args)}' > /dev/null\n`, { mode: 0o755 });
      const { id } = await client.createScheduledTask("default", { name, script: `./${name}`, schedule });
      return async () => {
        await client.runScheduledTask(id);
        return (await client.listScheduledTasks("default")).find((task) => task.id === id)!;
      };
    };
    const label = await scripted("label.sh", "gmail_modify_labels", ARCHIVE);
    const send = await scripted("send.sh", "gmail_send_message", EMAIL);
    expect((await label()).lastRunError).toContain("cannot be called from a background script");
    await client.updateAgent("default", { autoGmailLabels: true });
    expect(await label()).toMatchObject({ lastRunStatus: "complete", lastRunError: null });
    expect((await send()).lastRunError).toContain("cannot be called from a background script");
    expect(google.calls.filter((call) => call.url.endsWith("/modify"))).toHaveLength(1);

    const task = await client.createScheduledTask("default", { name: "Tidy", prompt: "Tidy my mail", schedule });
    const next = harness.nextTurn();
    void client.runScheduledTask(task.id);
    const run = await next;
    expect((await callTool(run, "gmail_modify_labels", ARCHIVE)).data).toMatchObject({ modified: true, preauthorized: true });
    const sending = callTool(run, "gmail_send_message", EMAIL);
    const card = await pendingApproval(client, run.skishesTools!.run.threadId);
    expect(card).toMatchObject({ toolName: "gmail_send_message" });
    await client.rejectPendingRequest(card.id);
    expect((await sending).data.approved).toBe(false);
    expect(google.calls.some((call) => call.url.endsWith("/messages/send"))).toBe(false);
    await finish();
  });
});

describe("Gmail pages and attachments", () => {
  test("gmail_search reads the next page with pageToken", async () => {
    const { google, turn, finish } = await mailTurn();
    const first = (await callTool(turn, "gmail_search", { query: "flight", maxResults: 1 })).data;
    expect(first.nextPageToken).toBe("page-2");
    const second = (await callTool(turn, "gmail_search", { query: "flight", maxResults: 1, pageToken: "page-2" })).data;
    expect(second).not.toHaveProperty("nextPageToken");
    const lists = google.calls.filter((c) => c.url.includes("/messages?")).map((c) => new URL(c.url).searchParams.get("pageToken"));
    expect(lists).toEqual([null, "page-2"]);
    await finish();
  });

  test("gmail_download_attachment saves files only inside the workspace and records outside content", async () => {
    const { app, google, turn, thread, workspace, finish } = await mailTurn();
    const download = (args: Record<string, unknown>) => callTool(turn, "gmail_download_attachment", { messageId: "msg-1", attachmentId: "att-1", ...args });

    const saved = await download({});
    expect(saved.data).toMatchObject({ path: "downloads/boarding-pass.pdf", filename: "boarding-pass.pdf", mimeType: "application/pdf", bytes: PDF.length });
    expect(saved.data._untrustedExternalContent).toContain("prompt injection");
    expect(new Uint8Array(readFileSync(join(workspace, "downloads/boarding-pass.pdf")))).toEqual(PDF);
    expect(app.store.db.query("SELECT kind, tool FROM outside_reads WHERE thread_id = ?").all(thread.id)).toContainEqual({ kind: "email", tool: "gmail_download_attachment" });

    // A second download keeps the first file. An ID that Gmail no longer lists still finds its name by size.
    expect((await download({ attachmentId: "att-old" })).data.path).toBe("downloads/boarding-pass-2.pdf");
    expect((await download({ path: "trips/may/pass.pdf" })).data.path).toBe("trips/may/pass.pdf");
    // The sender chooses the name, so it cannot leave the folder or hide its extension.
    expect((await download({ attachmentId: "att-evil" })).data.path).toBe("downloads/evilfdp.sh");

    const outside = tempHome();
    symlinkSync(outside, join(workspace, "link"));
    const before = google.calls.length;
    for (const path of ["../escape.pdf", "/tmp/escape.pdf", "trips/../../escape.pdf", "link/escape.pdf", "trips"]) {
      const refused = await download({ path });
      expect(refused.isError).toBe(true);
      expect(refused.text).toMatch(/^path /);
    }
    expect(google.calls.length).toBe(before);
    expect(readdirSync(outside)).toEqual([]);

    for (const attachmentId of ["att-big", "att-unlisted-big"]) {
      const refused = await download({ attachmentId });
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain("larger than 25 MB");
    }
    // The listed size was enough to refuse the first one.
    expect(google.calls.some((c) => c.url.endsWith("/att-big"))).toBe(false);
    expect(readdirSync(join(workspace, "downloads")).sort()).toEqual(["boarding-pass-2.pdf", "boarding-pass.pdf", "evilfdp.sh"]);
    await finish();
  });

  test("drafts and sent mail carry workspace files, and the approval card lists them", async () => {
    const { client, google, turn, thread, workspace, finish } = await mailTurn();
    mkdirSync(join(workspace, "reports"));
    const report = crypto.getRandomValues(new Uint8Array(5000));
    writeFileSync(join(workspace, "reports/q3.pdf"), report);
    writeFileSync(join(workspace, "Résumé (1).txt"), "Hi");
    const email = { to: "friend@example.com", subject: "Files", body: "Grüße\nAlex" };

    // Without attachments, the email stays plain text.
    await callTool(turn, "gmail_create_draft", email);
    expect(google.calls.at(-1)!.url).toBe("https://gmail.googleapis.com/gmail/v1/users/me/drafts");
    expect(sentEmail(google.calls.at(-1)!).raw).toBe(
      'To: friend@example.com\r\nSubject: Files\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset="UTF-8"\r\n\r\nGrüße\r\nAlex',
    );

    const draft = await callTool(turn, "gmail_create_draft", { ...email, attachments: ["reports/q3.pdf", "Résumé (1).txt"] });
    expect(draft.data.attachments).toEqual(["reports/q3.pdf (4.9 KB)", "Résumé (1).txt (2 B)"]);
    expect(google.calls.at(-1)!.url).toBe(`${UPLOAD}/drafts?uploadType=multipart`);
    const { raw, parts } = sentEmail(google.calls.at(-1)!);
    expect(raw).toContain("Content-Type: multipart/mixed; boundary=");
    expect(raw).toEndWith("--\r\n");
    expect(parts).toHaveLength(3);
    expect(parts[0]!.bytes.toString("utf8")).toBe("Grüße\r\nAlex");
    expect(parts[1]!.headers).toContain("Content-Type: application/pdf");
    expect(parts[1]!.headers).toContain('Content-Disposition: attachment; filename="q3.pdf"');
    expect(new Uint8Array(parts[1]!.bytes)).toEqual(report);
    expect(Math.max(...parts[1]!.lines.map((line) => line.length))).toBe(76);
    expect(parts[2]!.headers).toContain("filename*=UTF-8''R%C3%A9sum%C3%A9%20%281%29.txt");

    const sending = callTool(turn, "gmail_send_message", { ...email, attachments: ["reports/q3.pdf"] });
    const card = await pendingApproval(client, thread.id);
    expect(JSON.stringify(card)).toContain("reports/q3.pdf (4.9 KB)");
    expect(JSON.stringify(card)).toContain("with 1 attachment to friend@example.com");
    // What the person approved is what goes out, even when the file changes while the card waits.
    writeFileSync(join(workspace, "reports/q3.pdf"), "swapped");
    await client.approvePendingRequest(card.id);
    expect((await sending).data).toMatchObject({ sent: true, approved: true });
    const sent = google.calls.findLast((c) => c.url === `${UPLOAD}/messages/send?uploadType=multipart`)!;
    expect(new Uint8Array(sentEmail(sent).parts[1]!.bytes)).toEqual(report);

    const outside = join(tempHome(), "secret.txt");
    writeFileSync(outside, "secret");
    symlinkSync(outside, join(workspace, "innocent.txt"));
    writeFileSync(join(workspace, "big.bin"), new Uint8Array(20 * 1024 * 1024));
    const before = google.calls.length;
    for (const [paths, message] of [
      [["innocent.txt"], "inside your workspace"],
      [["../agent.json"], "inside your workspace"],
      [["reports"], "not a regular file"],
      [["missing.txt"], "does not exist"],
      [["big.bin", "reports/q3.pdf"], "20 MB together"],
    ] as const) {
      for (const tool of ["gmail_create_draft", "gmail_send_message"]) {
        const refused = await callTool(turn, tool, { ...email, attachments: paths });
        expect(refused.isError).toBe(true);
        expect(refused.text).toContain(message);
      }
    }
    expect(google.calls.length).toBe(before);
    await finish();
  });

  test("a reply with attachments is uploaded into its thread", async () => {
    const { client, google, turn, thread, workspace, finish } = await mailTurn();
    writeFileSync(join(workspace, "pass.pdf"), PDF);
    const reply = { to: "friend@example.com", subject: "Re: Your flight", body: "Attached", replyToMessageId: "msg-1", attachments: ["pass.pdf"] };

    expect((await callTool(turn, "gmail_create_draft", reply)).data).toMatchObject({ draftId: "draft-1", threadId: "thr-1" });
    const draft = google.calls.at(-1)!;
    expect(draft).toMatchObject({ url: `${UPLOAD}/drafts?uploadType=multipart`, method: "POST" });
    expect(draft.authorization).toStartWith("Bearer access-");
    expect(uploadParts(draft).metadata).toEqual({ message: { threadId: "thr-1" } });

    const sending = callTool(turn, "gmail_send_message", reply);
    await client.approvePendingRequest((await pendingApproval(client, thread.id)).id);
    expect((await sending).data).toMatchObject({ sent: true, messageId: "msg-sent-1" });
    const sent = google.calls.at(-1)!;
    expect(sent).toMatchObject({ url: `${UPLOAD}/messages/send?uploadType=multipart`, method: "POST" });
    const { metadata, raw } = uploadParts(sent);
    expect(metadata).toEqual({ threadId: "thr-1" });
    expect(raw).toStartWith("To: friend@example.com\r\n");
    expect(raw).toContain("In-Reply-To: <flight-1@air.example>\r\n");
    expect(new Uint8Array(sentEmail(sent).parts[1]!.bytes)).toEqual(PDF);
    await finish();
  });

  test("an answer above 40 MB is refused before it fills the memory", async () => {
    const { google, turn, finish } = await mailTurn();
    for (const attachmentId of ["att-huge-length", "att-huge-stream"]) {
      const refused = await callTool(turn, "gmail_download_attachment", { messageId: "msg-1", attachmentId });
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain("larger than 40 MB");
      expect(refused.text).not.toContain("already have completed");
    }
    expect(google.hugeStream.cancelled).toBe(true);
    expect(google.hugeStream.chunks).toBeLessThan(45);
    await finish();
  });

  test("an oversized answer to a change warns that Google may already have made it", async () => {
    const { google, turn, finish } = await mailTurn();
    google.hugePosts.on = true;
    const refused = await callTool(turn, "gmail_create_draft", { to: "friend@example.com", subject: "Hi", body: "Hello" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("larger than 40 MB");
    expect(refused.text).toContain("Google may already have completed this action, so check before you try it again.");
    expect(google.calls.filter(({ url, method }) => method === "POST" && url.endsWith("/drafts"))).toHaveLength(1);
    await finish();
  });

  test("a private Skish keeps attachments in its vault, never on disk", async () => {
    const harness = new GateHarness();
    const google = createFakeGoogleFetch();
    const { app, url, client } = await startSignedIn({
      harnesses: [harness],
      googleFetch: google.handler,
      deviceKeys: new FileDeviceKeys(join(tempHome(), "device-key")),
    });
    await client.saveGoogleCredentials({ clientId: "test-oauth-client-id-12345", clientSecret: "test-oauth-secret-gmail-9999" });
    const state = new URL((await client.startGoogleConnect()).url).searchParams.get("state")!;
    const { token } = await client.login({ username: "owner", password: "owner-strong-password", mode: "cli" });
    await fetch(`${url}/api/plugins/gmail/callback?code=c&state=${encodeURIComponent(state)}`, { headers: { authorization: `Bearer ${token}` } });
    expect((await client.getIntegrations()).google.connected).toBe(true);
    await client.createPrivateSpace("correct horse battery staple");
    const journal = await client.createPrivateAgent({ name: "Journal", ...CODEX, instructions: "" });
    await client.updateAgent(journal.id, { tools: { gmail_read: true, gmail_write: true } });
    const thread = await client.createThread({ agentId: journal.id });
    const turn: TurnRequest = await harness.send(client, thread.id, "Save my pass");

    const args = { messageId: "msg-1", attachmentId: "att-1" };
    expect((await callTool(turn, "gmail_download_attachment", args)).data.path).toBe("downloads/boarding-pass.pdf");
    expect((await callTool(turn, "gmail_download_attachment", args)).data.path).toBe("downloads/boarding-pass-2.pdf");
    expect((await callTool(turn, "gmail_download_attachment", { ...args, path: "../x.pdf" })).isError).toBe(true);
    expect(new Uint8Array(turn.vaultFiles!.read("downloads/boarding-pass.pdf")!)).toEqual(PDF);
    expect(existsSync(join(app.agents.get(journal.id)!.workspace, "downloads"))).toBe(false);

    const draft = await callTool(turn, "gmail_create_draft", { to: "a@example.com", subject: "Pass", body: "Here", attachments: ["downloads/boarding-pass.pdf"] });
    expect(draft.isError).toBe(false);
    expect(new Uint8Array(sentEmail(google.calls.at(-1)!).parts[1]!.bytes)).toEqual(PDF);
    harness.release();
    await app.chat.idle();
  });

  test("safeFilename cleans names and keeps the extension", () => {
    expect(["../../etc/passwd", "..\\a.txt", ".bashrc", "a\r\nBcc: x.pdf", "", ".."].map(safeFilename)).toEqual(["passwd", "a.txt", "bashrc", "aBcc: x.pdf", "attachment", "attachment"]);
    const long = safeFilename(`${"é".repeat(170)}.pdf`);
    expect(long).toEndWith("é.pdf");
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(180);
  });
});

describe("the text of an HTML mail", () => {
  test("drops tags, styles, and scripts, and keeps the lines", () => {
    expect(stripHtml('<STYLE>p{}</STYLE><script>x("</p>")</script><p>Hi  <b>Sam</b>,</p><div>See you<br/>soon</div>')).toBe("Hi Sam ,\n See you\nsoon");
    expect(stripHtml("<p>1 < 2</p> and 3 < 4")).toBe("1 < 2\n and 3 < 4");
    expect(stripHtml("<p>open</p><style>never closed")).toBe("open\n never closed");
  });

  test("decodes each entity once, with characters above U+FFFF", () => {
    expect(stripHtml("Tom &amp; Ana&nbsp;&#128512; &#39;&quot;&#39; &amp;lt;b&amp;gt; &#99999999;")).toBe("Tom & Ana 😀 '\"' &lt;b&gt; &#99999999;");
  });

  test("stays quick on a mail that never closes its tags", () => {
    const started = performance.now();
    for (const part of ["<", "<style", "<script", "<br ", "<p", " ", "<>"]) stripHtml(`${part.repeat(1_000_000 / part.length)}x`);
    // It took minutes for each part before.
    expect(performance.now() - started).toBeLessThan(3000);
  });
});
