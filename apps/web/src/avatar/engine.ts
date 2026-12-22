/**
 * The bot avatar's motion engine. A bot is a solid body (a shape with depth, or a round one)
 * with two stroked eyes. Its motion comes from clips: keyframes on rotation, position,
 * squash, scale, and blink. A state plays a list of clips over a base pose. Actions
 * such as a nod play once on top. Both styles use the same solid in body.ts. See docs/avatars.md and
 * /avatars.
 */
import type { AvatarColor, AvatarGaze, AvatarShape, AvatarStyle, AvatarWear } from "@skishes/protocol";
import { BotBody, bodyExtent, shadowReach, clamp } from "./body.ts";
import { lookWith, restGaze } from "./gaze.ts";
import { watchNear } from "./near.ts";

export type AvatarGesture = "sending" | "receiving" | "filed" | "scheduled";

export type AvatarState =
  | AvatarGesture
  | "question"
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

const P = ["yaw", "pitch", "roll", "dx", "dy", "sx", "sy", "sc", "bl"] as const;
type Param = (typeof P)[number];
type Pose = Partial<Record<Param, number>>;
type Frame = Record<Param, number>;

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
  sending: {
    d: 1.5,
    keys: [[0, {}], [0.5, { yaw: 35, pitch: 5, roll: 10, dx: 12, sy: 0.05, sx: -0.03 }], [1, {}]],
  },
  receiving: {
    d: 1.9,
    keys: [
      [0, {}], [0.21, {}],
      [0.54, { yaw: -33, roll: -7, dx: -8 }],
      [0.66, { yaw: -34, roll: -7, dx: -8, pitch: -21, sy: -0.09, sx: 0.05 }],
      [0.78, { yaw: -21, roll: -4, dx: -5 }], [1, {}],
    ],
  },
  filed: {
    d: 1.5,
    keys: [
      [0, {}], [0.35, { pitch: 24, yaw: -15, sy: 0.08, sx: -0.05 }],
      [0.48, { pitch: 16, yaw: -10, sy: 0.05 }],
      [0.67, { pitch: -23, bl: 1, sy: -0.15, sx: 0.09 }],
      [0.88, { sy: 0.055, sx: -0.03 }], [1, {}],
    ],
  },
  scheduled: {
    d: 2.3,
    keys: [
      [0, {}], [0.09, { bl: 1, sy: -0.1, sx: 0.06 }],
      [0.26, { pitch: 17, sy: 0.16, sx: -0.096, dy: -9 }],
      [0.42, {}], [0.53, { yaw: -32, roll: -6 }], [0.67, {}],
      [0.82, { yaw: 32, pitch: -10, roll: 6 }], [1, {}],
    ],
  },
  think: { d: 2.6, keys: [[0, {}], [0.5, { dy: -4 }], [1, {}]] },
  workRead: {
    d: 1.8,
    keys: [
      [0, {}], [0.04, {}], [0.18, { pitch: -6, dy: 2 }], [0.32, {}],
      [0.34, {}], [0.47, { pitch: -4.3, dy: 1.44 }], [0.6, {}], [1, {}],
    ],
  },
  speak: { d: 2.6, keys: [[0, {}], [0.25, { pitch: -6, yaw: -7 }], [0.5, { pitch: 3, yaw: 2 }], [0.75, { yaw: 8, pitch: -3 }], [1, {}]] },
  waitTilt: {
    d: 5.8,
    keys: [[0, {}], [0.11, {}], [0.38, { roll: 14, yaw: -9, pitch: 6 }], [0.65, {}], [1, {}]],
  },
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
  happy: [-8, 3, 0, -12, 8, 3, 8],
  sad: [-6, 3, 0, -1, 6, -4, 9],
  sleep: [-8, -1, 0, 6, 8, -1, 10],
} satisfies Record<string, Eye>;
type Face = keyof typeof FACES;

/** A mouth's width, curve, and opening, as multiples of `SMILE`. */
interface Mouth {
  w: number;
  c: number;
  o: number;
}
/** The mouth for each face: a small smile at rest, a frown when sad. */
const MOUTHS: Record<Face, Mouth> = {
  neutral: { w: 1, c: 0.4, o: 0 },
  open: { w: 0.8, c: 0.6, o: 0.28 },
  happy: { w: 1.3, c: 1, o: 0.5 },
  sad: { w: 0.9, c: -0.7, o: 0 },
  sleep: { w: 0.45, c: 0, o: 0.3 },
};
/** States whose mouth differs from their face's: a small "o" when the bot needs you. */
const STATE_MOUTHS: Partial<Record<AvatarState, Mouth>> = {
  blocked: { w: 0.5, c: 0, o: 0.55 },
};
/** The smile in body units: width, curve depth, and how far it opens. */
const SMILE = { w: 30, c: 16, o: 16 };
/** With a mouth, the eyes move up to make room, and the mouth sits below their usual place. */
const EYES_UP = 7;
const MOUTH_DOWN = 17;

interface StateDef {
  face: Face;
  clips: ClipName[];
  pose?: Pose;
  shuffle?: boolean;
  /** A slower motion that continues across clip boundaries, with its period in seconds. */
  wave?: { axis: "yaw" | "dy"; amplitude: number; period: number };
  /** How much the bot turns toward the pointer, from 0 to 1. */
  gaze?: number;
  /** 1 splits the body into three drops. */
  morph?: number;
  /** Body opacity. */
  dim?: number;
  noBlink?: boolean;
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
  working: { face: "neutral", pose: { pitch: -7 }, clips: ["workRead"], wave: { axis: "yaw", amplitude: 16, period: 2.8 } },
  speaking: { face: "neutral", clips: ["speak"], amp: true, gaze: 0.8 },
  waiting: { face: "neutral", clips: ["waitTilt"], wave: { axis: "dy", amplitude: 2, period: 4.6 } },
  question: { face: "open", pose: { roll: 18, pitch: 6, dy: -4 }, clips: ["breathe"] },
  sending: { face: "neutral", clips: ["sending"], next: "idle" },
  receiving: { face: "neutral", clips: ["receiving"], next: "idle" },
  filed: { face: "neutral", clips: ["filed"], next: "idle", noBlink: true },
  scheduled: { face: "neutral", clips: ["scheduled"], next: "idle", noBlink: true },
  blocked: { face: "open", clips: ["attention"] },
  done: { face: "happy", clips: ["celebrate"], next: "idle", hold: 1.6 },
  error: { face: "sad", pose: { dy: 7, pitch: -14, sy: -0.04 }, clips: ["shake", "still", "still"], next: "idle", hold: 0 },
  asleep: { face: "sleep", pose: { dy: 6, pitch: -8 }, clips: ["deep"], dim: 0.5, noBlink: true },
};

/** What each state means and how it moves, for the gallery and the docs. */
export const STATE_INFO: { state: AvatarState; label: string; trigger: string; motion: string }[] = [
  { state: "idle", label: "Idle", trigger: "Nothing is running.", motion: "Breathes, blinks, and glances a little. Faces a pointer that comes close." },
  { state: "listening", label: "Listening", trigger: "The person is typing to this Skish.", motion: "Leans in with wide eyes, nods twice, and tilts its head." },
  { state: "ack", label: "Got it", trigger: "A reply starts.", motion: "One quick nod, then it moves on." },
  { state: "thinking", label: "Thinking", trigger: "Reasoning before the first text.", motion: "The body splits into three drops that ripple." },
  { state: "working", label: "Working", trigger: "A tool or command is running.", motion: "Scans from side to side with small nods and open eyes." },
  { state: "speaking", label: "Speaking", trigger: "The reply's text is streaming.", motion: "Stretches and settles with the words, with small nods." },
  { state: "waiting", label: "Waiting", trigger: "One step has run for over 30 seconds.", motion: "Tilts its head briefly, then faces forward again with open eyes." },
  { state: "sending", label: "Pass it on", trigger: "A message reaches another Skish.", motion: "Leans toward the recipient." },
  { state: "receiving", label: "Received", trigger: "Another Skish sent a message.", motion: "Turns back and nods." },
  { state: "filed", label: "Filed away", trigger: "An edit to active memory succeeds.", motion: "Looks up, closes its eyes and nods." },
  { state: "question", label: "Your turn", trigger: "A question needs your answer.", motion: "Tilts its head until you answer." },
  { state: "scheduled", label: "On the clock", trigger: "A scheduled task starts.", motion: "Stretches and looks both ways." },
  { state: "blocked", label: "Needs you", trigger: "An approval or secret request waits.", motion: "Faces you, hops twice and wiggles, then waits." },
  { state: "done", label: "Done", trigger: "A reply finished.", motion: "Happy eyes, a hop with one spin, then idle." },
  { state: "error", label: "Error", trigger: "A reply failed.", motion: "Sinks and shakes its head, then recovers." },
  { state: "asleep", label: "Asleep", trigger: "No activity for a day.", motion: "Eyes shut, dimmed, slow deep breaths." },
];

export function gestureDurationMs(gesture: AvatarGesture): number {
  return CLIPS[gesture].d * 1000;
}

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
/** States that leave the avatar free to face a nearby pointer. Every other state's motion comes first. */
export const FACES_POINTER: ReadonlySet<AvatarState> = new Set(["idle", "listening"]);

/**
 * Prism shapes have depth, and their eyes sit on the front face. Round shapes keep their
 * outline when they turn, and their eyes wrap around the surface.
 */
export type Geometry =
  | ({ type: "prism"; w: number; h: number; eyeX: number; eyeY: number } &
      ({ rx: number } | { outline: string }))
  | { type: "drop"; rx: number; ry: number; tip: number; eyeAngle: number; eyeY: number }
  | { type: "round"; rx: number; ry: number; eyeAngle: number; eyeY: number };

export const SHAPES: Record<AvatarShape, Geometry & { label: string }> = {
  block: { label: "Block", type: "prism", w: 120, h: 120, rx: 36, eyeX: 22, eyeY: 5 },
  coin: { label: "Disk", type: "prism", w: 124, h: 124, rx: 62, eyeX: 22, eyeY: 3 },
  capsule: { label: "Capsule", type: "prism", w: 156, h: 96, rx: 48, eyeX: 24, eyeY: 4 },
  tower: { label: "Tower", type: "prism", w: 96, h: 140, rx: 40, eyeX: 19, eyeY: -8 },
  sphere: { label: "Sphere", type: "round", rx: 64, ry: 64, eyeAngle: 21, eyeY: 4 },
  egg: { label: "Egg", type: "round", rx: 56, ry: 70, eyeAngle: 24, eyeY: -2 },
  drop: { label: "Drop", type: "drop", rx: 56, ry: 70, tip: 7, eyeAngle: 24, eyeY: 10 },
  triangle: {
    label: "Triangle", type: "prism", w: 146, h: 130, eyeX: 19, eyeY: 12,
    outline: "M-10 -41 Q0 -50 10 -41 L46 29 Q50 38 46 44 Q43 48 35 48 H-35 Q-43 48 -46 44 Q-50 38 -46 29 Z",
  },
  clover: {
    label: "Clover", type: "prism", w: 138, h: 134, eyeX: 21, eyeY: 3,
    outline: "M0 -30 C9 -49 31 -50 43 -39 C50 -28 50 -10 32 0 C50 10 50 28 43 39 C31 50 9 49 0 30 C-9 49 -31 50 -43 39 C-50 28 -50 10 -32 0 C-50 -10 -50 -28 -43 -39 C-31 -50 -9 -49 0 -30 Z",
  },
  spark: {
    label: "Spark", type: "prism", w: 148, h: 140, eyeX: 17, eyeY: 1,
    outline: "M-6 -44 Q0 -50 6 -44 L19 -23 Q23 -19 28 -16 L44 -6 Q50 0 44 6 L28 16 Q23 19 19 23 L6 44 Q0 50 -6 44 L-19 23 Q-23 19 -28 16 L-44 6 Q-50 0 -44 -6 L-28 -16 Q-23 -19 -19 -23 Z",
  },
};

/**
 * The square view box for a shape: just large enough for the farthest that any state or
 * action carries its outline, so no pose is ever cut off. Small avatars move less (see
 * `COMPACT_MOTION`), so they fill more of their box.
 */
export function viewBoxFor(shape: AvatarShape, compact: boolean): string {
  const key = `${shape}:${compact}`;
  let half = viewBoxes.get(key);
  if (half === undefined) {
    const poses = everyPose();
    half = Math.ceil(Math.max(...poses.map((pose) => springReach(shape, pose, compact)))) + 2;
    if (!compact) half = Math.max(half, Math.ceil(shadowReach(SHAPES[shape])));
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
/** The farthest a bot turns toward a pointer that is close to it, in degrees. */
const NEAR_TURN = { yaw: 52, pitch: 39 };

const reduceMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const ease = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
};
const lerp = (a: number, b: number, f: number) => a + (b - a) * f;
const zero = (): Frame => ({ yaw: 0, pitch: 0, roll: 0, dx: 0, dy: 0, sx: 0, sy: 0, sc: 0, bl: 0 });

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
  private stateStart = 0;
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
    this.stateStart = this.start;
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
    if (def.wave) {
      const { axis, amplitude, period } = def.wave;
      out[axis] += gain * amplitude * Math.sin((2 * Math.PI * (now - this.stateStart)) / (period * 1000));
    }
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

// One loop draws every bot on the screen, and it stops when there are none or the page is hidden.
const bots = new Set<BotAvatar>();
/** Every moving bot by its element, on the screen or not. */
const moving = new Map<Element, BotAvatar>();
let screen: IntersectionObserver | null = null;

/** A bot that is scrolled out of view keeps its last pose, and moves again when it comes back. */
function watchScreen(svg: SVGSVGElement, bot: BotAvatar): void {
  screen ??= new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      const bot = moving.get(target);
      if (!bot) continue;
      if (isIntersecting) bots.add(bot);
      else bots.delete(bot);
    }
    wake();
  });
  moving.set(svg, bot);
  // It starts as if it were on the screen, so that its first pose is drawn either way.
  bots.add(bot);
  screen.observe(svg);
}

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
  /** Whether the bot turns toward the pointer from anywhere on the page, and not only from close by. */
  follow?: boolean;
  /** A still bot draws once at rest, for previews. */
  still?: boolean;
  /** Whether the bot has a mouth. It follows the face and moves with the words while speaking. */
  mouth?: boolean;
  /** Whether the bot blinks on its own. */
  blinks?: boolean;
  botStyle?: AvatarStyle;
  /** What the bot wears. A mustache takes the place of the mouth. */
  wear?: AvatarWear | undefined;
  /**
   * Where the bot looks at rest, in place of the person's choice. The bot then ignores a
   * nearby pointer. Settings uses it to preview a direction under the pointer that picks it.
   */
  gaze?: AvatarGaze;
}

/** One bot drawn into an `<svg>`. Call `destroy` when the element goes away. */
export class BotAvatar {
  readonly player: Player;
  private opts: Required<Omit<BotOptions, "gaze" | "wear">> & { wear: AvatarWear | null };
  private fixedGaze: AvatarGaze | null;
  private cur = zero();
  private face: number[] = [...FACES.neutral];
  private morph = 0;
  private opacity = 1;
  private jiggle = 0;
  private velocity = 0;
  private blinkTimer = 0;
  private secondBlink = 0;
  private body!: BotBody;
  private mouth: Mouth = { ...MOUTHS.neutral };
  /** The pull of a nearby pointer, and the eased turn toward it. */
  private pull = { x: 0, y: 0 };
  private near = { x: 0, y: 0 };
  private unwatch = () => {};

  constructor(private readonly svg: SVGSVGElement, options: BotOptions) {
    const { gaze, wear, ...settings } = options;
    this.opts = { compact: false, follow: false, still: false, mouth: false, blinks: true, botStyle: "flat", ...settings, wear: wear ?? null };
    this.fixedGaze = gaze ?? null;
    this.player = new Player(!options.follow);
    this.player.set("idle", performance.now());
    this.build();
    if (this.opts.still) {
      this.draw(0, performance.now());
      return;
    }
    // It starts out facing its resting direction, so a page of avatars does not turn on load.
    this.near = { ...(this.fixedGaze ?? restGaze()) };
    listenOnce();
    if (!this.opts.follow && !this.fixedGaze) this.unwatch = watchNear(svg, (x, y) => { this.pull = { x, y }; });
    watchScreen(svg, this);
    if (this.opts.blinks) this.scheduleBlink();
    wake();
  }

  /** Changes the shape, color, mouth, style, or what the bot wears, keeping the current state. */
  configure(shape: AvatarShape, color: AvatarColor, mouth: boolean, botStyle: AvatarStyle, wear: AvatarWear | null): void {
    const old = this.opts;
    if (shape === old.shape && color === old.color && mouth === old.mouth && botStyle === old.botStyle && JSON.stringify(wear) === JSON.stringify(old.wear)) return;
    this.opts = { ...old, shape, color, mouth, botStyle, wear };
    this.build();
    if (!bots.has(this)) this.draw(0, performance.now());
  }

  /** Changes the fixed resting direction of a bot that was made with one. */
  setGaze(gaze: AvatarGaze): void {
    if (this.fixedGaze) this.fixedGaze = gaze;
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
    moving.delete(this.svg);
    screen?.unobserve(this.svg);
    this.unwatch();
    window.clearTimeout(this.blinkTimer);
    window.clearTimeout(this.secondBlink);
  }

  private scheduleBlink(): void {
    this.blinkTimer = window.setTimeout(() => {
      const def = STATES[this.player.state];
      if (bots.has(this) && !def.noBlink && !def.morph) {
        this.poke("blink");
        if (Math.random() < 0.2) this.secondBlink = window.setTimeout(() => this.poke("blink"), 230);
      }
      this.scheduleBlink();
    }, 1800 + Math.random() * 4200);
  }

  private build(): void {
    const { svg } = this;
    const { shape, color, compact, still, botStyle, wear } = this.opts;
    svg.replaceChildren();
    svg.setAttribute("viewBox", viewBoxFor(shape, compact));
    this.jiggle = this.velocity = 0;
    this.body = new BotBody(svg, `bot${uid++}`, shape, SHAPES[shape], color, { compact, mouth: this.hasMouth, gummy: botStyle === "gummy", wear, springs: !still && !reduceMotion });
  }

  /** A mustache sits where the mouth would be. */
  private get hasMouth(): boolean {
    return this.opts.mouth && !this.opts.wear?.face;
  }

  /** Draws one frame. `dt` is in seconds. */
  draw(dt: number, now: number): void {
    const def = STATES[this.player.state];
    const still = this.opts.still;
    const target = still ? zero() : this.player.target(now, audio);
    // How much the bot turns toward a pointer that it follows from across the page.
    const gaze = !still && this.opts.follow && now - pointer.at < 2500 ? def.gaze ?? 0 : 0;
    const following = gaze > 0;
    if (following) {
      const box = this.svg.getBoundingClientRect();
      const gx = clamp((pointer.x - (box.left + box.width / 2)) / 260, -1, 1) * gaze;
      const gy = clamp((pointer.y - (box.top + box.height / 2)) / 260, -1, 1) * gaze;
      target.yaw += gx * GAZE_TURN.yaw;
      target.pitch -= gy * GAZE_TURN.pitch;
    }
    // At rest, the bot looks toward a nearby pointer, or else its resting direction. A pointer
    // that it follows from across the page replaces both.
    const facing = FACES_POINTER.has(this.player.state) && !following;
    const look = facing ? lookWith(this.pull, this.fixedGaze ?? restGaze()) : { x: 0, y: 0 };
    const kn = 1 - Math.exp(-dt * 10);
    this.near.x += (look.x - this.near.x) * kn;
    this.near.y += (look.y - this.near.y) * kn;
    target.yaw += this.near.x * NEAR_TURN.yaw;
    target.pitch -= this.near.y * NEAR_TURN.pitch;
    const k = still ? 1 : 1 - Math.exp(-dt * 14);
    for (const p of P) {
      if (p === "bl") {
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
    if (!still && !reduceMotion) {
      // Let the body settle after a hop. Limit the time step when a tab resumes.
      const step = Math.min(dt, 1 / 30);
      const target = Math.max(-0.12, Math.min(0.12, this.cur.dy / 225 + this.cur.sy * 0.35));
      this.velocity = (this.velocity + (target - this.jiggle) * 330 * step) * Math.exp(-7 * step);
      this.jiggle += step * this.velocity;
    }
    this.render(now);
  }

  private render(now: number): void {
    const c = this.cur;
    const m = this.morph;
    const { move, tilt } = this.opts.compact ? COMPACT_MOTION : FULL_MOTION;
    const wave = (i: number) => Math.sin((now / 1000) * 5.5 - i * 1.15) * 7 * m;
    const jiggle = Math.max(-MAX_JIGGLE, Math.min(MAX_JIGGLE, this.jiggle)) * move;
    this.body.render({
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
      eyeLift: this.hasMouth ? EYES_UP : 0,
      mouth: this.hasMouth ? { d: this.mouthShape(), down: MOUTH_DOWN } : null,
      now,
    });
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
 * Every pose that a state's clips can reach, including the turn toward the pointer or the
 * resting direction, and the one-shot actions. Tests use it to prove that no pose leaves the view box.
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
  // A nearby pointer pulls in any direction, with a full turn at most.
  const addNear = (base: Pose, key: Pose) => {
    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2;
      add(base, { ...key, yaw: (key.yaw ?? 0) + Math.cos(angle) * NEAR_TURN.yaw, pitch: (key.pitch ?? 0) - Math.sin(angle) * NEAR_TURN.pitch }, 0);
    }
  };
  for (const [state, def] of Object.entries(STATES) as [AvatarState, StateDef][]) {
    const base = def.pose ?? {};
    const mic = def.mic ? { sc: 0.06, sy: 0.03 } : {};
    const amp = def.amp ? { sy: 0.09, sx: -0.04, dy: -3 } : {};
    for (const name of def.clips) {
      for (const [, key] of (CLIPS[name] as Clip).keys) {
        const extra: Pose = {};
        for (const p of P) extra[p] = (key[p] ?? 0) + ((mic as Pose)[p] ?? 0) + ((amp as Pose)[p] ?? 0);
        if (def.wave) {
          const { axis, amplitude } = def.wave;
          for (const sign of [-1, 1]) add(base, { ...extra, [axis]: (extra[axis] ?? 0) + sign * amplitude }, def.gaze ?? 0);
        } else add(base, extra, def.gaze ?? 0);
        if (FACES_POINTER.has(state)) addNear(base, extra);
      }
    }
    for (const action of ACTIONS) {
      for (const [, key] of (CLIPS[action.action] as Clip).keys) {
        add(base, key, 0);
        // A resting bot plays an action while it faces its resting direction or a pointer.
        if (FACES_POINTER.has(state)) addNear(base, key);
      }
    }
  }
  return poses;
}

export function poseReach(shape: AvatarShape, pose: Pose, compact: boolean, jiggle = 0): number {
  const g = SHAPES[shape];
  const { move, tilt } = compact ? COMPACT_MOTION : FULL_MOTION;
  const extent = bodyExtent(shape, g, pose.yaw ?? 0, pose.pitch ?? 0, (pose.roll ?? 0) * tilt);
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
function springReach(shape: AvatarShape, pose: Pose, compact: boolean): number {
  const limit = MAX_JIGGLE * (compact ? COMPACT_MOTION : FULL_MOTION).move;
  return Math.max(poseReach(shape, pose, compact, -limit), poseReach(shape, pose, compact, limit));
}
