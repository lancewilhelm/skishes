/**
 * Paper confetti on a canvas. Each piece is thrown, slowed by the air, pulled down, and flutters as it falls: it
 * tumbles (which is why a flat piece flickers between its face and its edge) and drifts sideways with the tumble.
 * Positions are in CSS pixels of the canvas's own box.
 */

export const COLORS = ["#2f6bff", "#8b5cf6", "#ff4f8b", "#ff8a1f", "#ffc21a", "#19b56f", "#12b5d6"];
/** The same colours a shade darker: the back of a piece as it turns over. */
const BACKS = ["#2454cc", "#6d45cc", "#d63f73", "#d66f14", "#dba30f", "#12935a", "#0e93ae"];

const GRAVITY = 760;
const MOST = 9000;
/** Seconds a piece takes to fade at the end of its life. */
const FADE = 0.45;

const SQUARE = 0, DOT = 1, RIBBON = 2;

interface Piece {
  x: number; y: number; vx: number; vy: number;
  /** Seconds lived; below zero it has not been thrown yet. */
  age: number; life: number;
  shape: number; color: number; w: number; h: number;
  turn: number; spin: number;
  tumble: number; tumbling: number;
  drag: number; sway: number;
  still: boolean;
}

export interface Shot {
  x: number; y: number;
  /** Direction of the throw in radians: -PI / 2 is straight up. */
  angle: number;
  /** Full width of the cone, in radians. */
  spread: number;
  speed: number;
  pieces: number;
  /** Throws are spread over this many seconds. */
  over?: number;
  /** Seconds before the first piece leaves: a second volley after the first. */
  after?: number;
  /** Pieces start anywhere along a line this wide, centred on x. */
  along?: number;
  /** Size of the pieces, 1 being the usual. */
  scale?: number;
  /** A cannon's throw: pieces leave at every strength, so they string out along the way instead of travelling as a clump. */
  loose?: boolean;
}

export interface Confetti {
  fire(shot: Shot): void;
  /** How many pieces are in the air. */
  count(): number;
  dispose(): void;
}

/** A small seeded generator, so the same presses always throw the same confetti. */
function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `zoom` is how much the page around the canvas is scaled up: the canvas keeps that many more pixels so its pieces stay sharp. */
export function createConfetti(canvas: HTMLCanvasElement, zoom = 1): Confetti {
  const ctx = canvas.getContext("2d")!;
  const random = seeded(20261209);
  const between = (low: number, high: number) => low + (high - low) * random();
  const calm = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  let pieces: Piece[] = [];
  let raf = 0, last = 0, width = 0, height = 0, dpr = 1;

  const fit = () => {
    const w = canvas.offsetWidth, h = canvas.offsetHeight, ratio = Math.min(2, window.devicePixelRatio || 1) * zoom;
    if (w === width && h === height && ratio === dpr) return;
    width = w; height = h; dpr = ratio;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  };

  const step = (dt: number) => {
    let kept = 0;
    for (const p of pieces) {
      p.age += dt;
      if (p.age < 0) { pieces[kept++] = p; continue; }
      if (!p.still) {
        const slow = Math.exp(-p.drag * dt);
        p.vx *= slow; p.vy = p.vy * slow + GRAVITY * dt;
        p.tumble += p.tumbling * dt; p.turn += p.spin * dt;
        // A falling piece slides off to the side it is tipped towards, more so once the throw has left it.
        const flutter = p.sway * Math.cos(p.tumble) * Math.min(1, p.age * 1.4);
        p.x += (p.vx + flutter) * dt; p.y += p.vy * dt;
      }
      if (p.age < p.life && p.y < height + 40 && p.x > -60 && p.x < width + 60) pieces[kept++] = p;
    }
    pieces.length = kept;
  };

  const draw = () => {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.lineCap = "round";
    for (const p of pieces) {
      if (p.age < 0) continue;
      const left = p.life - p.age;
      const alpha = Math.min(1, left / FADE) * (p.still ? Math.min(1, p.age / 0.2) : 1);
      // Thrown small, full size a moment later: a piece leaving the hand, not appearing in the air.
      const grow = p.still ? 1 : Math.min(1, 0.35 + p.age / 0.09);
      const face = Math.cos(p.tumble), cos = Math.cos(p.turn) * dpr * grow, sin = Math.sin(p.turn) * dpr * grow;
      ctx.globalAlpha = alpha;
      ctx.setTransform(cos, sin, -sin, cos, p.x * dpr, p.y * dpr);
      if (p.shape === RIBBON) {
        // A curl of paper: its bend swings from one side to the other as it turns.
        const half = p.w / 2, bend = p.h * face;
        ctx.strokeStyle = COLORS[p.color]!; ctx.lineWidth = 2.1;
        ctx.beginPath();
        ctx.moveTo(-half, 0);
        ctx.bezierCurveTo(-half / 2, bend, -half / 4, bend, 0, 0);
        ctx.bezierCurveTo(half / 4, -bend, half / 2, -bend, half, 0);
        ctx.stroke();
      } else {
        ctx.fillStyle = face < 0 ? BACKS[p.color]! : COLORS[p.color]!;
        // Seen edge on, a piece is still a sliver, never nothing.
        const tall = Math.max(0.12, Math.abs(face)) * p.h;
        if (p.shape === DOT) { ctx.beginPath(); ctx.ellipse(0, 0, p.w / 2, tall / 2, 0, 0, Math.PI * 2); ctx.fill(); }
        else ctx.fillRect(-p.w / 2, -tall / 2, p.w, tall);
      }
    }
    ctx.globalAlpha = 1;
  };

  const frame = (now: number) => {
    raf = 0;
    fit();
    // Fixed small steps, so a slow frame moves the pieces as far as a fast one would have.
    let dt = Math.min(0.1, last ? (now - last) / 1000 : 1 / 60);
    last = now;
    while (dt > 1e-6) { const part = Math.min(dt, 1 / 120); step(part); dt -= part; }
    draw();
    if (pieces.length) raf = requestAnimationFrame(frame); else last = 0;
  };

  return {
    fire({ x, y, angle, spread, speed, pieces: n, over = 0.05, after = 0, along = 0, scale = 1, loose = false }) {
      fit();
      for (let i = 0; i < n; i++) {
        const kind = random(), shape = kind < 0.5 ? SQUARE : kind < 0.72 ? DOT : RIBBON;
        // Most of a throw leaves near the middle of the cone and near full strength; a few stragglers fall short.
        const aim = angle + (random() + random() - 1) * spread * 0.5;
        const force = speed * (loose ? 0.22 + 0.78 * random() : 0.35 + 0.65 * Math.sqrt(random())) * (shape === RIBBON ? 0.9 : 1);
        const drag = between(2.5, 4.4), size = scale * between(0.8, 1.25);
        const piece: Piece = {
          x: x + (random() - 0.5) * along, y, vx: Math.cos(aim) * force, vy: Math.sin(aim) * force,
          age: -after - random() * over, life: between(2.3, 3.7),
          shape, color: Math.floor(random() * COLORS.length),
          w: shape === RIBBON ? 15 * size : shape === DOT ? 5.5 * size : between(6, 9) * size,
          h: shape === RIBBON ? between(3.5, 6) * size : shape === DOT ? 5.5 * size : between(5, 9) * size,
          turn: random() * Math.PI * 2, spin: between(-5, 5),
          tumble: random() * Math.PI * 2, tumbling: between(5, 13) * (random() < 0.5 ? -1 : 1),
          drag, sway: between(30, 95), still: calm,
        };
        if (calm) {
          // No flight for people who asked for less motion: the pieces show where they would have landed and fade.
          piece.x += piece.vx / drag; piece.y += piece.vy / drag;
          piece.life = between(1.1, 1.6); piece.age = 0;
        }
        pieces.push(piece);
      }
      if (pieces.length > MOST) pieces = pieces.slice(pieces.length - MOST);
      if (!raf) raf = requestAnimationFrame(frame);
    },
    count: () => pieces.length,
    dispose() {
      cancelAnimationFrame(raf); raf = 0; pieces = [];
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    },
  };
}
