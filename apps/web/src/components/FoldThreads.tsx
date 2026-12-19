import { Icon } from "./Icon.tsx";

/** The arrow on an agent's row that folds its threads away. A folded row shows how many are pinned. */
export function FoldThreads({
  name,
  count,
  folded,
  onToggle,
}: {
  name: string;
  /** How many pinned threads the agent has. */
  count: number;
  folded: boolean;
  onToggle: () => void;
}) {
  const label = `${folded ? "Show" : "Hide"} ${name}'s threads`;
  return (
    <button type="button" className="fold-threads" aria-expanded={!folded} aria-label={label} title={label} onClick={onToggle}>
      {folded && count > 0 && <span>{count}</span>}
      <Icon name="chevron" size={14} />
    </button>
  );
}
