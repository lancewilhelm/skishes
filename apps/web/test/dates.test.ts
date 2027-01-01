import { describe, expect, test } from "bun:test";
import { formatCheckIn, formatDate, formatDayTime, formatTime, sameDay } from "../src/dates.ts";

const at = (month: number, day: number, hour: number, minute = 0, year = 2026, second = 0) =>
  new Date(year, month - 1, day, hour, minute, second).getTime();

// A fixed clock: Monday, December 14, 2026, at 6:30 PM on this device.
const now = at(12, 14, 18, 30);
const en = { locale: "en-US", now };

describe("the time", () => {
  test("shows hours and minutes, and seconds only when asked", () => {
    expect(formatTime(at(12, 14, 9, 32), en)).toBe("9:32 AM");
    expect(formatTime(at(12, 14, 18, 17, 2026, 42), { ...en, seconds: true })).toBe("6:17:42 PM");
  });
});

describe("when an agent may check in", () => {
  test("says the day only when it is not today, and drops empty minutes", () => {
    expect(formatCheckIn(at(12, 14, 21), en)).toBe("May check in around 9 PM");
    expect(formatCheckIn(at(12, 14, 21, 30), en)).toBe("May check in around 9:30 PM");
    expect(formatCheckIn(at(12, 15, 9), en)).toBe("May check in tomorrow around 9 AM");
    expect(formatCheckIn(at(12, 17, 9), en)).toBe("May check in on Thu, Dec 17 around 9 AM");
    expect(formatCheckIn(at(12, 14, 21), { ...en, locale: "en-GB" })).toBe("May check in around 21:00");
    expect(formatCheckIn(now, en)).toBe("May check in soon");
  });
});

describe("the day with the time", () => {
  test("names today, yesterday, and tomorrow", () => {
    expect(formatDayTime(at(12, 14, 9, 32), en)).toBe("Today 9:32 AM");
    expect(formatDayTime(at(12, 13, 17, 28), en)).toBe("Yesterday 5:28 PM");
    expect(formatDayTime(at(12, 15, 9, 0), en)).toBe("Tomorrow 9:00 AM");
  });

  test("shows the weekday and date for other days, and the year for another year", () => {
    expect(formatDayTime(at(12, 7, 8, 31), en)).toBe("Mon, Dec 7 8:31 AM");
    expect(formatDayTime(at(12, 23, 9, 0), en)).toBe("Wed, Dec 23 9:00 AM");
    expect(formatDayTime(at(11, 30, 8, 31, 2025), en)).toBe("Sun, Nov 30, 2025 8:31 AM");
  });

  test("goes by the calendar day, not by 24 hours", () => {
    expect(formatDayTime(at(12, 13, 23, 59), { ...en, now: at(12, 14, 0, 1) })).toBe("Yesterday 11:59 PM");
    expect(formatDayTime(at(12, 15, 0, 1), { ...en, now: at(12, 14, 23, 59) })).toBe("Tomorrow 12:01 AM");
  });

  test("keeps seconds for the log", () => {
    expect(formatDayTime(at(12, 14, 18, 17, 2026, 42), { ...en, seconds: true })).toBe("Today 6:17:42 PM");
  });

  test("reads in the middle of a sentence", () => {
    expect(formatDayTime(at(12, 14, 9, 32), { ...en, inSentence: true })).toBe("today at 9:32 AM");
    expect(formatDayTime(at(12, 15, 9, 0), { ...en, inSentence: true })).toBe("tomorrow at 9:00 AM");
    expect(formatDayTime(at(12, 7, 8, 31), { ...en, inSentence: true })).toBe("on Mon, Dec 7 at 8:31 AM");
  });
});

describe("the date", () => {
  test("shows the month and day, and the year for another year", () => {
    expect(formatDate(at(12, 7, 8, 31), en)).toBe("Dec 7");
    expect(formatDate(at(11, 30, 8, 31, 2025), en)).toBe("Nov 30, 2025");
  });
});

test("same day compares calendar days on this device's clock", () => {
  expect(sameDay(at(12, 14, 0, 0), at(12, 14, 23, 59))).toBe(true);
  expect(sameDay(at(12, 13, 23, 59), at(12, 14, 0, 0))).toBe(false);
});
