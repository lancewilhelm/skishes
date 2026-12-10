import { expect, test } from "bun:test";
import { elapsedShare, formatResetsIn, paceOf } from "../src/usage.ts";

const HOUR = 3_600_000;
const now = Date.parse("2026-12-09T12:00:00Z");
// A five-hour window that started two hours ago, so 40% of it has passed.
const window = { id: "five_hour", label: "5-hour", usedPercent: 40, windowMinutes: 300, resetsAt: now + 3 * HOUR };

test("the pace mark sits at the share of the window that has passed", () => {
  expect(elapsedShare(window, now)).toBeCloseTo(0.4);
  // Without a reset time or a window length, Staf cannot place the mark.
  expect(elapsedShare({ ...window, resetsAt: undefined }, now)).toBeNull();
  expect(elapsedShare({ ...window, windowMinutes: undefined }, now)).toBeNull();
});

test("use more than five points past steady use is ahead of pace", () => {
  expect(paceOf(window, now)).toBe("on");
  expect(paceOf({ ...window, usedPercent: 46 }, now)).toBe("ahead");
  expect(paceOf({ ...window, usedPercent: 34 }, now)).toBe("under");
});

test("the time until a reset is short", () => {
  expect(formatResetsIn(window, now)).toBe("3h");
  expect(formatResetsIn({ ...window, resetsAt: now + 2 * HOUR + 14 * 60_000 }, now)).toBe("2h 14m");
  expect(formatResetsIn({ ...window, resetsAt: now + 76 * HOUR }, now)).toBe("3d 4h");
  expect(formatResetsIn({ ...window, resetsAt: now - 1 }, now)).toBe("now");
});
