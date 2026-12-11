// Prints how much of each plan's usage windows the benchmarks have used.
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { ChatGptLoopAdapter } from "../../apps/server/src/harness/chatgpt/adapter.ts";
import { ChatGptAuth } from "../../apps/server/src/harness/chatgpt/auth.ts";
import { ClaudeSubscription } from "../../apps/server/src/harness/chatgpt/claude-subscription.ts";
import { createApp } from "../../apps/server/src/app.ts";
import { resolvePaths } from "../../apps/server/src/config.ts";
import { verificationAuthDir } from "./skishes.ts";

const home = mkdtempSync(join(tmpdir(), "skishes-quota-"));
const app = createApp({ paths: resolvePaths({ SKISHES_HOME: home }), hostname: "127.0.0.1", port: 0 });
const show = (name: string, usage: Awaited<ReturnType<ChatGptLoopAdapter["usage"]>>) => {
  if (!usage) return console.log(`${name}: no usage reported`);
  for (const w of usage.windows) {
    const reset = w.resetsAt ? new Date(w.resetsAt).toLocaleString() : "unknown";
    console.log(`${name} ${w.label}: ${w.usedPercent.toFixed(1)}% used, resets ${reset}`);
  }
};
try {
  const claude = new ChatGptLoopAdapter({ history: app.store, subscription: new ClaudeSubscription() });
  show("claude", await claude.usage({ fresh: true }).catch((e) => (console.log(`claude: ${e.message}`), null)));
  const gpt = new ChatGptLoopAdapter({ history: app.store, auth: new ChatGptAuth({ file: join(verificationAuthDir(), "chatgpt.json") }) });
  show("chatgpt", await gpt.usage({ fresh: true }).catch((e) => (console.log(`chatgpt: ${e.message}`), null)));
} finally {
  await app.stop();
}
