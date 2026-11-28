import type { HarnessInfo, ModelInfo } from "@staf/protocol";

export interface PillLabelInput {
  harnessId: string;
  harness: Pick<HarnessInfo, "label"> | null;
  /** The resolved ModelInfo for the selected model (or the harness's default model when model is null). */
  info: ModelInfo | null;
  /** The explicit model ID chosen, or null when using the harness default. */
  model: string | null;
  /** The explicit reasoning effort chosen, or null when using the model default. */
  effort: string | null;
  /** Whether fast mode is enabled. */
  fast: boolean;
  /** Formatter for effort IDs such as "xhigh" -> "Extra high". */
  formatEffort: (effort: string) => string;
}

/**
 * Formats the main-screen composer pill label so it always shows the active model,
 * reasoning effort (when the model supports effort), and speed (when the model supports
 * fast mode), resolving defaults from the harness's model metadata instead of showing
 * only a raw provider name.
 */
export function formatChatPillLabel(input: PillLabelInput): string {
  const { harnessId, harness, info, model, effort, fast, formatEffort } = input;

  const modelLabel = info?.name ?? model ?? harness?.label ?? harnessId;

  let effortLabel: string | null = null;
  if (info) {
    if (info.efforts && info.efforts.length > 0) {
      const effectiveEffort =
        effort && info.efforts.includes(effort) ? effort : (info.defaultEffort ?? null);
      effortLabel = effectiveEffort ? formatEffort(effectiveEffort) : "Default";
    }
  } else if (effort) {
    effortLabel = formatEffort(effort);
  }

  let speedLabel: string | null = null;
  if (info) {
    if (info.fast) {
      speedLabel = fast ? "Fast" : "Standard";
    }
  } else if (fast) {
    speedLabel = "Fast";
  }

  return [modelLabel, effortLabel, speedLabel].filter(Boolean).join(" · ");
}
