import { type KeyboardEvent, memo, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { customEntries, EMOJI_CATEGORIES, type EmojiEntry, searchEmoji } from "../emoji-search.ts";
import { useStore } from "../store.ts";
import { EmojiForm } from "./EmojiForm.tsx";
import { EmojiGlyph } from "./EmojiGlyph.tsx";
import { Icon } from "./Icon.tsx";
import { EmptyState } from "./EmptyState.tsx";

/**
 * Every emoji that a person can react with: this host's custom ones, then the standard ones by
 * category. `touch` lays it out for the sheet on a touch screen, where opening it should not
 * also open the keyboard.
 */
export function EmojiPicker({
  selected,
  touch = false,
  onPick,
}: {
  /** The person's reactions on the message, as `emoji` values. Picking one again removes it. */
  selected: readonly string[];
  touch?: boolean;
  onPick: (emoji: string) => void;
}) {
  const custom = useStore((s) => s.emoji);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [pointed, setPointed] = useState<EmojiEntry | null>(null);
  const [tab, setTab] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const search = useDeferredValue(query.trim());
  const results = useMemo(() => (search ? searchEmoji(search, custom) : null), [search, custom]);
  const categories = useMemo(
    () => [...(custom.length ? [{ label: "Custom", entries: customEntries(custom) }] : []), ...EMOJI_CATEGORIES],
    [custom],
  );
  const picked = useMemo(() => new Set(selected), [selected]);

  useEffect(() => {
    scroller.current?.scrollTo(0, 0);
  }, [search]);

  if (adding) {
    return (
      <div className="emoji-panel">
        <EmojiForm submitLabel="Add and react" onAdded={(name) => onPick(`:${name}:`)} onCancel={() => setAdding(false)} />
      </div>
    );
  }

  /** The category at the top of the list, so that its tab can show where the reader is. */
  function trackTab() {
    const list = scroller.current;
    if (!list) return;
    const sections = [...list.querySelectorAll<HTMLElement>("section")];
    const at = sections.findLastIndex((section) => section.offsetTop - list.offsetTop <= list.scrollTop + 8);
    if (at !== -1) setTab(at);
  }

  function openTab(index: number) {
    setQuery("");
    setTab(index);
    // The sections show again after a search is cleared.
    requestAnimationFrame(() => {
      const list = scroller.current;
      const section = list?.querySelectorAll<HTMLElement>("section")[index];
      if (list && section) list.scrollTop = section.offsetTop - list.offsetTop;
    });
  }

  /** The arrow keys move between emoji, so that Tab goes past all of them at once. */
  function moveFocus(event: KeyboardEvent) {
    const list = scroller.current;
    if (!list) return;
    const buttons = [...list.querySelectorAll<HTMLButtonElement>(".emoji-grid button")];
    const from = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const columns = getComputedStyle(list.querySelector(".emoji-grid") ?? list).gridTemplateColumns.split(" ").length;
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }[event.key];
    if (step === undefined || (from === -1 && event.key !== "ArrowDown")) return;
    event.preventDefault();
    if (from !== -1 && from + step < 0) panelInput(event)?.focus();
    else buttons[from === -1 ? 0 : Math.min(from + step, buttons.length - 1)]?.focus();
  }

  return (
    <div className="emoji-panel" onKeyDown={moveFocus}>
      <div className="emoji-tabs" role="group" aria-label="Categories">
        {categories.map(({ label, entries }, index) => (
          <button
            key={label}
            type="button"
            aria-label={label}
            title={label}
            aria-pressed={!results && tab === index}
            onClick={() => openTab(index)}
          >
            <EmojiGlyph emoji={TAB_EMOJI[label] ?? entries[0]!.emoji} />
          </button>
        ))}
      </div>
      <label className="emoji-search">
        <Icon name="search" size={15} />
        <input
          type="search"
          aria-label="Search emoji"
          placeholder="Search emoji"
          autoComplete="off"
          autoFocus={!touch}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            // The list can be one keystroke behind, so this looks up what the box says now.
            const first = searchEmoji(query, custom)[0];
            if (first) onPick(first.emoji);
          }}
        />
      </label>
      <div
        className="emoji-scroll"
        ref={scroller}
        onScroll={results ? undefined : trackTab}
        onClick={(event) => {
          const emoji = (event.target as Element).closest<HTMLElement>("[data-emoji]")?.dataset.emoji;
          if (emoji) onPick(emoji);
        }}
        onPointerOver={(event) => {
          if (event.pointerType === "mouse") setPointed(entryAt(event.target as Element) ?? null);
        }}
        onFocus={(event) => setPointed(entryAt(event.target) ?? null)}
      >
        {results ? (
          results.length ? (
            <EmojiGrid entries={results} picked={picked} />
          ) : (
            <EmptyState size="inline">No emoji matches “{search}”.</EmptyState>
          )
        ) : (
          categories.map(({ label, entries }) => (
            <section key={label} aria-label={label}>
              <h3>{label}</h3>
              <EmojiGrid entries={entries} picked={picked} />
            </section>
          ))
        )}
      </div>
      <div className="emoji-foot">
        <div className="emoji-pointed" aria-hidden="true">
          {pointed && (
            <>
              <strong>{pointed.emoji.startsWith(":") ? pointed.emoji : pointed.name}</strong>
              {pointed.emoji.startsWith(":") && pointed.words && <span>{pointed.words}</span>}
            </>
          )}
        </div>
        <button type="button" className="button" onClick={() => setAdding(true)}>
          Add emoji
        </button>
      </div>
    </div>
  );
}

/** The tab of a category whose first emoji does not stand for it well. */
const TAB_EMOJI: Record<string, string> = { Symbols: "❤️", Objects: "💡", Flags: "🏁", Activities: "⚽", "Travel and places": "✈️", "Food and drink": "🍕", "Animals and nature": "🐱" };

function panelInput(event: KeyboardEvent): HTMLInputElement | null {
  return event.currentTarget.querySelector<HTMLInputElement>(".emoji-search input");
}

function entryAt(target: Element): EmojiEntry | undefined {
  const button = target.closest<HTMLElement>("[data-emoji]");
  return button ? { emoji: button.dataset.emoji!, name: button.dataset.name!, words: button.dataset.words! } : undefined;
}

/** The list is long, so its buttons share the handlers of the element around it. */
const EmojiGrid = memo(function EmojiGrid({ entries, picked }: { entries: readonly EmojiEntry[]; picked: ReadonlySet<string> }) {
  return (
    <div className="emoji-grid" style={{ ["--emoji-count" as string]: entries.length }}>
      {entries.map(({ emoji, name, words }) => (
        <button
          key={emoji}
          type="button"
          tabIndex={-1}
          data-emoji={emoji}
          data-name={name}
          data-words={words}
          aria-label={name}
          aria-pressed={picked.has(emoji)}
        >
          <EmojiGlyph emoji={emoji} />
        </button>
      ))}
    </div>
  );
});
