import { describe, expect, test } from "bun:test";
import { formatTime } from "../src/dates.ts";
import { cardTime, TIME_GAP_MS, timeDividers } from "../src/time-dividers.ts";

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

  test("a card shows only the time today, and the day as well before today", () => {
    const now = at(12, 14, 18, 30);
    expect(cardTime(at(12, 14, 9, 32), now)).toBe(formatTime(at(12, 14, 9, 32)));
    expect(cardTime(at(12, 13, 17, 28), now)).toBe(`Yesterday ${formatTime(at(12, 13, 17, 28))}`);
  });
});
