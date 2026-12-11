import { afterAll, describe, expect, test } from "bun:test";
import { JSDOM } from "jsdom";

// The renderer needs a browser DOM. Install one at the app's own origin before loading it.
const { window } = new JSDOM("", { url: "http://127.0.0.1:4280/" });
const globals = { window, document: window.document, DOMParser: window.DOMParser };
Object.assign(globalThis, globals);
afterAll(() => {
  for (const key of Object.keys(globals)) delete (globalThis as Record<string, unknown>)[key];
});

const { renderMarkdown } = await import("../src/markdown.ts");

function parse(html: string) {
  const doc = new window.DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  return doc.body;
}

/** Every URL in the output that a browser would fetch without the reader asking. */
function passiveUrls(html: string): string[] {
  const body = parse(html);
  const urls: string[] = [];
  for (const el of body.querySelectorAll("*")) {
    for (const attr of ["src", "srcset", "poster", "background"]) {
      const value = el.getAttribute(attr);
      if (value) urls.push(value);
    }
    const style = el.getAttribute("style");
    if (style?.includes("url(")) urls.push(style);
    if (el.tagName === "STYLE") urls.push(el.textContent ?? "");
  }
  return urls;
}

describe("renderMarkdown images", () => {
  test("an external Markdown image renders as a control to load it", () => {
    const html = renderMarkdown("Look: ![a chart](https://example.com/a.png)");
    expect(passiveUrls(html)).toEqual([]);
    const button = parse(html).querySelector("button");
    expect(button?.textContent).toBe("Load image from example.com");
    expect(button?.getAttribute("type")).toBe("button");
  });

  test("raw HTML images and other passive resources are not fetched", () => {
    const html = renderMarkdown(
      [
        '<img src="https://tracker.example/p.gif" srcset="https://tracker.example/2x.gif 2x">',
        '<img src="//tracker.example/scheme-relative.gif">',
        '<span style="background-image:url(https://tracker.example/bg.png)">x</span>',
        "<style>body{background:url(https://tracker.example/css.png)}</style>",
        '<table background="https://tracker.example/table.png"><tr><td>x</td></tr></table>',
        '<video poster="https://tracker.example/poster.png" src="https://tracker.example/v.mp4"></video>',
        '<audio src="https://tracker.example/a.mp3"></audio>',
        '<input type="image" src="https://tracker.example/input.png">',
      ].join("\n"),
    );
    expect(passiveUrls(html)).toEqual([]);
    const labels = [...parse(html).querySelectorAll("button")].map((b) => b.textContent);
    expect(labels).toEqual(["Load image from tracker.example", "Load image from tracker.example"]);
  });

  test("images that Skishes serves itself load normally", () => {
    const html = renderMarkdown(
      [
        "![upload](/api/attachments/abc/photo.png)",
        "![same origin](http://127.0.0.1:4280/api/attachments/def/chart.png)",
        "![inline](data:image/png;base64,iVBORw0KGgo=)",
      ].join("\n\n"),
    );
    expect(passiveUrls(html)).toEqual([
      "/api/attachments/abc/photo.png",
      "http://127.0.0.1:4280/api/attachments/def/chart.png",
      "data:image/png;base64,iVBORw0KGgo=",
    ]);
    expect(parse(html).querySelector("button")).toBeNull();
  });

  test("an external image the reader chose to load renders as an image", () => {
    const text = "![a](https://example.com/a.png) ![b](https://example.com/b.png)";
    const html = renderMarkdown(text, new Set(["https://example.com/a.png"]));
    expect(passiveUrls(html)).toEqual(["https://example.com/a.png"]);
    const img = parse(html).querySelector("img");
    expect(img?.getAttribute("alt")).toBe("a");
    expect(parse(html).querySelector("button")?.textContent).toBe("Load image from example.com");
  });
});

test("Markdown tables keep their headers and cells inside a scroll container", () => {
  const html = renderMarkdown([
    "| Stage | Details |",
    "| --- | --- |",
    "| Now | Ready to start |",
  ].join("\n"));
  const scrollContainer = parse(html).querySelector(".markdown-table-scroll");
  const table = scrollContainer?.querySelector("table");

  expect(table?.querySelector("th")?.textContent).toBe("Stage");
  expect(table?.querySelectorAll("td")[0]?.textContent).toBe("Now");
  expect(table?.querySelectorAll("td")[1]?.textContent).toBe("Ready to start");
});
