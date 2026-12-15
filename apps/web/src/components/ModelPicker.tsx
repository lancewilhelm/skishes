import type { HarnessInfo, ModelInfo } from "@skishes/protocol";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { providerChoices } from "../providers.ts";
import {
  effortName,
  loadModels,
  type ModelList,
  modelInfo,
  modelName,
  openSettings,
  useHarnesses,
  useStore,
} from "../store.ts";
import { Icon } from "./Icon.tsx";
import { PlanUsage, USAGE_PROVIDERS } from "./PlanUsage.tsx";

export interface ModelPickerValue {
  harness: string;
  model: string | null;
  effort: string | null;
  fast: boolean;
}

/**
 * Shared two-column provider, model, reasoning, and fast-mode picker body.
 * Used in both the composer pill menu and the agent settings panel.
 */
export function ModelPickerPanel({
  value,
  harnesses,
  models,
  switching = false,
  onChange,
  footer,
}: {
  value: ModelPickerValue;
  harnesses: HarnessInfo[];
  models: Record<string, ModelList>;
  /** True inside an existing thread to explain how switching providers hands off history. */
  switching?: boolean;
  onChange: (change: Partial<ModelPickerValue>) => void;
  footer?: ReactNode;
}) {
  const harness = harnesses.find((h) => h.id === value.harness) ?? null;
  const choices = providerChoices(harnesses, value.harness);
  const list = models[value.harness];
  const defaultModel = list?.status === "ready" ? list.list.find((m) => m.isDefault) : undefined;
  const info = modelInfo(models, value.harness, value.model);

  /** Keeps reasoning level and fast mode when the new model offers them. */
  const pickModel = (next: string | null) => {
    const nextInfo = modelInfo(models, value.harness, next);
    onChange({
      model: next,
      effort: value.effort && nextInfo?.efforts?.includes(value.effort) ? value.effort : null,
      fast: value.fast && nextInfo?.fast === true,
    });
  };

  return (
    <>
      <div className="menu-columns">
        <div className="menu-column">
          <section>
            <h3>Provider</h3>
            {choices.map((h) => {
              return (
                <MenuItem
                  key={h.id}
                  selected={h.id === value.harness}
                  disabled={!h.ready}
                  hint={h.ready ? undefined : (h.detail ?? "Not ready")}
                  onClick={() => {
                    if (h.id !== value.harness) {
                      onChange({ harness: h.id, model: null, effort: null, fast: false });
                    }
                  }}
                >
                  {h.label}
                  {!h.ready && <span className="muted"> · Not ready</span>}
                </MenuItem>
              );
            })}
          </section>
          <section className="models">
            <h3>Model</h3>
            <MenuItem selected={value.model === null} onClick={() => pickModel(null)}>
              Default{defaultModel ? <span className="muted"> · {defaultModel.name}</span> : null}
            </MenuItem>
            {list?.status === "loading" && <p className="menu-status">Loading models…</p>}
            {list?.status === "error" && <p className="menu-status error">{list.error}</p>}
            {list?.status === "ready" &&
              list.list.map((m) => (
                <MenuItem key={m.id} selected={m.id === value.model} onClick={() => pickModel(m.id)}>
                  {m.name}
                </MenuItem>
              ))}
          </section>
        </div>
        <div className="menu-column side">
          {info?.efforts && (
            <section>
              <h3>Reasoning</h3>
              <EffortPicker info={info} value={value.effort} onChange={(next) => onChange({ effort: next })} />
            </section>
          )}
          {info?.fast && (
            <section>
              <FastSwitch info={info} value={value.fast} onChange={(next) => onChange({ fast: next })} />
            </section>
          )}
          {harness?.ready && USAGE_PROVIDERS.has(harness.id) && <PlanUsage harness={harness.id} />}
          <ProviderNote harness={harness} switching={switching} />
        </div>
      </div>
      {footer}
    </>
  );
}

/**
 * A button that shows a model choice and opens the picker below it. The agent form and
 * Settings → Defaults use it. `note` shows under the button while the picker is closed.
 */
export function ModelPickerField({
  value,
  onChange,
  note,
}: {
  value: ModelPickerValue;
  onChange: (change: Partial<ModelPickerValue>) => void;
  note?: ReactNode;
}) {
  const harnesses = useHarnesses();
  const models = useStore((s) => s.models);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<number | null>(null);

  useEffect(() => {
    void loadModels(value.harness);
  }, [value.harness]);

  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const box = root.current?.getBoundingClientRect();
      if (!box) return;
      setRoom(Math.max(220, window.innerHeight - box.bottom - 80));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    void loadModels(value.harness);
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open, value.harness]);

  const list = models[value.harness];

  return (
    <>
      <div className="agent-model-picker" ref={root}>
        <button
          type="button"
          className={`model-trigger${open ? " open" : ""}`}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((was) => !was)}
        >
          <span className="model-trigger-label">{modelSummary(harnesses, models, value)}</span>
          <span className="model-trigger-chevron" aria-hidden="true">
            <Icon name="down" size={15} />
          </span>
        </button>
        {open && (
          <div
            className="menu wide down agent-model-menu"
            role="menu"
            style={room ? { maxHeight: Math.min(460, room) } : undefined}
          >
            <ModelPickerPanel
              value={value}
              harnesses={harnesses}
              models={models}
              onChange={onChange}
              footer={<ModelPickerFooter close={() => setOpen(false)} />}
            />
          </div>
        )}
      </div>
      {!open && list?.status === "error" && <p className="field-note error model-note">{list.error}</p>}
      {!open && note && <p className="field-note model-note">{note}</p>}
    </>
  );
}

/** The provider, the model or its default, and the level and Fast when they are set. */
export function modelSummary(harnesses: HarnessInfo[], models: Record<string, ModelList>, value: ModelPickerValue): string {
  const list = models[value.harness];
  const defaultModel = list?.status === "ready" ? list.list.find((m) => m.isDefault) : undefined;
  return [
    harnesses.find((h) => h.id === value.harness)?.label ?? value.harness,
    modelName(models, value.harness, value.model) ?? (defaultModel ? `Default · ${defaultModel.name}` : "Provider's default"),
    value.effort ? effortName(value.effort) : null,
    value.fast ? "Fast" : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function ModelPickerFooter({ close }: { close: () => void }) {
  return (
    <div className="menu-footer-row">
      <button
        type="button"
        className="menu-footer-link"
        onClick={() => {
          close();
          openSettings({ section: "providers" });
        }}
      >
        <Icon name="settings" size={14} />
        Provider settings
      </button>
      <button type="button" className="menu-footer-done" onClick={close}>
        Done
      </button>
    </div>
  );
}

/** A row of levels. "Default" names the model's own level when the harness reports it. */
export function EffortPicker({
  info,
  value,
  onChange,
}: {
  info: ModelInfo;
  value: string | null;
  onChange: (effort: string | null) => void;
}) {
  const levels = info.efforts ?? [];
  const current = value && levels.includes(value) ? value : null;
  return (
    <div className="segments" role="radiogroup" aria-label="Reasoning">
      <button
        type="button"
        role="radio"
        aria-checked={current === null}
        className={current === null ? "selected" : ""}
        title={info.defaultEffort ? `The model's default, ${effortName(info.defaultEffort)}` : "The model's default"}
        onClick={() => onChange(null)}
      >
        Default
      </button>
      {levels.map((level) => (
        <button
          key={level}
          type="button"
          role="radio"
          aria-checked={current === level}
          className={current === level ? "selected" : ""}
          onClick={() => onChange(level)}
        >
          {effortName(level)}
        </button>
      ))}
    </div>
  );
}

/** The fast mode switch, with what it costs. */
export function FastSwitch({
  info,
  value,
  onChange,
}: {
  info: ModelInfo;
  value: boolean;
  onChange: (fast: boolean) => void;
}) {
  return (
    <button type="button" role="switch" aria-checked={value} className="toggle-row" onClick={() => onChange(!value)}>
      <span className="menu-label">
        Fast mode
        {info.fastNote && <span className="toggle-note">{info.fastNote}</span>}
      </span>
      <span className={`toggle${value ? " on" : ""}`} aria-hidden="true" />
    </button>
  );
}

function ProviderNote({ harness, switching }: { harness: HarnessInfo | null; switching: boolean }) {
  if (!harness?.note && !switching) return null;
  return (
    <div className="menu-note">
      {harness?.note && <p>{harness.note}</p>}
      {switching && <p>A new provider gets the conversation so far as text, without the details of earlier steps.</p>}
    </div>
  );
}

function MenuItem({
  selected,
  disabled,
  hint,
  onClick,
  children,
}: {
  selected: boolean;
  disabled?: boolean;
  hint?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={selected}
      className={`menu-item${selected ? " selected" : ""}`}
      disabled={disabled}
      title={hint}
      onClick={onClick}
    >
      <span className="menu-label">{children}</span>
      {selected && <Icon name="check" size={15} />}
    </button>
  );
}
