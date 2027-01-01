/**
 * The app's three ways to show a moment: a time ("6:17 PM"), a day with a time ("Today 6:17 PM",
 * "Mon, Dec 7 8:31 AM"), and a date ("Dec 7"). Every screen formats dates here, so that they read
 * the same everywhere. Each takes `now` and `locale` so that tests can fix the clock and the language.
 */

const DAY_MS = 86_400_000;

export interface TimeOptions {
  /** Show seconds too, as the log does. */
  seconds?: boolean;
  locale?: string;
}

export interface DayTimeOptions extends TimeOptions {
  now?: number;
  /**
   * The form for the middle of a sentence: "today at 6:17 PM", "tomorrow at 9:00 AM", or
   * "on Mon, Dec 7 at 8:31 AM", so that "Resets", "Changed", or "measured" can come before it.
   */
  inSentence?: boolean;
}

export interface DateOptions {
  now?: number;
  locale?: string;
}

/** The time of day: "6:17 PM", or "6:17:42 PM" with seconds. */
export function formatTime(at: number, { seconds = false, locale }: TimeOptions = {}): string {
  return new Date(at).toLocaleTimeString(locale, {
    hour: "numeric",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" } : {}),
  });
}

/**
 * The day and the time: "Today 6:17 PM", "Yesterday 5:28 AM", "Tomorrow 9:00 AM", or
 * "Mon, Dec 7 8:31 AM", with the year for a moment in another year.
 */
export function formatDayTime(at: number, options: DayTimeOptions = {}): string {
  const { now = Date.now(), locale, inSentence = false } = options;
  const time = formatTime(at, options);
  const relative = relativeDay(at, now);
  if (relative) return inSentence ? `${relative.toLowerCase()} at ${time}` : `${relative} ${time}`;
  const day = new Date(at).toLocaleDateString(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...yearIfOther(at, now),
  });
  return inSentence ? `on ${day} at ${time}` : `${day} ${time}`;
}

/**
 * When an agent may check in: "May check in around 9 PM", "May check in tomorrow around 9:30 AM", or
 * "May check in on Thu, Jan 7 around 9 AM". Once the time has passed, it says "soon".
 */
export function formatCheckIn(at: number, { now = Date.now(), locale }: DateOptions = {}): string {
  if (at <= now) return "May check in soon";
  const moment = new Date(at);
  const twelveHour = new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions().hour12;
  // "9 PM" reads better than "9:00 PM", but "21" is not a time.
  const time = twelveHour && moment.getMinutes() === 0 ? moment.toLocaleTimeString(locale, { hour: "numeric" }) : formatTime(at, { locale });
  if (sameDay(at, now)) return `May check in around ${time}`;
  if (relativeDay(at, now) === "Tomorrow") return `May check in tomorrow around ${time}`;
  const day = moment.toLocaleDateString(locale, { weekday: "short", month: "short", day: "numeric", ...yearIfOther(at, now) });
  return `May check in on ${day} around ${time}`;
}

/** The date alone: "Dec 7", or "Nov 30, 2025" for another year. */
export function formatDate(at: number, { now = Date.now(), locale }: DateOptions = {}): string {
  return new Date(at).toLocaleDateString(locale, { month: "short", day: "numeric", ...yearIfOther(at, now) });
}

/** Whether two moments fall on the same day on this device's clock. */
export function sameDay(a: number, b: number): boolean {
  return startOfDay(a) === startOfDay(b);
}

function relativeDay(at: number, now: number): "Today" | "Yesterday" | "Tomorrow" | null {
  // Rounding keeps a day that is 23 or 25 hours long, at a clock change, a whole day.
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY_MS);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days === -1) return "Tomorrow";
  return null;
}

function yearIfOther(at: number, now: number): { year?: "numeric" } {
  return new Date(at).getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" };
}

/** Midnight at the start of a moment's day, on this device's clock. */
function startOfDay(at: number): number {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}
