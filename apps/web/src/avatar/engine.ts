/**
 * The bot avatar's motion engine. A bot is a solid body (a shape with depth, or a round one)
 * with two stroked eyes. Its motion comes from clips: keyframes on rotation, position,
 * squash, scale, lids, and blink. A state plays a list of clips over a base pose. Actions
 * such as a nod play once on top. The flat style is drawn here, and the 3D styles in
 * bubble.ts; all play the same states and clips. See docs/avatars.md, and the gallery at
 * /avatars.
 */
import type { AvatarColor, AvatarShape, AvatarStyle } from "@skishes/protocol";
import { BubbleBody, bubbleExtent, bubbleShadowReach, clamp, el } from "./bubble.ts";
import { paintFor } from "./palette.ts";

export type AvatarState =
  | "idle"
  | "listening"
  | "ack"
  | "thinking"
  | "working"
  | "speaking"
  | "waiting"
  | "blocked"
  | "done"
  | "error"
  | "asleep";

type AvatarAction = "blink" | "nod" | "bounce" | "spin" | "lookL" | "lookR";

const P = ["yaw", "pitch", "roll", "dx", "dy", "sx", "sy", "sc", "lids", "bl"] as const;
type Param = (typeof P)[number];
type Pose = Partial<Record<Param, number>>;
type Frame = Record<Param, number>;
/** Lids and blinks are set directly. Everything else eases toward its target. */
const RAW = new Set<Param>(["lids", "bl"]);

interface Clip {
  /** Seconds. */
  d: number;
  /** Keys at fractions from 0 to 1, as offsets from the state's pose. */
  keys: [number, Pose][];
}

const CLIPS = {
  // Idle is the most common state, so it stays small and slow.
  breathe: { d: 4.6, keys: [[0, {}], [0.45, { sc: 0.018, sy: 0.014 }], [1, {}]] },
  glanceL: { d: 5.2, keys: [[0, {}], [0.18, { yaw: -9, pitch: 3 }], [0.6, { yaw: -9, pitch: 3 }], [0.8, {}], [1, {}]] },
  glanceR: { d: 5.2, keys: [[0, {}], [0.18, { yaw: 9, pitch: 2 }], [0.6, { yaw: 9, pitch: 2 }], [0.8, {}], [1, {}]] },
  settle: { d: 4.0, keys: [[0, {}], [0.35, { roll: -2.5, sc: 0.01 }], [0.7, { roll: 1 }], [1, {}]] },
  listenTilt: { d: 3.2, keys: [[0, {}], [0.25, { roll: -9, yaw: -6 }], [0.75, { roll: -9, yaw: -6 }], [1, {}]] },
  // Two clear "mm-hm" nods: the body dips and squashes on each downbeat, so they read at sidebar size.
  listenNod: {
    d: 1.7,
    keys: [
      [0, {}],
      [0.15, { pitch: -22, dy: 4, sy: -0.06, sx: 0.03 }],
      [0.32, { pitch: 5, dy: -3, sy: 0.03 }],
      [0.48, { pitch: -18, dy: 3, sy: -0.05, sx: 0.025 }],
      [0.66, { pitch: 3, dy: -1 }],
      [1, {}],
    ],
  },
  ack: { d: 0.8, keys: [[0, {}], [0.3, { pitch: -20, dy: 4, sy: -0.07, sx: 0.04 }], [0.65, { pitch: 6, dy: -6, sy: 0.05 }], [1, {}]] },
  think: { d: 2.6, keys: [[0, {}], [0.5, { dy: -4 }], [1, {}]] },
  workTap: {
    d: 1.1,
    keys: [
      [0, {}],
      [0.15, { sy: -0.09, sx: 0.05, dy: 3 }],
      [0.32, { sy: 0.05, dy: -6 }],
      [0.5, {}],
      [0.65, { sy: -0.09, sx: 0.05, dy: 3, yaw: 9 }],
      [0.82, { sy: 0.05, dy: -6, yaw: 9 }],
      [1, {}],
    ],
  },
  workScan: { d: 1.8, keys: [[0, {}], [0.25, { yaw: -22 }], [0.5, { yaw: -22, pitch: -4 }], [0.75, { yaw: 22 }], [1, {}]] },
  workShift: { d: 1.4, keys: [[0, {}], [0.3, { roll: -7, dx: -5 }], [0.6, { roll: 7, dx: 5, sy: -0.05 }], [1, {}]] },
  speak: { d: 2.6, keys: [[0, {}], [0.25, { pitch: -6, yaw: -7 }], [0.5, { pitch: 3, yaw: 2 }], [0.75, { yaw: 8, pitch: -3 }], [1, {}]] },
  waitGlance: { d: 5.5, keys: [[0, {}], [0.15, { yaw: -30, pitch: 8 }], [0.5, { yaw: -30, pitch: 8 }], [0.62, {}], [1, {}]] },
  waitSway: { d: 4.4, keys: [[0, {}], [0.25, { roll: -6, dx: -4 }], [0.75, { roll: 6, dx: 4 }], [1, {}]] },
  attention: {
    d: 3.0,
    keys: [
      [0, {}],
      [0.07, { sy: -0.13, sx: 0.07, dy: 5 }],
      [0.16, { sy: 0.08, dy: -16 }],
      [0.25, { sy: -0.07, sx: 0.03, dy: 2 }],
      [0.32, { sy: 0.05, dy: -9 }],
      [0.4, {}],
      [0.46, { roll: -8 }],
      [0.52, { roll: 8 }],
      [0.58, { roll: -4 }],
      [0.64, {}],
      [1, {}],
    ],
  },
  celebrate: {
    d: 1.5,
    keys: [
      [0, {}],
      [0.15, { sy: -0.14, sx: 0.08, dy: 6 }],
      [0.5, { sy: 0.08, dy: -22, yaw: 180 }],
      [0.78, { yaw: 360, sy: -0.09, sx: 0.05, dy: 3 }],
      [0.9, { yaw: 360 }],
      [1, { yaw: 360 }],
    ],
  },
  shake: { d: 1.2, keys: [[0, {}], [0.2, { yaw: -12 }], [0.4, { yaw: 12 }], [0.6, { yaw: -7 }], [0.8, { yaw: 4 }], [1, {}]] },
  still: { d: 2.4, keys: [[0, {}], [1, {}]] },
  deep: { d: 5.0, keys: [[0, {}], [0.45, { sc: 0.045, sy: 0.035 }], [1, {}]] },
  blink: { d: 0.18, keys: [[0, {}], [0.45, { bl: 1 }], [1, {}]] },
  nod: { d: 0.7, keys: [[0, {}], [0.3, { pitch: -20, dy: 3 }], [0.65, { pitch: 5 }], [1, {}]] },
  bounce: { d: 0.7, keys: [[0, {}], [0.2, { sy: -0.14, sx: 0.08, dy: 6 }], [0.55, { sy: 0.08, dy: -20 }], [0.8, { sy: -0.06, dy: 2 }], [1, {}]] },
  spin: { d: 0.9, keys: [[0, {}], [0.15, { sy: -0.08, dy: 3 }], [0.85, { yaw: 360, dy: -6 }], [1, { yaw: 360 }]] },
  lookL: { d: 1.6, keys: [[0, {}], [0.2, { yaw: -34, pitch: 4 }], [0.75, { yaw: -34, pitch: 4 }], [1, {}]] },
  lookR: { d: 1.6, keys: [[0, {}], [0.2, { yaw: 34, pitch: 4 }], [0.75, { yaw: 34, pitch: 4 }], [1, {}]] },
} satisfies Record<string, Clip>;
type ClipName = keyof typeof CLIPS;

/** The left eye's center curve and width: [p0x, p0y, cx, cy, p1x, p1y, width]. The right eye mirrors it. */
type Eye = [number, number, number, number, number, number, number];
const FACES = {
  neutral: [0, -8, 0, 0, 0, 8, 15],
  open: [0, -11, 0, 0, 0, 11, 18],
  focused: [0, -6, 0, 0, 0, 6, 15],
  happy: [-8, 3, 0, -12, 8, 3, 8],
  sad: [-6, 3, 0, -1, 6, -4, 9],
  sleep: [-8, -1, 0, 6, 8, -1, 6],
} satisfies Record<string, Eye>;
type Face = keyof typeof FACES;

/** A mouth's width, curve, and opening, as multiples of `SMILE`. */
interface Mouth {
  w: number;
  c: number;
  o: number;
}
/** The mouth for each face: a small smile at rest, flat while focused, a frown when sad. */
const MOUTHS: Record<Face, Mouth> = {
  neutral: { w: 1, c: 0.4, o: 0 },
  open: { w: 0.8, c: 0.6, o: 0.28 },
  focused: { w: 0.75, c: 0, o: 0 },
  happy: { w: 1.3, c: 1, o: 0.5 },
  sad: { w: 0.9, c: -0.7, o: 0 },
  sleep: { w: 0.45, c: 0, o: 0.3 },
};
/** States whose mouth differs from their face's: a small "o" when the bot needs you, and nearly flat while waiting. */
const STATE_MOUTHS: Partial<Record<AvatarState, Mouth>> = {
  blocked: { w: 0.5, c: 0, o: 0.55 },
  waiting: { w: 0.7, c: 0.1, o: 0 },
};
/** The smile in body units: width, curve depth, how far it opens, and line width. */
const SMILE = { w: 30, c: 16, o: 16, stroke: 7 };
/** With a mouth, the eyes move up to make room, and the mouth sits below their usual place. */
const EYES_UP = 7;
const MOUTH_DOWN = 17;

interface StateDef {
  face: Face;
  clips: ClipName[];
  pose?: Pose;
  shuffle?: boolean;
  /** How much the bot turns toward the pointer, from 0 to 1. */
  gaze?: number;
  /** 1 splits the body into three drops. */
  morph?: number;
  /** Body opacity. */
  dim?: number;
  noBlink?: boolean;
  /** How fast a glow's colors drift. */
  drift?: number;
  /** Follows the audio level. */
  amp?: boolean;
  mic?: boolean;
  /** The state to enter after the clips play once, after `hold` seconds. */
  next?: AvatarState;
  hold?: number;
}

const STATES: Record<AvatarState, StateDef> = {
  idle: { face: "neutral", clips: ["breathe", "breathe", "glanceL", "breathe", "settle", "breathe", "glanceR"], shuffle: true, gaze: 0.75 },
  listening: { face: "open", pose: { sc: 0.05 }, clips: ["listenNod", "listenTilt"], gaze: 1, mic: true },
  ack: { face: "open", clips: ["ack"], next: "thinking", hold: 0 },
  thinking: { face: "neutral", morph: 1, clips: ["think"] },
  working: { face: "focused", pose: { pitch: -12, lids: 0.3 }, clips: ["workTap", "workScan", "workTap", "workShift"], shuffle: true, drift: 0.9 },
  speaking: { face: "neutral", clips: ["speak"], amp: true, gaze: 0.8, drift: 0.5 },
  waiting: { face: "neutral", pose: { lids: 0.38 }, clips: ["waitGlance", "waitSway"] },
  blocked: { face: "open", clips: ["attention"] },
  done: { face: "happy", clips: ["celebrate"], next: "idle", hold: 1.6 },
  error: { face: "sad", pose: { dy: 7, pitch: -14, sy: -0.04 }, clips: ["shake", "still", "still"], next: "idle", hold: 0 },
  asleep: { face: "sleep", pose: { dy: 6, pitch: -8 }, clips: ["deep"], dim: 0.5, noBlink: true, drift: 0.05 },
};

/** What each state means and how it moves, for the gallery and the docs. */
export const STATE_INFO: { state: AvatarState; label: string; trigger: string; motion: string }[] = [
  { state: "idle", label: "Idle", trigger: "Nothing is running.", motion: "Breathes, blinks, and glances a little. A large avatar faces the pointer." },
  { state: "listening", label: "Listening", trigger: "The person is typing to this Skish.", motion: "Leans in with wide eyes, nods twice, and tilts its head." },
  { state: "ack", label: "Got it", trigger: "A reply starts.", motion: "One quick nod, then it moves on." },
  { state: "thinking", label: "Thinking", trigger: "Reasoning before the first text.", motion: "The body splits into three drops that ripple." },
  { state: "working", label: "Working", trigger: "A tool or command is running.", motion: "Looks down, half-lidded; quick hops and scans." },
  { state: "speaking", label: "Speaking", trigger: "The reply's text is streaming.", motion: "Stretches and settles with the words, with small nods." },
  { state: "waiting", label: "Waiting", trigger: "One step has run for over 30 seconds.", motion: "Patient: looks away, sways, glances back." },
  { state: "blocked", label: "Needs you", trigger: "An approval or secret request waits.", motion: "Faces you, hops twice and wiggles, then waits." },
  { state: "done", label: "Done", trigger: "A reply finished.", motion: "Happy eyes, a hop with one spin, then idle." },
  { state: "error", label: "Error", trigger: "A reply failed.", motion: "Sinks and shakes its head, then recovers." },
  { state: "asleep", label: "Asleep", trigger: "No activity for a day.", motion: "Eyes shut, dimmed, slow deep breaths." },
];

export const ACTIONS: { action: AvatarAction; label: string }[] = [
  { action: "blink", label: "Blink" },
  { action: "nod", label: "Nod" },
  { action: "bounce", label: "Bounce" },
  { action: "spin", label: "Spin" },
  { action: "lookL", label: "Look left" },
  { action: "lookR", label: "Look right" },
];

/** Busy states that a quick nod leads into from a calm one. */
const BUSY = new Set<AvatarState>(["thinking", "working", "speaking"]);
const CALM = new Set<AvatarState>(["idle", "listening", "asleep", "done", "error"]);

/**
 * Prism shapes have depth, and their eyes sit on the front face. Round shapes keep their
 * outline when they turn, and their eyes wrap around the surface.
 */
export type Geometry =
  | ({ type: "prism"; w: number; h: number; d: number; eyeX: number; eyeY: number } &
      ({ rx: number } | { outline: string }))
  | { type: "round"; rx: number; ry: number; eyeAngle: number; eyeY: number };

/** Custom outlines fit inside a 100 by 100 square centered on the origin. */
const OUTLINE_SIZE = 100;

export const SHAPES: Record<AvatarShape, Geometry & { label: string }> = {
  block: { label: "Block", type: "prism", w: 120, h: 120, d: 56, rx: 36, eyeX: 22, eyeY: 5 },
  coin: { label: "Coin", type: "prism", w: 124, h: 124, d: 30, rx: 62, eyeX: 22, eyeY: 3 },
  capsule: { label: "Capsule", type: "prism", w: 156, h: 96, d: 56, rx: 48, eyeX: 24, eyeY: 4 },
  tower: { label: "Tower", type: "prism", w: 96, h: 140, d: 56, rx: 40, eyeX: 19, eyeY: -8 },
  sphere: { label: "Sphere", type: "round", rx: 64, ry: 64, eyeAngle: 21, eyeY: 4 },
  egg: { label: "Egg", type: "round", rx: 56, ry: 70, eyeAngle: 24, eyeY: -2 },
  drop: {
    label: "Drop", type: "prism", w: 128, h: 140, d: 48, eyeX: 21, eyeY: 8,
    outline: "M0 -50 C7 -50 15 -37 26 -25 C40 -9 47 4 47 18 C47 37 27 50 0 50 C-27 50 -47 37 -47 18 C-47 4 -40 -9 -26 -25 C-15 -37 -7 -50 0 -50 Z",
  },
  triangle: {
    label: "Triangle", type: "prism", w: 146, h: 130, d: 42, eyeX: 19, eyeY: 12,
    outline: "M-10 -41 Q0 -50 10 -41 L46 29 Q50 38 46 44 Q43 48 35 48 H-35 Q-43 48 -46 44 Q-50 38 -46 29 Z",
  },
  clover: {
    label: "Clover", type: "prism", w: 138, h: 134, d: 50, eyeX: 21, eyeY: 3,
    outline: "M0 -30 C9 -49 31 -50 43 -39 C50 -28 50 -10 32 0 C50 10 50 28 43 39 C31 50 9 49 0 30 C-9 49 -31 50 -43 39 C-50 28 -50 10 -32 0 C-50 -10 -50 -28 -43 -39 C-31 -50 -9 -49 0 -30 Z",
  },
  spark: {
    label: "Spark", type: "prism", w: 148, h: 140, d: 46, eyeX: 17, eyeY: 1,
    outline: "M-6 -44 Q0 -50 6 -44 L19 -23 Q23 -19 28 -16 L44 -6 Q50 0 44 6 L28 16 Q23 19 19 23 L6 44 Q0 50 -6 44 L-19 23 Q-23 19 -28 16 L-44 6 Q-50 0 -44 -6 L-28 -16 Q-23 -19 -19 -23 Z",
  },
};

/**
 * The square view box for a shape: just large enough for the farthest that any state or
 * action carries its outline, so no pose is ever cut off. Small avatars move less (see
 * `COMPACT_MOTION`), so they fill more of their box.
 */
export function viewBoxFor(shape: AvatarShape, compact: boolean, style: AvatarStyle = "flat"): string {
  const key = `${shape}:${compact}:${style}`;
  let half = viewBoxes.get(key);
  if (half === undefined) {
    const poses = everyPose();
    const bubble = style !== "flat";
    const reach = style === "gummy" ? gummyPoseReach : bubble ? bubblePoseReach : poseReach;
    half = Math.ceil(Math.max(...poses.map((pose) => reach(shape, pose, compact)))) + 2;
    // A large bubble bot has a ground shadow below it.
    if (bubble && !compact) half = Math.max(half, Math.ceil(bubbleShadowReach(SHAPES[shape])));
    viewBoxes.set(key, half);
  }
  return `${-half} ${-half} ${half * 2} ${half * 2}`;
}
const viewBoxes = new Map<string, number>();

/**
 * How much of each clip a bot plays. Small bots (under 64 px) hop, squash, and tilt less,
 * but still turn fully, so they keep their character while their body fills the box.
 */
const FULL_MOTION = { move: 1, tilt: 1 };
const COMPACT_MOTION = { move: 0.3, tilt: 0.5 };

/** The farthest a bot turns toward the pointer, in degrees, before its state's `gaze` scales it. */
const GAZE_TURN = { yaw: 60, pitch: 36 };

const reduceMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const ease = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
};
const lerp = (a: number, b: number, f: number) => a + (b - a) * f;
const rad = (deg: number) => (deg * Math.PI) / 180;
const zero = (): Frame => ({ yaw: 0, pitch: 0, roll: 0, dx: 0, dy: 0, sx: 0, sy: 0, sc: 0, lids: 0, bl: 0 });

/** Adds a clip's offsets at progress `u` (0 to 1) to `out`. */
function sampleClip(clip: Clip, u: number, out: Frame, gain = 1): void {
  const keys = clip.keys;
  let i = 0;
  while (i < keys.length - 2 && u > keys[i + 1]![0]) i++;
  const [t0, a] = keys[i]!;
  const [t1, b] = keys[i + 1]!;
  const f = ease((u - t0) / (t1 - t0 || 1));
  for (const p of P) out[p] += lerp(a[p] ?? 0, b[p] ?? 0, f) * gain;
}

function shuffle<T>(list: T[]): void {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j]!, list[i]!];
  }
}

/** Plays one bot's states and actions over time, and returns its target pose for each frame. */
export class Player {
  state: AvatarState = "idle";
  private list: ClipName[] = [];
  private index = 0;
  private start = 0;
  private holdUntil = 0;
  private next: AvatarState | undefined;
  private pokes: { clip: Clip; start: number }[] = [];

  constructor(private readonly desync: boolean) {}

  set(state: AvatarState, now: number, next?: AvatarState): void {
    const def = STATES[state];
    this.state = state;
    this.list = [...def.clips];
    this.index = 0;
    this.start = now;
    this.holdUntil = 0;
    this.next = next ?? def.next;
    if (def.shuffle) shuffle(this.list);
    // Bots side by side should not move in step, so a looping state starts partway in.
    if (this.desync && !this.next) this.start = now - Math.random() * CLIPS[this.list[0]!].d * 1000;
  }

  /** Changes the state that a one-shot state leads into, without starting it again. */
  lead(next: AvatarState): void {
    this.next = next;
  }

  poke(action: AvatarAction, now: number): void {
    this.pokes.push({ clip: CLIPS[action], start: now });
  }

  target(now: number, audio: { amp: number; mic: number }): Frame {
    const def = STATES[this.state];
    const out = zero();
    for (const p of P) out[p] = def.pose?.[p] ?? 0;
    const gain = reduceMotion ? 0.3 : 1;
    if (this.holdUntil) {
      if (now >= this.holdUntil && this.next) this.set(this.next, now);
    } else {
      let clip: Clip = CLIPS[this.list[this.index]!];
      let u = (now - this.start) / (clip.d * 1000);
      if (u >= 1) {
        if (this.next && this.index === this.list.length - 1) {
          this.holdUntil = now + (def.hold ?? 0) * 1000;
        } else {
          this.index = (this.index + 1) % this.list.length;
          if (this.index === 0 && def.shuffle) shuffle(this.list);
          this.start = now;
          clip = CLIPS[this.list[this.index]!];
          u = 0;
        }
      }
      if (!this.holdUntil) sampleClip(clip, u, out, gain);
    }
    this.pokes = this.pokes.filter((poke) => {
      const u = (now - poke.start) / (poke.clip.d * 1000);
      if (u >= 1) return false;
      sampleClip(poke.clip, u, out, poke.clip === CLIPS.blink ? 1 : gain);
      return true;
    });
    if (def.amp) {
      out.sy += audio.amp * 0.09;
      out.sx -= audio.amp * 0.04;
      out.dy -= audio.amp * 3;
    }
    if (def.mic) {
      out.sc += audio.mic * 0.06;
      out.sy += audio.mic * 0.03;
    }
    out.bl = clamp(out.bl);
    return out;
  }
}

// One loop draws every bot on the page, and it stops when none are left or the page is hidden.
const bots = new Set<BotAvatar>();
const pointer = { x: 0, y: 0, at: -1e9 };
let frameId = 0;
let last = 0;
let speechTick = 0;
const audio = { amp: 0, mic: 0 };

function loop(now: number): void {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  // Until voice exists, speech and the mic follow a made-up rhythm of words and pauses.
  speechTick += dt * 14;
  const word = Math.sin(speechTick * 0.21) > -0.55;
  const amp = word ? (0.35 + Math.random() * 0.65) * Math.abs(Math.sin(speechTick * 1.3)) : 0;
  const mic = Math.max(0, Math.sin(speechTick * 0.18)) * (0.5 + Math.random() * 0.5);
  audio.amp += (amp - audio.amp) * 0.4;
  audio.mic += (mic - audio.mic) * 0.25;
  for (const bot of bots) bot.draw(dt, now);
  frameId = bots.size > 0 && document.visibilityState === "visible" ? requestAnimationFrame(loop) : 0;
}

function wake(): void {
  if (frameId || bots.size === 0 || document.visibilityState !== "visible") return;
  last = performance.now();
  frameId = requestAnimationFrame(loop);
}

let listening = false;
function listenOnce(): void {
  if (listening) return;
  listening = true;
  window.addEventListener("pointermove", (event) => {
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    pointer.at = performance.now();
  }, { passive: true });
  document.addEventListener("visibilitychange", wake);
}

let uid = 0;

interface BotOptions {
  shape: AvatarShape;
  color: AvatarColor;
  /** Small avatars move less, so they can fill more of their box. */
  compact?: boolean;
  /** Whether the bot turns toward the pointer in states that allow it. */
  follow?: boolean;
  /** A still bot draws once at rest, for previews. */
  still?: boolean;
  /** Whether the bot has a mouth. It follows the face and moves with the words while speaking. */
  mouth?: boolean;
  /** Whether the bot blinks on its own. */
  blinks?: boolean;
  botStyle?: AvatarStyle;
}

interface EyeNodes {
  side: 1 | -1;
  group: SVGGElement;
  inner: SVGGElement;
  path: SVGPathElement;
  lid: SVGRectElement;
}

/** One bot drawn into an `<svg>`. Call `destroy` when the element goes away. */
export class BotAvatar {
  readonly player: Player;
  private opts: Required<BotOptions>;
  private cur = zero();
  private face: number[] = [...FACES.neutral];
  private morph = 0;
  private opacity = 1;
  private jiggle = 0;
  private velocity = 0;
  private drift = Math.random() * 6;
  private blinkTimer = 0;
  private secondBlink = 0;
  private bubble: BubbleBody | null = null;
  private id = "";
  private geometry!: Geometry;
  private root!: SVGGElement;
  private squash!: SVGGElement;
  private bodyGroup!: SVGGElement;
  private body!: SVGGraphicsElement;
  private clipShape!: SVGGraphicsElement;
  private dots: SVGCircleElement[] = [];
  private blobWrap: SVGGElement | null = null;
  private blobs: SVGGElement | null = null;
  private eyes: EyeNodes[] = [];
  private mouth: Mouth = { ...MOUTHS.neutral };
  private mouthGroup: SVGGElement | null = null;
  private mouthPath: SVGPathElement | null = null;

  constructor(private readonly svg: SVGSVGElement, options: BotOptions) {
    this.opts = { compact: false, follow: false, still: false, mouth: false, blinks: true, botStyle: "flat", ...options };
    this.player = new Player(!options.follow);
    this.player.set("idle", performance.now());
    this.build();
    if (this.opts.still) {
      this.draw(0, performance.now());
      return;
    }
    listenOnce();
    bots.add(this);
    if (this.opts.blinks) this.scheduleBlink();
    wake();
  }

  /** Changes the shape, color, mouth, or style, keeping the current state. */
  configure(shape: AvatarShape, color: AvatarColor, mouth = this.opts.mouth, botStyle = this.opts.botStyle): void {
    if (shape === this.opts.shape && color === this.opts.color && mouth === this.opts.mouth && botStyle === this.opts.botStyle) return;
    this.opts = { ...this.opts, shape, color, mouth, botStyle };
    this.build();
    if (this.opts.still) this.draw(0, performance.now());
  }

  setState(state: AvatarState): void {
    const current = this.player.state;
    if (state === current) return;
    const now = performance.now();
    if (BUSY.has(state) && CALM.has(current)) this.player.set("ack", now, state);
    // A nod that is already playing keeps going, and only changes where it leads.
    else if (current === "ack" && BUSY.has(state)) this.player.lead(state);
    else this.player.set(state, now);
  }

  poke(action: AvatarAction): void {
    this.player.poke(action, performance.now());
    wake();
  }

  destroy(): void {
    bots.delete(this);
    window.clearTimeout(this.blinkTimer);
    window.clearTimeout(this.secondBlink);
  }

  private scheduleBlink(): void {
    this.blinkTimer = window.setTimeout(() => {
      const def = STATES[this.player.state];
      if (!def.noBlink && !def.morph) {
        this.poke("blink");
        if (Math.random() < 0.2) this.secondBlink = window.setTimeout(() => this.poke("blink"), 230);
      }
      this.scheduleBlink();
    }, 1800 + Math.random() * 4200);
  }

  private build(): void {
    const { svg } = this;
    const geometry = (this.geometry = SHAPES[this.opts.shape]);
    const paint = paintFor(this.opts.color);
    const id = (this.id = `bot${uid++}`);
    svg.replaceChildren();
    svg.setAttribute("viewBox", viewBoxFor(this.opts.shape, this.opts.compact, this.opts.botStyle));
    this.jiggle = this.velocity = 0;
    this.bubble = null;
    if (this.opts.botStyle !== "flat") {
      this.bubble = new BubbleBody(svg, id, this.opts.shape, geometry, this.opts.color, { compact: this.opts.compact, mouth: this.opts.mouth, gummy: this.opts.botStyle === "gummy" });
      return;
    }
    const defs = el("defs", {}, svg);
    const goo = el("filter", { id: `${id}goo`, x: "-50%", y: "-50%", width: "200%", height: "200%" }, defs);
    el("feGaussianBlur", { stdDeviation: 5 }, goo);
    el("feColorMatrix", { values: "1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9" }, goo);
    let fill: string;
    if (paint.kind === "glow") {
      const light = el("radialGradient", { id: `${id}lit`, cx: "36%", cy: "30%", r: "80%" }, defs);
      el("stop", { offset: 0, "stop-color": "#ffffff", "stop-opacity": 0.85 }, light);
      el("stop", { offset: 0.35, "stop-color": paint.glow[0] }, light);
      el("stop", { offset: 1, "stop-color": paint.deep }, light);
      const soft = el("filter", { id: `${id}soft`, x: "-50%", y: "-50%", width: "200%", height: "200%" }, defs);
      el("feGaussianBlur", { stdDeviation: 10 }, soft);
      fill = `url(#${id}lit)`;
    } else {
      fill = paint.fill;
    }
    // The body's outline clips the glow and the eyes, so neither can leave the body.
    const outline: Record<string, string> = "outline" in geometry ? { d: geometry.outline } : {};
    const tag = "outline" in geometry ? "path" : geometry.type === "prism" ? "rect" : "ellipse";
    const clip = el("clipPath", { id: `${id}clip` }, defs);
    this.clipShape = el(tag, outline, clip);

    this.root = el("g", {}, svg);
    this.squash = el("g", {}, this.root);
    this.bodyGroup = el("g", {}, this.squash);
    this.body = el(tag, { ...outline, fill }, this.bodyGroup);
    this.dots = [el("circle", { fill }, this.bodyGroup), el("circle", { fill }, this.bodyGroup)];
    this.blobWrap = null;
    this.blobs = null;
    if (paint.kind === "glow") {
      this.blobWrap = el("g", { "clip-path": `url(#${id}clip)` }, this.squash);
      this.blobs = el("g", { filter: `url(#${id}soft)` }, this.blobWrap);
      const style = "mix-blend-mode:screen";
      el("circle", { cx: -22, cy: -14, r: 32, fill: paint.glow[1], opacity: 0.8, style }, this.blobs);
      el("circle", { cx: 26, cy: -2, r: 30, fill: paint.glow[2], opacity: 0.7, style }, this.blobs);
      el("circle", { cx: 0, cy: 34, r: 28, fill: paint.glow[0], opacity: 0.8, style }, this.blobs);
    }
    const faceWrap = el("g", { "clip-path": `url(#${id}clip)`, stroke: "var(--bg)", fill: "var(--bg)" }, this.squash);
    this.eyes = ([-1, 1] as const).map((side) => {
      const group = el("g", {}, faceWrap);
      const lidClip = el("clipPath", { id: `${id}lid${side}` }, defs);
      const lid = el("rect", { x: -40, width: 80, height: 80 }, lidClip);
      const inner = el("g", {}, group);
      const path = el("path", {
        "clip-path": `url(#${id}lid${side})`,
        fill: "none",
        "stroke-linecap": "round",
      }, inner);
      return { side, group, inner, path, lid };
    });
    this.mouthGroup = null;
    this.mouthPath = null;
    if (this.opts.mouth) {
      this.mouthGroup = el("g", {}, faceWrap);
      this.mouthPath = el("path", {
        "stroke-width": SMILE.stroke,
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      }, this.mouthGroup);
    }
  }

  /** Draws one frame. `dt` is in seconds. */
  draw(dt: number, now: number): void {
    const def = STATES[this.player.state];
    const still = this.opts.still;
    const target = still ? zero() : this.player.target(now, audio);
    if (!still && this.opts.follow && def.gaze && now - pointer.at < 2500) {
      const box = this.svg.getBoundingClientRect();
      const gx = clamp((pointer.x - (box.left + box.width / 2)) / 260, -1, 1) * def.gaze;
      const gy = clamp((pointer.y - (box.top + box.height / 2)) / 260, -1, 1) * def.gaze;
      target.yaw += gx * GAZE_TURN.yaw;
      target.pitch -= gy * GAZE_TURN.pitch;
    }
    const k = still ? 1 : 1 - Math.exp(-dt * 14);
    for (const p of P) {
      if (RAW.has(p)) {
        this.cur[p] = target[p];
        continue;
      }
      let d = target[p] - this.cur[p];
      // Angles take the short way round, so a full spin does not unwind.
      if (p === "yaw" || p === "pitch" || p === "roll") d = (((d % 360) + 540) % 360) - 180;
      this.cur[p] += d * k;
    }
    const face = FACES[still ? "neutral" : def.face];
    const kf = still ? 1 : 1 - Math.exp(-dt * 18);
    for (let i = 0; i < 7; i++) this.face[i]! += (face[i]! - this.face[i]!) * kf;
    // While speaking, the mouth opens and narrows with the words.
    const mouth = still ? MOUTHS.neutral : (STATE_MOUTHS[this.player.state] ?? MOUTHS[def.face]);
    const talk = !still && def.amp ? audio.amp : 0;
    const km = still ? 1 : 1 - Math.exp(-dt * 22);
    this.mouth.w += (mouth.w - talk * 0.25 - this.mouth.w) * km;
    this.mouth.c += (mouth.c - this.mouth.c) * km;
    this.mouth.o += (mouth.o + talk * 1.1 - this.mouth.o) * km;
    const morphTarget = still ? 0 : def.morph ?? 0;
    this.morph += (morphTarget - this.morph) * (still ? 1 : 1 - Math.exp(-dt * 7));
    const dimTarget = still ? 1 : def.dim ?? 1;
    this.opacity += (dimTarget - this.opacity) * (still ? 1 : 1 - Math.exp(-dt * 4));
    this.drift += dt * (def.drift ?? 0.25);
    if (this.opts.botStyle === "gummy" && !still && !reduceMotion) {
      // Let the body settle after a hop. Limit the time step when a tab resumes.
      const step = Math.min(dt, 1 / 30);
      const target = Math.max(-0.12, Math.min(0.12, this.cur.dy / 225 + this.cur.sy * 0.35));
      this.velocity = (this.velocity + (target - this.jiggle) * 330 * step) * Math.exp(-7 * step);
      this.jiggle += step * this.velocity;
    }
    this.render(now);
  }

  private render(now: number): void {
    const g = this.geometry;
    const c = this.cur;
    const m = this.morph;
    const { move, tilt } = this.opts.compact ? COMPACT_MOTION : FULL_MOTION;
    const th = rad(c.yaw);
    const ph = rad(c.pitch);
    const cth = Math.cos(th);
    const sth = Math.sin(th);
    const cph = Math.cos(ph);
    const sph = Math.sin(ph);
    const wave = (i: number) => Math.sin((now / 1000) * 5.5 - i * 1.15) * 7 * m;
    if (this.bubble) {
      const jiggle = Math.max(-MAX_JIGGLE, Math.min(MAX_JIGGLE, this.jiggle)) * move;
      this.bubble.render({
        yaw: c.yaw,
        pitch: c.pitch,
        roll: c.roll * tilt,
        dx: c.dx * move,
        dy: c.dy * move,
        scale: 1 + c.sc * move,
        sx: (1 + c.sx * move) * (1 - jiggle),
        sy: (1 + c.sy * move) * (1 + jiggle),
        morph: m,
        opacity: this.opacity,
        wave: [wave(0), wave(1), wave(2)],
        face: this.face,
        blink: c.bl,
        lids: c.lids,
        eyeLift: this.opts.mouth ? EYES_UP : 0,
        mouth: this.opts.mouth ? { d: this.mouthShape(), down: MOUTH_DOWN } : null,
      });
      return;
    }
    const shapes = [this.body, this.clipShape];
    let bottom: number;
    // Where a face feature sits: side -1 or 1 for an eye, 0 for the mouth, moved down by `dy`.
    let eyeAt: (side: -1 | 0 | 1, dy?: number) => { x: number; y: number; kx: number; ky: number; o: number };

    if (g.type === "prism") {
      // A prism's outline widens by its depth as it turns.
      const W = lerp(g.w * Math.abs(cth) + g.d * Math.abs(sth), 24, m);
      const H = lerp(g.h * Math.abs(cph) + g.d * Math.abs(sph), 24, m);
      const centerY = wave(1);
      if ("outline" in g) {
        const transform = `translate(0 ${centerY}) scale(${W / OUTLINE_SIZE} ${H / OUTLINE_SIZE})`;
        for (const node of shapes) node.setAttribute("transform", transform);
      } else {
        const rx = lerp(Math.min(g.rx, W / 2, H / 2), 12, m);
        for (const node of shapes) {
          node.setAttribute("x", String(-W / 2));
          node.setAttribute("y", String(-H / 2 + centerY));
          node.setAttribute("width", String(W));
          node.setAttribute("height", String(H));
          node.setAttribute("rx", String(rx));
        }
      }
      bottom = H / 2;
      eyeAt = (side, dy = 0) => ({
        x: (g.d / 2) * sth + side * g.eyeX * cth,
        y: -(g.d / 2) * sph + (g.eyeY + dy) * cph,
        kx: cth,
        ky: cph,
        o: clamp(cth * 4) * clamp(cph * 4),
      });
    } else {
      const RX = lerp(g.rx, 13, m);
      const RY = lerp(g.ry, 13, m);
      for (const node of shapes) {
        node.setAttribute("rx", String(RX));
        node.setAttribute("ry", String(RY));
        node.setAttribute("cy", String(wave(1)));
      }
      bottom = RY;
      const er = g.rx * 0.86;
      const ery = g.ry * 0.86;
      eyeAt = (side, dy = 0) => {
        const a = th + side * rad(g.eyeAngle);
        const lat = Math.asin(clamp((g.eyeY + dy) / ery, -1, 1)) - ph;
        return { x: er * Math.sin(a), y: ery * Math.sin(lat), kx: Math.cos(a), ky: Math.cos(lat), o: clamp(Math.cos(a) * 4) };
      };
    }
    if (this.blobWrap && this.blobs) {
      this.blobWrap.setAttribute("opacity", String(1 - m));
      this.blobs.setAttribute("transform", `translate(${sth * 20} ${-sph * 12}) rotate(${this.drift * 57.3})`);
    }
    this.dots.forEach((dot, i) => {
      dot.setAttribute("cx", String((i ? 1 : -1) * 36 * m));
      dot.setAttribute("cy", String(wave(i ? 2 : 0)));
      dot.setAttribute("r", String(12.5 * m));
    });
    if (m > 0.01) this.bodyGroup.setAttribute("filter", `url(#${this.id}goo)`);
    else this.bodyGroup.removeAttribute("filter");

    const f = this.face;
    const top = Math.min(f[1]!, f[3]!, f[5]!) - f[6]! / 2;
    const bot = Math.max(f[1]!, f[3]!, f[5]!) + f[6]! / 2;
    for (const eye of this.eyes) {
      const at = eyeAt(eye.side, this.mouthPath ? -EYES_UP : 0);
      const s = -eye.side;
      eye.path.setAttribute("d", `M${f[0]! * s} ${f[1]} Q${f[2]! * s} ${f[3]} ${f[4]! * s} ${f[5]}`);
      eye.path.setAttribute("stroke-width", String(f[6]));
      eye.group.setAttribute("transform", `translate(${at.x} ${at.y}) scale(${Math.max(0.001, at.kx)} ${Math.max(0.001, at.ky)})`);
      eye.group.setAttribute("opacity", String(at.o * clamp(1 - m * 1.8)));
      eye.inner.setAttribute("transform", `scale(1 ${1 - 0.9 * c.bl})`);
      eye.lid.setAttribute("y", String(top + clamp(c.lids) * (bot - top)));
    }
    if (this.mouthGroup && this.mouthPath) {
      const at = eyeAt(0, MOUTH_DOWN);
      this.mouthPath.setAttribute("d", this.mouthShape());
      this.mouthGroup.setAttribute("transform", `translate(${at.x} ${at.y}) scale(${Math.max(0.001, at.kx)} ${Math.max(0.001, at.ky)})`);
      this.mouthGroup.setAttribute("opacity", String(at.o * clamp(1 - m * 1.8)));
    }
    this.squash.setAttribute("transform", `translate(0 ${bottom}) scale(${1 + c.sx * move} ${1 + c.sy * move}) translate(0 ${-bottom})`);
    this.root.setAttribute("transform", `translate(${c.dx * move} ${c.dy * move}) rotate(${c.roll * tilt}) scale(${1 + c.sc * move})`);
    this.root.setAttribute("opacity", String(this.opacity));
  }

  /** The mouth's path. The upper lip runs left to right and the lower lip back. Closed, they meet, and the stroke draws a curved line. */
  private mouthShape(): string {
    const mo = this.mouth;
    const half = Math.max(0.5, SMILE.w * mo.w) / 2;
    const curve = SMILE.c * mo.c;
    const open = SMILE.o * clamp(mo.o, 0, 1.3);
    return `M${-half} 0 Q0 ${curve} ${half} 0 Q0 ${curve + open * 2} ${-half} 0Z`;
  }
}

/**
 * Every pose that a state's clips can reach, including the turn toward the pointer and the
 * one-shot actions. Tests use it to prove that no pose leaves the view box.
 */
export function everyPose(): Pose[] {
  const poses: Pose[] = [];
  const add = (base: Pose, key: Pose, gaze: number) => {
    for (const gx of gaze ? [-1, 1] : [0]) {
      for (const gy of gaze ? [-1, 1] : [0]) {
        const pose: Pose = {};
        for (const p of P) pose[p] = (base[p] ?? 0) + (key[p] ?? 0);
        pose.yaw = (pose.yaw ?? 0) + gx * GAZE_TURN.yaw * gaze;
        pose.pitch = (pose.pitch ?? 0) - gy * GAZE_TURN.pitch * gaze;
        poses.push(pose);
      }
    }
  };
  for (const def of Object.values(STATES)) {
    const base = def.pose ?? {};
    const mic = def.mic ? { sc: 0.06, sy: 0.03 } : {};
    const amp = def.amp ? { sy: 0.09, sx: -0.04, dy: -3 } : {};
    for (const name of def.clips) {
      for (const [, key] of (CLIPS[name] as Clip).keys) {
        const extra: Pose = {};
        for (const p of P) extra[p] = (key[p] ?? 0) + ((mic as Pose)[p] ?? 0) + ((amp as Pose)[p] ?? 0);
        add(base, extra, def.gaze ?? 0);
      }
    }
    for (const action of ACTIONS) for (const [, key] of (CLIPS[action.action] as Clip).keys) add(base, key, 0);
  }
  return poses;
}

/** How far a shape's outline reaches from the view box's center in one pose. */
export function poseReach(shape: AvatarShape, pose: Pose, compact: boolean): number {
  const g = SHAPES[shape];
  const th = rad(pose.yaw ?? 0);
  const ph = rad(pose.pitch ?? 0);
  const outline: [number, number][] = [];
  let bottom: number;
  if (g.type === "prism") {
    const W = g.w * Math.abs(Math.cos(th)) + g.d * Math.abs(Math.sin(th));
    const H = g.h * Math.abs(Math.cos(ph)) + g.d * Math.abs(Math.sin(ph));
    if ("outline" in g) {
      outline.push([-W / 2, -H / 2], [W / 2, -H / 2], [W / 2, H / 2], [-W / 2, H / 2]);
    } else {
      const r = Math.min(g.rx, W / 2, H / 2);
      for (const [cx, cy, start] of [[W / 2 - r, -H / 2 + r, -90], [W / 2 - r, H / 2 - r, 0], [-W / 2 + r, H / 2 - r, 90], [-W / 2 + r, -H / 2 + r, 180]] as const) {
        for (let a = 0; a <= 90; a += 5) outline.push([cx + r * Math.cos(rad(start + a)), cy + r * Math.sin(rad(start + a))]);
      }
    }
    bottom = H / 2;
  } else {
    for (let a = 0; a < 360; a += 5) outline.push([g.rx * Math.cos(rad(a)), g.ry * Math.sin(rad(a))]);
    bottom = g.ry;
  }
  const { move, tilt } = compact ? COMPACT_MOTION : FULL_MOTION;
  const scale = 1 + (pose.sc ?? 0) * move;
  const roll = rad((pose.roll ?? 0) * tilt);
  let most = 0;
  for (const [x0, y0] of outline) {
    const x1 = x0 * (1 + (pose.sx ?? 0) * move) * scale;
    const y1 = (bottom + (y0 - bottom) * (1 + (pose.sy ?? 0) * move)) * scale;
    const x = x1 * Math.cos(roll) - y1 * Math.sin(roll) + (pose.dx ?? 0) * move;
    const y = x1 * Math.sin(roll) + y1 * Math.cos(roll) + (pose.dy ?? 0) * move;
    most = Math.max(most, Math.abs(x), Math.abs(y));
  }
  return most;
}

/** How far a bubble-style shape reaches from the view box's center in one pose. It turns as a true solid. */
export function bubblePoseReach(shape: AvatarShape, pose: Pose, compact: boolean, jiggle = 0): number {
  const g = SHAPES[shape];
  const { move, tilt } = compact ? COMPACT_MOTION : FULL_MOTION;
  const extent = bubbleExtent(shape, g, pose.yaw ?? 0, pose.pitch ?? 0, (pose.roll ?? 0) * tilt);
  const bottom = g.type === "prism" ? g.h / 2 : g.ry;
  const scale = 1 + (pose.sc ?? 0) * move;
  const squashY = (1 + (pose.sy ?? 0) * move) * (1 + jiggle);
  const x = extent.x * (1 - jiggle) * (1 + (pose.sx ?? 0) * move) * scale + Math.abs((pose.dx ?? 0) * move);
  const dy = (pose.dy ?? 0) * move;
  const up = (bottom + (extent.top - bottom) * squashY) * scale + dy;
  const down = (bottom + (extent.bottom - bottom) * squashY) * scale + dy;
  return Math.max(x, Math.abs(up), Math.abs(down));
}

const MAX_JIGGLE = 0.06;

// Each extent is linear in the spring offset, so the two endpoints cover every frame.
function gummyPoseReach(shape: AvatarShape, pose: Pose, compact: boolean): number {
  const limit = MAX_JIGGLE * (compact ? COMPACT_MOTION : FULL_MOTION).move;
  return Math.max(bubblePoseReach(shape, pose, compact, -limit), bubblePoseReach(shape, pose, compact, limit));
}
