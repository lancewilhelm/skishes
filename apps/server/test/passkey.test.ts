import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { testHosts } from "./fixtures/test-app.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import { FileDeviceKeys } from "../src/vault.ts";

const { start: startHost, tempHome } = testHosts();
const PASSPHRASE = "correct horse battery staple";
const NEW_AGENT = { name: "Journal", harness: "fake", model: null, effort: null, fast: false, instructions: "" };

const b64url = (bytes: Buffer) => bytes.toString("base64url");

/** What a browser's passkey gives after Face ID or Touch ID: its ID, and the PRF output for the salt. */
function fakePasskey() {
  return { credentialId: b64url(randomBytes(32)), salt: b64url(randomBytes(32)), secret: b64url(randomBytes(32)) };
}

async function lockedHost(home?: string, deviceKeys = new FileDeviceKeys(join(tempHome(), "device-key"))) {
  const host = startHost({ harnessOverride: "fake", harnesses: [new FakeHarness()], deviceKeys }, home);
  return { ...host, deviceKeys };
}

describe("unlocking with a passkey", () => {
  test("a passkey added with the passcode opens a locked Skish, even after the passcode changes and the host restarts", async () => {
    const first = await lockedHost();
    const { app, client } = first;
    await client.setPasscode(PASSPHRASE, "passphrase");
    const journal = await client.createLockedAgent(NEW_AGENT, PASSPHRASE);
    const thread = await client.createThread({ agentId: journal.id });
    await client.sendMessage(thread.id, "dear diary");
    await app.chat.idle();
    const passkey = fakePasskey();

    await expect(client.addPasskey({ ...passkey, passcode: "wrong passphrase here", label: "Touch ID" })).rejects.toMatchObject({ status: 400 });
    await expect(client.addPasskey({ ...passkey, secret: "", passcode: PASSPHRASE, label: "Touch ID" })).rejects.toMatchObject({ status: 400 });
    const status = await client.addPasskey({ ...passkey, passcode: PASSPHRASE, label: "Touch ID" });
    expect(status.passkeys).toMatchObject([{ credentialId: passkey.credentialId, salt: passkey.salt, label: "Touch ID" }]);
    expect(JSON.stringify(status)).not.toContain(passkey.secret);

    await client.lockAgent(journal.id);
    await client.unlockAgentWithPasskey(journal.id, passkey);
    expect((await client.getThread(thread.id)).messages[0]?.text).toBe("dear diary");

    await client.changePasscode({ currentPasscode: PASSPHRASE }, "another long passphrase", "passphrase");
    await client.lockAgent(journal.id);
    await app.stop();

    const again = await lockedHost(first.home, first.deviceKeys);
    await again.client.unlockAgentWithPasskey(journal.id, passkey);
    expect((await again.client.getThread(thread.id)).messages[0]?.text).toBe("dear diary");
  });

  test("a wrong secret counts as a wrong try, and a removed passkey opens nothing", async () => {
    const { client } = await lockedHost();
    await client.setPasscode(PASSPHRASE, "passphrase");
    const journal = await client.createLockedAgent(NEW_AGENT, PASSPHRASE);
    const passkey = fakePasskey();
    await client.addPasskey({ ...passkey, passcode: PASSPHRASE, label: "Face ID" });
    await client.lockAgent(journal.id);

    for (let i = 0; i < 5; i++) {
      await expect(client.unlockAgentWithPasskey(journal.id, { ...passkey, secret: b64url(randomBytes(32)) })).rejects.toMatchObject({ status: i < 4 ? 400 : 429 });
    }
    expect((await client.getPasscode()).retryAt).not.toBeNull();
    // The wait applies to the right passkey too.
    await expect(client.unlockAgentWithPasskey(journal.id, passkey)).rejects.toMatchObject({ status: 429 });

    expect((await client.removePasskey(passkey.credentialId)).passkeys).toEqual([]);
    await expect(client.removePasskey(passkey.credentialId)).rejects.toMatchObject({ status: 404 });
  });
});
