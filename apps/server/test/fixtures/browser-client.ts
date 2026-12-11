import { SkishesClient } from "@skishes/protocol";

/** Lightweight cookie-jar fetch wrapper for testing HttpOnly browser sessions. */
export function browserClient(baseUrl: string): { client: SkishesClient; cookies: Map<string, string> } {
  const cookies = new Map<string, string>();
  const fetchWithCookies = async (input: string, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    if (cookies.size > 0) {
      headers.set(
        "cookie",
        [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; "),
      );
    }
    const res = await fetch(input, { ...init, headers });
    const setCookies =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : res.headers.get("set-cookie")
          ? [res.headers.get("set-cookie")!]
          : [];
    for (const raw of setCookies) {
      const first = raw.split(";")[0] ?? "";
      const eq = first.indexOf("=");
      if (eq === -1) continue;
      const name = first.slice(0, eq).trim();
      const val = first.slice(eq + 1).trim();
      if (!val || /Max-Age=0/i.test(raw)) cookies.delete(name);
      else cookies.set(name, val);
    }
    return res;
  };
  return { client: new SkishesClient(baseUrl, fetchWithCookies), cookies };
}
