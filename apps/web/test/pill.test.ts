import { describe, expect, test } from "bun:test";
import { formatChatPillLabel } from "../src/pill.ts";

const formatEffort = (effort: string) =>
  effort === "xhigh" ? "Extra high" : effort.charAt(0).toUpperCase() + effort.slice(1);

describe("formatChatPillLabel", () => {
  test("shows default model, default effort, and Standard speed for fast-capable default models", () => {
    const label = formatChatPillLabel({
      harnessId: "codex",
      harness: { label: "ChatGPT" },
      info: {
        id: "gpt-6.2-sol",
        name: "GPT-6.2-Sol",
        isDefault: true,
        efforts: ["low", "medium", "high", "xhigh"],
        defaultEffort: "low",
        fast: true,
      },
      model: null,
      effort: null,
      fast: false,
      formatEffort,
    });
    expect(label).toBe("GPT-6.2-Sol · Low · Standard");
  });

  test("shows explicit effort and Fast speed when selected", () => {
    const label = formatChatPillLabel({
      harnessId: "codex",
      harness: { label: "ChatGPT" },
      info: {
        id: "gpt-6.2-sol",
        name: "GPT-6.2-Sol",
        isDefault: true,
        efforts: ["low", "medium", "high", "xhigh"],
        defaultEffort: "low",
        fast: true,
      },
      model: "gpt-6.2-sol",
      effort: "xhigh",
      fast: true,
      formatEffort,
    });
    expect(label).toBe("GPT-6.2-Sol · Extra high · Fast");
  });

  test("omits speed when the model does not support fast mode", () => {
    const label = formatChatPillLabel({
      harnessId: "antigravity",
      harness: { label: "Gemini" },
      info: {
        id: "gemini-4-neon",
        name: "Gemini 4 Neon",
        isDefault: true,
        efforts: ["low", "medium", "high", "xhigh"],
        defaultEffort: "high",
      },
      model: null,
      effort: null,
      fast: false,
      formatEffort,
    });
    expect(label).toBe("Gemini 4 Neon · High");
  });

  test("shows Default effort when a model supports effort without reporting a defaultEffort", () => {
    const label = formatChatPillLabel({
      harnessId: "claude",
      harness: { label: "Claude" },
      info: {
        id: "opus",
        name: "Opus",
        isDefault: true,
        efforts: ["low", "medium", "high", "max"],
        fast: true,
      },
      model: null,
      effort: null,
      fast: false,
      formatEffort,
    });
    expect(label).toBe("Opus · Default · Standard");
  });

  test("falls back cleanly while the model list is still loading", () => {
    expect(
      formatChatPillLabel({
        harnessId: "codex",
        harness: { label: "ChatGPT" },
        info: null,
        model: null,
        effort: null,
        fast: false,
        formatEffort,
      }),
    ).toBe("ChatGPT");

    expect(
      formatChatPillLabel({
        harnessId: "codex",
        harness: { label: "ChatGPT" },
        info: null,
        model: "gpt-6.2-sol",
        effort: "high",
        fast: true,
        formatEffort,
      }),
    ).toBe("gpt-6.2-sol · High · Fast");
  });
});
