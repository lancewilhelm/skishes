import type { HarnessInfo, NewAgentModel } from "@skishes/protocol";

/** The ready providers, plus the current one even when it needs setup, so the choice stays visible. */
export function providerChoices(providers: readonly HarnessInfo[], current?: string): HarnessInfo[] {
  return providers.filter((provider) => provider.id === current || provider.ready);
}

/**
 * The model choice that a new agent starts with: the person's saved default when its
 * provider is ready, or else the first ready provider, preferring ChatGPT, with its default model.
 */
export function newAgentChoice(providers: readonly HarnessInfo[], preferred: NewAgentModel | null): NewAgentModel {
  const ready = providerChoices(providers);
  if (preferred && ready.some((provider) => provider.id === preferred.harness)) return preferred;
  const harness = ready.find((provider) => provider.id === "chatgpt")?.id ?? ready[0]?.id ?? "chatgpt";
  return { harness, model: null, effort: null, fast: false };
}
