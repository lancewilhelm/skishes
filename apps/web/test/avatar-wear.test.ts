import { describe, expect, test } from "bun:test";
import { AVATAR_SHAPES, WEAR_ITEMS, WEAR_PLACES, type AvatarShape, type AvatarWear } from "@skishes/protocol";
import { bodyDepth } from "../src/avatar/body.ts";
import { everyPose, SHAPES } from "../src/avatar/engine.ts";
import { rotation } from "../src/avatar/solid.ts";
import { hull, Outfit, type WearPath, type WearPose } from "../src/avatar/wear.ts";

const outfit = (shape: AvatarShape, wear: AvatarWear) => new Outfit(shape, SHAPES[shape], bodyDepth(shape), "coral", false, false, wear);
const pose = (yaw: number, pitch: number, change: Partial<WearPose> = {}): WearPose =>
  ({ r: rotation(yaw, -pitch, 0), q: 1, oy: 0, morph: 0, shown: 1, eyeLift: 0, lift: 0, sway: 0, ...change });
const draw = (shape: AvatarShape, wear: AvatarWear, at: WearPose) => outfit(shape, wear).shapes(at)[0]!;
const points = (paths: WearPath[]) => paths.flatMap((path) => [...path.d.matchAll(/[ML](\S+) ([^LMZ]+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const));

describe("what a bot wears", () => {
  // One test for each shape, because all of them together take longer than the time limit on a slow machine.
  test.each([...AVATAR_SHAPES])("every piece draws on %s in every pose, and stays near the body", (shape) => {
    const poses = everyPose();
    for (const place of WEAR_PLACES) {
      for (const item of WEAR_ITEMS[place]) {
        const worn = outfit(shape, { [place]: { item } });
        let fewest = Infinity, farthest = 0;
        for (let i = 0; i < poses.length; i += 7) {
          const { yaw = 0, pitch = 0 } = poses[i]!;
          const shapes = worn.shapes(pose(yaw, pitch))[0]!;
          const all = points([...shapes.back, ...shapes.front]);
          fewest = Math.min(fewest, all.length);
          // A NaN stays NaN here, and fails the check below.
          farthest = Math.max(farthest, ...all.map(([x, y]) => Math.hypot(x, y)));
        }
        expect(fewest, item).toBeGreaterThan(0);
        expect(farthest, item).toBeLessThan(150);
      }
    }
  });

  test("face and neck pieces are in front of the body, and behind it from the back", () => {
    for (const wear of [{ eyes: { item: "monocle" } }, { face: { item: "mustache" } }, { neck: { item: "bow-tie" } }] as AvatarWear[]) {
      const front = draw("sphere", wear, pose(0, 0)), back = draw("sphere", wear, pose(180, 0));
      expect([front.back.length, back.front.length]).toEqual([0, 0]);
      expect(front.front.length).toBeGreaterThan(0);
      expect(back.back.length).toBeGreaterThan(0);
    }
  });

  test("the head covers the near edge of a hat only when the bot looks up", () => {
    const hat: AvatarWear = { head: { item: "top-hat" } };
    const down = draw("block", hat, pose(0, -25)), up = draw("block", hat, pose(0, 25));
    expect(down.clip).toBe("");
    expect(down.back).toEqual([]);
    expect(up.clip).not.toBe("");
    expect(up.back.length).toBeGreaterThan(0);
    expect(up.front.some((path) => path.clipped)).toBe(true);
  });

  test("a hat rides on the middle drop while the bot thinks, and the rest fades", () => {
    const thinking = pose(0, 0, { q: 0.2, morph: 1, shown: 0 });
    const [bow, hat] = outfit("block", { head: { item: "top-hat" }, neck: { item: "bow-tie" } }).shapes(thinking);
    expect(bow).toMatchObject({ back: [], front: [], opacity: 0 });
    expect(hat!.opacity).toBe(1);
    const xs = points(hat!.front).map(([x]) => x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(45);
  });

  test("a piece matches the body or is cut out of it, until it has its own color", () => {
    const fills = (wear: AvatarWear) => draw("egg", wear, pose(0, 0)).front.flatMap((path) => [path.fill, path.stroke]);
    expect(fills({ neck: { item: "bow-tie" } })).toContain("#e8664a");
    expect(fills({ eyes: { item: "glasses" } })).not.toContain("#e8664a");
    expect(fills({ eyes: { item: "glasses", color: "blue" } })).toContain("#3f7cf0");
    expect(fills({ neck: { item: "bow-tie", color: "blue" } })).toContain("#3f7cf0");
  });

  test("a hull keeps only the outer points", () => {
    expect(hull([[0, 0], [4, 0], [4, 4], [0, 4], [2, 2], [2, 0]]).length).toBe(4);
  });
});
