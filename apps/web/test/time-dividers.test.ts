import { describe, expect, test } from "bun:test";
import { TIME_GAP_MS, timeDividerLabel, timeDividers } from "../src/time-dividers.ts";

const at = (month: number, day: number, hour: number, minute = 0, year = 2026) =>
  new Date(year, month - 1, day, hour, minute).getTime();

describe("time lines in a conversation", () => {
  test("the first message, a new day, and a gap of more than an hour each get a time line", () => {
    const messages = [
      { id: "a", createdAt: at(12, 7, 8, 31) },
      { id: "b", createdAt: at(12, 7, 8, 32) },
      // Exactly an hour later still reads as the same stretch.
      { id: "c", createdAt: at(12, 7, 8, 32) + TIME_GAP_MS },
      { id: "d", createdAt: at(12, 7, 9, 33) + TIME_GAP_MS },
      { id: "e", createdAt: at(12, 7, 23, 50) },
      // Ten minutes later, but on the next day.
      { id: "f", createdAt: at(12, 8, 0, 0) },
      { id: "g", createdAt: at(12, 8, 0, 5) },
    ];
    expect([...timeDividers(messages)]).toEqual(["a", "d", "e", "f"]);
    expect(timeDividers([]).size).toBe(0);
  });

  test("the label names today, yesterday, a weekday and date, or a date with its year", () => {
    const now = at(12, 14, 18, 30);
    expect(timeDividerLabel(at(12, 14, 9, 32), now, "en-US")).toBe("Today 9:32 AM");
    expect(timeDividerLabel(at(12, 13, 17, 28), now, "en-US")).toBe("Yesterday 5:28 PM");
    expect(timeDividerLabel(at(12, 7, 8, 31), now, "en-US")).toBe("Mon, Dec 7 8:31 AM");
    expect(timeDividerLabel(at(11, 30, 8, 31, 2025), now, "en-US")).toBe("Sun, Nov 30, 2025 8:31 AM");
    // Just after midnight, the evening before is yesterday.
    expect(timeDividerLabel(at(12, 13, 23, 59), at(12, 14, 0, 1), "en-US")).toBe("Yesterday 11:59 PM");
  });
});
