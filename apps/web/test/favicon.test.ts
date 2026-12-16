import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_PALETTE, faviconSvg, PALETTES } from "../src/brand.ts";

// Elements that Ardia refuses in a tab's SVG icon (crates/ardia-ui/src/primitives/favicon.rs).
const REFUSED = ["clipPath", "filter", "foreignObject", "marker", "mask", "pattern", "text", "textPath", "tspan", "use"];

describe("favicon", () => {
  test.each([...PALETTES])("%s draws with plain paths only", (palette) => {
    const svg = faviconSvg(palette);
    for (const name of REFUSED) expect(svg, name).not.toMatch(new RegExp(`<${name}[\\s/>]`));
    expect(svg).not.toContain("<!DOCTYPE");
    expect(svg).not.toMatch(/<g[^>]*\sopacity=/);
  });

  test("the file that index.html loads matches the default palette", () => {
    const file = readFileSync(join(import.meta.dir, "../public/icons/favicon.svg"), "utf8");
    expect(file).toBe(`${faviconSvg(DEFAULT_PALETTE)}\n`);
  });
});
