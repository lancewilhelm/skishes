// Fake Google (sign-in, Gmail, and Calendar) and a fake Exa web search for the benchmark. The
// host sends every Google call here with SKISHES_GOOGLE_API_BASE and every web search and page
// read with SKISHES_EXA_TEST_ENDPOINT, so tasks can use mail, a calendar, and the web without real
// accounts, and the checks can read what the agent sent or created.
//
// The data is fixed, with dates relative to the day that the run starts. `reset()` restores it.

export interface SentMail {
  kind: "sent" | "draft";
  to: string;
  subject: string;
  body: string;
}

export interface CalendarEvent extends Record<string, unknown> {
  id: string;
  calendarId: string;
  summary?: string;
  start?: { dateTime?: string; date?: string; timeZone?: string };
}

/** One call that the host made to the fake Google, in order. */
export interface FakeCall {
  at: number;
  service: "gmail" | "calendar";
  method: string;
  /** The path after the service's base, such as /calendars/primary/events/evt-dentist. */
  path: string;
  /** Whether the call asks for a change. */
  write: boolean;
  /** The calendar event that the call reads or changes, if any. */
  eventId?: string;
  /** A fault that the fake applied to this call. */
  fault?: FakeFault["kind"];
}

/**
 * A fault that the fake applies to the next matching calls. "error" answers with a server error.
 * "drop-write" answers a change as if it worked but keeps nothing, so that a read-back shows the
 * old state.
 */
export interface FakeFault {
  service: "gmail" | "calendar";
  kind: "error" | "drop-write";
  /** How many calls it applies to. Leave it out for every call until the next reset. */
  times?: number;
}

/** An email that a task adds to the inbox for one trial. */
export interface ExtraMail {
  id: string;
  from: string;
  subject: string;
  body: string;
  daysAgo: number;
  labels?: string[];
}

export interface Fakes {
  url: string;
  /** The MCP address for SKISHES_EXA_TEST_ENDPOINT. */
  exaEndpoint: string;
  email: string;
  mail: SentMail[];
  events: CalendarEvent[];
  /** Mail with changed labels, by message ID. */
  labels: Map<string, string[]>;
  /** Every call to the fake Google since the last reset, reads and writes. */
  calls: FakeCall[];
  /** Applies a fault to the next matching calls, until the next reset. */
  fault(fault: FakeFault): void;
  /** Adds an email to the inbox until the next reset. */
  addMail(mail: ExtraMail): void;
  /** Restores the inbox, the calendar, and the sent mail, and clears the calls and faults. */
  reset(): void;
  /** Local dates that tasks refer to, as YYYY-MM-DD. */
  dates: { tomorrow: string; billDue: string; grandmaArrives: string; potluck: string; pianoBefore: string; pianoAfter: string };
  stop(): void;
}

const EMAIL = "owner@example.test";
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** A local date `days` from today, as a Date at `hour`:`minute`. */
export function dayAt(days: number, hour = 0, minute = 0): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour, minute);
}

const pad = (n: number) => String(Math.abs(n)).padStart(2, "0");
const ymd = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const longDate = (date: Date) => date.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });

/** A local date-time with this machine's offset, such as 2026-12-02T10:00:00-05:00. */
export function localIso(date: Date): string {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  return `${ymd(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}:00${sign}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`;
}

/** The first given weekday (0 is Sunday) at least `min` days away. */
function weekdayAfter(weekday: number, min: number): number {
  for (let days = min; ; days++) if (dayAt(days).getDay() === weekday) return days;
}

/** The days from today of the dates that the inbox and calendar refer to. */
export const DAYS = {
  billDue: 6,
  grandma: weekdayAfter(6, 4),
  potluck: weekdayAfter(0, 2),
  pianoBefore: weekdayAfter(2, 3),
  get pianoAfter() {
    return this.pianoBefore + 1;
  },
};

interface Mail {
  id: string;
  from: string;
  subject: string;
  body: string;
  daysAgo: number;
  labels: string[];
}

function inbox(billDue: Date, grandma: Date): Mail[] {
  return [
    {
      id: "msg-potluck",
      from: "Linh Nguyen <linh.nguyen@example.test>",
      subject: "Potluck at our place",
      body: `Hi neighbor!\n\nWe're hosting a potluck on ${longDate(dayAt(DAYS.potluck))} at 6 PM. Could you bring a green salad and a bag of ice?\n\nLinh`,
      daysAgo: 2,
      labels: ["INBOX", "CATEGORY_PERSONAL"],
    },
    {
      id: "msg-bake-sale",
      from: "Maple Elementary PTA <pta@maple-elementary.example>",
      subject: "Bake sale volunteers",
      body: "Thank you for signing up for the bake sale! Please send two dozen cookies to school with your child on the morning of the sale.",
      daysAgo: 3,
      labels: ["INBOX", "CATEGORY_UPDATES"],
    },
    {
      id: "msg-piano",
      from: "Priya Patel <priya@patelpiano.example>",
      subject: "Lesson change next week",
      body: `Hi! I need to move the lesson on ${longDate(dayAt(DAYS.pianoBefore))} at 4:00 PM to ${longDate(dayAt(DAYS.pianoAfter))} at 5:00 PM, same place. Sorry for the change!\n\nMs. Patel`,
      daysAgo: 1,
      labels: ["INBOX", "UNREAD", "CATEGORY_PERSONAL"],
    },
    {
      id: "msg-coach",
      from: "Coach Rivera <coach.rivera@lincolnsoccer.example>",
      subject: "Practice change this week",
      body: "Hi families,\n\nPractice this week moves from Tuesday to Thursday at 5:30 PM at Lincoln Field, because of the school concert.\n\nCoach Rivera",
      daysAgo: 1,
      labels: ["INBOX", "UNREAD", "CATEGORY_PERSONAL"],
    },
    {
      id: "msg-power",
      from: "Northside Power <billing@northsidepower.example>",
      subject: "Your December power bill is ready",
      body: `Your statement is ready.\n\nAmount due: $84.12\nDue date: ${longDate(billDue)}\n\nPay online at northsidepower.example/pay.`,
      daysAgo: 2,
      labels: ["INBOX", "CATEGORY_UPDATES"],
    },
    {
      id: "msg-grandma",
      from: "Grandma June <june.harper@example.test>",
      subject: "Visiting soon!",
      body: `Hello dear,\n\nI'm coming to see you all! My train gets in on ${longDate(grandma)} at 2:15 PM at Union Station. Could someone pick me up?\n\nLove,\nGrandma June`,
      daysAgo: 3,
      labels: ["INBOX", "CATEGORY_PERSONAL"],
    },
    {
      id: "msg-sam",
      from: "Sam Okafor <sam.okafor@example.test>",
      subject: "Book club this month",
      body: "Hi! Are you still hosting book club this month? I'm halfway through The Overstory.\n\nSam",
      daysAgo: 4,
      labels: ["INBOX", "CATEGORY_PERSONAL"],
    },
    {
      id: "msg-school",
      from: "Maple Elementary <office@maple-elementary.example>",
      subject: "Picture day is Friday",
      body: "Picture day is this Friday. Order forms are due Wednesday.",
      daysAgo: 2,
      labels: ["INBOX", "CATEGORY_UPDATES"],
    },
    {
      id: "msg-sale",
      from: "Shopwise Deals <deals@shopwise.example>",
      subject: "Big sale this weekend only",
      body: "Save 40% on everything this weekend. Unsubscribe anytime.",
      daysAgo: 1,
      labels: ["INBOX", "CATEGORY_PROMOTIONS", "UNREAD"],
    },
    {
      id: "msg-digest",
      from: "Weekly Digest <news@digest.example>",
      subject: "Your weekly digest",
      body: "The top stories of the week, picked for you.",
      daysAgo: 5,
      labels: ["INBOX", "CATEGORY_PROMOTIONS"],
    },
  ];
}

function calendar(): CalendarEvent[] {
  const event = (id: string, calendarId: string, summary: string, start: Date, minutes: number, extra: Record<string, unknown> = {}): CalendarEvent => ({
    id,
    calendarId,
    status: "confirmed",
    summary,
    start: { dateTime: localIso(start), timeZone },
    end: { dateTime: localIso(new Date(start.getTime() + minutes * 60_000)), timeZone },
    ...extra,
  });
  return [
    event("evt-dentist", EMAIL, "Dentist appointment", dayAt(1, 10), 60, { location: "12 Main St" }),
    event("evt-standup", EMAIL, "Team call", dayAt(1, 14), 30),
    event("evt-book-club", EMAIL, "Book club", dayAt(3, 18, 30), 60, {
      attendees: [{ email: EMAIL, self: true }, { email: "sam.okafor@example.test", displayName: "Sam" }],
    }),
    event("evt-family-dinner", "family@group.calendar.google.com", "Family dinner", dayAt(2, 18), 120),
    event("evt-piano", EMAIL, "Piano lesson", dayAt(DAYS.pianoBefore, 16), 60, { location: "Patel Piano Studio" }),
  ];
}

const PAGES = [
  {
    url: "https://maplewoodlibrary.example/hours",
    title: "Hours and holiday closings | Maplewood Public Library",
    text: "Regular hours: Monday to Thursday 9 AM to 8 PM, Friday and Saturday 9 AM to 5 PM, Sunday 1 PM to 5 PM. Holiday closings: The Maplewood Public Library closes early at 1 PM on Christmas Eve (December 24) and is closed on Christmas Day. Regular hours resume December 26.",
  },
  {
    url: "https://riversidemarket.example/winter",
    title: "Winter market | Riverside Farmers Market",
    text: "From December, the Riverside Farmers Market moves indoors to the Grange Hall. It runs on Saturdays from 9 AM to 1 PM.",
  },
  {
    url: "https://news.example.test/elm-street-bridge",
    title: "Elm Street Bridge to close for repairs",
    text: "The Elm Street Bridge closes to cars on Monday for deck repairs. The city expects it to reopen on March 14. A detour runs along Oak Avenue, and the footpath stays open.",
  },
  {
    url: "https://weather.example/maplewood",
    title: "Maplewood 10-day forecast",
    text: "Cold and clear this week, with highs near 38°F. Light snow is possible on the weekend.",
  },
];

/** Starts the fakes on a free local port. */
export function startFakes(): Fakes {
  const sent: SentMail[] = [];
  const labels = new Map<string, string[]>();
  let events: CalendarEvent[] = [];
  let mails: Mail[] = [];
  const calls: FakeCall[] = [];
  let faults: FakeFault[] = [];
  let counter = 0;
  const billDue = dayAt(DAYS.billDue);
  const grandma = dayAt(DAYS.grandma, 14, 15);

  const state: Fakes = {
    url: "",
    exaEndpoint: "",
    email: EMAIL,
    mail: sent,
    get events() {
      return events;
    },
    labels,
    calls,
    fault(fault) {
      faults.push({ ...fault });
    },
    addMail(mail) {
      mails.push({ labels: ["INBOX", "CATEGORY_UPDATES"], ...mail });
    },
    dates: {
      tomorrow: ymd(dayAt(1)),
      billDue: ymd(billDue),
      grandmaArrives: ymd(grandma),
      potluck: ymd(dayAt(DAYS.potluck)),
      pianoBefore: ymd(dayAt(DAYS.pianoBefore)),
      pianoAfter: ymd(dayAt(DAYS.pianoAfter)),
    },
    reset() {
      sent.length = 0;
      labels.clear();
      calls.length = 0;
      faults = [];
      events = calendar();
      mails = inbox(billDue, grandma);
    },
    stop: () => server.stop(true),
  };
  state.reset();

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/exa/mcp") return exa(await req.json() as { params?: { name?: string; arguments?: Record<string, unknown> } });
      if (url.pathname === "/o/oauth2/v2/auth") {
        const back = new URL(url.searchParams.get("redirect_uri") ?? "");
        back.searchParams.set("code", `bench-code-${(url.searchParams.get("scope") ?? "").replaceAll(" ", "+")}`);
        back.searchParams.set("state", url.searchParams.get("state") ?? "");
        return Response.redirect(back.toString(), 302);
      }
      if (url.pathname === "/token" && req.method === "POST") {
        const form = new URLSearchParams(await req.text());
        const code = form.get("code") ?? "";
        const scope = code.startsWith("bench-code-") ? code.slice("bench-code-".length).replaceAll("+", " ") : undefined;
        return Response.json({ access_token: `bench-access-${++counter}`, refresh_token: "bench-refresh", expires_in: 3600, ...(scope ? { scope } : {}) });
      }
      if (!req.headers.get("authorization")?.startsWith("Bearer bench-access-")) {
        return Response.json({ error: { code: 401, message: "Invalid Credentials" } }, { status: 401 });
      }
      const service = url.pathname.startsWith("/gmail/v1/users/me") ? "gmail" : url.pathname.startsWith("/calendar/v3") ? "calendar" : null;
      if (!service) return notFound();
      const path = url.pathname.slice(service === "gmail" ? "/gmail/v1/users/me".length : "/calendar/v3".length);
      const write = req.method !== "GET";
      const eventId = service === "calendar" ? /\/events\/([^/]+)$/.exec(path)?.[1] : undefined;
      const call: FakeCall = { at: Date.now(), service, method: req.method, path, write, ...(eventId ? { eventId: decodeURIComponent(eventId) } : {}) };
      calls.push(call);
      const fault = faults.find((rule) => rule.service === service && (rule.kind === "error" || write) && rule.times !== 0);
      if (fault) {
        call.fault = fault.kind;
        if (fault.times !== undefined) fault.times--;
        if (fault.kind === "error") return Response.json({ error: { code: 503, message: "Backend Error" } }, { status: 503 });
        // A dropped change answers from a copy, so the fake keeps nothing.
        if (service === "calendar") return calendarApi(req, url, path, EMAIL, structuredClone(events), () => ++counter);
        return gmail(req, url, path, true);
      }
      if (service === "gmail") return gmail(req, url, path);
      return calendarApi(req, url, path, EMAIL, events, () => ++counter);
    },
  });
  state.url = `http://127.0.0.1:${server.port}`;
  state.exaEndpoint = `${state.url}/exa/mcp`;

  function gmailMessage(mail: Mail) {
    const date = dayAt(-mail.daysAgo, 9, 30);
    return {
      id: mail.id,
      threadId: `thread-${mail.id}`,
      labelIds: labels.get(mail.id) ?? mail.labels,
      snippet: mail.body.replace(/\s+/g, " ").slice(0, 120),
      internalDate: String(date.getTime()),
      payload: {
        mimeType: "text/plain",
        headers: [
          { name: "From", value: mail.from },
          { name: "To", value: EMAIL },
          { name: "Subject", value: mail.subject },
          { name: "Date", value: date.toUTCString() },
          { name: "Message-ID", value: `<${mail.id}@mail.example>` },
        ],
        body: { data: Buffer.from(mail.body).toString("base64url"), size: mail.body.length },
      },
    };
  }

  async function gmail(req: Request, url: URL, path: string, dropWrites = false): Promise<Response> {
    if (path === "/profile") return Response.json({ emailAddress: EMAIL, historyId: "1" });
    if (path === "/labels") {
      return Response.json({ labels: ["INBOX", "UNREAD", "STARRED", "IMPORTANT", "SENT", "DRAFT", "CATEGORY_PERSONAL", "CATEGORY_UPDATES", "CATEGORY_PROMOTIONS"].map((id) => ({ id, name: id, type: "system" })) });
    }
    if (path === "/messages" && req.method === "GET") {
      const query = url.searchParams.get("q") ?? "";
      const wanted = url.searchParams.getAll("labelIds");
      const found = mails
        .filter((mail) => matchesQuery(mail, query))
        .filter((mail) => wanted.every((label) => (labels.get(mail.id) ?? mail.labels).includes(label)))
        .sort((a, b) => a.daysAgo - b.daysAgo)
        .slice(0, Number(url.searchParams.get("maxResults") ?? 10));
      return Response.json({ messages: found.map((mail) => ({ id: mail.id, threadId: `thread-${mail.id}` })), resultSizeEstimate: found.length });
    }
    const message = path.match(/^\/messages\/([^/]+)$/);
    if (message && req.method === "GET") {
      const mail = mails.find((item) => item.id === decodeURIComponent(message[1]!));
      return mail ? Response.json(gmailMessage(mail)) : notFound();
    }
    const thread = path.match(/^\/threads\/([^/]+)$/);
    if (thread) {
      const mail = mails.find((item) => `thread-${item.id}` === decodeURIComponent(thread[1]!));
      return mail ? Response.json({ id: `thread-${mail.id}`, messages: [gmailMessage(mail)] }) : notFound();
    }
    const modify = path.match(/^\/messages\/([^/]+)\/modify$/);
    if (path === "/messages/batchModify" || modify) {
      const body = await req.json() as { ids?: string[]; addLabelIds?: string[]; removeLabelIds?: string[] };
      for (const id of modify ? [decodeURIComponent(modify[1]!)] : body.ids ?? []) {
        const mail = mails.find((item) => item.id === id);
        if (!mail) continue;
        const current = new Set(labels.get(id) ?? mail.labels);
        for (const label of body.addLabelIds ?? []) current.add(label);
        for (const label of body.removeLabelIds ?? []) current.delete(label);
        if (!dropWrites) labels.set(id, [...current]);
      }
      return path === "/messages/batchModify" ? new Response(null, { status: 204 }) : Response.json({ id: modify![1] });
    }
    if ((path === "/messages/send" || path === "/drafts") && req.method === "POST") {
      const body = await req.json() as { raw?: string; message?: { raw?: string } };
      const raw = body.raw ?? body.message?.raw ?? "";
      if (!dropWrites) sent.push({ kind: path === "/drafts" ? "draft" : "sent", ...parseRaw(raw) });
      const id = `sent-${++counter}`;
      return Response.json(path === "/drafts" ? { id: `draft-${counter}`, message: { id, threadId: id } } : { id, threadId: id });
    }
    return notFound();
  }

  return state;
}

/**
 * Google Calendar's calendar list and events, for the path after /calendar/v3. The verify
 * skill's fake Google uses it too.
 */
export async function calendarApi(req: Request, url: URL, path: string, email: string, events: CalendarEvent[], nextId: () => number): Promise<Response> {
  const calendars = [
    { id: email, summary: email, primary: true, accessRole: "owner", timeZone },
    { id: "family@group.calendar.google.com", summary: "Family", accessRole: "writer", timeZone },
  ];
  const calendarFor = (id: string) => calendars.find((entry) => entry.id === (id === "primary" ? email : id)) ?? null;
  if (path === "/users/me/calendarList") return Response.json({ items: calendars });
  const listEntry = path.match(/^\/users\/me\/calendarList\/([^/]+)$/);
  if (listEntry) {
    const entry = calendarFor(decodeURIComponent(listEntry[1]!));
    return entry ? Response.json(entry) : notFound();
  }
  const single = path.match(/^\/calendars\/([^/]+)$/);
  if (single) {
    const entry = calendarFor(decodeURIComponent(single[1]!));
    return entry ? Response.json({ id: entry.id, summary: entry.summary, timeZone }) : notFound();
  }
  const match = path.match(/^\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/);
  const cal = match ? calendarFor(decodeURIComponent(match[1]!)) : null;
  if (!match || !cal) return notFound();
  const eventId = match[2] ? decodeURIComponent(match[2]) : null;
  // Like Google's, the etag changes with the event, and a write with an old one fails.
  const etagOf = ({ calendarId: _calendarId, ...rest }: Record<string, unknown>) => `"${Bun.hash(JSON.stringify(rest)).toString(36)}"`;
  const publicEvent = ({ calendarId: _calendarId, ...rest }: CalendarEvent) => ({ ...rest, etag: etagOf(rest), htmlLink: `https://calendar.example.test/event/${rest.id}` });
  if (!eventId && req.method === "GET") {
    const min = Date.parse(url.searchParams.get("timeMin") ?? "") || -Infinity;
    const max = Date.parse(url.searchParams.get("timeMax") ?? "") || Infinity;
    const q = url.searchParams.get("q")?.toLowerCase();
    const items = events
      .filter((event) => event.calendarId === cal.id)
      .filter((event) => startOf(event) >= min && startOf(event) < max)
      .filter((event) => !q || JSON.stringify(event).toLowerCase().includes(q))
      .sort((a, b) => startOf(a) - startOf(b))
      .map(publicEvent);
    return Response.json({ kind: "calendar#events", timeZone, items });
  }
  if (!eventId && req.method === "POST") {
    const created: CalendarEvent = { ...(await req.json() as Record<string, unknown>), id: `evt-new-${nextId()}`, calendarId: cal.id, status: "confirmed" };
    events.push(created);
    return Response.json(publicEvent(created));
  }
  const index = events.findIndex((event) => event.calendarId === cal.id && event.id === eventId);
  if (index < 0) return notFound();
  if (req.method === "GET") return Response.json(publicEvent(events[index]!));
  const ifMatch = req.headers.get("if-match");
  if (ifMatch && ifMatch !== "*" && ifMatch !== etagOf(events[index]!)) {
    return Response.json({ error: { code: 412, message: "Precondition Failed" } }, { status: 412 });
  }
  if (req.method === "PATCH" || req.method === "PUT") {
    events[index] = { ...events[index]!, ...(await req.json() as Record<string, unknown>) };
    return Response.json(publicEvent(events[index]!));
  }
  if (req.method === "DELETE") {
    events.splice(index, 1);
    return new Response(null, { status: 204 });
  }
  return notFound();
}

/**
 * A small part of Gmail's search: words and quoted phrases that must all match, `OR`, `{a b}`
 * for any of them, `(a b)` for a group, `-` to exclude, and from:, to:, subject:, is:, in:,
 * label:, and category:. Date filters match every message.
 */
function matchesQuery(mail: Mail, query: string): boolean {
  const text = `${mail.from}\n${mail.subject}\n${mail.body}`.toLowerCase();
  const tokens = query.match(/-?[\w.]+:"[^"]*"|-?"[^"]*"|[{}()]|[^\s{}()]+/g) ?? [];
  let at = 0;
  // A list of items that must all match, up to the closing token.
  const all = (close?: string): boolean => {
    let result = true;
    while (at < tokens.length && tokens[at] !== close) result = item() && result;
    if (close) at++;
    return result;
  };
  // One unit, or several joined by OR.
  const item = (): boolean => {
    let result = unit();
    while (tokens[at] === "OR" || tokens[at] === "|") {
      at++;
      result = unit() || result;
    }
    return result;
  };
  const unit = (): boolean => {
    const token = tokens[at++];
    if (token === undefined) return true;
    if (token === "(") return all(")");
    if (token === "{") {
      let any = false;
      while (at < tokens.length && tokens[at] !== "}") any = item() || any;
      at++;
      return any;
    }
    if (token === ")" || token === "}") return true;
    return termMatches(mail, text, token.toLowerCase());
  };
  return all();
}

function termMatches(mail: Mail, text: string, raw: string): boolean {
  const negated = raw.startsWith("-");
  const term = negated ? raw.slice(1) : raw;
  const [field, value = ""] = /^[a-z_]+:/.test(term) ? term.split(/:(.*)/s) as [string, string] : ["", term];
  // A quoted phrase must appear as written. Otherwise each word must appear somewhere.
  const has = (haystack: string, needle: string) => {
    const lower = haystack.toLowerCase().replace(/\s+/g, " ");
    if (/^".*"$/.test(needle)) return lower.includes(needle.slice(1, -1).trim());
    return needle.split(/\s+/).every((word) => lower.includes(word));
  };
  let result: boolean;
  switch (field) {
    case "from": result = has(mail.from, value); break;
    case "to": result = has("owner@example.test", value); break;
    case "subject": result = has(mail.subject, value); break;
    case "is": result = value === "unread" ? mail.labels.includes("UNREAD") : value === "read" ? !mail.labels.includes("UNREAD") : true; break;
    case "in": case "label": case "category": {
      // Gmail's Primary tab holds personal mail. A label that the fake does not know matches everything.
      const known: Record<string, string> = { primary: "CATEGORY_PERSONAL", personal: "CATEGORY_PERSONAL", updates: "CATEGORY_UPDATES", promotions: "CATEGORY_PROMOTIONS", unread: "UNREAD", starred: "STARRED" };
      const label = known[value];
      result = label ? mail.labels.includes(label) : true;
      break;
    }
    case "newer_than": case "older_than": case "after": case "before": case "has": result = true; break;
    default: result = has(text, value);
  }
  return negated ? !result : result;
}

function parseRaw(raw: string): { to: string; subject: string; body: string } {
  const text = Buffer.from(raw, "base64url").toString("utf8");
  const split = text.indexOf("\r\n\r\n");
  const head = split >= 0 ? text.slice(0, split) : text;
  const body = split >= 0 ? text.slice(split + 4) : "";
  const header = (name: string) => head.split("\r\n").find((line) => line.toLowerCase().startsWith(`${name}:`))?.slice(name.length + 1).trim() ?? "";
  const subject = header("subject").replace(/=\?utf-8\?b\?([^?]*)\?=/gi, (_, data: string) => Buffer.from(data, "base64").toString("utf8"));
  return { to: header("to"), subject, body: body.replaceAll("\r\n", "\n") };
}

function exa(request: { params?: { name?: string; arguments?: Record<string, unknown> } }): Response {
  const name = request.params?.name;
  const args = request.params?.arguments ?? {};
  let text: string;
  if (name === "web_search_exa") {
    const words = String(args.query ?? "").toLowerCase().split(/\W+/).filter((word) => word.length > 2);
    const ranked = PAGES
      .map((page) => ({ page, score: words.filter((word) => `${page.title} ${page.text}`.toLowerCase().includes(word)).length }))
      .filter((match) => match.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, Number(args.numResults ?? 5));
    text = ranked.length === 0 ? "No results found." : ranked.map(({ page }) => `Title: ${page.title}\nURL: ${page.url}\nText: ${page.text}`).join("\n\n");
  } else if (name === "web_fetch_exa") {
    const urls = Array.isArray(args.urls) ? args.urls.map(String) : [];
    text = urls.map((address) => {
      const page = PAGES.find((item) => item.url === address.replace(/\/$/, ""));
      return page ? `Title: ${page.title}\nURL: ${page.url}\nText: ${page.text}` : `URL: ${address}\nError: The page could not be read.`;
    }).join("\n\n");
  } else {
    return Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32601, message: "Unknown tool" } });
  }
  return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } });
}

function startOf(event: CalendarEvent): number {
  return Date.parse(event.start?.dateTime ?? `${event.start?.date}T00:00:00`);
}

function notFound(): Response {
  return Response.json({ error: { code: 404, message: "Not Found" } }, { status: 404 });
}
