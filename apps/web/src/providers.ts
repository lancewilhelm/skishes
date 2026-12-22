import type { HarnessInfo } from "@skishes/protocol";

/** The ready providers, plus the current one even when it needs setup, so the choice stays visible. */
export function providerChoices(providers: readonly HarnessInfo[], current?: string): HarnessInfo[] {
  return providers.filter((provider) => provider.id === current || provider.ready);
}
