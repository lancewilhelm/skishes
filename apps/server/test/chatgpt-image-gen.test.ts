import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkishesClient, type HarnessInfo, type ModelInfo, type StreamEvent } from "@skishes/protocol";
import type { App } from "../src/app.ts";
import { resolvePaths } from "../src/config.ts";
import { ChatGptAuth } from "../src/harness/chatgpt/auth.ts";
import {
  ChatGptImageGen,
  ChatGptImageGenError,
  encodeInputImageDataUrl,
  normalizeDataImageUrl,
  pngPixelSize,
  sniffRasterImageFormat,
} from "../src/harness/chatgpt/image-gen.ts";
import type { HarnessAdapter, TurnOutcome, TurnRequest } from "../src/harness/types.ts";
import { createTestApp } from "./fixtures/test-app.ts";

/** Minimal valid PNG (16x8 IHDR header) for deterministic tests. */
function fakePngBytes(width = 16, height = 8): Uint8Array {
  const bytes = new Uint8Array(32);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13, false); // IHDR length
  bytes.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return bytes;
}

function jwt(claims: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "none" })}.${part(claims)}.sig`;
}

function makeAccessToken(extraAuth: Record<string, unknown> = {}, exp = Math.floor(Date.now() / 1000) + 3600): string {
  return jwt({
    exp,
    "https://api.openai.com/auth": {
      chatgpt_account_id: "acct-img-1",
      ...extraAuth,
    },
  });
}

class GateHarness implements HarnessAdapter {
  private readonly pending: Array<(req: TurnRequest) => void> = [];
  private releaseTurn: (() => void) | null = null;

  constructor(
    readonly id: string,
    readonly label: string,
  ) {}

  async status(): Promise<HarnessInfo> {
    return { id: this.id, label: this.label, program: "gate", signIn: "machine", ready: true };
  }

  async listModels(): Promise<ModelInfo[]> {
    return [{ id: "gate-1", name: "Gate 1", isDefault: true }];
  }

  nextTurn(): Promise<TurnRequest> {
    return new Promise((resolve) => this.pending.push(resolve));
  }

  release(): void {
    this.releaseTurn?.();
    this.releaseTurn = null;
  }

  async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    request.emit({ type: "session", sessionId: request.sessionId ?? "gate-session" });
    this.pending.shift()?.(request);
    await new Promise<void>((resolve) => {
      this.releaseTurn = resolve;
      request.signal.addEventListener("abort", () => resolve(), { once: true });
    });
    if (request.signal.aborted) return { status: "interrupted" };
    request.emit({ type: "text", text: "Here is your image." });
    return { status: "completed" };
  }

  async deleteSession(): Promise<void> {}
  async close(): Promise<void> {}
}

async function callTool(request: TurnRequest, name: string, args: Record<string, unknown> = {}) {
  const result = await request.skishesTools!.call(name, args);
  return {
    isError: result.kind !== "success",
    text: result.kind === "success" ? JSON.stringify(result.data) : result.message,
    data: result.kind === "success" ? result.data : null,
    activity: result.activity ?? null,
  };
}

const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanup.length > 0) {
    await cleanup.pop()!();
  }
});

describe("ChatGptImageGen unit tests", () => {
  test("sniffs PNG, JPEG, WebP, and GIF bytes and rejects unsupported formats", () => {
    const png = fakePngBytes(1536, 1024);
    expect(sniffRasterImageFormat(png)).toEqual({ mimeType: "image/png", ext: ".png" });
    expect(pngPixelSize(png)).toBe("1536x1024");

    expect(sniffRasterImageFormat(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]))).toEqual({
      mimeType: "image/jpeg",
      ext: ".jpg",
    });
    expect(
      sniffRasterImageFormat(
        new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]),
      ),
    ).toEqual({ mimeType: "image/webp", ext: ".webp" });
    expect(sniffRasterImageFormat(new TextEncoder().encode("GIF89a0000"))).toEqual({
      mimeType: "image/gif",
      ext: ".gif",
    });
    expect(sniffRasterImageFormat(new TextEncoder().encode("<svg></svg>"))).toBeNull();
    expect(pngPixelSize(new TextEncoder().encode("not a png"))).toBeNull();

    const dataUrl = encodeInputImageDataUrl(png, "Test image");
    expect(dataUrl.startsWith("data:image/png;base64,")).toBe(true);
    expect(normalizeDataImageUrl(dataUrl)).toBe(dataUrl);
    expect(() => normalizeDataImageUrl("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")).toThrow(ChatGptImageGenError);
  });

  test("posts to images/generations with OAuth, account, and residency headers and parses response", async () => {
    const dir = mkdtempSync(join(tmpdir(), "skishes-imggen-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const authFile = join(dir, "auth", "chatgpt.json");
    mkdirSync(join(dir, "auth"), { recursive: true });
    writeFileSync(
      authFile,
      JSON.stringify({
        access_token: makeAccessToken({ chatgpt_data_residency: "us-east" }),
        refresh_token: "refresh-1",
      }),
    );

    const png = fakePngBytes(1536, 1024);
    const seen: Array<{ url: string; method: string; headers: Headers; body: Record<string, unknown> }> = [];
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push({
        url: String(input),
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      return Response.json(
        {
          data: [{ b64_json: Buffer.from(png).toString("base64") }],
          quality: "medium",
          size: "1536x1024",
        },
        { headers: { "x-codex-imagegen-request-id": "req-img-123" } },
      );
    }) as typeof fetch;

    const auth = new ChatGptAuth({ file: authFile, fetch: fakeFetch });
    const imageGen = new ChatGptImageGen({ auth, fetch: fakeFetch });
    expect(imageGen.isAvailable()).toBe(true);

    const result = await imageGen.generate({
      prompt: "A cozy mountain cabin in fresh snow",
      aspectRatio: "landscape",
      quality: "medium",
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("https://chatgpt.com/backend-api/codex/images/generations");
    expect(seen[0]!.method).toBe("POST");
    expect(seen[0]!.headers.get("authorization")).toMatch(/^Bearer /);
    expect(seen[0]!.headers.get("originator")).toBe("skishes");
    expect(seen[0]!.headers.get("ChatGPT-Account-ID")).toBe("acct-img-1");
    expect(seen[0]!.headers.get("x-openai-internal-codex-residency")).toBe("us-east");
    expect(seen[0]!.headers.get("x-codex-image-turn-id")).toBeTruthy();
    expect(seen[0]!.body).toEqual({
      prompt: "A cozy mountain cabin in fresh snow",
      model: "gpt-image-2",
      n: 1,
      quality: "medium",
      size: "1536x1024",
      background: "opaque",
    });
    expect(result.modality).toBe("text");
    expect(result.mimeType).toBe("image/png");
    expect(result.pixelSize).toBe("1536x1024");
    expect(result.reportedQuality).toBe("medium");
    expect(result.reportedSize).toBe("1536x1024");
    expect(result.requestId).toBe("req-img-123");
    expect(Buffer.from(result.bytes).equals(Buffer.from(png))).toBe(true);
  });

  test("posts to images/edits with source images and retries once on HTTP 401 after refreshing token", async () => {
    const dir = mkdtempSync(join(tmpdir(), "skishes-imggen-edit-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const authFile = join(dir, "auth", "chatgpt.json");
    mkdirSync(join(dir, "auth"), { recursive: true });
    writeFileSync(
      authFile,
      JSON.stringify({
        access_token: makeAccessToken(),
        refresh_token: "refresh-1",
      }),
    );

    const png = fakePngBytes(1024, 1536);
    const refreshedToken = makeAccessToken({ chatgpt_account_id: "acct-img-2" });
    const paths: string[] = [];
    let editAttempts = 0;

    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      paths.push(url.pathname);
      if (url.pathname === "/oauth/token") {
        return Response.json({ access_token: refreshedToken, refresh_token: "refresh-2" });
      }
      editAttempts++;
      if (editAttempts === 1) {
        return new Response("expired", { status: 401 });
      }
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe(`Bearer ${refreshedToken}`);
      expect(headers.get("ChatGPT-Account-ID")).toBe("acct-img-2");
      const body = JSON.parse(String(init?.body ?? "{}"));
      expect(body.size).toBe("1024x1536");
      expect(body.quality).toBe("high");
      expect(body.background).toBe("transparent");
      expect(body.images).toHaveLength(1);
      return Response.json({ data: [{ b64_json: Buffer.from(png).toString("base64") }] });
    }) as typeof fetch;

    const auth = new ChatGptAuth({ file: authFile, fetch: fakeFetch });
    const imageGen = new ChatGptImageGen({ auth, fetch: fakeFetch });

    const sourceUrl = encodeInputImageDataUrl(fakePngBytes(32, 32), "Source");
    const result = await imageGen.generate({
      prompt: "Turn this into a sticker",
      aspectRatio: "portrait",
      quality: "high",
      background: "transparent",
      inputImages: [sourceUrl],
    });

    expect(paths).toEqual(["/backend-api/codex/images/edits", "/oauth/token", "/backend-api/codex/images/edits"]);
    expect(result.modality).toBe("image");
    expect(result.inputImageCount).toBe(1);
    expect(result.pixelSize).toBe("1024x1536");
  });

  test("surfaces rate limit and server error messages cleanly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "skishes-imggen-err-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const authFile = join(dir, "auth", "chatgpt.json");
    mkdirSync(join(dir, "auth"), { recursive: true });
    writeFileSync(authFile, JSON.stringify({ access_token: makeAccessToken(), refresh_token: "r1" }));

    const rateLimited = (async () =>
      Response.json({ error: { message: "Too many image requests." } }, { status: 429 })) as unknown as typeof fetch;
    const auth = new ChatGptAuth({ file: authFile, fetch: rateLimited });
    const imageGen = new ChatGptImageGen({ auth, fetch: rateLimited });

    await expect(imageGen.generate({ prompt: "A cat" })).rejects.toThrow(
      "ChatGPT's image usage limit is reached. Too many image requests.",
    );
  });
});

describe("SkishesTools image_generate integration", () => {
  function startApp(options: {
    signedIn: boolean;
    chatgptImageFetch?: typeof fetch;
  }): { app: App; client: SkishesClient; url: string; harness: GateHarness; home: string } {
    const home = mkdtempSync(join(tmpdir(), "skishes-imggen-app-"));
    const paths = resolvePaths({ SKISHES_HOME: home });
    if (options.signedIn) {
      mkdirSync(join(home, "auth"), { recursive: true });
      writeFileSync(
        paths.chatgptAuth,
        JSON.stringify({
          access_token: makeAccessToken(),
          refresh_token: "refresh-1",
        }),
      );
    }
    // Use a non-ChatGPT harness ID ("claude-subscription") to prove image_generate works
    // on ANY provider as long as the host has a signed-in ChatGPT subscription.
    const harness = new GateHarness("claude-subscription", "Claude Subscription");
    const app = createTestApp({
      paths,
      hostname: "127.0.0.1",
      port: 0,
      harnesses: [harness],
      ...(options.chatgptImageFetch ? { chatgptImageFetch: options.chatgptImageFetch } : {}),
    });
    cleanup.push(async () => {
      await app.stop();
      rmSync(home, { recursive: true, force: true });
    });
    const url = app.url.href.replace(/\/$/, "");
    return { app, client: new SkishesClient(url), url, harness, home };
  }

  test("omits image_generate when ChatGPT is not signed in and returns a clear error if called", async () => {
    const { app, client, harness } = startApp({ signedIn: false });
    const thread = await client.createThread({ agentId: "default" });
    const started = harness.nextTurn();
    await client.sendMessage(thread.id, "Draw a lighthouse");
    const req = await started;
    try {
      const names = req.skishesTools!.list().map((tool) => tool.name);
      expect(names).not.toContain("image_generate");
      expect(req.instructions).not.toContain("image_generate");

      const res = await callTool(req, "image_generate", { prompt: "A lighthouse" });
      expect(res.isError).toBe(true);
      expect(res.text).toContain("signed-in ChatGPT subscription");
      harness.release();
    } finally {
      harness.release();
      await app.chat.idle();
    }
  });

  test("generates, saves, auto-attaches, edits from workspace, and enforces confinement when ChatGPT is signed in", async () => {
    const generatedPng = fakePngBytes(1024, 1024);
    const editedPng = fakePngBytes(1536, 1024);
    const requests: Array<{ path: string; body: Record<string, unknown> }> = [];

    const fakeImageFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      const body = JSON.parse(String(init?.body ?? "{}"));
      requests.push({ path: url.pathname, body });
      const png = url.pathname.endsWith("/edits") ? editedPng : generatedPng;
      return Response.json(
        {
          data: [{ b64_json: Buffer.from(png).toString("base64") }],
          quality: body.quality,
          size: body.size,
        },
        { headers: { "x-codex-imagegen-request-id": `req-${requests.length}` } },
      );
    }) as typeof fetch;

    const { app, client, url, harness } = startApp({
      signedIn: true,
      chatgptImageFetch: fakeImageFetch,
    });
    const agent = app.agents.get("default")!;
    writeFileSync(join(agent.workspace, "notes.txt"), "not an image");
    symlinkSync(join(agent.dir, "AGENTS.md"), join(agent.workspace, "escape-link.png"));
    mkdirSync(join(agent.workspace, "existing-dir"), { recursive: true });

    const thread = await client.createThread({ agentId: "default" });
    const events: StreamEvent[] = [];
    const sseStop = new AbortController();
    const iter = client.events(sseStop.signal)[Symbol.asyncIterator]();
    expect((await iter.next()).value).toEqual({ type: "ready" });
    const updates = (async () => {
      try {
        for await (const event of { [Symbol.asyncIterator]: () => iter }) {
          events.push(event);
          if (event.type === "message.completed") break;
        }
      } catch (error) {
        if (!sseStop.signal.aborted) throw error;
      }
    })();

    const started = harness.nextTurn();
    const sent = await client.sendMessage(thread.id, "Make a cozy red panda painting");
    const req = await started;
    let firstPath = "";
    try {
      const names = req.skishesTools!.list().map((tool) => tool.name);
      expect(names).toContain("image_generate");
      expect(req.instructions).toContain("image_generate");

      // 1. Text-to-image generation auto-attaches to the assistant message.
      const gen = await callTool(req, "image_generate", {
        prompt: "A red panda baking sourdough bread",
        aspect_ratio: "square",
        quality: "high",
      });
      expect(gen.isError).toBe(false);
      expect(gen.data).toMatchObject({
        success: true,
        attached: true,
        mimeType: "image/png",
        provider: "chatgpt",
        model: "gpt-image-2",
        modality: "text",
        aspectRatio: "square",
        quality: "high",
        requestedSize: "1024x1024",
        pixelSize: "1024x1024",
        inputImageCount: 0,
        requestId: "req-1",
      });
      firstPath = String(gen.data!.path);
      expect(firstPath).toMatch(/^generated-images\/.*a-red-panda-baking-sourdough-bread.*\.png$/);
      expect(existsSync(join(agent.workspace, firstPath))).toBe(true);
      expect(gen.activity?.title).toContain("Generated image:");

      // 2. Edit the generated image from workspace into a custom output_path without auto-attaching.
      const edit = await callTool(req, "image_generate", {
        prompt: "Add a tiny chef hat",
        image_url: firstPath,
        aspect_ratio: "landscape",
        output_path: "edited/chef-panda.png",
        attach: false,
      });
      expect(edit.isError).toBe(false);
      expect(edit.data).toMatchObject({
        success: true,
        path: "edited/chef-panda.png",
        attached: false,
        modality: "image",
        inputImageCount: 1,
        pixelSize: "1536x1024",
        requestId: "req-2",
      });
      expect(existsSync(join(agent.workspace, "edited/chef-panda.png"))).toBe(true);
      expect(requests).toHaveLength(2);
      expect(requests[0]!.path).toBe("/backend-api/codex/images/generations");
      expect(requests[1]!.path).toBe("/backend-api/codex/images/edits");
      expect((requests[1]!.body.images as Array<{ image_url: string }>)[0]!.image_url).toStartWith(
        "data:image/png;base64,",
      );

      // 3. Confinement & validation checks: none of these should trigger another API request.
      expect((await callTool(req, "image_generate", { prompt: "x", image_url: "https://example.com/a.png" })).isError).toBe(true);
      expect((await callTool(req, "image_generate", { prompt: "x", image_url: "../AGENTS.md" })).isError).toBe(true);
      expect((await callTool(req, "image_generate", { prompt: "x", image_url: "escape-link.png" })).isError).toBe(true);
      expect((await callTool(req, "image_generate", { prompt: "x", image_url: "notes.txt" })).isError).toBe(true);
      expect((await callTool(req, "image_generate", { prompt: "x", output_path: "../outside.png" })).isError).toBe(true);
      expect((await callTool(req, "image_generate", { prompt: "x", output_path: "escape-link.png" })).isError).toBe(true);
      expect((await callTool(req, "image_generate", { prompt: "x", output_path: "existing-dir" })).isError).toBe(true);
      expect(requests).toHaveLength(2);

      harness.release();
      await updates;
    } finally {
      harness.release();
      await app.chat.idle();
      sseStop.abort();
    }

    // Verify only the first (attached: true) image landed on the assistant message and streamed live.
    const detail = await client.getThread(thread.id);
    const assistant = detail.messages.find((m) => m.id === sent.assistantMessage.id)!;
    expect(assistant.attachments).toHaveLength(1);
    expect(assistant.attachments[0]!.mimeType).toBe("image/png");
    expect(events.some((e) => e.type === "message.attachment" && e.messageId === sent.assistantMessage.id)).toBe(true);

    const download = await fetch(`${url}${assistant.attachments[0]!.url}`);
    expect(download.status).toBe(200);
    expect(Buffer.from(await download.arrayBuffer()).equals(Buffer.from(generatedPng))).toBe(true);

    // 4. Disabling image_generation per agent removes the tool, omits instructions, and blocks calls.
    await client.updateAgent("default", { tools: { image_generation: false } });
    const started2 = harness.nextTurn();
    await client.sendMessage(thread.id, "Try again");
    const req2 = await started2;
    try {
      expect(req2.skishesTools!.list().map((tool) => tool.name)).not.toContain("image_generate");
      expect(req2.instructions).not.toContain("image_generate");
      const blocked = await callTool(req2, "image_generate", { prompt: "Blocked" });
      expect(blocked.isError).toBe(true);
      expect(blocked.text).toContain("disabled for this agent");
      harness.release();
    } finally {
      harness.release();
      await app.chat.idle();
    }

    // 5. Background scripts cannot call image_generate via MCP run tokens even when enabled.
    await client.updateAgent("default", { tools: { image_generation: true } });
    const scriptRun = app.runTokens.beginScriptRun({ agentId: "default", taskId: "task-1" });
    try {
      const mcpRes = await fetch(`${url}/api/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-skishes-client": "test",
          authorization: `Bearer ${scriptRun.token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "image_generate", arguments: { prompt: "Blocked in script" } },
        }),
      });
      expect(mcpRes.status).toBe(200);
      const mcpBody = (await mcpRes.json()) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
      expect(mcpBody.result?.isError).toBe(true);
      expect(mcpBody.result?.content?.[0]?.text).toContain("cannot be called from a background script");
    } finally {
      scriptRun.end();
    }
  });
});
