import { describe, expect, test } from "bun:test";
import { LITTLE_FACES, LITTLE_SHAPES } from "@skishes/protocol";
import type { AvatarState } from "../src/avatar/engine.ts";
import { LITTLE_FACE_LABELS, LITTLE_SHAPE_INFO, littleColors, littleMood, littleSvg } from "../src/avatar/little.ts";

describe("Little Skishes", () => {
  test("map every avatar state to one of the six looks", () => {
    const cases: [AvatarState, string][] = [
      ["idle", "idle"],
      ["listening", "idle"],
      ["ack", "idle"],
      ["error", "idle"],
      ["thinking", "think"],
      ["working", "work"],
      ["waiting", "work"],
      ["speaking", "work"],
      ["question", "wait"],
      ["blocked", "wait"],
      ["done", "happy"],
      ["filed", "happy"],
      ["sending", "happy"],
      ["receiving", "happy"],
      ["scheduled", "happy"],
      ["asleep", "sleep"],
    ];
    for (const [state, mood] of cases) expect(littleMood(state), state).toBe(mood);
  });

  test("flip the eyes from white to dark as the body gets lighter", () => {
    expect(littleColors("#1b1b1a").eye).toBe("#ffffff");
    expect(littleColors("rose").eye).toBe("#ffffff");
    expect(littleColors("coral").eye).toBe("#131313");
    expect(littleColors("amber").eye).toBe("rgba(0,0,0,.72)");
    expect(littleColors("#ffffff").eye).toBe("rgba(0,0,0,.72)");
  });

  test("give Ink the page color for its eyes, so it follows the theme", () => {
    expect(littleColors("ink")).toEqual({ fill: "var(--text)", eye: "var(--bg)" });
  });

  test("fill a glow with one flat color", () => {
    expect(littleColors("lagoon").fill).toMatch(/^#[0-9a-f]{6}$/);
  });

  test("label every shape and face", () => {
    for (const shape of LITTLE_SHAPES) expect(LITTLE_SHAPE_INFO[shape].label.length).toBeGreaterThan(0);
    for (const face of LITTLE_FACES) expect(LITTLE_FACE_LABELS[face].length).toBeGreaterThan(0);
  });

  test("draw pill eyes awake and curved eyes when happy or asleep", () => {
    const awake = littleSvg({}, "idle");
    expect(awake.match(/<rect /g)?.length).toBe(3); // the squircle and two eyes
    expect(awake).toContain('class="lsk-lids"');
    const happy = littleSvg({ shape: "circle" }, "happy");
    expect(happy.match(/q5 -10 10 0/g)?.length).toBe(2);
    expect(littleSvg({ shape: "circle" }, "sleep").match(/q5 8 10 0/g)?.length).toBe(2);
  });

  test("add a smile or cheeks only with those faces", () => {
    expect(littleSvg({}, "idle")).not.toContain("#ff5576");
    expect(littleSvg({ face: "cheeks" }, "idle")).toContain("#ff5576");
    expect(littleSvg({ face: "smile" }, "idle")).toContain("q6 7 12 0");
  });

  test("use no filters, gradients, or outside images", () => {
    for (const shape of LITTLE_SHAPES) {
      for (const face of LITTLE_FACES) {
        const svg = littleSvg({ shape, face }, "think");
        expect(svg).not.toMatch(/filter|Gradient|<image|href|url\(/);
      }
    }
  });
});
