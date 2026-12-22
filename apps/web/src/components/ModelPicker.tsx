import type { AgentModelInput, HarnessInfo, ModelInfo } from "@skishes/protocol";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useDismiss, usePhoneLayout } from "../hooks.ts";
import { providerChoices } from "../providers.ts";
import {
  effortName,
  loadModels,
  type ModelList,
  modelInfo,
  modelName,
  openSettings,
  useDefaultModel,
  useHarnesses,
  useStore,
} from "../store.ts";
import { Icon } from "./Icon.tsx";
import { PlanUsage, USAGE_PROVIDERS } from "./PlanUsage.tsx";
import { Loading } from "./EmptyState.tsx";

export interface ModelPickerValue {
  harness: string;
  model: string | null;
  effort: string | null;
  fast: boolean;
}

/** The menu never grows past this height, or shrinks below the other one to fit beside its button. */
const MENU_HEIGHT = { min: 220, max: 560 };

/**
 * The button that shows a model choice, and the menu that changes it. Every place that picks a
 * model uses it. The chat shows it as a pill, with its own label, and forms show it as a field.
 */
export function ModelPicker({
  value,
  onChange,
  pill,
  direction,
  providers,
  modelOnly = false,
  switching = false,
  disabled = false,
  title,
  ariaLabel,
  shared,
}: {
  value: ModelPickerValue;
  onChange: (change: Partial<ModelPickerValue>) => void;
  /** The label of the pill in the chat. Without it, the button is a form field. */
  pill?: string;
  /** Where the menu opens. Without it, the menu opens down, or up when there is more room there. */
  direction?: "up" | "down";
  /** The providers to choose from. All of them by default. */
  providers?: HarnessInfo[];
  /** Leaves out the reasoning level and fast mode, for a choice that has none. */
  modelOnly?: boolean;
  /** True inside an existing thread to explain how switching providers hands off history. */
  switching?: boolean;
  disabled?: boolean;
  title?: string;
  ariaLabel?: string;
  /** Offers the person's default model above the providers, for an agent that can follow it. */
  shared?: SharedModel;
}) {
  const all = useHarnesses();
  const harnesses = providers ?? all;
  const models = useStore((s) => s.models);
  const [open, setOpen] = useState(false);
  // A phone shows the choices in a sheet from the bottom of the screen instead of a menu.
  const phone = usePhoneLayout();
  const root = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ direction: "up" | "down"; height: number } | null>(null);
  const close = () => setOpen(false);
  useDismiss(open, root, close);

  useEffect(() => {
    // The button names the default model too, so it needs the list before the menu opens.
    void loadModels(value.harness);
  }, [value.harness, open]);

  useLayoutEffect(() => {
    if (!open || phone) return;
    const measure = () => {
      const button = root.current?.getBoundingClientRect();
      if (!button) return;
      // The scroll area around the button cuts the menu off. Its own menu in the chat has nothing around it.
      const area = direction ? null : scrollArea(root.current!)?.getBoundingClientRect();
      const above = button.top - Math.max(0, area?.top ?? 0) - 16;
      const below = Math.min(window.innerHeight, area?.bottom ?? window.innerHeight) - button.bottom - 16;
      const side = direction ?? (below >= MENU_HEIGHT.max || below >= above ? "down" : "up");
      setPlace({ direction: side, height: Math.min(MENU_HEIGHT.max, Math.max(MENU_HEIGHT.min, side === "up" ? above : below)) });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open, phone, direction]);

  useEffect(() => {
    if (!open) return;
    const onFocus = (event: FocusEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    // Escape closes only the menu, not the dialog or panel that the form is in.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    };
    document.addEventListener("focusin", onFocus);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const choices = (
    <ModelChoices
      value={value}
      harnesses={harnesses}
      models={models}
      modelOnly={modelOnly}
      switching={switching}
      shared={shared}
      onChange={onChange}
    />
  );
  const summary = modelSummary(harnesses, models, value);
  const label = pill ?? (shared?.selected ? (shared.short ? "Default model" : `Default model · ${summary}`) : summary);

  return (
    <div className={pill === undefined ? "agent-model-picker" : "pill-root"} ref={root}>
      <button
        type="button"
        className={`${pill === undefined ? "model-trigger" : "chat-pill"}${open ? " open" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        title={title}
        aria-label={ariaLabel && `${ariaLabel}: ${label}`}
        onClick={() => setOpen((was) => !was)}
      >
        <span className={pill === undefined ? `model-trigger-label${shared?.short && shared.selected ? " muted" : ""}` : undefined}>{label}</span>
        {pill === undefined ? (
          <span className="model-trigger-chevron" aria-hidden="true">
            <Icon name="down" size={15} />
          </span>
        ) : (
          <Icon name="down" size={14} />
        )}
      </button>
      {open && phone && (
        <ModelSheet close={close}>
          {choices}
          <ModelPickerFooter close={close} />
        </ModelSheet>
      )}
      {open && !phone && (
        <div
          className={`menu wide ${place?.direction ?? direction ?? "down"}${pill === undefined ? " agent-model-menu" : ""}`}
          role="menu"
          style={place ? { maxHeight: place.height } : undefined}
        >
          {choices}
          <ModelPickerFooter close={close} />
        </div>
      )}
    </div>
  );
}

/**
 * The choices in a sheet from the bottom of a phone's screen. It stays inside the picker's element,
 * so a press in it does not count as a press outside the picker.
 */
function ModelSheet({ close, children }: { close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => {
      if (element?.open) element.close();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className="model-sheet"
      aria-label="Choose the provider and model"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="menu model-sheet-body" role="menu" tabIndex={-1}>
        <div className="model-sheet-grab" aria-hidden="true" />
        {children}
      </div>
    </dialog>
  );
}

/** The closest area around an element that scrolls or hides what does not fit. */
function scrollArea(element: HTMLElement): HTMLElement | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (getComputedStyle(parent).overflowY !== "visible") return parent;
  }
  return null;
}

/** The picker as a form field, with the provider's error or a `note` under it. */
export function ModelPickerField({ note, ...picker }: Parameters<typeof ModelPicker>[0] & { note?: ReactNode }) {
  const list = useStore((s) => s.models[picker.value.harness]);
  return (
    <>
      <ModelPicker {...picker} />
      {list?.status === "error" && <p className="field-note error model-note">{list.error}</p>}
      {note && <p className="field-note model-note">{note}</p>}
    </>
  );
}

interface SharedModel {
  /** Whether the agent follows the default model now. */
  selected: boolean;
  value: ModelPickerValue;
  onSelect: () => void;
  /** Shows only "Default model" on the button, in a list where the default itself is already on screen. */
  short?: boolean;
}

/** The picker for an agent's model, which is the person's default model or one of its own. */
export function AgentModelPicker({
  value,
  onChange,
  short,
  ...field
}: Omit<Parameters<typeof ModelPickerField>[0], "value" | "onChange" | "shared"> & {
  value: AgentModelInput;
  onChange: (model: AgentModelInput) => void;
  short?: boolean;
}) {
  const defaultModel = useDefaultModel();
  const { harness, model, effort, fast } = value.followsDefaultModel ? defaultModel : value;
  const shown = { harness, model, effort, fast };
  return (
    <ModelPickerField
      {...field}
      value={shown}
      onChange={(change) => onChange({ ...shown, ...change })}
      shared={{
        selected: value.followsDefaultModel === true,
        value: defaultModel,
        onSelect: () => onChange({ followsDefaultModel: true }),
        short,
      }}
    />
  );
}

/** The menu's two columns: the provider and model, then the reasoning level, fast mode, and plan usage. */
function ModelChoices({
  value,
  harnesses,
  models,
  modelOnly,
  switching,
  shared,
  onChange,
}: {
  value: ModelPickerValue;
  harnesses: HarnessInfo[];
  models: Record<string, ModelList>;
  modelOnly: boolean;
  switching: boolean;
  shared?: SharedModel;
  onChange: (change: Partial<ModelPickerValue>) => void;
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
    <div className="menu-columns">
      <div className="menu-column">
        {shared && (
          <section>
            <MenuItem selected={shared.selected} onClick={shared.onSelect}>
              Default model<span className="muted"> · {modelSummary(harnesses, models, shared.value)}</span>
            </MenuItem>
          </section>
        )}
        <section>
          <h3>Provider</h3>
          {choices.length === 0 && <Loading>Loading providers…</Loading>}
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
          <MenuItem selected={!shared?.selected && value.model === null} onClick={() => pickModel(null)}>
            Default{defaultModel ? <span className="muted"> · {defaultModel.name}</span> : null}
          </MenuItem>
          {list?.status === "loading" && <Loading>Loading models…</Loading>}
          {list?.status === "error" && <p className="menu-status error">{list.error}</p>}
          {list?.status === "ready" &&
            list.list.map((m) => (
              <MenuItem key={m.id} selected={!shared?.selected && m.id === value.model} onClick={() => pickModel(m.id)}>
                {m.name}
              </MenuItem>
            ))}
        </section>
      </div>
      <div className="menu-column side">
        {!modelOnly && info?.efforts && (
          <section>
            <h3>Reasoning</h3>
            <EffortPicker info={info} value={value.effort} onChange={(next) => onChange({ effort: next })} />
          </section>
        )}
        {!modelOnly && info?.fast && (
          <section>
            <FastSwitch info={info} value={value.fast} onChange={(next) => onChange({ fast: next })} />
          </section>
        )}
        {harness?.ready && USAGE_PROVIDERS.has(harness.id) && <PlanUsage harness={harness.id} />}
        <ProviderNote harness={harness} switching={switching} />
      </div>
    </div>
  );
}

/** The provider, the model or its default, and the level and Fast when they are set. */
function modelSummary(harnesses: HarnessInfo[], models: Record<string, ModelList>, value: ModelPickerValue): string {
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

function ModelPickerFooter({ close }: { close: () => void }) {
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
function EffortPicker({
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
function FastSwitch({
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
