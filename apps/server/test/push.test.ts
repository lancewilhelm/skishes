import { describe, expect, test } from "bun:test";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import { SkishesClient } from "@skishes/protocol";
import { type AppOptions } from "../src/app.ts";
import { browserClient } from "./fixtures/browser-client.ts";
import { seedDefaultAgent, testHosts } from "./fixtures/test-app.ts";
import { TEST_SCRIPT_RUNNER } from "./fixtures/script-runner.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import { buildVapidAuthHeader, encryptWebPushPayload, generateVapidKeyPair } from "../src/push.ts";
import { FileDeviceKeys } from "../src/vault.ts";
import { Store } from "../src/store.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { apps, start, startSignedIn } = testHosts();

/** Starts a host on the fake model, in `home` or in a new folder. */
function startPushApp(options: Partial<AppOptions> = {}, home?: string) {
  return start({ harnesses: [new FakeHarness()], harnessOverride: "fake", ...options }, home);
}

interface CapturedPush {
  url: string;
  headers: Record<string, string>;
  body: Uint8Array;
}

/** A push service that records each delivery and answers with the status that `status` returns. */
function capturePushes(sent: CapturedPush[], status = () => 201) {
  return async (input: string, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    if (init?.headers && typeof init.headers === "object" && !Array.isArray(init.headers)) {
      for (const [k, v] of Object.entries(init.headers as Record<string, string>)) {
        headers[k.toLowerCase()] = v;
      }
    }
    const body = init?.body instanceof Uint8Array ? init.body : new Uint8Array();
    sent.push({ url: input, headers, body });
    return new Response(null, { status: status() });
  };
}

function makeSubscriberKeys() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    ecdh,
    p256dh: ecdh.getPublicKey().toString("base64url"),
    auth: auth.toString("base64url"),
    authBuf: auth,
  };
}

/** Independent RFC 8291 (`aes128gcm`) decryptor to verify our push encryption end-to-end. */
function decryptAes128Gcm(
  encrypted: Uint8Array,
  subscriberEcdh: ReturnType<typeof createECDH>,
  authSecret: Buffer,
): string {
  const buf = Buffer.from(encrypted);
  const salt = buf.subarray(0, 16);
  const rs = buf.readUInt32BE(16);
  expect(rs).toBe(4096);
  const idlen = buf.readUInt8(20);
  expect(idlen).toBe(65);
  const asPublic = buf.subarray(21, 21 + idlen);
  const ciphertextWithTag = buf.subarray(21 + idlen);
  const authTag = ciphertextWithTag.subarray(ciphertextWithTag.length - 16);
  const ciphertext = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16);

  const uaPublic = subscriberEcdh.getPublicKey();
  const ecdhSecret = subscriberEcdh.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0", "utf8"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0", "utf8"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0", "utf8"), 12));

  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  // Strip trailing padding zeros and verify RFC 8188 final-record delimiter 0x02.
  let end = decrypted.length - 1;
  while (end >= 0 && decrypted[end] === 0) end -= 1;
  expect(decrypted[end]).toBe(0x02);
  return decrypted.subarray(0, end).toString("utf8");
}

describe("Slice 6b: Web Push cryptography (RFC 8291 + RFC 8292)", () => {
  test("encryptWebPushPayload produces valid aes128gcm that decrypts back to the original payload", () => {
    const sub = makeSubscriberKeys();
    const original = JSON.stringify({
      title: "Assistant · Morning Brief",
      body: "Two unread emails need your reply today.",
      url: "/t/thread-123",
      threadId: "thread-123",
    });
    const encrypted = encryptWebPushPayload(original, sub.p256dh, sub.auth);
    const decrypted = decryptAes128Gcm(encrypted, sub.ecdh, sub.authBuf);
    expect(decrypted).toBe(original);
  });

  test("buildVapidAuthHeader signs a valid ES256 JWT verifiable with the VAPID public key", () => {
    const vapid = generateVapidKeyPair();
    const endpoint = "https://web.push.apple.com/QBSomeEndpoint123";
    const header = buildVapidAuthHeader(
      endpoint,
      "https://mac-mini.tail12345.ts.net",
      vapid.publicKey,
      vapid.privateKey,
      1_700_000_000_000,
    );
    const match = /^vapid t=([^,]+), k=(.+)$/.exec(header);
    expect(match).not.toBeNull();
    expect(match![2]).toBe(vapid.publicKey);

    const [encodedHeader, encodedClaims, encodedSig] = match![1]!.split(".");
    const parsedHeader = JSON.parse(Buffer.from(encodedHeader!, "base64url").toString("utf8")) as {
      typ: string;
      alg: string;
    };
    const parsedClaims = JSON.parse(Buffer.from(encodedClaims!, "base64url").toString("utf8")) as {
      aud: string;
      exp: number;
      sub: string;
    };
    expect(parsedHeader).toEqual({ typ: "JWT", alg: "ES256" });
    expect(parsedClaims.aud).toBe("https://web.push.apple.com");
    expect(parsedClaims.sub).toBe("https://mac-mini.tail12345.ts.net");
    expect(parsedClaims.exp).toBe(1_700_000_000 + 12 * 3600);

    const publicKeyObj = createPublicKey({
      key: { kty: "EC", crv: "P-256", x: vapid.privateJwk.x, y: vapid.privateJwk.y },
      format: "jwk",
    });
    const sigOk = verify(
      "sha256",
      Buffer.from(`${encodedHeader}.${encodedClaims}`, "utf8"),
      { key: publicKeyObj, dsaEncoding: "ieee-p1363" },
      Buffer.from(encodedSig!, "base64url"),
    );
    expect(sigOk).toBe(true);
  });
});

describe("Slice 6b: self-hosted Web Push API, isolation, triggers, and cleanup", () => {
  test("persists host VAPID keys outside user secrets, sends encrypted test pushes, and prunes 410 endpoints", async () => {
    const sent: CapturedPush[] = [];
    let nextStatus = 201;

    // Remote access needs a password, so the owner sets one first.
    const local = startPushApp();
    await local.client.updateAccount({ newPassword: "owner-strong-password" });
    await local.app.stop();
    const { app, home, url } = startPushApp({
      publicUrl: "https://mac-mini.tail12345.ts.net",
      pushFetch: capturePushes(sent, () => nextStatus),
    }, local.home);
    const client = browserClient(url).client;
    await client.login({ username: "owner", password: "owner-strong-password" });

    const initial = await client.pushStatus();
    expect(initial.vapidPublicKey.length).toBeGreaterThan(60);
    expect(initial.preferences).toEqual({ scheduled: true, approvals: true, replies: false });
    expect(initial.subscriptions).toEqual([]);

    // Host VAPID keys must never appear in a person's Secrets list.
    const secrets = await client.listSecrets();
    expect(secrets.some((s) => s.key.includes("vapid"))).toBe(false);

    // Subscribe one device and send a test push.
    const subKeys = makeSubscriberKeys();
    const endpoint = "https://web.push.apple.com/device-owner-1";
    const created = await client.subscribePush({
      endpoint,
      keys: { p256dh: subKeys.p256dh, auth: subKeys.auth },
      label: "iPhone · Safari",
    });
    expect(created.label).toBe("iPhone · Safari");

    const testResult = await client.testPush();
    expect(testResult).toEqual({ sent: 1, failed: 0, removed: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe(endpoint);
    expect(sent[0]!.headers["content-encoding"]).toBe("aes128gcm");
    expect(sent[0]!.headers.authorization).toStartWith("vapid t=");

    const decrypted = JSON.parse(decryptAes128Gcm(sent[0]!.body, subKeys.ecdh, subKeys.authBuf)) as {
      title: string;
      body: string;
      url: string;
    };
    expect(decrypted.title).toContain("notifications");
    expect(decrypted.url).toBe("/");

    // Next delivery returns 410 Gone -> Skishes automatically deletes the expired subscription.
    nextStatus = 410;
    const staleResult = await client.testPush();
    expect(staleResult).toEqual({ sent: 0, failed: 0, removed: 1 });
    expect((await client.pushStatus()).subscriptions).toHaveLength(0);

    // Restarting Skishes reuses the exact same persisted VAPID public key.
    const savedVapidKey = initial.vapidPublicKey;
    await app.stop();
    apps.pop();

    const restarted = browserClient(startPushApp({}, home).url).client;
    await restarted.login({ username: "owner", password: "owner-strong-password" });
    const restartedStatus = await restarted.pushStatus();
    expect(restartedStatus.vapidPublicKey).toBe(savedVapidKey);
  });

  test("sends pushes only to browser push services, never follows a redirect, and gives up on a slow service", async () => {
    const contacted: string[] = [];
    let service: "ok" | "redirect" | "hang" = "ok";
    const { app, client } = startPushApp({
      pushTimeoutMs: 100,
      // Behaves like fetch: it follows a redirect unless the caller says not to.
      pushFetch: async (input, init) => {
        contacted.push(input);
        if (service === "hang") {
          return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
        }
        if (service === "redirect") {
          if (init?.redirect === "error") throw new TypeError("redirect refused");
          if (init?.redirect !== "manual") contacted.push("http://192.168.1.10/admin");
          return new Response(null, { status: init?.redirect === "manual" ? 307 : 201 });
        }
        return new Response(null, { status: 201 });
      },
    });
    const keys = makeSubscriberKeys();

    for (const endpoint of [
      "https://192.168.1.10/admin",
      "https://push.example.com/device",
      "http://fcm.googleapis.com/fcm/send/device",
      "https://fcm.googleapis.com.example.com/device",
      "https://fcm.googleapis.com:8443/fcm/send/device",
      "https://user:pass@fcm.googleapis.com/fcm/send/device",
    ]) {
      await expect(client.subscribePush({ endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } })).rejects.toMatchObject({
        status: 400,
      });
    }

    // A subscription that an older host saved before the check existed.
    app.store.upsertPushSubscription({
      id: crypto.randomUUID(),
      personId: "default",
      endpoint: "https://192.168.1.10/admin",
      p256dh: keys.p256dh,
      auth: keys.auth,
      label: null,
    });
    const valid = "https://fcm.googleapis.com/fcm/send/device-1";
    await client.subscribePush({ endpoint: valid, keys: { p256dh: keys.p256dh, auth: keys.auth } });

    expect(await client.testPush()).toEqual({ sent: 1, failed: 0, removed: 1 });
    expect(contacted).toEqual([valid]);
    expect((await client.pushStatus()).subscriptions.map((s) => s.endpoint)).toEqual([valid]);

    service = "redirect";
    expect(await client.testPush()).toEqual({ sent: 0, failed: 1, removed: 0 });
    expect(contacted).not.toContain("http://192.168.1.10/admin");

    service = "hang";
    expect(await client.testPush()).toEqual({ sent: 0, failed: 1, removed: 0 });
  });

  test("a summary sends no failure push until the final attempt, then one recovery", async () => {
    const sent: CapturedPush[] = [];
    const { app, client } = startPushApp({
      harnesses: [new FakeHarness({ fail: "Try later" })],
      scriptRunner: TEST_SCRIPT_RUNNER,
      pushFetch: capturePushes(sent),
    });
    const keys = makeSubscriberKeys();
    await client.subscribePush({
      endpoint: "https://fcm.googleapis.com/task",
      keys: { p256dh: keys.p256dh, auth: keys.auth },
      label: "Phone",
    });
    const runAt = Date.now() + 60_000;
    const task = await client.createScheduledTask("default", {
      name: "Monitor", script: "echo match", prompt: "Summarize", schedule: { type: "once", runAt },
    });
    for (let attempt = 0; attempt < 4; attempt++) {
      await app.scheduler.tick(runAt + attempt * 3_600_000);
      await app.scheduler.idle();
      if (attempt < 3) expect(sent).toHaveLength(0);
    }
    await until(() => sent.length === 1);
    expect(await client.scheduledRuns(task.id)).toMatchObject([{ attempts: 4, status: "failed" }]);
    await client.updateScheduledTask(task.id, { script: "true", prompt: "" });
    await client.runScheduledTask(task.id);
    await until(() => sent.length === 2);
    const recovery = JSON.parse(decryptAes128Gcm(sent[1]!.body, keys.ecdh, keys.authBuf));
    expect(recovery.body).toContain("working again");
  });

  test("a device gets notifications only while the sign-in that added it lasts", async () => {
    const { app, url, client: first } = startPushApp();
    const password = "owner-secret-password";
    const signIn = async (secret = password) => {
      const { token } = await new SkishesClient(url).login({ username: "owner", password: secret, mode: "cli" });
      return new SkishesClient(url, undefined, { token: token! });
    };
    const add = (client: SkishesClient, name: string) => {
      const keys = makeSubscriberKeys();
      return client.subscribePush({ endpoint: `https://fcm.googleapis.com/${name}`, keys: { p256dh: keys.p256dh, auth: keys.auth } });
    };
    const devices = () => app.store.listPushSubscriptions("default").map((sub) => sub.endpoint.split("/").at(-1)!).sort();

    // A device from before sign-in was on belongs to no session, so a new password stops it.
    await add(first, "early");
    expect(devices()).toEqual(["early"]);
    await first.updateAccount({ username: "owner", newPassword: password });
    expect(devices()).toEqual([]);

    const phone = await signIn();
    const laptop = await signIn();
    await add(phone, "phone");
    await add(laptop, "laptop");
    expect(devices()).toEqual(["laptop", "phone"]);
    await phone.logout();
    expect(devices()).toEqual(["laptop"]);

    // Changing the password on the laptop signs out every other session.
    const thief = await signIn();
    await add(thief, "thief");
    await laptop.updateAccount({ currentPassword: password, newPassword: "another-secret-password" });
    expect(devices()).not.toContain("thief");

    // Signing in again continues a device that this person added, and never one that was removed.
    const again = await signIn("another-secret-password");
    await again.resumePush("https://fcm.googleapis.com/phone");
    expect(devices()).toContain("phone");
    await again.unsubscribePush({ endpoint: "https://fcm.googleapis.com/phone" });
    await again.resumePush("https://fcm.googleapis.com/phone");
    expect(devices()).not.toContain("phone");
  });

  test("a device that an older Skishes added keeps working after the update", () => {
    const path = join(mkdtempSync(join(tmpdir(), "skishes-push-")), "skishes.db");
    const old = new Store(path);
    old.db.run("ALTER TABLE push_subscriptions DROP COLUMN session_id");
    old.db.run("INSERT INTO push_subscriptions (id, person_id, endpoint, p256dh, auth, label, created_at, last_used_at) VALUES ('a', 'default', 'https://fcm.googleapis.com/a', 'k', 'a', NULL, 1, NULL)");
    old.db.run("PRAGMA user_version = 54");
    old.close();
    const updated = new Store(path);
    expect(updated.listPushSubscriptions("default").map((sub) => sub.id)).toEqual(["a"]);
    updated.close();
  });

  test("says only that there is a message from a private Skish, with no name, no text, and no word that it is private", async () => {
    const sent: CapturedPush[] = [];
    const { client } = await startSignedIn({
      harnesses: [new FakeHarness()],
      harnessOverride: "fake",
      pushFetch: capturePushes(sent),
      deviceKeys: new FileDeviceKeys(join(tmpdir(), `skishes-push-key-${crypto.randomUUID()}`)),
    });
    const keys = makeSubscriberKeys();
    await client.subscribePush({ endpoint: "https://fcm.googleapis.com/locked", keys: { p256dh: keys.p256dh, auth: keys.auth }, label: "Phone" });
    await client.updatePushPreferences({ replies: true });
    await client.createPrivateSpace("correct horse battery staple");
    const journal = await client.createPrivateAgent({ name: "Journal", harness: "fake", model: null, effort: null, fast: false, instructions: "" });
    expect(journal.notifications).toBe(false);
    await client.updateAgent(journal.id, { notifications: true });
    const thread = await client.createThread({ agentId: journal.id });
    await client.sendMessage(thread.id, "my secret is aardvark42");
    await until(() => sent.length >= 1);
    const payload = JSON.parse(decryptAes128Gcm(sent[0]!.body, keys.ecdh, keys.authBuf)) as { title: string; body: string };
    expect(payload).toMatchObject({ title: "Skishes", body: "You have a new message" });
    expect(JSON.stringify(payload)).not.toContain("aardvark42");
    expect(JSON.stringify(payload)).not.toContain("Journal");
  });

  test("each Skish can turn its notifications off, and a private one starts with them off", async () => {
    const sent: CapturedPush[] = [];
    const { app, client } = await startSignedIn({
      harnesses: [new FakeHarness()],
      harnessOverride: "fake",
      pushFetch: capturePushes(sent),
      deviceKeys: new FileDeviceKeys(join(tmpdir(), `skishes-push-key-${crypto.randomUUID()}`)),
    });
    const keys = makeSubscriberKeys();
    await client.subscribePush({ endpoint: "https://fcm.googleapis.com/each", keys: { p256dh: keys.p256dh, auth: keys.auth }, label: "Phone" });
    await client.updatePushPreferences({ replies: true });
    const model = { harness: "fake", model: null, effort: null, fast: false, instructions: "" };
    const loud = await client.createAgent({ name: "Loud", ...model });
    const quiet = await client.createAgent({ name: "Quiet", ...model });
    await client.createPrivateSpace("correct horse battery staple");
    const journal = await client.createPrivateAgent({ name: "Journal", ...model });
    expect([loud.notifications, quiet.notifications, journal.notifications]).toEqual([true, true, false]);
    await expect(client.updateAgent(quiet.id, { notifications: "no" as never })).rejects.toMatchObject({ status: 400 });
    expect((await client.updateAgent(quiet.id, { notifications: false })).notifications).toBe(false);

    const notify = (agentId: string) => app.push.notify("default", "reply", { title: "t", body: "b", url: "/", agentId });
    expect((await notify(quiet.id)).sent).toBe(0);
    expect((await notify(journal.id)).sent).toBe(0);
    expect((await notify(loud.id)).sent).toBe(1);
    expect(sent).toHaveLength(1);
  });

  test("delivers scheduled, reply, and approval pushes strictly to the owning person according to preferences", async () => {
    const sent: CapturedPush[] = [];

    const { app, client: ownerClient } = startPushApp({
      harnesses: [new FakeHarness({ delayMs: 5 })],
      pushFetch: capturePushes(sent),
    });

    // Enable auth and add a second household member.
    await ownerClient.updateAccount({ newPassword: "owner-strong-password" });
    const ownerLogin = await ownerClient.login({
      username: "owner",
      password: "owner-strong-password",
      mode: "cli",
    });
    ownerClient.setToken(ownerLogin.token!);

    const sam = await ownerClient.createPerson({
      name: "Sam",
      username: "sam",
      password: "sam-strong-password",
    });
    seedDefaultAgent(app, sam.person.id);
    const samClient = new SkishesClient(app.url.origin);
    const samLogin = await samClient.login({
      username: "sam",
      password: "sam-strong-password",
      mode: "cli",
    });
    samClient.setToken(samLogin.token!);

    const ownerSub = makeSubscriberKeys();
    const samSub = makeSubscriberKeys();
    await ownerClient.subscribePush({
      endpoint: "https://fcm.googleapis.com/owner-device",
      keys: { p256dh: ownerSub.p256dh, auth: ownerSub.auth },
      label: "Owner phone",
    });
    await samClient.subscribePush({
      endpoint: "https://fcm.googleapis.com/sam-device",
      keys: { p256dh: samSub.p256dh, auth: samSub.auth },
      label: "Sam phone",
    });

    // Normal chat reply does NOT notify while `replies` is false (default).
    const chatThread = await ownerClient.createThread({ agentId: "default" });
    await ownerClient.sendMessage(chatThread.id, "Hello there");
    await Bun.sleep(60);
    expect(sent).toHaveLength(0);

    // Turning on `replies` for owner triggers push ONLY to owner's device.
    await ownerClient.updatePushPreferences({ replies: true });
    await ownerClient.sendMessage(chatThread.id, "Notify me now");
    await until(() => sent.length >= 1);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://fcm.googleapis.com/owner-device");
    const replyPayload = JSON.parse(decryptAes128Gcm(sent[0]!.body, ownerSub.ecdh, ownerSub.authBuf)) as {
      url: string;
      threadId: string;
    };
    expect(replyPayload.threadId).toBe(chatThread.id);
    expect(replyPayload.url).toBe(`/t/${encodeURIComponent(chatThread.id)}`);

    // Scheduled task run for Sam notifies ONLY Sam's device.
    sent.length = 0;
    const task = await samClient.createScheduledTask("default", {
      name: "Daily check",
      prompt: "Say hello",
      schedule: { type: "daily", timeOfDay: "09:00" },
    });
    await samClient.runScheduledTask(task.id);
    await expect(ownerClient.scheduledRuns(task.id)).rejects.toMatchObject({ status: 404 });
    await Bun.sleep(80);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://fcm.googleapis.com/sam-device");
    const schedPayload = JSON.parse(decryptAes128Gcm(sent[0]!.body, samSub.ecdh, samSub.authBuf)) as {
      title: string;
      url: string;
    };
    expect(schedPayload.title).toContain("Daily check");
    expect(schedPayload.url).toStartWith("/t/");

    // Pending approval created for Owner triggers a high-urgency push ONLY to Owner.
    sent.length = 0;
    const approvalPromise = app.requests.requestApproval(
      {
        personId: "default",
        threadId: chatThread.id,
        messageId: "msg-1",
        agentId: "default",
        trigger: "chat",
        taskId: null,
      },
      {
        toolName: "gmail_send_message",
        title: "Send email to Alex",
        summary: "Subject: Dinner tonight",
      },
    );
    await Bun.sleep(40);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://fcm.googleapis.com/owner-device");
    expect(sent[0]!.headers.urgency).toBe("high");
    const approvalPayload = JSON.parse(decryptAes128Gcm(sent[0]!.body, ownerSub.ecdh, ownerSub.authBuf)) as {
      title: string;
      body: string;
    };
    expect(approvalPayload.title).toBe("Approval needed");
    expect(approvalPayload.body).toBe("Send email to Alex");

    app.requests.cancelForThread(chatThread.id, "done");
    await approvalPromise;

    // When Owner is actively viewing chatThread, host suppresses pushes for that thread
    // while still notifying for other threads, and resumes once presence is cleared.
    sent.length = 0;
    await ownerClient.reportPushPresence("tab-owner-1", chatThread.id);
    await ownerClient.sendMessage(chatThread.id, "Looking right at this thread");
    await Bun.sleep(60);
    expect(sent).toHaveLength(0);

    const otherThread = await ownerClient.createThread({ agentId: "default" });
    await ownerClient.sendMessage(otherThread.id, "In another thread");
    await until(() => sent.length >= 1);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://fcm.googleapis.com/owner-device");

    sent.length = 0;
    await ownerClient.reportPushPresence("tab-owner-1", null);
    await ownerClient.sendMessage(chatThread.id, "Away from thread now");
    await until(() => sent.length >= 1);
    expect(sent).toHaveLength(1);
  });
});

/** Waits up to two seconds for a condition, for deliveries that run after a request returns. */
async function until(done: () => boolean): Promise<void> {
  for (let waited = 0; !done() && waited < 2_000; waited += 10) await Bun.sleep(10);
}
