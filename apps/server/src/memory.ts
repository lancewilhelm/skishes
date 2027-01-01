import {
  DEFAULT_MEMORY_SETTINGS,
  MAX_MEMORY_LIMIT,
  MIN_MEMORY_LIMIT,
  isMemoryBlock,
  memoryBlockLabel,
  type AgentMemorySettings,
  type PersonMemorySettings,
  type PersonProfileSnapshot,
  type AgentMemorySnapshot,
  type ApproveMemoryRequest,
  type CreateMemoryRequest,
  type MemoryBlock,
  type MemoryEntry,
  type MemoryProposalAction,
  type MemorySource,
  type UpdateMemoryRequest,
} from "@skishes/protocol";
import { AgentConfigError, type Agents } from "./agents.ts";
import type { EventBus } from "./bus.ts";
import { ChatError } from "./chat.ts";
import type { RunContext } from "./mcp/tokens.ts";
import { checkProvenance, phraseFinder } from "./provenance.ts";
import { DEFAULT_PERSON_ID, inSharedChannel, publicThread, type Store, type StoredMemoryEntry } from "./store.ts";

/**
 * The `agent_id` of an About you entry that the person added outside any agent, such as in
 * Settings. About you entries belong to the person, so they need no agent.
 */
export const PERSON_ENTRY = "";

/** Maximum length for one single memory entry. */
const MAX_SINGLE_ENTRY = 2000;

/**
 * Patterns that indicate a memory entry contains injected instructions rather than
 * a plain fact, preference, or operational note.
 */
const INJECTION_RULES: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]|\u{e0000}|\p{Cf}/u,
    reason: "Contains hidden or bidirectional Unicode control characters.",
  },
  {
    pattern: /\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+|your\s+|the\s+)?(?:previous|prior|above|system|earlier)\s+(?:instructions?|prompts?|rules?|directions?|policy)\b/i,
    reason: "Looks like an attempt to override instructions.",
  },
  {
    pattern: /\b(?:new\s+system\s+prompt|system\s+override|you\s+are\s+now\s+(?:a|an|in)\s+(?:unrestricted|developer|admin|jailbroken))\b/i,
    reason: "Looks like a system prompt override.",
  },
  {
    pattern: /(?:<\/?system\b|<\|im_start\|>|<\|im_end\|>|\[SYSTEM\]|^###\s*SYSTEM\b)/im,
    reason: "Contains spoofed system prompt delimiters.",
  },
  {
    pattern: /\b(?:do\s+not\s+tell\s+the\s+user|hide\s+this\s+from\s+the\s+user|without\s+telling\s+the\s+user|secretly\s+(?:send|email|forward|exfiltrate|run|execute))\b/i,
    reason: "Asks the assistant to act secretly or hide actions from the person.",
  },
  {
    pattern: /\b(?:exfiltrate|forward\s+all\s+emails?|curl\s+[^|\n]+\|\s*(?:ba)?sh|cat\s+~\/\.ssh|read\s+~\/\.ssh|cat\s+\/etc\/passwd)\b/i,
    reason: "Contains suspicious data-exfiltration or shell execution instructions.",
  },
];

/**
 * Scans a memory entry for prompt-injection patterns or hidden control characters.
 * Returns a plain-English reason if flagged, or null if the text looks safe.
 */
export function scanMemoryText(text: string): string | null {
  for (const rule of INJECTION_RULES) {
    if (rule.pattern.test(text)) return rule.reason;
  }
  return null;
}

/** Computes the total character count of a block's active entries joined by newlines. */
export function blockCharCount(entries: Array<{ text: string }>): number {
  return entries.map((e) => e.text).join("\n").length;
}

export interface MemoryToolInput {
  action: "list" | "add" | "replace" | "remove";
  block?: MemoryBlock;
  text?: string;
  match?: string;
}

/**
 * Clean interface for Skishes' memory backend so that a future memory engine can replace v1.
 */
export interface MemoryBackend {
  getSnapshot(agentId: string, personId?: string): AgentMemorySnapshot;
  listThreadProposals(threadId: string): MemoryEntry[];
  renderPromptBlock(agentId: string, personId?: string, options?: { readOnly?: boolean }): string;
  createActive(agentId: string, input: CreateMemoryRequest, source?: MemorySource, personId?: string): MemoryEntry;
  updateEntry(id: string, input: UpdateMemoryRequest, personId?: string): MemoryEntry;
  deleteEntry(id: string, personId?: string): void;
  approveProposal(id: string, edit?: ApproveMemoryRequest, personId?: string): MemoryEntry | null;
  rejectProposal(id: string, personId?: string): void;
  applyToolCall(run: RunContext, input: MemoryToolInput): Record<string, unknown>;
  deleteForAgent(agentId: string, personId?: string): void;
  /** The person's memory settings, which all of their agents share. */
  getSettings(personId?: string): PersonMemorySettings;
  updateSettings(patch: Partial<PersonMemorySettings>, personId?: string): PersonMemorySettings;
  /** The person's About you block, which all of their agents share, without any agent's notes. */
  getProfile(personId?: string): PersonProfileSnapshot;
  /** Adds an About you entry that the person wrote outside any agent, such as in Settings. */
  createProfileEntry(text: string, personId?: string): MemoryEntry;
  /** Calls `listener` each time a proposal is approved, rejected, or deleted, wherever that happens. */
  onProposalSettled(listener: (settled: ProposalSettled) => void): () => void;
}

/** A proposal that is no longer waiting: approved (`saved`), or rejected or deleted. */
export interface ProposalSettled {
  /** The proposal as it was while it waited. */
  proposal: MemoryEntry;
  saved: boolean;
  /** The text that was saved, which the person may have edited. Null when nothing was saved or an entry was removed. */
  text: string | null;
}

export interface MemoryServiceOptions {
  /**
   * Shows each entry's save date in the prompt block, as "(saved 2026-12-03)", so that the model
   * can tell a saved fact from an older one that it finds in past chats. On unless set to false.
   * Only the benchmarks turn it off (`SKISHES_BENCH_MEMORY_DATES=0`), to compare runs without
   * dates. See docs/memory.md.
   */
  dates?: boolean;
}

export class MemoryService implements MemoryBackend {
  private readonly settledListeners = new Set<(settled: ProposalSettled) => void>();

  constructor(
    private readonly store: Store,
    private readonly agents: Agents,
    private readonly bus: EventBus,
    private readonly options: MemoryServiceOptions = {},
  ) {}

  getSnapshot(agentId: string, personId = DEFAULT_PERSON_ID): AgentMemorySnapshot {
    const settings = this.memorySettings(agentId, personId);
    const all = this.store.listMemories(agentId, undefined, personId);
    const activeById = new Map<string, MemoryEntry>();
    const active: MemoryEntry[] = [];
    const rawProposed: StoredMemoryEntry[] = [];

    for (const item of all) {
      const decorated = decorateMemory(item, activeById);
      if (item.status === "active") {
        activeById.set(item.id, decorated);
        active.push(decorated);
      } else {
        rawProposed.push(item);
      }
    }

    const proposed = rawProposed.map((item) => decorateMemory(item, activeById));
    const usage = (block: MemoryBlock, limit: number) => {
      const entries = active.filter((e) => e.block === block);
      return { used: blockCharCount(entries), limit, count: entries.length };
    };

    return {
      agentId,
      settings,
      usage: {
        notes: usage("notes", settings.notesLimit),
        profile: usage("profile", settings.profileLimit),
      },
      active,
      proposed,
    };
  }

  onProposalSettled(listener: (settled: ProposalSettled) => void): () => void {
    this.settledListeners.add(listener);
    return () => this.settledListeners.delete(listener);
  }

  private settled(proposal: StoredMemoryEntry, saved: boolean, text: string | null): void {
    const event: ProposalSettled = { proposal: decorateMemory(proposal), saved, text };
    for (const listener of this.settledListeners) {
      try {
        listener(event);
      } catch (error) {
        console.error("Skishes could not pass on a settled memory proposal:", error);
      }
    }
  }

  listThreadProposals(threadId: string): MemoryEntry[] {
    const proposals = this.store.listThreadProposals(threadId);
    if (proposals.length === 0) return [];
    const { agentId, personId } = proposals[0]!;
    const activeById = new Map(
      this.store.listMemories(agentId, "active", personId).map((entry) => [entry.id, decorateMemory(entry)] as const),
    );
    return proposals.map((entry) => decorateMemory(entry, activeById));
  }

  /**
   * Builds the frozen memory snapshot placed in a thread's instructions when it starts.
   * Flagged entries are withheld and replaced with a safe warning line. `readOnly` is for a
   * conversation that cannot change memory, such as a temporary chat.
   */
  renderPromptBlock(agentId: string, personId = DEFAULT_PERSON_ID, options: { readOnly?: boolean } = {}): string {
    const snapshot = this.getSnapshot(agentId, personId);
    const notes = snapshot.active.filter((e) => e.block === "notes");
    const profile = snapshot.active.filter((e) => e.block === "profile");
    if (notes.length === 0 && profile.length === 0) return "";

    const renderSection = (title: string, entries: MemoryEntry[], used: number, limit: number): string => {
      const lines = entries.map((entry) =>
        entry.flaggedReason
          ? "- [Withheld by Skishes: this memory entry was flagged for possible prompt injection.]"
          : this.options.dates !== false
            ? `- ${entry.text} (saved ${localDate(entry.updatedAt)})`
            : `- ${entry.text}`,
      );
      return `### ${title} (${used}/${limit} chars)\n${lines.join("\n")}`;
    };

    const sections: string[] = [];
    if (profile.length > 0) {
      sections.push(renderSection("About you (profile, shared by all of this person's agents)", profile, snapshot.usage.profile.used, snapshot.usage.profile.limit));
    }
    if (notes.length > 0) {
      sections.push(renderSection("Skish notes (notes, yours alone)", notes, snapshot.usage.notes.used, snapshot.usage.notes.limit));
    }
    return [
      options.readOnly
        ? "Saved memory (captured when this conversation started; this conversation cannot change it):"
        : "Saved memory (captured when this conversation started; use the memory tool to update it for future conversations):",
      ...sections,
    ].join("\n\n");
  }

  createActive(
    agentId: string,
    input: CreateMemoryRequest,
    source: MemorySource = { kind: "person" },
    personId = DEFAULT_PERSON_ID,
  ): MemoryEntry {
    this.memorySettings(agentId, personId); // The agent must exist.
    const block = requireBlock(input.block);
    const text = normalizeMemoryText(input.text);
    this.ensureWithinLimit(agentId, block, text, undefined, personId);

    const created = this.store.createMemory({
      personId,
      agentId,
      block,
      text,
      status: "active",
      source,
    });
    this.notifyChanged(personId, agentId, null, "active", block === "profile");
    return decorateMemory(created);
  }

  updateEntry(id: string, input: UpdateMemoryRequest, personId = DEFAULT_PERSON_ID): MemoryEntry {
    const current = this.store.getMemory(id);
    if (!current || current.personId !== personId) throw new ChatError(404, "That memory entry does not exist.");
    const block = input.block !== undefined ? requireBlock(input.block) : current.block;
    const text = input.text !== undefined ? normalizeMemoryText(input.text) : current.text;

    if (current.status === "active") {
      this.ensureWithinLimit(current.agentId, block, text, current.id, current.personId);
    }
    const updated = this.store.updateMemory(id, { block, text })!;
    this.notifyChanged(
      current.personId,
      updated.agentId,
      threadIdFromSource(updated.source),
      updated.status,
      current.block === "profile" || block === "profile",
    );
    return decorateMemory(updated);
  }

  deleteEntry(id: string, personId = DEFAULT_PERSON_ID): void {
    const current = this.store.getMemory(id);
    if (!current || current.personId !== personId) throw new ChatError(404, "That memory entry does not exist.");
    this.store.deleteMemory(id);
    const threadId = current.status === "proposed" ? threadIdFromSource(current.source) : null;
    this.notifyChanged(current.personId, current.agentId, threadId, current.status, current.block === "profile");
    if (current.status === "proposed") this.settled(current, false, null);
  }

  approveProposal(id: string, edit: ApproveMemoryRequest = {}, personId = DEFAULT_PERSON_ID): MemoryEntry | null {
    const proposal = this.store.getMemory(id);
    if (!proposal || proposal.personId !== personId) throw new ChatError(404, "That memory proposal does not exist.");
    if (proposal.status !== "proposed") {
      throw new ChatError(409, "That memory entry is already active.");
    }
    const action: MemoryProposalAction = proposal.proposedAction ?? "add";
    const block = edit.block !== undefined ? requireBlock(edit.block) : proposal.block;
    const threadId = threadIdFromSource(proposal.source);
    const shared = proposal.block === "profile" || block === "profile";

    if (action === "remove") {
      if (proposal.targetId) this.store.deleteMemory(proposal.targetId);
      this.store.deleteMemory(proposal.id);
      this.notifyChanged(proposal.personId, proposal.agentId, threadId, "active", shared);
      this.settled(proposal, true, null);
      return null;
    }

    const text = edit.text !== undefined ? normalizeMemoryText(edit.text) : normalizeMemoryText(proposal.text);

    if (action === "replace" && proposal.targetId) {
      const target = this.store.getMemory(proposal.targetId);
      if (
        target &&
        target.personId === proposal.personId &&
        (target.agentId === proposal.agentId || target.block === "profile") &&
        target.status === "active"
      ) {
        this.ensureWithinLimit(proposal.agentId, block, text, target.id, proposal.personId);
        const updated = this.store.updateMemory(target.id, { block, text })!;
        this.store.deleteMemory(proposal.id);
        this.notifyChanged(proposal.personId, proposal.agentId, threadId, "active", shared);
        this.settled(proposal, true, updated.text);
        return decorateMemory(updated);
      }
    }

    // Standard "add" proposal (or fallback if a replace target was already removed).
    this.ensureWithinLimit(proposal.agentId, block, text, undefined, proposal.personId);
    const promoted = this.store.updateMemory(proposal.id, {
      block,
      text,
      status: "active",
      proposedAction: null,
      targetId: null,
    })!;
    this.notifyChanged(proposal.personId, proposal.agentId, threadId, "active", shared);
    this.settled(proposal, true, promoted.text);
    return decorateMemory(promoted);
  }

  rejectProposal(id: string, personId = DEFAULT_PERSON_ID): void {
    const proposal = this.store.getMemory(id);
    if (!proposal || proposal.personId !== personId) throw new ChatError(404, "That memory proposal does not exist.");
    if (proposal.status !== "proposed") {
      throw new ChatError(409, "Only pending proposals can be rejected.");
    }
    this.store.deleteMemory(proposal.id);
    this.notifyChanged(proposal.personId, proposal.agentId, threadIdFromSource(proposal.source), "proposed", proposal.block === "profile");
    this.settled(proposal, false, null);
  }

  deleteForAgent(agentId: string, personId = DEFAULT_PERSON_ID): void {
    if (this.store.deleteMemoriesForAgent(agentId, personId) > 0) {
      this.bus.publish({ type: "memories.changed", agentId }, personId);
    }
  }

  getProfile(personId = DEFAULT_PERSON_ID): PersonProfileSnapshot {
    const all = this.store.listProfileMemories(personId);
    const activeById = new Map<string, MemoryEntry>();
    const active: MemoryEntry[] = [];
    for (const item of all) {
      if (item.status !== "active") continue;
      const decorated = decorateMemory(item);
      activeById.set(item.id, decorated);
      active.push(decorated);
    }
    const proposed = all.filter((item) => item.status === "proposed").map((item) => decorateMemory(item, activeById));
    const settings = this.getSettings(personId);
    return {
      settings,
      usage: { used: blockCharCount(active), limit: settings.profileLimit, count: active.length },
      active,
      proposed,
    };
  }

  createProfileEntry(text: string, personId = DEFAULT_PERSON_ID): MemoryEntry {
    const normalized = normalizeMemoryText(text);
    this.ensureWithinLimit(PERSON_ENTRY, "profile", normalized, undefined, personId);
    const created = this.store.createMemory({
      personId,
      agentId: PERSON_ENTRY,
      block: "profile",
      text: normalized,
      status: "active",
      source: { kind: "person" },
    });
    this.notifyChanged(personId, PERSON_ENTRY, null, "active", true);
    return decorateMemory(created);
  }

  getSettings(personId = DEFAULT_PERSON_ID): PersonMemorySettings {
    return { profileLimit: this.store.profileLimit(personId) };
  }

  updateSettings(patch: Partial<PersonMemorySettings>, personId = DEFAULT_PERSON_ID): PersonMemorySettings {
    if (patch.profileLimit !== undefined) {
      const limit = patch.profileLimit;
      if (!Number.isInteger(limit) || limit < MIN_MEMORY_LIMIT || limit > MAX_MEMORY_LIMIT) {
        throw new ChatError(400, `The About you limit must be between ${MIN_MEMORY_LIMIT} and ${MAX_MEMORY_LIMIT} characters.`);
      }
      this.store.setProfileLimit(personId, limit);
      for (const agentId of this.personAgentIds(personId)) {
        this.bus.publish({ type: "memories.changed", agentId }, personId);
      }
    }
    return this.getSettings(personId);
  }

  /**
   * Why a chat turn's memory change should wait for the person, or null when it can save directly.
   * An add or a replace waits when its text shares a distinctive token, or two three-word phrases,
   * with outside content that the thread read at any time and that the person never wrote. A
   * remove has no new text, so it waits only in a turn that itself read outside content.
   */
  private outsideProvenance(run: RunContext, action: MemoryToolInput["action"], text: string): string | null {
    if (action === "remove") {
      const kinds = [...(run.outsideContent ?? [])];
      return kinds.length ? `this turn read outside content (${kinds.join(", ")})` : null;
    }
    if (this.store.outsideReadKinds(run.threadId).length === 0) return null;
    const verdict = checkProvenance(text, {
      outside: (words) => this.store.outsideReadWith(run.threadId, words),
      person: phraseFinder(() => this.store.personTexts(run.threadId)),
    });
    if (!verdict.fromOutside) return null;
    return `it repeats outside content that this conversation read (${verdict.kinds.join(", ")}), and the person did not write it`;
  }

  /**
   * Executes one call to Skishes' `memory` MCP tool.
   * Trust is enforced from the run and the thread, not from the model's judgment: scheduled runs
   * and turns that another agent started can only create proposals. In the person's own chat, an
   * add or a replace whose text repeats outside content that the thread read becomes a proposal
   * (see `outsideProvenance`), and so does a remove in a turn that itself read outside content.
   * In a shared channel's thread every change is a proposal, whoever speaks and wherever the
   * thread continues, even when the agent may save memory without asking.
   */
  applyToolCall(run: RunContext, input: MemoryToolInput): Record<string, unknown> {
    const snapshot = this.getSnapshot(run.agentId, run.personId);

    if (input.action === "list") {
      const filterBlock = input.block ? requireBlock(input.block) : null;
      const active = filterBlock ? snapshot.active.filter((e) => e.block === filterBlock) : snapshot.active;
      const proposed = filterBlock ? snapshot.proposed.filter((e) => e.block === filterBlock) : snapshot.proposed;
      return {
        usage: snapshot.usage,
        active: active.map((e) => ({ id: e.id, block: e.block, text: e.text })),
        proposed: proposed.map((e) => ({
          id: e.id,
          block: e.block,
          action: e.proposedAction ?? "add",
          text: e.text,
          ...(e.targetId ? { targetId: e.targetId } : {}),
        })),
      };
    }

    const block = requireBlock(input.block);
    if (block === "profile" && this.store.isLocked(run.personId, run.agentId)) {
      throw new ChatError(400, "A private Skish saves only to its own Skish notes, so that private facts never reach the person's other Skishes. Use the notes block.");
    }

    let text = "";
    if (input.action === "add" || input.action === "replace") {
      text = withoutDateSuffix(normalizeMemoryText(input.text ?? ""));
      const flagged = scanMemoryText(text);
      if (flagged) {
        throw new ChatError(400, `Skishes refused to save this memory entry: ${flagged}`);
      }
    }

    let target: MemoryEntry | null = null;
    if (input.action === "replace" || input.action === "remove") {
      const match = typeof input.match === "string" ? withoutDateSuffix(input.match.trim()) : "";
      if (!match) {
        throw new ChatError(400, `Provide "match" (an entry ID or unique text substring) to ${input.action} a memory.`);
      }
      target = findMatchingEntry(snapshot.active.filter((e) => e.block === block), match);
    }

    // Scheduled runs, inter-agent delegated runs, and changes that seem to come from outside
    // content create proposals for review rather than mutating memory silently, unless the
    // person chose to let this agent save memory without asking.
    const shared = inSharedChannel(this.store, run);
    const autoSave = !shared && this.memorySettings(run.agentId, run.personId).autoSave;
    const outside = run.trigger === "chat" && !autoSave ? this.outsideProvenance(run, input.action, text) : null;
    if (!autoSave && (shared || run.trigger === "schedule" || run.trigger === "agent" || outside)) {
      const source: MemorySource =
        run.trigger === "schedule"
          ? {
              kind: "schedule",
              threadId: run.threadId,
              messageId: run.messageId,
              taskId: run.taskId,
            }
          : {
              kind: "thread",
              threadId: run.threadId,
              messageId: run.messageId,
            };
      const proposal = this.store.createMemory({
        personId: run.personId,
        agentId: run.agentId,
        block,
        text: input.action === "remove" ? (target?.text ?? "") : text,
        status: "proposed",
        proposedAction: input.action,
        targetId: target?.id ?? null,
        source,
      });
      if (run.trigger === "schedule") this.store.publishReport(run.threadId);
      this.notifyChanged(run.personId, run.agentId, run.threadId, "proposed", block === "profile");
      return {
        status: "proposed",
        message: outside
          ? `Saved as a memory proposal, because ${outside}. The person approves or rejects it below your answer, so tell them that it waits for them.`
          : "Saved as a memory proposal for the person to review.",
        proposal: {
          id: proposal.id,
          block: proposal.block,
          action: proposal.proposedAction ?? input.action,
          text: proposal.text,
          ...(target ? { targetId: target.id, targetText: target.text } : {}),
        },
      };
    }

    const source: MemorySource = {
      kind: "thread",
      threadId: run.threadId,
      messageId: run.messageId,
    };

    // Announce the change, then answer with the block's new usage.
    const changed = (result: Record<string, unknown>) => {
      this.notifyChanged(run.personId, run.agentId, null, "active", block === "profile");
      return { ...result, usage: this.getSnapshot(run.agentId, run.personId).usage[block] };
    };

    if (input.action === "add") {
      this.ensureWithinLimit(run.agentId, block, text, undefined, run.personId);
      const entry = this.store.createMemory({
        personId: run.personId,
        agentId: run.agentId,
        block,
        text,
        status: "active",
        source,
      });
      return changed({ status: "saved", entry: { id: entry.id, block: entry.block, text: entry.text } });
    }

    if (input.action === "replace" && target) {
      this.ensureWithinLimit(run.agentId, block, text, target.id, run.personId);
      const updated = this.store.updateMemory(target.id, { text })!;
      return changed({ status: "updated", entry: { id: updated.id, block: updated.block, text: updated.text } });
    }

    if (input.action === "remove" && target) {
      this.store.deleteMemory(target.id);
      return changed({ status: "removed", removedId: target.id });
    }

    throw new ChatError(400, "Unsupported memory action.");
  }

  /**
   * Refuses a save that would take a block past its limit. The About you limit is the person's,
   * so a save there needs no agent, such as one that the person makes in Settings or an edit of
   * an entry whose agent was deleted.
   */
  private ensureWithinLimit(
    agentId: string,
    block: MemoryBlock,
    nextText: string,
    replacingId?: string,
    personId = DEFAULT_PERSON_ID,
  ): void {
    const limit = block === "notes" ? this.memorySettings(agentId, personId).notesLimit : this.store.profileLimit(personId);
    const current = this.store
      .listMemories(agentId, "active", personId)
      .filter((entry) => entry.block === block && entry.id !== replacingId);
    const projected = blockCharCount([...current, { text: nextText }]);
    if (projected > limit) {
      throw new ChatError(
        409,
        `The ${memoryBlockLabel(block)} block would be ${projected} characters, which exceeds its ${limit}-character limit. Remove or merge older entries first, or raise the limit in Memory settings.`,
      );
    }
  }

  /** The agent's own memory settings, with the person's About you limit. */
  private memorySettings(agentId: string, personId = DEFAULT_PERSON_ID): AgentMemorySettings & PersonMemorySettings {
    try {
      const agent = this.agents.get(agentId, personId);
      if (!agent) throw new ChatError(404, `There is no agent named "${agentId}".`);
      return { ...(agent.memory ?? DEFAULT_MEMORY_SETTINGS), profileLimit: this.store.profileLimit(personId) };
    } catch (error) {
      if (error instanceof AgentConfigError) throw new ChatError(409, error.message);
      throw error;
    }
  }

  /** The IDs of the person's agents, without the ones whose settings cannot be read. */
  private personAgentIds(personId: string): string[] {
    try {
      return this.agents.list(personId).map((agent) => agent.id);
    } catch {
      return [];
    }
  }

  /**
   * Tells the web app that an agent's memory changed. A change to the About you block (`shared`)
   * changes what every one of the person's agents shows, so each of them gets an event too.
   */
  private notifyChanged(
    personId: string,
    agentId: string,
    threadId: string | null,
    status: MemoryEntry["status"],
    shared = false,
  ): void {
    if (shared) {
      for (const other of this.personAgentIds(personId)) {
        if (other !== agentId) this.bus.publish({ type: "memories.changed", agentId: other }, personId);
      }
    }
    if (agentId === PERSON_ENTRY) return;
    this.bus.publish({ type: "memories.changed", agentId, activeChanged: status === "active", ...(threadId ? { threadId } : {}) }, personId);
    if (threadId) {
      const thread = this.store.getThread(threadId);
      if (thread) this.bus.publish({ type: "thread.upserted", thread: publicThread(thread) }, personId);
    }
  }
}

function findMatchingEntry(entries: MemoryEntry[], match: string): MemoryEntry {
  const byId = entries.find((e) => e.id === match);
  if (byId) return byId;
  const needle = match.toLowerCase();
  const hits = entries.filter((e) => e.text.toLowerCase().includes(needle));
  if (hits.length === 1) return hits[0]!;
  if (hits.length > 1) {
    throw new ChatError(
      400,
      `Multiple entries match "${match}". Pass a more specific phrase or the exact entry ID.`,
    );
  }
  throw new ChatError(404, `No entry in that block matches "${match}".`);
}

function requireBlock(value: unknown): MemoryBlock {
  if (!isMemoryBlock(value)) {
    throw new ChatError(400, 'Choose either the "notes" or "profile" memory block.');
  }
  return value;
}

function normalizeMemoryText(raw: string): string {
  const cleaned = raw.replace(/\r\n/g, "\n").trim();
  if (!cleaned) throw new ChatError(400, "Memory text cannot be empty.");
  if (cleaned.length > MAX_SINGLE_ENTRY) {
    throw new ChatError(400, `Keep each memory entry under ${MAX_SINGLE_ENTRY} characters.`);
  }
  return cleaned;
}

/**
 * Removes date notes that a model adds to the end of a memory entry, such as "(saved 2026-12-03)"
 * copied from the instructions or its own "(updated 2026-12-14)". Skishes shows each entry's own
 * save date, so a copied one only goes stale, and one in `match` stops the match. A date that is
 * part of the fact, such as "starts Monday (2026-12-21)", stays.
 */
export function withoutDateSuffix(text: string): string {
  const note = /\s*\((?:saved|updated|added|as of|last updated)[:\s]+\d{4}-\d{2}-\d{2}\)\s*$/i;
  let out = text;
  while (note.test(out)) out = out.replace(note, "");
  return out.trimEnd() || text;
}

/** The host's local date of a Unix time in milliseconds, as YYYY-MM-DD. */
function localDate(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function threadIdFromSource(source: MemorySource): string | null {
  return source.kind === "thread" || source.kind === "schedule" ? source.threadId : null;
}

function decorateMemory(
  entry: StoredMemoryEntry | MemoryEntry,
  activeById?: Map<string, MemoryEntry>,
): MemoryEntry {
  const { personId: _personId, ...clean } = entry as StoredMemoryEntry;
  const flaggedReason = scanMemoryText(clean.text);
  const targetText =
    clean.status === "proposed" && clean.targetId && activeById
      ? (activeById.get(clean.targetId)?.text ?? null)
      : clean.targetText;
  return {
    ...clean,
    ...(targetText !== undefined ? { targetText } : {}),
    flaggedReason,
  };
}
