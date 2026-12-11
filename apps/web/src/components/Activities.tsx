import { summarizeSteps, type Activity } from "@skishes/protocol";
import { useState } from "react";
import { withEllipsis } from "../avatar/mood.ts";
import { formatElapsedVerbose } from "../sidebar.ts";
import { activityIcon, Icon } from "./Icon.tsx";

/** One summary line for the steps behind an answer. It opens to show each step. */
export function Activities({
  activities,
  streaming,
  startedAt,
  completedAt,
  elapsedMs,
}: {
  activities: Activity[];
  streaming: boolean;
  startedAt?: number;
  completedAt?: number;
  elapsedMs?: number;
}) {
  const [open, setOpen] = useState(false);
  if (activities.length === 0) return null;

  const running = activities.findLast((activity) => activity.status === "running");
  const label = streaming && running ? withEllipsis(running.title) : summarizeSteps(activities);
  const lead = running ?? activities[activities.length - 1]!;
  const durationMs = streaming
    ? elapsedMs
    : startedAt !== undefined && completedAt !== undefined
      ? Math.max(0, completedAt - startedAt)
      : undefined;
  const timeLabel = durationMs !== undefined && durationMs >= 1000 ? formatElapsedVerbose(durationMs) : null;

  return (
    <div className={`activities${open ? " open" : ""}`}>
      <button
        type="button"
        className={`activities-toggle${streaming && running ? " live" : ""}`}
        onClick={() => setOpen(!open)}
        aria-expanded={open}
      >
        <Icon name={activityIcon[lead.kind]} size={15} />
        <span>{label}</span>
        {timeLabel && <span className="activities-time">· {timeLabel}</span>}
        <span className="chevron">
          <Icon name="chevron" size={14} />
        </span>
      </button>
      {open && (
        <ol className="activity-list">
          {activities.map((activity) => (
            <ActivityRow key={activity.id} activity={activity} />
          ))}
        </ol>
      )}
    </div>
  );
}

function ActivityRow({ activity }: { activity: Activity }) {
  const [open, setOpen] = useState(false);
  const title = (
    <>
      <Icon name={activityIcon[activity.kind]} size={14} />
      <span className="activity-title">{activity.title}</span>
      {activity.status === "failed" && <span className="activity-failed">failed</span>}
    </>
  );
  return (
    <li className={`activity ${activity.status}`}>
      {activity.detail ? (
        <button type="button" className="activity-head" onClick={() => setOpen(!open)} aria-expanded={open}>
          {title}
        </button>
      ) : (
        <div className="activity-head">{title}</div>
      )}
      {open && activity.detail && <pre className="activity-detail">{activity.detail}</pre>}
    </li>
  );
}
