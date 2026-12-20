import type { Activity } from "@skishes/protocol";
import { useState } from "react";
import { formatElapsedVerbose } from "../sidebar.ts";
import { stepsLine } from "../steps.ts";
import { activityIcon, Icon } from "./Icon.tsx";

/**
 * One summary line for the steps behind an answer. It opens to show each step. `statusRow` means
 * that the row above the message box shows the running step and the time of the answer.
 */
export function Activities({
  activities,
  streaming,
  statusRow = false,
  startedAt,
  completedAt,
  elapsedMs,
}: {
  activities: Activity[];
  streaming: boolean;
  statusRow?: boolean;
  startedAt?: number;
  completedAt?: number;
  elapsedMs?: number;
}) {
  const [open, setOpen] = useState(false);
  const line = stepsLine(activities, { streaming, statusRow });
  if (!line) return null;

  const { lead, label, finished, live } = line;
  const durationMs = streaming
    ? statusRow ? undefined : elapsedMs
    : startedAt !== undefined && completedAt !== undefined
      ? Math.max(0, completedAt - startedAt)
      : undefined;
  const timeLabel = durationMs !== undefined && durationMs >= 1000 ? formatElapsedVerbose(durationMs) : null;

  return (
    <div className={`activities${open ? " open" : ""}`}>
      <button
        type="button"
        className={`activities-toggle${live ? " live" : ""}`}
        onClick={() => setOpen(!open)}
        aria-expanded={open}
      >
        <Icon name={activityIcon[lead.kind]} size={15} />
        <span>{label}</span>
        {finished !== undefined && lead.status === "failed" && <span className="activity-failed">failed</span>}
        {finished !== undefined && <span className="activities-time">· {finished === 1 ? "1 step" : `${finished} steps`}</span>}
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
  const durationMs = activity.completedAt === undefined ? 0 : activity.completedAt - activity.startedAt;
  const title = (
    <>
      <Icon name={activityIcon[activity.kind]} size={14} />
      <span className="activity-title">{activity.title}</span>
      {activity.status === "failed" && <span className="activity-failed">failed</span>}
      {durationMs >= 1000 && <span className="activity-time">{formatElapsedVerbose(durationMs)}</span>}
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
