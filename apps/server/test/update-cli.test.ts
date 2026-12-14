import { expect, test } from "bun:test";
import type { SkishesClient, UpdateStatus } from "@skishes/protocol";
import { apply } from "../src/cli/update.ts";

const status = (phase: NonNullable<UpdateStatus["progress"]>["phase"] | null) => ({
  available: { version: "0.2.0-dev.2+abc", older: false },
  progress: phase ? { phase, version: "0.2.0-dev.2+abc", error: null } : null,
}) as unknown as UpdateStatus;

test("update apply treats a host that is gone after installing as the restart", async () => {
  let restarted = false;
  const api = {
    applyUpdate: async () => status("installing"),
    // The host exits before the next poll can read the "restarting" step.
    getUpdates: async () => {
      restarted = true;
      throw new TypeError("Unable to connect. Is the computer able to access the url?");
    },
    health: async () => {
      if (!restarted) throw new TypeError("not yet");
      return { version: "0.2.0-dev.2+abc" };
    },
  } as unknown as SkishesClient;
  const write = process.stdout.write;
  process.stdout.write = (() => true) as typeof process.stdout.write;
  try {
    expect(await apply(api, status(null), false)).toBe(0);
  } finally {
    process.stdout.write = write;
  }
});

test("update apply still fails when the host goes away before it installs", async () => {
  const api = {
    applyUpdate: async () => status("downloading"),
    getUpdates: async () => {
      throw new TypeError("Unable to connect.");
    },
  } as unknown as SkishesClient;
  const write = process.stdout.write;
  process.stdout.write = (() => true) as typeof process.stdout.write;
  try {
    await expect(apply(api, status(null), false)).rejects.toThrow("Unable to connect");
  } finally {
    process.stdout.write = write;
  }
});
