import { describe, expect, test } from "bun:test";
import { avatarGazeToward, isAvatarGaze, readAvatarGaze } from "@skishes/protocol";
import { describeGaze, lookWith, restWeight } from "../src/avatar/gaze.ts";

const length = ({ x, y }: { x: number; y: number }) => Math.hypot(x, y);

describe("where a resting avatar looks", () => {
  test("a point outside the disk comes in to its edge and stays on it", () => {
    for (const [x, y] of [[1, 1], [-3, 0.5], [0.71, 0.71], [0.999, -0.05]] as const) {
      const gaze = avatarGazeToward(x, y);
      expect(isAvatarGaze(gaze)).toBe(true);
      expect(length(gaze)).toBeGreaterThan(0.98);
      expect(Math.sign(gaze.x)).toBe(Math.sign(x));
    }
    expect(avatarGazeToward(0.123, -0.456)).toEqual({ x: 0.12, y: -0.45 });
    expect(avatarGazeToward(-0.001, 0)).toEqual({ x: 0, y: 0 });
  });

  test("a damaged saved value looks straight ahead", () => {
    for (const value of [undefined, null, "left", { x: 2, y: 0 }, { x: 0 }, [0.5, 0]]) {
      expect(readAvatarGaze(value)).toEqual({ x: 0, y: 0 });
    }
    expect(readAvatarGaze({ x: 0.5, y: -0.25, extra: true })).toEqual({ x: 0.5, y: -0.25 });
  });

  test("a nearby pointer takes over from the resting direction as it comes closer", () => {
    const rest = { x: -0.8, y: 0.3 };
    expect(lookWith({ x: 0, y: 0 }, rest)).toEqual(rest);
    expect(lookWith({ x: 1, y: 0 }, rest)).toEqual({ x: 1, y: 0 });
    const half = lookWith({ x: 0.5, y: 0 }, rest);
    expect(half.x).toBeCloseTo(0.1);
    expect(half.y).toBeCloseTo(0.15);
    expect(restWeight({ x: 0.6, y: 0.8 })).toBe(0);
  });

  test("never turns farther than a full pull, which the view box already makes room for", () => {
    for (let i = 0; i < 200; i++) {
      const angle = i * 0.7;
      const pull = { x: Math.cos(angle) * ((i % 10) / 10), y: Math.sin(angle) * ((i % 10) / 10) };
      const rest = avatarGazeToward(Math.cos(i * 1.3) * 2, Math.sin(i * 1.3) * 2);
      expect(length(lookWith(pull, rest))).toBeLessThanOrEqual(1.0001);
    }
  });

  test("names the direction for screen readers", () => {
    expect(describeGaze({ x: 0, y: 0 })).toBe("Straight ahead");
    expect(describeGaze({ x: -0.3, y: 0.2 })).toBe("30% left and 20% down");
    expect(describeGaze({ x: 0, y: -0.5 })).toBe("50% up");
  });
});
