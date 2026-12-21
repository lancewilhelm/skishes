import { describe, expect, test } from "bun:test";
import { deviceUnlock } from "../src/passkey.ts";
import { newPasscodeProblem, weakWarning } from "../src/components/PasscodeInput.tsx";

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const LINUX = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

describe("the lock dialog's third step", () => {
  test("names each device's own unlock", () => {
    expect(deviceUnlock(MAC, 0)).toMatchObject({ name: "Touch ID", device: "this Mac", button: "Use Touch ID" });
    // iPadOS describes itself as a Mac with a touch screen, and a page cannot tell Face ID from Touch ID.
    expect(deviceUnlock(MAC, 5)).toMatchObject({ name: "Face ID or Touch ID", device: "this iPad" });
    expect(deviceUnlock(IPHONE, 5)).toMatchObject({ name: "Face ID or Touch ID", step: "Face ID", device: "this iPhone" });
    expect(deviceUnlock(WINDOWS, 0)).toMatchObject({ name: "Windows Hello", device: "this PC" });
    expect(deviceUnlock(ANDROID, 5)).toMatchObject({ name: "your fingerprint or screen lock", step: "Fingerprint" });
    expect(deviceUnlock(LINUX, 0)).toMatchObject({ name: "a passkey", step: "Passkey" });
  });

  test("gives the lock screen a short button for each device", () => {
    expect(deviceUnlock(MAC, 0).unlock).toBe("Unlock with Touch ID");
    expect(deviceUnlock(IPHONE, 5).unlock).toBe("Unlock with Face ID or Touch ID");
    expect(deviceUnlock(ANDROID, 5).unlock).toBe("Unlock with your fingerprint");
    expect(deviceUnlock(LINUX, 0).unlock).toBe("Unlock with a passkey");
  });
});

describe("a new passcode", () => {
  test("needs six characters and a matching second copy", () => {
    expect(newPasscodeProblem("12345", "12345")).toBe("Use 6 characters or more.");
    expect(newPasscodeProblem("123456", "123457")).toBe("The two passcodes do not match.");
    expect(newPasscodeProblem("123456", "123456")).toBeNull();
  });

  test("keeps the warning about weak codes", () => {
    expect(weakWarning("482915")).toStartWith("A 6-digit code is easy to type, but someone who copies this computer could guess it in about a day.");
    expect(weakWarning("otter#2")).toStartWith("A short passcode is easy to type");
  });
});
