import { expect, test } from "bun:test";
import { siteDomain } from "../src/index.ts";

test("a web address names the registered domain, so a subdomain cannot carry text out", () => {
  expect(siteDomain("https://github.com/oven-sh/bun")).toBe("github.com");
  expect(siteDomain("https://my-secret-text.docs.example.com/a?b=c")).toBe("example.com");
  expect(siteDomain("http://www.bbc.co.uk/news")).toBe("bbc.co.uk");
  expect(siteDomain("https://Example.COM./")).toBe("example.com");
});

test("an address inside a network, or with a port or a password, names no site", () => {
  for (const address of [
    "http://127.0.0.1/", "https://192.168.1.4/", "http://[::1]/", "http://localhost/", "https://nas.local/", "https://box.tail1234.ts.net/",
    "https://example.com:8443/", "https://user:pass@example.com/", "mailto:a@example.com", "/settings/skills", "javascript:alert(1)", "https://co.uk/",
  ]) expect(siteDomain(address)).toBeNull();
});
