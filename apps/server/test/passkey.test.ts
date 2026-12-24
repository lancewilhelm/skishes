import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { testHosts } from "./fixtures/test-app.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import { FileDeviceKeys } from "../src/vault.ts";

const { startSignedIn, tempHome } = testHosts();
const PASSPHRASE = "correct horse battery staple";
const NEW_AGENT = { name: "Journal", harness: "fake", model: null, effort: null, fast: false, instructions: "" };

const b64url = (bytes: Buffer) => bytes.toString("base64url");

/** What a browser's passkey gives after Face ID or Touch ID: its ID, and the PRF output for the salt. */
function fakePasskey() {
  return { credentialId: b64url(randomBytes(32)), salt: b64url(randomBytes(32)), secret: b64url(randomBytes(32)) };
}

async function lockedHost(home?: string, deviceKeys = new FileDeviceKeys(join(tempHome(), "device-key"))) {
  const host = await startSignedIn({ harnessOverride: "fake", harnesses: [new FakeHarness()], deviceKeys }, home);
  return { ...host, deviceKeys };
}

describe("unlocking with a passkey", () => {
  test("a passkey added with the passcode opens a private Skish, even after the passcode changes and the host restarts", async () => {
    const first = await lockedHost();
    const { app, client } = first;
    const { agent: journal } = await client.createLockedAgent(NEW_AGENT, PASSPHRASE);
    const thread = await client.createThread({ agentId: journal.id });
    await client.sendMessage(thread.id, "dear diary");
    await app.chat.idle();
    const passkey = fakePasskey();

    await expect(client.addPasskey(journal.id, { ...passkey, passcode: "wrong passphrase here", label: "Touch ID" })).rejects.toMatchObject({ status: 400 });
    await expect(client.addPasskey(journal.id, { ...passkey, secret: "", passcode: PASSPHRASE, label: "Touch ID" })).rejects.toMatchObject({ status: 400 });
    const status = await client.addPasskey(journal.id, { ...passkey, passcode: PASSPHRASE, label: "Touch ID" });
    expect(status.passkeys).toMatchObject([{ credentialId: passkey.credentialId, salt: passkey.salt, label: "Touch ID" }]);
    expect(JSON.stringify(status)).not.toContain(passkey.secret);

    await client.lockAgent(journal.id);
    await client.unlockAgentWithPasskey(journal.id, passkey);
    expect((await client.getThread(thread.id)).messages[0]?.text).toBe("dear diary");

    await client.changeLockPasscode(journal.id, { currentPasscode: PASSPHRASE }, "another long passphrase");
    await client.lockAgent(journal.id);

    // A passkey opens only the Skish that it was added to.
    const { agent: diary } = await client.createLockedAgent({ ...NEW_AGENT, name: "Diary" }, "a passcode for the diary");
    await client.lockAgent(diary.id);
    await expect(client.unlockAgentWithPasskey(diary.id, passkey)).rejects.toMatchObject({ status: 400 });
    await app.stop();

    const again = await lockedHost(first.home, first.deviceKeys);
    await again.client.unlockAgentWithPasskey(journal.id, passkey);
    expect((await again.client.getThread(thread.id)).messages[0]?.text).toBe("dear diary");
  });

  test("a wrong secret counts as a wrong try, and a removed passkey opens nothing", async () => {
    const { app, client } = await lockedHost();
    const { agent: journal } = await client.createLockedAgent(NEW_AGENT, PASSPHRASE);
    const passkey = fakePasskey();
    await client.addPasskey(journal.id, { ...passkey, passcode: PASSPHRASE, label: "Face ID" });
    await client.lockAgent(journal.id);

    for (let i = 0; i < 5; i++) {
      await expect(client.unlockAgentWithPasskey(journal.id, { ...passkey, secret: b64url(randomBytes(32)) })).rejects.toMatchObject({ status: i < 4 ? 400 : 429 });
    }
    expect((await client.getLockStatus(journal.id)).retryAt).not.toBeNull();
    // The wait applies to the right passkey too.
    await expect(client.unlockAgentWithPasskey(journal.id, passkey)).rejects.toMatchObject({ status: 429 });

    // A session that has not unlocked the Skish cannot remove its passkeys.
    await expect(client.removePasskey(journal.id, passkey.credentialId)).rejects.toMatchObject({ status: 423 });
    // The wait ends.
    app.store.recordVaultTry("default", journal.id, true, null);
    await client.unlockAgent(journal.id, PASSPHRASE);
    expect((await client.removePasskey(journal.id, passkey.credentialId)).passkeys).toEqual([]);
    await expect(client.removePasskey(journal.id, passkey.credentialId)).rejects.toMatchObject({ status: 404 });
  });
});
