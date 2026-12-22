import type {
  AgentAvatar as Avatar,
  AgentSummary,
  AvatarGaze,
  AvatarColor,
  AvatarShape,
  AvatarStyle,
  AvatarWear,
  LettersAvatar as LettersAvatarValue,
  LittleAvatar as LittleAvatarValue,
} from "@skishes/protocol";
import { useEffect, useId, useMemo, useRef } from "react";
import { type AvatarState, BotAvatar, FACES_POINTER } from "../avatar/engine.ts";
import { restWeight } from "../avatar/gaze.ts";
import { agentMood } from "../avatar/mood.ts";
import { lettersSvg } from "../avatar/letters.ts";
import { watchNear } from "../avatar/near.ts";
import { littleColors, littleMood, littleSvg } from "../avatar/little.ts";
import { colorBackground } from "../avatar/palette.ts";
import { useNow } from "../hooks.ts";
import { api, useStore } from "../store.ts";

type AgentLook = Pick<AgentSummary, "id" | "name" | "avatar">;

/**
 * An agent's avatar. A bot or a Little Skish moves with what the agent is doing, unless
 * `state` sets it, and faces a mouse pointer that comes close. Letters and pictures stay still.
 */
export function AgentAvatar({
  agent,
  size,
  state,
  follow = false,
  className,
}: {
  agent: AgentLook;
  size: number;
  state?: AvatarState;
  /** Whether the bot turns toward the pointer from anywhere on the page. Use it on large avatars only. */
  follow?: boolean;
  className?: string;
}) {
  if (agent.avatar.kind === "little") {
    if (state) return <LittleAvatar avatar={agent.avatar} size={size} state={state} seed={agent.id} className={className} />;
    return <LiveLittle agent={agent} avatar={agent.avatar} size={size} className={className} />;
  }
  if (agent.avatar.kind !== "bot") return <StillAvatar agent={agent} avatar={agent.avatar} size={size} className={className} />;
  const { shape, color, wear } = agent.avatar;
  const mouth = agent.avatar.mouth === true;
  const botStyle = agent.avatar.style ?? "flat";
  if (state) return <BotFigure shape={shape} color={color} mouth={mouth} botStyle={botStyle} wear={wear} size={size} state={state} follow={follow} className={className} />;
  return <LiveBot agent={agent} shape={shape} color={color} mouth={mouth} botStyle={botStyle} wear={wear} size={size} follow={follow} className={className} />;
}

function LiveBot({
  agent,
  shape,
  color,
  mouth,
  botStyle,
  wear,
  size,
  follow,
  className,
}: {
  agent: AgentLook;
  shape: AvatarShape;
  color: AvatarColor;
  mouth: boolean;
  botStyle: AvatarStyle;
  wear: AvatarWear | undefined;
  size: number;
  follow: boolean;
  className: string | undefined;
}) {
  const mood = useLiveMood(agent.id);
  return <BotFigure shape={shape} color={color} mouth={mouth} botStyle={botStyle} wear={wear} size={size} state={mood} follow={follow} className={className} />;
}

/** What an agent is doing, as an avatar state, from its threads and live events. */
function useLiveMood(agentId: string): AvatarState {
  const running = useStore((s) => s.threads.some((t) => t.agentId === agentId && t.status === "running"));
  // A running reply can turn into "waiting" with no new event, so check it more often.
  const now = useNow(running ? 5_000 : 60_000);
  return useStore((s) =>
    agentMood(agentId, s.threads, s.avatarSignals, Math.max(now, Date.now()), {
      composing: s.composingTo === agentId,
      gesture: s.avatarGestures[agentId]?.gesture,
      sleep: s.preferences.avatarSleep,
    }),
  );
}

function LiveLittle({ agent, avatar, size, className }: { agent: AgentLook; avatar: LittleAvatarValue; size: number; className: string | undefined }) {
  const mood = useLiveMood(agent.id);
  return <LittleAvatar avatar={avatar} size={size} state={mood} seed={agent.id} className={className} />;
}

/**
 * A Little Skish in an `<svg>`. Its moods are CSS animations in styles.css. `seed` offsets
 * the animations, so a page of them does not blink in step. `still` turns the animations off,
 * for the small choices in the editor. `gaze` fixes where it looks at rest, and it then ignores
 * a nearby pointer.
 */
export function LittleAvatar({
  avatar,
  size,
  state = "idle",
  seed,
  still = false,
  gaze,
  className,
}: {
  avatar: Pick<LittleAvatarValue, "color" | "shape" | "face">;
  size: number;
  state?: AvatarState;
  seed?: string;
  still?: boolean;
  gaze?: AvatarGaze;
  className?: string | undefined;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const fallbackSeed = useId();
  const mood = littleMood(state);
  const { fill, eye } = littleColors(avatar.color);
  const markup = useMemo(() => littleSvg(avatar, mood), [avatar.shape, avatar.face, mood]);
  const offset = useMemo(() => {
    let hash = 0;
    for (const char of seed ?? fallbackSeed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    return -(hash % 5000) / 1000;
  }, [seed, fallbackSeed]);
  useEffect(() => {
    const element = svg.current!;
    if (still || gaze) return;
    return watchNear(element, (x, y) => {
      element.style.setProperty("--near-x", x.toFixed(3));
      element.style.setProperty("--near-y", y.toFixed(3));
      element.style.setProperty("--rest-weight", restWeight({ x, y }).toFixed(3));
    });
  }, [still, !gaze]);
  return (
    <svg
      ref={svg}
      className={`little-avatar lsk-${mood}${still ? " lsk-still" : FACES_POINTER.has(state) ? " lsk-near" : ""}${className ? ` ${className}` : ""}`}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      aria-hidden="true"
      focusable="false"
      style={{
        fill,
        color: eye,
        ["--lsk-delay" as string]: `${offset}s`,
        ...(gaze ? { ["--rest-x" as string]: gaze.x, ["--rest-y" as string]: gaze.y } : {}),
      }}
      // The markup comes from littleSvg, which builds it from fixed shapes and numbers.
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  );
}

/** A bot in an `<svg>`. `onBot` gives the engine to callers that play actions on it. */
export function BotFigure({
  shape,
  color,
  mouth = false,
  botStyle = "flat",
  wear,
  size,
  state = "idle",
  replay = 0,
  follow = false,
  still = false,
  gaze,
  className,
  onBot,
}: {
  shape: AvatarShape;
  color: AvatarColor;
  mouth?: boolean;
  /** Draws the bot in the selected style. */
  botStyle?: AvatarStyle;
  /** What the bot wears. Hats reach a little above the `<svg>`, so its container must not clip it. */
  wear?: AvatarWear | undefined;
  size: number;
  state?: AvatarState;
  follow?: boolean;
  still?: boolean;
  /** Fixes where the bot looks at rest, for a preview. It then ignores a nearby pointer. */
  gaze?: AvatarGaze;
  className?: string | undefined;
  /** Increment to repeat a finished gesture in the gallery. */
  replay?: number;
  onBot?: (bot: BotAvatar | null) => void;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const bot = useRef<BotAvatar | null>(null);
  const compact = size < 64;

  useEffect(() => {
    const created = new BotAvatar(svg.current!, { shape, color, mouth, botStyle, wear, compact, follow, still, ...(gaze ? { gaze } : {}) });
    bot.current = created;
    onBot?.(created);
    return () => {
      created.destroy();
      bot.current = null;
      onBot?.(null);
    };
    // Shape, color, mouth, style, accessories, and state change in place below; these need a new engine.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compact, follow, still, !gaze]);

  useEffect(() => {
    if (gaze) bot.current?.setGaze(gaze);
  }, [gaze?.x, gaze?.y]);

  // The bot compares what it wears by value, because each update from the host makes a new object.
  useEffect(() => bot.current?.configure(shape, color, mouth, botStyle, wear ?? null), [shape, color, mouth, botStyle, wear]);
  useEffect(() => bot.current?.setState(state), [state, replay, compact, follow, still]);

  return (
    <svg
      ref={svg}
      className={`bot-avatar${wear?.head ? " has-hat" : ""}${className ? ` ${className}` : ""}`}
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
    />
  );
}

function StillAvatar({
  agent,
  avatar,
  size,
  className,
}: {
  agent: AgentLook;
  avatar: Exclude<Avatar, { kind: "bot" } | { kind: "little" }>;
  size: number;
  className: string | undefined;
}) {
  const style = { width: size, height: size, borderRadius: Math.round(size * 0.28) };
  if (avatar.kind === "image") {
    return (
      <img
        className={`avatar-picture${className ? ` ${className}` : ""}`}
        src={api.agentAvatarPath(agent.id, avatar.version)}
        alt=""
        aria-hidden="true"
        style={style}
        draggable={false}
      />
    );
  }
  return <LettersAvatar avatar={avatar} size={size} className={className} />;
}

/**
 * Letters as SVG. Plain letters sit on a colored tile, which is the element's background.
 * Bubble letters are stickers with no tile, like a bot.
 */
export function LettersAvatar({ avatar, size, className }: { avatar: LettersAvatarValue; size: number; className?: string | undefined }) {
  const id = `letters${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const svg = useMemo(() => lettersSvg(avatar, size, id), [avatar, size, id]);
  const bubble = avatar.style === "bubble";
  return (
    <span
      className={`avatar-letters${bubble ? " avatar-letters-bubble" : ""}${className ? ` ${className}` : ""}`}
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        ...(bubble ? {} : { borderRadius: Math.round(size * 0.28), background: colorBackground(avatar.color) }),
      }}
      // The markup comes from lettersSvg, which escapes the letters.
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
