import type { HarnessInfo } from "@staf/protocol";

/** Keep the current provider visible even when it needs setup or has been replaced. */
export function providerChoices(
  providers: readonly HarnessInfo[],
  current?: string,
  blocked?: ReadonlySet<string>,
): HarnessInfo[] {
  const nativeChatGptReady = providers.some((provider) => provider.id === "chatgpt" && provider.ready);
  return providers.filter((provider) =>
    provider.id === current || (
      provider.ready && !blocked?.has(provider.id) && !(nativeChatGptReady && provider.id === "codex")
    ),
  );
}
