import { avatarGazeToward, type AgentAvatar, type AvatarGaze } from "@skishes/protocol";
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { describeGaze, setRestGaze } from "../avatar/gaze.ts";
import { updatePreferences, useStore } from "../store.ts";
import { BotFigure, LittleAvatar } from "./AgentAvatar.tsx";

/** How far one arrow key press moves the direction, and how far it moves with Shift. */
const STEP = 0.1;
const BIG_STEP = 0.25;
/** A drag that ends this close to the center snaps back to straight ahead. */
const SNAP = 0.08;
const PREVIEW_SIZE = 88;

/**
 * Settings → Appearance: where resting avatars look. The person drags on a disk around a
 * preview avatar, and every avatar on the page turns with the drag. Letting go saves it.
 */
export function AvatarGazeSetting() {
  const saved = useStore((s) => s.preferences.avatarGaze);
  const avatar = useStore((s) => previewAvatar(s.agents.find((a) => a.id === s.view.agentId)?.avatar, s.agents.map((a) => a.avatar)));
  const palette = useStore((s) => s.preferences.palette);
  const [draft, setDraft] = useState<AvatarGaze | null>(null);
  const pad = useRef<HTMLDivElement>(null);
  const gaze = draft ?? saved;
  const straight = gaze.x === 0 && gaze.y === 0;

  const pointAt = (event: PointerEvent): AvatarGaze => {
    const box = pad.current!.getBoundingClientRect();
    const radius = box.width / 2;
    const point = avatarGazeToward((event.clientX - box.left - radius) / radius, (event.clientY - box.top - radius) / radius);
    return Math.hypot(point.x, point.y) < SNAP ? { x: 0, y: 0 } : point;
  };

  const move = (next: AvatarGaze) => {
    setDraft(next);
    setRestGaze(next);
  };

  const save = (next: AvatarGaze) => {
    setDraft(null);
    if (next.x === saved.x && next.y === saved.y) return setRestGaze(saved);
    void updatePreferences({ avatarGaze: next });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.shiftKey ? BIG_STEP : STEP;
    const nudge: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    if (event.key === "Home") {
      event.preventDefault();
      return save({ x: 0, y: 0 });
    }
    const delta = nudge[event.key];
    if (!delta) return;
    event.preventDefault();
    save(avatarGazeToward(gaze.x + delta[0], gaze.y + delta[1]));
  };

  return (
    <div className="gaze-setting">
      <div
        ref={pad}
        className="gaze-pad"
        role="slider"
        tabIndex={0}
        aria-label="Where Skishes look"
        aria-roledescription="direction pad"
        aria-valuemin={-100}
        aria-valuemax={100}
        aria-valuenow={Math.round(gaze.x * 100)}
        aria-valuetext={describeGaze(gaze)}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          event.currentTarget.focus();
          move(pointAt(event));
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) move(pointAt(event));
        }}
        onPointerUp={(event) => {
          if (draft) save(pointAt(event));
        }}
        onPointerCancel={() => {
          setDraft(null);
          setRestGaze(saved);
        }}
        onKeyDown={onKeyDown}
      >
        <span className="gaze-pad-cross" aria-hidden="true" />
        {/* The dot comes before the avatar, so the avatar covers it while it looks straight ahead. */}
        <span
          className="gaze-pad-dot"
          aria-hidden="true"
          style={{ left: `${50 + gaze.x * 50}%`, top: `${50 + gaze.y * 50}%` }}
        />
        <span className="gaze-pad-avatar" aria-hidden="true">
          {avatar?.kind === "little" ? (
            <LittleAvatar avatar={avatar} size={PREVIEW_SIZE} gaze={gaze} />
          ) : avatar?.kind === "bot" ? (
            <BotFigure shape={avatar.shape} color={avatar.color} mouth={avatar.mouth === true} botStyle={avatar.style ?? "flat"} wear={avatar.wear} size={PREVIEW_SIZE} gaze={gaze} />
          ) : (
            <BotFigure shape="block" color={palette} size={PREVIEW_SIZE} gaze={gaze} />
          )}
        </span>
      </div>
      <div className="gaze-setting-text">
        <strong>Where Skishes look</strong>
        <span className="field-note">
          Drag to choose where a resting Skish faces. It still glances around, and it turns toward a pointer that comes
          close.
        </span>
        <button type="button" className="button" disabled={straight} onClick={() => save({ x: 0, y: 0 })}>
          Reset to straight ahead
        </button>
      </div>
    </div>
  );
}

/** The open Skish's avatar when it can turn, or else the first Skish's that can. */
function previewAvatar(open: AgentAvatar | undefined, all: AgentAvatar[]): AgentAvatar | undefined {
  const turns = (avatar: AgentAvatar | undefined) => avatar?.kind === "bot" || avatar?.kind === "little";
  return turns(open) ? open : all.find(turns);
}
