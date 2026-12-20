import { formatChatPillLabel } from "../pill.ts";
import { choose, effortName, modelInfo, openConversation, useHarnesses, useStore } from "../store.ts";
import { ModelPicker } from "./ModelPicker.tsx";

/**
 * The small pill under the composer. It shows which provider, model, reasoning level,
 * and fast mode answer, and opens a menu to change them for this conversation.
 */
export function ChatPill({ direction }: { direction: "up" | "down" }) {
  const thread = useStore((s) => s.threads.find((t) => t.id === openConversation(s)) ?? null);
  const agents = useStore((s) => s.agents);
  const agentId = useStore((s) => s.view.agentId);
  const draft = useStore((s) => s.draft);
  const harnesses = useHarnesses();
  const models = useStore((s) => s.models);

  const agent = agents.find((a) => a.id === (thread?.agentId ?? agentId)) ?? null;
  const harnessId = thread?.harness ?? draft.harness ?? agent?.harness ?? "chatgpt";
  const model = thread ? thread.model : draft.model !== undefined ? draft.model : (agent?.model ?? null);
  const effort = thread ? thread.effort : draft.effort !== undefined ? draft.effort : (agent?.effort ?? null);
  const fast = thread ? thread.fast : (draft.fast ?? agent?.fast ?? false);
  const harness = harnesses.find((h) => h.id === harnessId) ?? null;
  const running = thread?.status === "running";

  const info = modelInfo(models, harnessId, model);
  const label = formatChatPillLabel({
    harnessId,
    harness,
    info,
    model,
    effort,
    fast,
    formatEffort: effortName,
  });

  return (
    <ModelPicker
      value={{ harness: harnessId, model, effort, fast }}
      onChange={(change) => void choose(change)}
      pill={label}
      direction={direction}
      switching={thread !== null}
      disabled={running}
      title={running ? "Wait for the answer to finish to change this" : "Choose the provider and model"}
    />
  );
}
