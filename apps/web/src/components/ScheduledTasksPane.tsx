import {
  formatScheduleSummary,
  type AgentSummary,
  type CreateScheduledTaskRequest,
  type ScheduledTask,
  type ScheduledRun,
  type TaskSchedule,
} from "@skishes/protocol";
import { useEffect, useState } from "react";
import {
  api,
  closeAgentPanel,
  closeTaskEditor,
  loadAgentTasks,
  openTaskEditor,
  openThread,
  removeScheduledTask,
  runScheduledTaskNow,
  saveScheduledTask,
  setRunWhileLocked,
  toggleScheduledTask,
  useAgentTasks,
  useStore,
} from "../store.ts";
import { Icon } from "./Icon.tsx";
import { Switch } from "./Switch.tsx";
import { ModelPickerField, type ModelPickerValue } from "./ModelPicker.tsx";
import { confirmAction } from "../confirm.ts";
import { Segments } from "./Segments.tsx";
import { formatDayTime } from "../dates.ts";
import { EmptyState, Loading } from "./EmptyState.tsx";

const SCHEDULE_TYPES: { id: TaskSchedule["type"]; label: string }[] = [
  { id: "daily", label: "Daily / Weekly" },
  { id: "interval", label: "Every N…" },
  { id: "once", label: "One time" },
];

const WEEKDAYS: Array<{ id: number; short: string; full: string }> = [
  { id: 0, short: "S", full: "Sunday" },
  { id: 1, short: "M", full: "Monday" },
  { id: 2, short: "T", full: "Tuesday" },
  { id: 3, short: "W", full: "Wednesday" },
  { id: 4, short: "T", full: "Thursday" },
  { id: 5, short: "F", full: "Friday" },
  { id: 6, short: "S", full: "Saturday" },
];

/**
 * An agent's scheduled tasks, or, when `taskId` names one (or is "new"), the form for that task.
 * The form is a page of its own, so that the page's top row leads back to the list.
 */
export function ScheduledTasksPane({ agent, taskId }: { agent: AgentSummary; taskId?: string }) {
  const tasks = useAgentTasks(agent.id);
  const loaded = useStore((s) => s.tasks[agent.id] !== undefined);
  const [runningId, setRunningId] = useState<string | null>(null);

  useEffect(() => {
    void loadAgentTasks(agent.id);
  }, [agent.id]);

  if (taskId) {
    const task = taskId === "new" ? null : tasks.find((item) => item.id === taskId);
    if (task === undefined) {
      return (
        <div className="drawer-scroll tasks-pane">
          {loaded ? <EmptyState size="inline">This task no longer exists.</EmptyState> : <Loading />}
        </div>
      );
    }
    return <TaskForm key={taskId} agent={agent} task={task} onClose={() => closeTaskEditor(agent.id)} />;
  }

  const openForm = (id: string) => openTaskEditor(agent.id, id);

  const openRunThread = (threadId: string) => {
    closeAgentPanel();
    openThread(threadId);
  };

  const runNow = async (task: ScheduledTask) => {
    setRunningId(task.id);
    const thread = await runScheduledTaskNow(task);
    setRunningId(null);
    if (thread) openRunThread(thread.id);
  };

  return (
    <div className="drawer-scroll tasks-pane">
      <div className="tasks-head">
        <p className="tasks-intro">
          Recurring or one-time runs for {agent.name}. Reports that need your attention appear in its feed.
        </p>
        <button type="button" className="button tasks-new-btn" onClick={() => openForm("new")}>
          <Icon name="plus" size={14} />
          New task
        </button>
      </div>
      {agent.locked && (
        <Switch
          label="Run scheduled tasks while locked"
          on={agent.runWhileLocked === true}
          onChange={(on) => void setRunWhileLocked(agent.id, on)}
        >
          <strong>Run scheduled tasks while locked</strong>
          <span className="field-note">
            {agent.name} stays open on this host after you unlock your private space, until the host restarts, so that its tasks run on
            time. Each browser still needs your passcode, and a copy of the data folder still holds only encrypted text.
            When this is off, its tasks wait until you unlock it.
          </span>
        </Switch>
      )}

      {tasks.length === 0 ? (
        <EmptyState
          size="page"
          icon="clock"
          title="No scheduled tasks yet"
          action={{ label: "Create a scheduled task", onClick: () => openForm("new") }}
        >
          Tasks that you schedule for {agent.name} appear here.
        </EmptyState>
      ) : (
        <div className="task-list">
          {tasks.map((task) => {
            const busy = runningId === task.id || task.lastRunStatus === "running";
            return (
              <article key={task.id} className={`task-card${task.enabled ? "" : " paused"}`}>
                <div className="task-card-top">
                  <div className="task-card-title">
                    <h3>{task.name}</h3>
                    <p className="task-schedule">{formatScheduleSummary(task.schedule)}</p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={task.enabled}
                    aria-label={task.enabled ? `Pause ${task.name}` : `Resume ${task.name}`}
                    title={task.enabled ? "Pause task" : "Resume task"}
                    className="task-switch"
                    onClick={() => void toggleScheduledTask(task)}
                  >
                    <span className={`toggle${task.enabled ? " on" : ""}`} aria-hidden="true" />
                  </button>
                </div>

                {task.script && (
                  <p className="task-script-preview" title={task.script}>
                    <code>{task.script}</code>
                  </p>
                )}
                {task.prompt ? (
                  <p className="task-prompt-preview">{task.prompt}</p>
                ) : (
                  <p className="task-prompt-preview">Script only — runs quietly without opening a thread.</p>
                )}

                <div className="task-meta">
                  {task.enabled ? (
                    task.nextRunAt ? (
                      <span>Next: {formatDayTime(task.nextRunAt)}</span>
                    ) : (
                      <span>Active</span>
                    )
                  ) : (
                    <span>{task.schedule.type === "once" && task.recentStatus === "missed" ? "Missed" : "Paused"}</span>
                  )}
                  {task.enabled && task.recentStatus === "missed" && <span className="field-note error">Missed while offline</span>}
                  {task.lastRunStatus === "running" && <span className="task-status live">Running…</span>}
                  {task.lastRunStatus && task.lastRunStatus !== "running" && task.lastRunAt && (
                    <span>
                      Last run: {formatDayTime(task.lastRunAt)}
                      {task.recentStatus === "retrying" ? " (retry pending)" : task.lastRunStatus === "failed" ? " (failed)" : task.lastRunStatus === "interrupted" ? " (stopped)" : ""}
                    </span>
                  )}
                  {task.lastSuccessAt && task.lastRunStatus !== "complete" && (
                    <span>Last success: {formatDayTime(task.lastSuccessAt)}</span>
                  )}
                  {task.lastRunThreadId && (
                    <button
                      type="button"
                      className="link task-run-link"
                      onClick={() => openRunThread(task.lastRunThreadId!)}
                    >
                      Open last run
                    </button>
                  )}
                </div>

                {task.lastRunError && <p className="field-note error task-error">{task.lastRunError}</p>}

                <RunHistory task={task} openRunThread={openRunThread} />
                <div className="task-actions">
                  <button
                    type="button"
                    className="task-btn"
                    disabled={busy}
                    onClick={() => void runNow(task)}
                  >
                    <Icon name="play" size={13} />
                    {busy ? "Running…" : "Run now"}
                  </button>
                  <button
                    type="button"
                    className="task-btn"
                    onClick={() => openForm(task.id)}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="task-btn danger"
                    onClick={async () => {
                      const ok = await confirmAction({
                        title: `Delete the scheduled task "${task.name}"?`,
                        confirmLabel: "Delete",
                        danger: true,
                      });
                      if (ok) void removeScheduledTask(task);
                    }}
                  >
                    Delete
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

const RUN_LABEL: Record<ScheduledRun["status"], string> = {
  running: "Running", retrying: "Retry pending", reported: "Reported", quiet: "Quiet",
  complete: "Completed", failed: "Failed", interrupted: "Interrupted", missed: "Missed",
};

function RunHistory({ task, openRunThread }: { task: ScheduledTask; openRunThread: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [runs, setRuns] = useState<ScheduledRun[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [limit, setLimit] = useState(20);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setFailed(false);
    void api.scheduledRuns(task.id).then(
      (rows) => { if (active) setRuns(rows); },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, [task, open]);

  return (
    <details className="task-history" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Run history</summary>
      {failed ? <p role="alert">Could not load history. Close and reopen to try again.</p>
        : !runs ? <Loading />
        : !runs.length ? <EmptyState size="inline">No runs recorded yet.</EmptyState>
        : <>
          <ol>
            {runs.slice(0, limit).map((run) => (
              <li key={run.id}>
                <span className="run-outcome" data-status={run.status}>
                  {RUN_LABEL[run.status]}{run.missedCount > 1 ? ` × ${run.missedCount}` : ""}
                </span>
                <span>
                  {formatDayTime(run.occurrenceAt)}
                  {run.trigger === "manual" && " · Manual"}
                  {run.attempts > 1 && ` · ${run.attempts} attempts`}
                </span>
                {run.threadId && (
                  <button type="button" className="link" onClick={() => openRunThread(run.threadId!)}>Open run</button>
                )}
              </li>
            ))}
          </ol>
          {runs.length > limit && <button type="button" className="link" onClick={() => setLimit(limit + 20)}>Show older runs</button>}
        </>}
    </details>
  );
}

function TaskForm({
  agent,
  task,
  onClose,
}: {
  agent: AgentSummary;
  task: ScheduledTask | null;
  onClose: () => void;
}) {
  const [name, setName] = useState(task?.name ?? "");
  const [script, setScript] = useState(task?.script ?? "");
  const [prompt, setPrompt] = useState(task?.prompt ?? "");
  const [notifyFailures, setNotifyFailures] = useState(task?.notifyFailures ?? true);
  const [reportWhenNeeded, setReportWhenNeeded] = useState(task?.reporting === "when-needed");
  const [scheduleType, setScheduleType] = useState<TaskSchedule["type"]>(task?.schedule.type ?? "daily");
  const [timeOfDay, setTimeOfDay] = useState(
    task?.schedule.type === "daily" ? task.schedule.timeOfDay : "07:00",
  );
  const [weekdays, setWeekdays] = useState<number[]>(
    task?.schedule.type === "daily" ? (task.schedule.weekdays ?? []) : [],
  );

  const initialMinutes = task?.schedule.type === "interval" ? task.schedule.everyMinutes : 60;
  const initialUnit: "minutes" | "hours" = initialMinutes >= 60 && initialMinutes % 60 === 0 ? "hours" : "minutes";
  const [intervalUnit, setIntervalUnit] = useState<"minutes" | "hours">(initialUnit);
  const [intervalCount, setIntervalCount] = useState(
    String(initialUnit === "hours" ? initialMinutes / 60 : initialMinutes),
  );
  const [runAtLocal, setRunAtLocal] = useState(() =>
    toLocalDateTimeInput(task?.schedule.type === "once" ? task.schedule.runAt : Date.now() + 60 * 60_000),
  );

  const [useAgentDefault, setUseAgentDefault] = useState(
    task ? task.harness === null && task.model === null && task.effort === null && !task.fast : true,
  );
  const [choice, setChoice] = useState<ModelPickerValue>({
    harness: task?.harness ?? agent.harness,
    model: task?.model ?? null,
    effort: task?.effort ?? null,
    fast: task?.fast ?? false,
  });
  const [busy, setBusy] = useState(false);

  const toggleDay = (day: number) => {
    setWeekdays((current) =>
      current.includes(day) ? current.filter((d) => d !== day) : [...current, day].sort((a, b) => a - b),
    );
  };

  const buildSchedule = (): TaskSchedule | null => {
    if (scheduleType === "daily") {
      if (!timeOfDay) return null;
      return weekdays.length > 0 && weekdays.length < 7
        ? { type: "daily", timeOfDay, weekdays }
        : { type: "daily", timeOfDay };
    }
    if (scheduleType === "interval") {
      const parsed = Number(intervalCount);
      if (!Number.isFinite(parsed) || parsed <= 0) return null;
      const everyMinutes = Math.round(intervalUnit === "hours" ? parsed * 60 : parsed);
      return { type: "interval", everyMinutes };
    }
    const ms = new Date(runAtLocal).getTime();
    if (!Number.isFinite(ms)) return null;
    return { type: "once", runAt: ms };
  };

  const hasPrompt = prompt.trim().length > 0;
  const hasScript = script.trim().length > 0;
  const isScriptOnly = hasScript && !hasPrompt;

  const save = async () => {
    const schedule = buildSchedule();
    if (!schedule) return;
    setBusy(true);
    const input: CreateScheduledTaskRequest = {
      name,
      prompt,
      script: script.trim() || null,
      schedule,
      enabled: task?.enabled ?? true,
      notifyFailures,
      reporting: reportWhenNeeded ? "when-needed" : "always",
      ...(isScriptOnly || useAgentDefault ? { harness: null, model: null, effort: null, fast: false } : choice),
    };
    const result = await saveScheduledTask(agent.id, task?.id ?? null, input);
    setBusy(false);
    if (result) onClose();
  };

  const canSubmit = !busy && name.trim().length > 0 && (hasPrompt || hasScript) && buildSchedule() !== null;

  return (
    <form
      className="drawer-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="drawer-scroll">
        <label className="field">
          <span>Name</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="For example, Morning Paper"
            maxLength={80}
            autoFocus
            required
          />
        </label>

        <div className="field">
          <span>Schedule</span>
          <Segments
            className="schedule-type-tabs"
            label="Schedule type"
            options={SCHEDULE_TYPES}
            value={scheduleType}
            onChange={setScheduleType}
          />

          {scheduleType === "daily" && (
            <div className="schedule-daily">
              <input
                type="time"
                value={timeOfDay}
                onChange={(e) => setTimeOfDay(e.target.value)}
                aria-label="Time of day"
                required
              />
              <div className="weekday-row" role="group" aria-label="Days of the week">
                {WEEKDAYS.map((day) => {
                  const active = weekdays.includes(day.id);
                  return (
                    <button
                      key={day.id}
                      type="button"
                      className={`weekday-pill${active ? " active" : ""}`}
                      aria-pressed={active}
                      aria-label={day.full}
                      title={day.full}
                      onClick={() => toggleDay(day.id)}
                    >
                      {day.short}
                    </button>
                  );
                })}
              </div>
              <p className="field-note">
                {weekdays.length === 0 || weekdays.length === 7
                  ? "Runs every day at the chosen local time."
                  : `Runs on ${weekdays.map((d) => WEEKDAYS[d]!.full).join(", ")}.`}
              </p>
            </div>
          )}

          {scheduleType === "interval" && (
            <div className="interval-row">
              <span className="interval-label">Every</span>
              <input
                type="number"
                min={intervalUnit === "minutes" ? 5 : 1}
                max={intervalUnit === "minutes" ? 10080 : 168}
                value={intervalCount}
                onChange={(e) => setIntervalCount(e.target.value)}
                aria-label="Interval count"
                required
              />
              <select
                value={intervalUnit}
                onChange={(e) => setIntervalUnit(e.target.value as "minutes" | "hours")}
                aria-label="Interval unit"
              >
                <option value="minutes">minutes</option>
                <option value="hours">hours</option>
              </select>
            </div>
          )}

          {scheduleType === "once" && (
            <input
              type="datetime-local"
              value={runAtLocal}
              onChange={(e) => setRunAtLocal(e.target.value)}
              aria-label="Run date and time"
              required
            />
          )}
        </div>

        {!agent.locked && <label className="field">
          <span>Workspace script (optional)</span>
          <input
            type="text"
            value={script}
            onChange={(e) => setScript(e.target.value)}
            placeholder="For example, scripts/check-mail.sh"
            maxLength={500}
          />
          <p className="field-note">
            Command that runs inside {agent.name}'s workspace with access to <code>skishes tool</code>. Leave Prompt empty
            to run only the script, or include a Prompt to wake the Skish only when the script prints output.
          </p>
        </label>}

        <label className="field">
          <span>{hasScript ? "Prompt (optional when a script is set)" : "Prompt"}</span>
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={hasScript ? 4 : 6}
            placeholder={
              hasScript
                ? "Optional: what should this Skish do with the script's output?"
                : "What should this Skish do when this task runs?"
            }
            required={!hasScript}
          />
        </label>

        <label className="task-override-row">
          <input type="checkbox" checked={notifyFailures} onChange={(event) => setNotifyFailures(event.target.checked)} />
          Tell me when this task fails or recovers
        </label>

        {!isScriptOnly && (
          <div className="field">
            <label className="task-override-row">
              <input
                type="checkbox"
                checked={reportWhenNeeded}
                onChange={(event) => setReportWhenNeeded(event.target.checked)}
              />
              Report only when needed
            </label>
            <p className="field-note">The Skish can finish quietly when it has nothing to report.</p>
          </div>
        )}

        {!isScriptOnly && (
          <div className="field">
            <span>Model</span>
          <label className="task-override-row">
            <input
              type="checkbox"
              checked={useAgentDefault}
              onChange={(e) => setUseAgentDefault(e.target.checked)}
            />
            <span>Use {agent.name}'s default ({agent.harnessLabel})</span>
          </label>
          {!useAgentDefault && (
            <ModelPickerField value={choice} onChange={(change) => setChoice((current) => ({ ...current, ...change }))} />
          )}
          <p className="field-note model-note">
            Scheduled tasks run on ChatGPT or Claude. Fast mode stays off unless you turn it on here.
          </p>
          </div>
        )}
      </div>

      <footer className="drawer-foot">
        <button type="button" className="button" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <span className="spacer" />
        <button type="submit" className="button primary" disabled={!canSubmit}>
          {task ? "Save task" : "Create task"}
        </button>
      </footer>
    </form>
  );
}

function toLocalDateTimeInput(ms: number): string {
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
