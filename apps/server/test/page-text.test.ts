import { describe, expect, test } from "bun:test";
import { cleanMarkdown, extractText } from "../src/web/page-text.ts";

const story = "The jukebox plays a record when someone drops a coin into the slot. ";
const html = (body: string) => `<!doctype html><html><head><title>Jukeboxes</title></head><body>${body}</body></html>`;

describe("the Markdown of a page", () => {
  const prose = story.repeat(5);

  test("loses menus and copyright lines at its edges, and links that lead nowhere", async () => {
    const { markdown } = await extractText(html(`
      <ul><li><a href="/a">Home</a></li><li><a href="/b">About</a></li><li><a href="/c">Shop</a></li></ul>
      <h1>Jukeboxes</h1><p>${prose} See <a href="guide.html">the guide</a>, <a href="#notes">the notes</a>, and <a href="#">the top</a>.</p>
      <h2 id="h">History<a href="#h">¶</a></h2><p>${prose}</p>
      <p><a href="/x">Privacy</a> | <a href="/y">Terms</a> | <a href="/z">Cookies</a></p>
      <p>Copyright © 2026 Jukes Inc. All rights reserved.</p>`), "https://a.example/dir/page");
    expect(markdown).toContain("[the guide](https://a.example/dir/guide.html), the notes, and the top.");
    expect(markdown).not.toMatch(/Privacy|Copyright|¶|\]\(#/);
    expect(markdown.endsWith(story.trim())).toBe(true);
  });

  test("keeps a picture's description as text, without its address", async () => {
    const { markdown } = await extractText(html(`<article><p>${prose}</p><p><img src="/i.png" alt="A red jukebox in a diner"></p><p><img src="/j.png" alt="photo.jpg"></p><p>${prose}</p></article>`), "https://a.example/");
    expect(markdown).toContain("(Image: A red jukebox in a diner)");
    expect(markdown).not.toMatch(/i\.png|j\.png|photo\.jpg/);
  });

  test("keeps a page that is only links as it is", () => {
    expect(cleanMarkdown("[One](https://a.example/1)\n\n[Two](https://a.example/2)")).toBe("[One](https://a.example/1)\n\n[Two](https://a.example/2)");
    expect(cleanMarkdown(`- [Home](/)\n- [About](/about)\n\n${prose}\n\n© 2026 Jukes`)).toBe(prose.trim());
  });
});
