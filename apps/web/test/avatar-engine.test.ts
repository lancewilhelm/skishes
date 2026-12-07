import { describe, expect, test } from "bun:test";
import { AVATAR_SHAPES } from "@staf/protocol";
import { everyPose, poseReach, Player, viewBoxFor } from "../src/avatar/engine.ts";

describe("bot avatar engine", () => {
  test("keeps every shape inside its view box in every pose, at every size", () => {
    const poses = everyPose();
    expect(poses.length).toBeGreaterThan(100);
    for (const shape of AVATAR_SHAPES) {
      for (const compact of [true, false]) {
        const half = -Number(viewBoxFor(shape, compact).split(" ")[0]);
        const worst = Math.max(...poses.map((pose) => poseReach(shape, pose, compact)));
        expect({ shape, compact, fits: worst <= half }).toEqual({ shape, compact, fits: true });
      }
    }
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
