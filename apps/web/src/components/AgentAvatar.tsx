import type { AgentAvatar as Avatar, AgentSummary, AvatarColor, AvatarShape, AvatarStyle, LettersAvatar as LettersAvatarValue } from "@skishes/protocol";
import { useEffect, useId, useMemo, useRef } from "react";
import { type AvatarState, BotAvatar } from "../avatar/engine.ts";
import { agentMood } from "../avatar/mood.ts";
import { lettersSvg } from "../avatar/letters.ts";
import { colorBackground } from "../avatar/palette.ts";
import { useNow } from "../hooks.ts";
import { api, useStore } from "../store.ts";

type AgentLook = Pick<AgentSummary, "id" | "name" | "avatar">;

/**
 * An agent's avatar. A bot moves with what the agent is doing, unless `state` sets it.
 * Letters and pictures stay still.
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
  /** Whether the bot turns toward the pointer. Use it on large avatars only. */
  follow?: boolean;
  className?: string;
}) {
  if (agent.avatar.kind !== "bot") return <StillAvatar agent={agent} avatar={agent.avatar} size={size} className={className} />;
  const { shape, color } = agent.avatar;
  const mouth = agent.avatar.mouth === true;
  const botStyle = agent.avatar.style ?? "flat";
  if (state) return <BotFigure shape={shape} color={color} mouth={mouth} botStyle={botStyle} size={size} state={state} follow={follow} className={className} />;
  return <LiveBot agent={agent} shape={shape} color={color} mouth={mouth} botStyle={botStyle} size={size} follow={follow} className={className} />;
}

function LiveBot({
  agent,
  shape,
  color,
  mouth,
  botStyle,
  size,
  follow,
  className,
}: {
  agent: AgentLook;
  shape: AvatarShape;
  color: AvatarColor;
  mouth: boolean;
  botStyle: AvatarStyle;
  size: number;
  follow: boolean;
  className: string | undefined;
}) {
  const running = useStore((s) => s.threads.some((t) => t.agentId === agent.id && t.status === "running"));
  // A running reply can turn into "waiting" with no new event, so check it more often.
  const now = useNow(running ? 5_000 : 60_000);
  const mood = useStore((s) =>
    agentMood(agent.id, s.threads, s.avatarSignals, Math.max(now, Date.now()), {
      composing: s.composingTo === agent.id,
      gesture: s.avatarGestures[agent.id]?.gesture,
    }),
  );
  return <BotFigure shape={shape} color={color} mouth={mouth} botStyle={botStyle} size={size} state={mood} follow={follow} className={className} />;
}

/** A bot in an `<svg>`. `onBot` gives the engine to callers that play actions on it. */
export function BotFigure({
  shape,
  color,
  mouth = false,
  botStyle = "flat",
  size,
  state = "idle",
  replay = 0,
  follow = false,
  still = false,
  className,
  onBot,
}: {
  shape: AvatarShape;
  color: AvatarColor;
  mouth?: boolean;
  /** Draws the bot in the selected style. */
  botStyle?: AvatarStyle;
  size: number;
  state?: AvatarState;
  follow?: boolean;
  still?: boolean;
  className?: string | undefined;
  /** Increment to repeat a finished gesture in the gallery. */
  replay?: number;
  onBot?: (bot: BotAvatar | null) => void;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const bot = useRef<BotAvatar | null>(null);
  const compact = size < 64;

  useEffect(() => {
    const created = new BotAvatar(svg.current!, { shape, color, mouth, botStyle, compact, follow, still });
    bot.current = created;
    onBot?.(created);
    return () => {
      created.destroy();
      bot.current = null;
      onBot?.(null);
    };
    // Shape, color, mouth, style, and state change in place below; these need a new engine.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compact, follow, still]);

  useEffect(() => bot.current?.configure(shape, color, mouth, botStyle), [shape, color, mouth, botStyle]);
  useEffect(() => bot.current?.setState(state), [state, replay, compact, follow, still]);

  return (
    <svg
      ref={svg}
      className={`bot-avatar${className ? ` ${className}` : ""}`}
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
  avatar: Exclude<Avatar, { kind: "bot" }>;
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
