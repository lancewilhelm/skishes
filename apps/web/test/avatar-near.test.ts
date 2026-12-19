import { describe, expect, test } from "bun:test";
import { FACES_POINTER } from "../src/avatar/engine.ts";
import { NEAR_REACH, nearPull } from "../src/avatar/near.ts";

const strength = ({ x, y }: { x: number; y: number }) => Math.hypot(x, y);

describe("facing a nearby pointer", () => {
  test("points at the pointer from every side", () => {
    expect(nearPull(30, 0, 37)).toEqual({ x: 1, y: 0 });
    expect(nearPull(-30, 0, 37).x).toBe(-1);
    const diagonal = nearPull(20, 20, 37);
    expect(diagonal.x).toBeCloseTo(diagonal.y);
    expect(strength(diagonal)).toBeLessThanOrEqual(1.0001);
  });

  test("ignores a pointer beyond its reach, measured from the avatar's edge", () => {
    for (const size of [16, 37, 120]) {
      expect(strength(nearPull(size / 2 + NEAR_REACH + 1, 0, size))).toBe(0);
      expect(strength(nearPull(size / 2 + NEAR_REACH - 8, 0, size))).toBeGreaterThan(0);
    }
  });

  test("fades out with distance, and over the avatar's middle", () => {
    const at = (dx: number) => strength(nearPull(dx, 0, 37));
    expect(at(60)).toBeLessThan(at(50));
    expect(at(50)).toBeLessThan(at(30));
    expect(at(4)).toBeLessThan(at(12));
    expect(at(0)).toBe(0);
  });

  test("an avatar that is not laid out gets no pull", () => {
    expect(strength(nearPull(5, 5, 0))).toBe(0);
  });

  test("only calm, awake states face the pointer", () => {
    expect([...FACES_POINTER].sort()).toEqual(["idle", "listening"]);
  });
});
