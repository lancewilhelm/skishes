import { describe, expect, test } from "bun:test";
import { answerConfirm, confirmAction } from "../src/confirm.ts";

describe("confirmAction", () => {
  test("resolves to the person's answer", async () => {
    const yes = confirmAction({ title: "Delete it?", confirmLabel: "Delete" });
    answerConfirm(true);
    expect(await yes).toBe(true);

    const no = confirmAction({ title: "Delete it?", confirmLabel: "Delete" });
    answerConfirm(false);
    expect(await no).toBe(false);
  });

  test("cancels an open request when a new one arrives", async () => {
    const first = confirmAction({ title: "First?", confirmLabel: "OK" });
    const second = confirmAction({ title: "Second?", confirmLabel: "OK" });
    answerConfirm(true);
    expect(await first).toBe(false);
    expect(await second).toBe(true);
  });

  test("ignores an answer when nothing is open", () => {
    expect(() => answerConfirm(true)).not.toThrow();
  });
});
