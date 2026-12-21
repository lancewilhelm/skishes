import { bodyExtent } from "../src/avatar/body.ts";
import { describe, expect, test } from "bun:test";
import { AVATAR_SHAPES, PALETTES } from "@skishes/protocol";
import { everyPose, poseReach, Player, SHAPES, viewBoxFor } from "../src/avatar/engine.ts";
import { flatFill, gummyTones } from "../src/avatar/palette.ts";
import { PALETTE_COLORS } from "../src/brand.ts";
import { buildSolid, ellipsoidOutline, flattenPath, highlightBar, inset, resample, rotation, roundedRect, sidePath, solidExtent } from "../src/avatar/solid.ts";

describe("bot avatar engine", () => {
  test("Disk turns edge-on while Drop keeps its round base", () => {
    expect(SHAPES.coin.label).toBe("Disk");
    expect(bodyExtent("coin", SHAPES.coin, 90, 0, 0).x).toBeLessThan(20);
    const front = bodyExtent("drop", SHAPES.drop, 0, 0, 0);
    expect(bodyExtent("drop", SHAPES.drop, 90, 0, 0)).toEqual(front);
    const above = bodyExtent("drop", SHAPES.drop, 0, 90, 0);
    expect(above.bottom - above.top).toBeCloseTo(2 * front.x);
  });

  test("Flat draws a single solid color even for a custom glow", () => {
    expect(flatFill("ink")).toBe("var(--text)");
    expect(flatFill("#123456")).toBe("#123456");
    expect(flatFill("glow:#ff5a8a:#7b5cff")).toBe("#bd5bc5");
    expect(flatFill("glow:#ff5a8a:#ffd83a:#7b5cff")).toBe("#ffd83a");
  });

  test("gummy preserves glow stops and gives solid colors a lighter rim", () => {
    expect(gummyTones("glow:#ff0000:#224466:#00ff00").face).toEqual(["#ff0000", "#224466", "#00ff00"]);
    expect(gummyTones("ink").rim).toContain("var(--text)");
    for (const color of ["mint", "#000000", "#ffffff"] as const) {
      const tones = gummyTones(color);
      for (const value of [...tones.face, tones.rim, tones.eye]) expect(value).toMatch(/^#[0-9a-f]{6}$/);
      expect(tones.rim).not.toBe(tones.face[2]);
    }
  });

  test("both styles fit both extremes of the spring for every shape and pose", () => {
    const poses = everyPose();
    expect(poses.length).toBeGreaterThan(100);
    for (const shape of AVATAR_SHAPES) {
      for (const compact of [true, false]) {
        const half = -Number(viewBoxFor(shape, compact).split(" ")[0]);
        for (const stretch of [-0.06, 0.06]) {
          const worst = Math.max(...poses.map((pose) => poseReach(shape, pose, compact, stretch * (compact ? 0.3 : 1))));
          expect(worst).toBeLessThanOrEqual(half);
        }
      }
    }
  });

  test("working scans across nods and waiting returns to center after a tilt", () => {
    const player = new Player(false);
    const audio = { amp: 0, mic: 0 };
    player.set("working", 0);
    const start = player.target(0, audio);
    expect(player.target(320, audio).pitch).toBeLessThan(start.pitch);
    expect(player.target(700, audio).yaw).toBeGreaterThan(0);
    expect(player.target(1800, audio).yaw).toBeLessThan(0);
    expect(player.target(2100, audio).yaw).toBeLessThan(0);

    player.set("waiting", 3000);
    expect(player.target(3000, audio).roll).toBe(0);
    expect(player.target(5200, audio).roll).toBeGreaterThan(0);
    expect(player.target(7100, audio).roll).toBe(0);
  });

  test("a nod that is playing changes where it leads without starting again", () => {
    const player = new Player(false);
    const audio = { amp: 0, mic: 0 };
    player.set("ack", 1, "thinking");
    player.target(500, audio);
    player.lead("working");
    player.target(900, audio);
    player.target(950, audio);
    expect(player.state).toBe("working");
  });

  test("plays a one-shot state once, then moves on to the next", () => {
    const player = new Player(false);
    const audio = { amp: 0, mic: 0 };
    player.set("done", 0);
    player.target(0, audio);
    player.target(1600, audio);
    expect(player.state).toBe("done");
    player.target(3300, audio);
    expect(player.state).toBe("idle");
  });

  test("a nod can lead into any busy state", () => {
    const player = new Player(false);
    const audio = { amp: 0, mic: 0 };
    player.set("ack", 0, "working");
    player.target(900, audio);
    player.target(950, audio);
    expect(player.state).toBe("working");
  });
});

describe("avatar solids", () => {
  const block = buildSolid(roundedRect(120, 120, 36), 36, 24);

  test("flattens and resamples an outline evenly", () => {
    const square = flattenPath("M-50 -50 H50 L50 50 L-50 50 Z");
    expect(square).toEqual([[-50, -50], [50, -50], [50, 50], [-50, 50]]);
    const points = resample(square, 40);
    expect(points.length).toBe(40);
    const steps = points.map((p, i) => Math.hypot(points[(i + 1) % 40]![0] - p[0], points[(i + 1) % 40]![1] - p[1]));
    expect(Math.max(...steps) - Math.min(...steps)).toBeLessThan(0.01);
  });

  test("moves an outline inward, and drops corners that are tighter than the inset", () => {
    const circle = resample(roundedRect(100, 100, 50), 120);
    for (const [x, y] of inset(circle, 10)) expect(Math.hypot(x, y)).toBeCloseTo(40, 0);
    const tight = resample(flattenPath(SHAPES.spark.type === "prism" && "outline" in SHAPES.spark ? SHAPES.spark.outline : ""), 240);
    const inner = inset(tight, 14);
    expect(inner.length).toBeGreaterThan(20);
    expect(inner.length).toBeLessThan(tight.length);
    for (const [x, y] of inner) {
      const nearest = Math.min(...tight.map(([px, py]) => Math.hypot(px - x, py - y)));
      expect(nearest).toBeGreaterThan(13.6);
    }
  });

  test("slices a body from back to front, widest in the middle", () => {
    const depths = block.slices.map((slice) => slice.z);
    expect(depths).toEqual([...depths].sort((a, b) => a - b));
    expect(depths[0]).toBeCloseTo(-depths.at(-1)!, 5);
    const width = (points: Float32Array) => Math.max(...points.filter((_, i) => i % 2 === 0));
    const middle = block.slices[Math.floor(block.slices.length / 2)]!;
    expect(width(middle.points)).toBeCloseTo(60, 0);
    expect(width(block.slices[0]!.points)).toBeLessThan(45);
  });

  test("a body seen from the side is as wide as it is deep", () => {
    expect(solidExtent(block, rotation(0, 0, 0)).x).toBeCloseTo(60, 0);
    const side = solidExtent(block, rotation(90, 0, 0));
    expect(side.x).toBeGreaterThan(34);
    expect(side.x).toBeLessThan(36.5);
    expect(side.bottom).toBeCloseTo(60, 0);
  });

  test("fills the side only when the body is turned", () => {
    expect(sidePath(block, rotation(0, 0, 0))).toBe("");
    expect(sidePath(block, rotation(90, 0, 0))).toMatch(/^M.*Z$/);
    const notched = buildSolid(roundedRect(120, 120, 36), 36, 24, true);
    expect(sidePath(notched, rotation(30, 0, 0))).toBe("");
    expect(sidePath(notched, rotation(80, 0, 0))).not.toBe("");
  });

  test("a turned ellipsoid keeps an elliptical outline", () => {
    expect(ellipsoidOutline(64, 64, 64, rotation(40, 25, 10))).toMatchObject({ rx: expect.closeTo(64, 5), ry: expect.closeTo(64, 5) });
    const egg = ellipsoidOutline(56, 70, 56, rotation(0, 90, 0));
    expect(egg.rx).toBeCloseTo(56, 5);
    expect(egg.ry).toBeCloseTo(56, 5);
  });

  test("puts the highlight on the upper left of an outline", () => {
    const count = 72;
    const xs = new Float32Array(count), ys = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      xs[i] = 50 * Math.cos((i / count) * Math.PI * 2);
      ys[i] = 50 * Math.sin((i / count) * Math.PI * 2);
    }
    const bar = highlightBar(xs, ys, count, 0, 0, -166, -102, 0.8, -179)!;
    const points = [...bar.d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((match) => [Number(match[1]), Number(match[2])]);
    expect(points.length).toBeGreaterThan(8);
    for (const [x, y] of points) {
      expect(x).toBeLessThan(0);
      expect(y).toBeLessThan(0);
      expect(Math.hypot(x!, y!)).toBeCloseTo(40, 0);
    }
    expect(highlightBar(xs, ys, count, 0, 0, 200, 220, 0.8, 0)).toBeNull();
  });

  test("gives every color a face that is lighter above than below", () => {
    const luminance = (hex: string) => [1, 3, 5].reduce((sum, i) => sum + parseInt(hex.slice(i, i + 2), 16), 0);
    for (const color of ["coral", "amber", "green", "mint", "blue", "violet", "rose", "#3f7cf0"] as const) {
      const tones = gummyTones(color);
      expect(luminance(tones.face[0])).toBeGreaterThan(luminance(tones.face[2]));
      expect(luminance(tones.eye)).toBeLessThan(luminance(tones.face[2]));
    }
    // Ink stays dark in light mode and light in dark mode, whatever the palette's accent is.
    expect(gummyTones("ink").face[1]).toContain("var(--text)");
  });

  test("draws each glow from the colors of the app icon with the same name", () => {
    for (const palette of PALETTES) {
      const { a, b } = PALETTE_COLORS[palette];
      expect(gummyTones(palette).face).toEqual([a, expect.any(String), b]);
    }
  });

  test("draws a custom glow from its own colors, with its middle color when it has one", () => {
    expect(gummyTones("glow:#ff5a8a:#7b5cff").face).toEqual(["#ff5a8a", "#bd5bc5", "#7b5cff"]);
    expect(gummyTones("glow:#ff5a8a:#ffd83a:#7b5cff").face).toEqual(["#ff5a8a", "#ffd83a", "#7b5cff"]);
  });
});

describe("live gestures", () => {
  const silent = { amp: 0, mic: 0 };

  test("the sender leans right and the recipient turns left and nods", () => {
    const bot = new Player(true);
    bot.set("sending", 0);
    expect(bot.target(750, silent).yaw).toBeGreaterThan(25);
    bot.set("receiving", 0);
    const nod = bot.target(1254, silent);
    expect(nod.yaw).toBeLessThan(-25);
    expect(nod.pitch).toBeLessThan(-15);
  });

  test("a memory save closes the eyes briefly and a question holds the tilt", () => {
    const bot = new Player(true);
    bot.set("filed", 0);
    expect(bot.target(1005, silent).bl).toBeCloseTo(1);
    bot.set("question", 2000);
    expect(bot.target(62000, silent).roll).toBe(18);
  });

  test("the full clock stretch fits every shape at both sizes between keyframes", () => {
    const bot = new Player(false);
    bot.set("scheduled", 0);
    const poses = Array.from({ length: 145 }, (_, i) => bot.target(i * 16, silent));
    expect(Math.max(...poses.map((pose) => pose.sy))).toBeGreaterThan(0.15);
    for (const shape of AVATAR_SHAPES) {
      for (const compact of [true, false]) {
        const half = -Number(viewBoxFor(shape, compact).split(" ")[0]);
        const reach = poses.map((pose) => poseReach(shape, pose, compact, compact ? 0.018 : 0.06));
        expect(Math.max(...reach)).toBeLessThanOrEqual(half);
      }
    }
  });
});
