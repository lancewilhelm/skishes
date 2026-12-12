import {
  DEFAULT_PREFERENCES,
  retiredProviderReplacement,
  type Activity,
  type AgentArtifactsResponse,
  type AgentInput,
  type AgentMemorySettings,
  type AgentMemorySnapshot,
  type AgentSummary,
  type AppSummary,
  type AppSource,
  type AppVersion,
  type ApproveMemoryRequest,
  type AuthStatus,
  type ConnectMcpInput,
  type ConnectionSummary,
  type CreateConnectionRequest,
  type CreateInviteResponse,
  type CreatePersonRequest,
  type CreatePersonResponse,
  type CreateThreadRequest,
  type CreateScheduledTaskRequest,
  type GoogleServiceId,
  type HarnessInfo,
  type IntegrationsSummary,
  type LoginStart,
  type McpGrant,
  type McpSettings,
  type MemoryBlock,
  type MemoryEntry,
  type Message,
  type ModelInfo,
  type ProviderUsage,
  type PendingRequest,
  type PersonSummary,
  type PushPreferences,
  type PushStatus,
  type SaveGoogleCredentialsRequest,
  type ScheduledTask,
  type SecretSummary,
  type InstallSkillRequest,
  type SkillDetail,
  type SkillPreviewResult,
  type SkillSearchResponse,
  type SkillSummary,
  type SetSecretRequest,
  type LocalSpeechVoice,
  type SkishesToolId,
  SkishesApiError,
  SkishesClient,
  type StreamEvent,
  type SubscribePushRequest,
  type TestPushResponse,
  type ThreadDetail,
  type ThreadSummary,
  type UpdateAccountRequest,
  type UpdatePreferencesRequest,
  type UpdateSettingsPatch,
  type UpdateStatus,
  type UserPreferences,
} from "@skishes/protocol";
import { phaseFromEvent, recordPhase, type ThreadSignal } from "./avatar/mood.ts";
import { confirmAction } from "./confirm.ts";
import { listenShared } from "./events.ts";
import { mergeNewest } from "./transcript.ts";
import { isPhoneViewport, subscribeToPhoneLayout } from "./hooks.ts";
import { initialMobileSurface, visibleConversationId } from "./mobile.ts";
import { type UpdateInstallState, updateConfirmRequest } from "./updates.ts";
import { conversationId, feedView, pathForView, type View, viewFromPath } from "./view.ts";
import { useSyncExternalStore } from "react";
import { avatarAccent } from "./accent.ts";
import {
  applyAvatarAccent,
  applyPreferences,
  legacyPreferencesToMigrate,
  markPreferencesSynced,
  readCachedPreferences,
  writeCachedPreferences,
} from "./theme.ts";

type Connection = "connecting" | "open" | "offline";

interface State {
  /** Current authentication state and signed-in person (null while bootstrapping). */
  auth: AuthStatus | null;
  /** Error encountered while bootstrapping auth/connection (for example remote access blocked before password setup). */
  bootError: string | null;
  /** Pending invite or password-reset token from `/?invite=...`. */
  inviteToken: string | null;
  /** Household members list (loaded for the host owner). */
  people: PersonSummary[];
  /** Update status and active check/install state for the host owner. Always null for members. */
  updateStatus: UpdateStatus | null;
  updateChecking: boolean;
  updateSaving: boolean;
  updateInstall: UpdateInstallState | null;
  updateError: string | null;
  /** The current agent and the page that is open for it. */
  view: View;
  /** Each agent's feed thread ID, once the feed has loaded. */
  feeds: Record<string, string>;
  threads: ThreadSummary[];
  /**
   * The loaded messages of each thread that has been opened: its newest page, and the older
   * pages that the reader scrolled back to.
   */
  messages: Record<string, Message[]>;
  /** Whether the host has older messages than the ones loaded for each thread. */
  earlier: Record<string, boolean>;
  /** The threads whose older page is loading. */
  loadingEarlier: Record<string, boolean>;
  /** Pending memory proposals for each thread that has been opened. */
  proposals: Record<string, MemoryEntry[]>;
  /** Interactive approvals and secret requests for each thread that has been opened. */
  pendingRequests: Record<string, PendingRequest[]>;
  /** Safe metadata for person-scoped secrets saved on the host. */
  secrets: SecretSummary[];
  /** The person's skill library. Agents list the ones that are turned on for them. */
  skills: SkillSummary[];
  /** Status of person-scoped integrations (such as Gmail). */
  integrations: IntegrationsSummary | null;
  mcpSettings: McpSettings | null;
  mcpSettingsError: string | null;
  mcpGrants: Record<string, McpGrant[]>;
  /** Self-hosted Web Push notification status and registered devices for the current person. */
  push: PushStatus | null;
  harnesses: HarnessInfo[] | null;
  agents: AgentSummary[];
  /** Whether the agent list has loaded once, so an empty list means the person has no agents. */
  agentsLoaded: boolean;
  /**
   * The first-run walkthrough's last step, after its agent is made. The walkthrough also
   * shows whenever the person has no agents.
   */
  onboarding: { agentId: string } | null;
  /**
   * A harness and model picked for the current agent's next new thread instead of the
   * agent's defaults. Undefined fields use the agent's setting.
   */
  draft: Partial<Choice>;
  /** Model lists by harness, loaded when someone opens a picker. */
  models: Record<string, ModelList>;
  /** Plan usage for each subscription provider, read when a view shows it. */
  usage: Record<string, UsageState>;
  /** Scheduled tasks loaded per agent ID. */
  tasks: Record<string, ScheduledTask[]>;
  /** Memory snapshots loaded per agent ID. */
  memories: Record<string, AgentMemorySnapshot>;
  /** Delivered artifacts and workspace files loaded per agent ID. */
  artifacts: Record<string, AgentArtifactsResponse>;
  /** Discord and Slack bots loaded per agent ID. */
  botConnections: Record<string, ConnectionSummary[]>;
  /** Saved pages loaded per agent ID, sorted by name. */
  apps: Record<string, AppSummary[]>;
  /** The panel beside the open app, if one shows: its chat or its History. */
  appPanel: AppPanel | null;
  /** Whether the open app's source editor shows in place of the page. */
  appSource: boolean;
  preferences: UserPreferences;
  settings: SettingsView | null;
  agentPanel: AgentPanelView | null;
  connection: Connection;
  /** The last error from an action, shown once to the person. */
  error: string | null;
  /** What each thread's latest reply is doing, which drives the agents' avatars. */
  avatarSignals: Record<string, ThreadSignal>;
  /** The agent that the person is typing to, if any. Its avatar listens. */
  composingTo: string | null;
}

type AppPanel = "chat" | "history";

/** How a conversation is answered: by which harness and model, at which level, how fast. */
interface Choice {
  harness: string;
  model: string | null;
  effort: string | null;
  fast: boolean;
}

type UsageState =
  | { status: "loading" }
  | { status: "ready"; usage: ProviderUsage | null }
  | { status: "error"; error: string };
export type ModelList = { status: "loading" } | { status: "ready"; list: ModelInfo[] } | { status: "error"; error: string };

export type SettingsView =
  | { section: "providers" }
  | { section: "integrations" }
  | { section: "notifications" }
  | { section: "secrets" }
  | { section: "skills" }
  | { section: "agents" }
  | { section: "appearance" }
  | { section: "voice" }
  | { section: "labs" }
  | { section: "people" }
  | { section: "updates" }
  | { section: "conversations" }
  | { section: "logs" }
  | { section: "account" };

const REOPEN_SETTINGS_KEY = "skishes.reopenSettings";
const ONBOARDING_KEY = "skishes.onboarding";

/** Opens this settings section once after the next page load, such as after an update restarts the host. */
function reopenSettingsAfterReload(section: "updates"): void {
  try {
    sessionStorage.setItem(REOPEN_SETTINGS_KEY, section);
  } catch {
    // The page then opens without the settings window.
  }
}

function takeReopenedSettings(): SettingsView | null {
  try {
    const section = sessionStorage.getItem(REOPEN_SETTINGS_KEY);
    sessionStorage.removeItem(REOPEN_SETTINGS_KEY);
    return section === "updates" ? { section } : null;
  } catch {
    return null;
  }
}

export type AgentPanelSection = "profile" | "tasks" | "memory" | "tools" | "voice" | "connections" | "artifacts";

export type AgentPanelView =
  | { mode: "create" }
  | { mode: "edit"; agentId: string; section: AgentPanelSection };

export const api = new SkishesClient(location.origin, (input, init) => {
  const headers = new Headers(init?.headers);
  const scope = state.auth?.streamScope;
  if (scope && !headers.has("x-skishes-session")) headers.set("x-skishes-session", scope);
  return fetch(input, { ...init, headers });
});

const LAST_CHOICE_KEY = "skishes.lastChoice";

/** The provider, model, and level last picked for each agent in this browser. */
type LastChoices = Record<string, Omit<Choice, "fast">>;

function readLastChoices(): LastChoices {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(LAST_CHOICE_KEY) ?? "{}");
    return typeof value === "object" && value !== null ? (value as LastChoices) : {};
  } catch {
    return {};
  }
}

/**
 * Where a new chat with an agent starts: the provider, model, and level that were last
 * picked for it. Fast mode is left out, so that a forgotten switch cannot keep costing.
 */
function lastChoice(agentId: string): Partial<Choice> {
  const saved = readLastChoices()[agentId];
  if (!saved || typeof saved.harness !== "string" || retiredProviderReplacement(saved.harness)) return {};
  return { harness: saved.harness, model: saved.model ?? null, effort: saved.effort ?? null };
}

function rememberChoice(agentId: string, choice: Choice | null): void {
  try {
    const all = readLastChoices();
    if (choice) all[agentId] = { harness: choice.harness, model: choice.model, effort: choice.effort };
    else delete all[agentId];
    localStorage.setItem(LAST_CHOICE_KEY, JSON.stringify(all));
  } catch {
    // New chats then start from the agent's defaults.
  }
}

function inviteFromSearch(search: string): string | null {
  try {
    const raw = new URLSearchParams(search).get("invite")?.trim() ?? "";
    return raw || null;
  } catch {
    return null;
  }
}

const initialPreferences = readCachedPreferences();
const initialView = viewFromPath(location.pathname, readSavedAgent());

let state: State = {
  auth: null,
  bootError: null,
  inviteToken: inviteFromSearch(location.search),
  people: [],
  updateStatus: null,
  updateChecking: false,
  updateSaving: false,
  updateInstall: null,
  updateError: null,
  view: initialView,
  feeds: {},
  threads: [],
  messages: {},
  earlier: {},
  loadingEarlier: {},
  proposals: {},
  pendingRequests: {},
  secrets: [],
  skills: [],
  integrations: null,
  mcpSettings: null,
  mcpSettingsError: null,
  mcpGrants: {},
  push: null,
  harnesses: null,
  agents: [],
  agentsLoaded: false,
  onboarding: readOnboarding(),
  draft: lastChoice(initialView.agentId),
  models: {},
  usage: {},
  tasks: {},
  memories: {},
  artifacts: {},
  botConnections: {},
  apps: {},
  appPanel: null,
  appSource: false,
  preferences: {
    ...DEFAULT_PREFERENCES,
    theme: initialPreferences.theme,
    palette: initialPreferences.palette,
    avatarAccent: initialPreferences.avatarAccent,
    font: initialPreferences.font,
  },
  settings: takeReopenedSettings(),
  agentPanel: null,
  connection: "connecting",
  error: null,
  avatarSignals: {},
  composingTo: null,
};
const listeners = new Set<() => void>();

function set(patch: Partial<State> | ((current: State) => Partial<State>)): void {
  const prevThread = visibleConversation(state);
  const prevAuthed = Boolean(state.auth?.authenticated);
  const next = typeof patch === "function" ? patch(state) : patch;
  state = { ...state, ...next };
  for (const listener of listeners) listener();
  syncAvatarAccent();
  if (visibleConversation(state) !== prevThread || Boolean(state.auth?.authenticated) !== prevAuthed) {
    syncPushPresence();
  }
}

const NO_HARNESSES: HarnessInfo[] = [];
const NO_TASKS: ScheduledTask[] = [];
const NO_CONNECTIONS: ConnectionSummary[] = [];
const NO_PROPOSALS: MemoryEntry[] = [];
const NO_REQUESTS: PendingRequest[] = [];

/** The harnesses from the last status check. The fallback is one shared array, because a
 *  new array on every read makes useSyncExternalStore render forever. */
export function useHarnesses(): HarnessInfo[] {
  return useStore((s) => s.harnesses ?? NO_HARNESSES);
}

/** An agent's Discord and Slack bots, with a shared empty array fallback to keep selector identity stable. */
export function useAgentConnections(agentId: string): ConnectionSummary[] {
  return useStore((s) => s.botConnections[agentId] ?? NO_CONNECTIONS);
}

/** Scheduled tasks for one agent, using a shared empty array fallback to keep selector identity stable. */
export function useAgentTasks(agentId: string): ScheduledTask[] {
  return useStore((s) => s.tasks[agentId] ?? NO_TASKS);
}

export function useAgentMemory(agentId: string): AgentMemorySnapshot | null {
  return useStore((s) => s.memories[agentId] ?? null);
}

export function useAgentArtifacts(agentId: string): AgentArtifactsResponse | null {
  return useStore((s) => s.artifacts[agentId] ?? null);
}

export function useThreadProposals(threadId: string | null): MemoryEntry[] {
  return useStore((s) => (threadId ? (s.proposals[threadId] ?? NO_PROPOSALS) : NO_PROPOSALS));
}

export function useThreadPendingRequests(threadId: string | null): PendingRequest[] {
  return useStore((s) => (threadId ? (s.pendingRequests[threadId] ?? NO_REQUESTS) : NO_REQUESTS));
}

export function useSecrets(): SecretSummary[] {
  return useStore((s) => s.secrets);
}

export function useIntegrations(): IntegrationsSummary | null {
  return useStore((s) => s.integrations);
}

export function useMcpSettings(): McpSettings | null {
  return useStore((s) => s.mcpSettings);
}

export function useMcpGrants(agentId: string): McpGrant[] | undefined {
  return useStore((s) => s.mcpGrants[agentId]);
}

export function usePush(): PushStatus | null {
  return useStore((s) => s.push);
}

export function useAuth(): AuthStatus | null {
  return useStore((s) => s.auth);
}

export function usePeople(): PersonSummary[] {
  return useStore((s) => s.people);
}

/** The thread that the composer sends to: the open thread or the agent's feed. */
export function openConversation(s: State): string | null {
  return conversationId(s.view, s.feeds);
}

function visibleConversation(s: State): string | null {
  return visibleConversationId(openConversation(s), location.pathname, isPhoneViewport());
}

/**
 * Points the accent at the open agent's avatar while that setting is on. Until the agents
 * load, the accent cached from the last visit stays.
 */
function syncAvatarAccent(): void {
  if (!state.preferences.avatarAccent) return applyAvatarAccent(null);
  if (!state.agentsLoaded) return;
  applyAvatarAccent(avatarAccent(state.agents.find((agent) => agent.id === state.view.agentId)?.avatar));
}

/** The current state, for code outside React components. */
export function getState(): State {
  return state;
}

export function useStore<T>(select: (state: State) => T): T {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => select(state),
  );
}

/** The walkthrough's last step survives a reload in this tab, such as after a Google sign-in. */
function readOnboarding(): State["onboarding"] {
  try {
    const agentId = sessionStorage.getItem(ONBOARDING_KEY);
    return agentId ? { agentId } : null;
  } catch {
    return null;
  }
}

function setOnboarding(onboarding: State["onboarding"]): void {
  try {
    if (onboarding) sessionStorage.setItem(ONBOARDING_KEY, onboarding.agentId);
    else sessionStorage.removeItem(ONBOARDING_KEY);
  } catch {
    // The step still shows until the page reloads.
  }
  set({ onboarding });
}

/** The agent that this browser last opened, or "" until the agent list names one. */
function readSavedAgent(): string {
  try {
    return localStorage.getItem("skishes.agent") ?? "";
  } catch {
    return "";
  }
}

function rememberAgent(agentId: string): void {
  try {
    if (agentId) localStorage.setItem("skishes.agent", agentId);
    else localStorage.removeItem("skishes.agent");
  } catch {
    // The choice still applies until the page reloads.
  }
}

function sortThreads(threads: ThreadSummary[]): ThreadSummary[] {
  return [...threads].sort((a, b) => b.updatedAt - a.updatedAt);
}

function upsertThread(threads: ThreadSummary[], thread: ThreadSummary): ThreadSummary[] {
  return sortThreads([thread, ...threads.filter((item) => item.id !== thread.id)]);
}

function report(error: unknown): void {
  if (error instanceof SkishesApiError && error.status === 401) {
    void handleUnauthorized();
    return;
  }
  set({ error: error instanceof Error ? error.message : String(error) });
}

// Navigation

interface NavigateOptions {
  replace?: boolean;
  keepPath?: boolean;
  historyState?: unknown;
}

/**
 * Shows a view without loading anything. A change of agent is remembered in this browser,
 * and the next new thread starts from that agent's last choice. `keepPath` leaves the
 * address as it is.
 */
function showView(view: View, options: NavigateOptions = {}): void {
  const path = pathForView(view);
  if (!options.keepPath && location.pathname !== path) {
    const entryState = options.historyState ?? null;
    if (options.replace) history.replaceState(entryState, "", path);
    else history.pushState(entryState, "", path);
  }
  if (view.agentId !== state.view.agentId) rememberAgent(view.agentId);
  set({
    view,
    ...(view.agentId !== state.view.agentId ? { draft: lastChoice(view.agentId) } : {}),
    settings: null,
    agentPanel: null,
    appPanel: null,
    appSource: false,
    error: null,
  });
  syncPushPresence();
}

function loadView(view: View): void {
  if (view.page.kind === "thread") {
    void loadThread(view.page.threadId);
    return;
  }
  if (view.page.kind === "feed") void loadFeed(view.agentId);
  if (view.agentId) void loadApps(view.agentId);
}

function navigate(view: View, options: NavigateOptions = {}): void {
  showView(view, options);
  loadView(view);
}

/** Opens one of an agent's pages: its feed unless another page is named. */
export function openAgent(
  agentId: string,
  page: View["page"] = { kind: "feed" },
  options: Pick<NavigateOptions, "historyState"> = {},
): void {
  navigate({ agentId, page }, options);
}

/** Moves to the root address, where a phone lists the agents, and resets any open sub-page to the feed. */
export function openRoot(): void {
  if (location.pathname !== "/") {
    history.pushState(null, "", "/");
  }
  showView(feedView(state.view.agentId), { keepPath: true });
}

/** Opens a thread. The agent's feed opens as the feed, not as a thread. */
export function openThread(id: string, options: Pick<NavigateOptions, "historyState"> = {}): void {
  const thread = state.threads.find((t) => t.id === id);
  const agentId = thread?.agentId ?? state.view.agentId;
  navigate(
    thread?.source === "feed" ? feedView(agentId) : { agentId, page: { kind: "thread", threadId: id } },
    options,
  );
}

/** Opens an empty page that starts a new thread with an agent, the current one by default. */
export function startThread(agentId = state.view.agentId): void {
  navigate({ agentId, page: { kind: "new-thread" } });
}

/** Leaves a thread that is gone for the agent's feed. */
function leaveThread(id: string): void {
  if (state.view.page.kind === "thread" && state.view.page.threadId === id) {
    navigate(feedView(state.view.agentId), { replace: true });
  }
}

// The browser has already moved to the path, so it stays. A phone shows the roster at the
// root, which needs the root to keep its own address.
window.addEventListener("popstate", () => {
  const view = viewFromPath(location.pathname, state.view.agentId);
  showView(view, { keepPath: true });
  loadView(view);
});

// Loading

/** The newest load of each kind. Starting a load makes every older load of that kind stale. */
const newestLoad = new Map<string, symbol>();

/**
 * Marks the start of a load, and returns a check that is true while it is still the newest
 * load of its kind. A response from a stale load is dropped, so an older snapshot that
 * arrives late cannot replace a newer one.
 */
function startLoad(kind: string): () => boolean {
  const token = Symbol(kind);
  newestLoad.set(kind, token);
  return () => newestLoad.get(kind) === token;
}

async function loadThreads(): Promise<void> {
  const newest = startLoad("threads");
  const threads = await api.listThreads();
  if (!newest()) return;
  set((current) => {
    // Keep the feeds that this tab has loaded, in case the list leaves them out.
    const listed = new Set(threads.map((thread) => thread.id));
    const feeds = new Set(Object.values(current.feeds));
    const kept = current.threads.filter((thread) => feeds.has(thread.id) && !listed.has(thread.id));
    return { threads: sortThreads([...threads, ...kept]) };
  });
}

/** Stores a loaded thread's newest messages, proposals, and requests. */
function storeDetail(current: State, detail: ThreadDetail): Partial<State> {
  const id = detail.thread.id;
  const loaded = current.messages[id];
  const merged = mergeNewest(loaded && { messages: loaded, hasEarlier: current.earlier[id] ?? false }, detail);
  return {
    messages: { ...current.messages, [id]: merged.messages },
    earlier: { ...current.earlier, [id]: merged.hasEarlier },
    proposals: { ...current.proposals, [id]: detail.proposals ?? [] },
    pendingRequests: {
      ...current.pendingRequests,
      [id]: requestsForNewest(current.pendingRequests[id], detail, merged.messages),
    },
  };
}

/**
 * The newest page brings the requests of its own messages and every pending one. Requests
 * that older pages brought stay while their messages stay loaded. A pending one that the
 * newest page left out has been answered since, so its stale copy goes.
 */
function requestsForNewest(
  loaded: PendingRequest[] | undefined,
  detail: ThreadDetail,
  messages: Message[],
): PendingRequest[] {
  const fresh = detail.pendingRequests ?? [];
  const freshIds = new Set(fresh.map((request) => request.id));
  const onPage = new Set(detail.messages.map((message) => message.id));
  const kept = new Set(messages.map((message) => message.id));
  const older = (loaded ?? []).filter(
    (request) =>
      !freshIds.has(request.id) &&
      request.status !== "pending" &&
      request.messageId !== null &&
      kept.has(request.messageId) &&
      !onPage.has(request.messageId),
  );
  return sortRequests([...older, ...fresh]);
}

/** Adds or replaces requests by ID, oldest first. */
function upsertRequests(list: PendingRequest[] | undefined, changed: readonly PendingRequest[]): PendingRequest[] {
  const byId = new Map((list ?? []).map((request) => [request.id, request]));
  for (const request of changed) byId.set(request.id, request);
  return sortRequests([...byId.values()]);
}

function sortRequests(list: PendingRequest[]): PendingRequest[] {
  return list.sort((a, b) => a.createdAt - b.createdAt);
}

/** Loads a thread's messages, proposals, and requests. */
export async function loadThread(id: string): Promise<void> {
  const newest = startLoad(`thread:${id}`);
  try {
    const detail = await api.getThread(id);
    if (!newest()) return;
    set((current) => storeDetail(current, detail));
    // A thread link does not name its agent, and a link to a feed opens the feed.
    const { view } = state;
    if (view.page.kind !== "thread" || view.page.threadId !== id) return;
    const { agentId, source } = detail.thread;
    if (source === "feed") {
      set((current) => ({ feeds: { ...current.feeds, [agentId]: id } }));
      showView(feedView(agentId), { replace: true });
    } else if (agentId !== view.agentId) {
      showView({ agentId, page: view.page }, { replace: true });
    }
  } catch (error) {
    report(error);
  }
}

/**
 * Loads the memory proposals of a thread that a feed card links to, such as a scheduled run,
 * so the feed can show them under the card. Live events keep them current after that. A
 * failure leaves them unloaded, and the thread and the Memory pane still show them.
 */
export async function preloadProposals(id: string): Promise<void> {
  if (id in state.proposals || preloadingProposals.has(id)) return;
  preloadingProposals.add(id);
  try {
    const detail = await api.getThread(id);
    set((current) => (id in current.proposals ? {} : storeDetail(current, detail)));
  } catch {
    // The card still links to the thread.
  } finally {
    preloadingProposals.delete(id);
  }
}

const preloadingProposals = new Set<string>();

/**
 * Loads a thread's newest messages without opening it, such as the contacted agent's thread in
 * an agent chat. Live events keep it current after that. A failure leaves it unloaded.
 */
export async function preloadThread(id: string): Promise<void> {
  if (state.messages[id]) return;
  try {
    const detail = await api.getThread(id);
    set((current) => (current.messages[id] ? {} : storeDetail(current, detail)));
  } catch {
    // The agent chat still shows the answer, only without its steps.
  }
}

/**
 * Loads the page of a thread's messages before the oldest one that is loaded, one page at a
 * time. A page that arrives after the thread was reloaded from scratch, such as a cleared
 * feed, is dropped.
 */
export async function loadEarlier(threadId: string): Promise<void> {
  const cursor = state.messages[threadId]?.[0]?.id;
  if (!cursor || !state.earlier[threadId] || state.loadingEarlier[threadId]) return;
  set((current) => ({ loadingEarlier: { ...current.loadingEarlier, [threadId]: true } }));
  try {
    const page = await api.listMessages(threadId, { before: cursor });
    set((current) => {
      const list = current.messages[threadId];
      if (list?.[0]?.id !== cursor) return {};
      const loaded = new Set(list.map((message) => message.id));
      return {
        messages: { ...current.messages, [threadId]: [...page.messages.filter((m) => !loaded.has(m.id)), ...list] },
        earlier: { ...current.earlier, [threadId]: page.hasEarlier },
        pendingRequests: {
          ...current.pendingRequests,
          [threadId]: upsertRequests(current.pendingRequests[threadId], page.pendingRequests ?? []),
        },
      };
    });
  } catch (error) {
    if (state.messages[threadId]?.[0]?.id === cursor) report(error);
  } finally {
    set((current) => {
      const { [threadId]: _done, ...loadingEarlier } = current.loadingEarlier;
      return { loadingEarlier };
    });
  }
}

/**
 * A change to one collection of an app's records, or `resync` when the event stream opens
 * again, after which any app's records may have changed without a notice.
 */
type AppRecordsNotice = Extract<StreamEvent, { type: "app.records.changed" }> | { type: "resync" };
const recordListeners = new Set<(notice: AppRecordsNotice) => void>();

/** Calls `listener` when a record of any app changes, or may have changed. Returns a function that stops it. */
export function onAppRecordsChanged(listener: (notice: AppRecordsNotice) => void): () => void {
  recordListeners.add(listener);
  return () => recordListeners.delete(listener);
}

const loadingAppLists = new Map<string, symbol>();

/** Loads pages for a reply link once, if the agent belongs to this person. */
export function loadPagesForLink(agentId: string): void {
  if (!state.agents.some((agent) => agent.id === agentId) || agentId in state.apps || loadingAppLists.has(agentId)) return;
  void loadApps(agentId);
}

/** Loads an agent's apps. An open app that is gone leaves for the agent's Pages tab. */
async function loadApps(agentId: string): Promise<void> {
  const newest = startLoad(`apps:${agentId}`);
  const token = Symbol(agentId);
  loadingAppLists.set(agentId, token);
  try {
    const list = await api.listApps(agentId);
    if (!newest()) return;
    set((current) => ({ apps: { ...current.apps, [agentId]: list } }));
    const { agentId: openAgentId, page } = state.view;
    const onPhoneRoot = isPhoneViewport() && initialMobileSurface(location.pathname).kind !== "agent";
    if (!onPhoneRoot && openAgentId === agentId && page.kind === "app" && !list.some((app) => app.slug === page.slug)) {
      navigate({ agentId, page: { kind: "apps" } }, { replace: true });
    }
  } catch (error) {
    if (newest()) report(error);
  } finally {
    if (loadingAppLists.get(agentId) === token) loadingAppLists.delete(agentId);
  }
}

/** Loads the apps of each agent whose list has not loaded yet, for All pages and Search on a phone. */
export async function loadAllApps(): Promise<void> {
  const missing = state.agents.filter((agent) => !(agent.id in state.apps));
  await Promise.all(missing.map((agent) => loadApps(agent.id)));
}

/** Loads an agent's feed. The host creates the feed the first time that it is asked for. */
async function loadFeed(agentId: string): Promise<void> {
  const newest = startLoad(`feed:${agentId}`);
  try {
    const detail = await api.getFeed(agentId);
    if (!newest()) return;
    set((current) => ({
      ...storeDetail(current, detail),
      feeds: { ...current.feeds, [agentId]: detail.thread.id },
      threads: upsertThread(current.threads, detail.thread),
    }));
  } catch (error) {
    report(error);
  }
}

export async function loadSecrets(): Promise<void> {
  try {
    const secrets = await api.listSecrets();
    set({ secrets });
  } catch (error) {
    report(error);
  }
}

export async function loadIntegrations(): Promise<void> {
  const newest = startLoad("integrations");
  try {
    const integrations = await api.getIntegrations();
    if (newest()) set({ integrations });
  } catch (error) {
    report(error);
  }
}

export async function loadMcpSettings(): Promise<void> {
  const newest = startLoad("mcp-settings");
  try {
    const mcpSettings = await api.mcpSettings();
    if (newest()) set({ mcpSettings, mcpSettingsError: null });
  } catch (error) {
    if (newest()) set({ mcpSettingsError: mcpErrorMessage(error) });
  }
}

export async function loadMcpGrants(agentId: string): Promise<void> {
  const newest = startLoad(`mcp-grants:${agentId}`);
  try {
    const grants = await api.mcpGrants(agentId);
    if (newest()) set((current) => ({ mcpGrants: { ...current.mcpGrants, [agentId]: grants } }));
  } catch (error) {
    if (newest()) report(error);
  }
}

function reloadMcp(): void {
  const panel = state.agentPanel;
  const tools = panel?.mode === "edit" && panel.section === "tools" ? panel : null;
  if (state.mcpSettings || state.settings?.section === "integrations" || tools) {
    void loadMcpSettings();
  }
  if (tools) void loadMcpGrants(tools.agentId);
}

function mcpErrorMessage(error: unknown): string {
  if (error instanceof SkishesApiError && error.status === 401) report(error);
  return errorMessage(error);
}

async function changeMcp(change: () => Promise<unknown>, reload: () => Promise<void>): Promise<string | null> {
  const scope = state.auth?.streamScope;
  try {
    await change();
    if (state.auth?.streamScope === scope) await reload();
    return null;
  } catch (error) {
    return state.auth?.streamScope === scope ? mcpErrorMessage(error) : null;
  }
}

export function saveMcpHostAccess(enabled: boolean): Promise<string | null> {
  return changeMcp(() => api.setMcpHostEnabled(enabled), loadMcpSettings);
}

export function connectMcp(input: ConnectMcpInput): Promise<string | null> {
  return changeMcp(() => api.connectMcp(input), loadMcpSettings);
}

export function refreshMcpConnection(connectionId: string): Promise<string | null> {
  return changeMcp(() => api.refreshMcpConnection(connectionId), loadMcpSettings);
}

export function disconnectMcp(connectionId: string): Promise<string | null> {
  return changeMcp(() => api.disconnectMcp(connectionId), loadMcpSettings);
}

export function saveMcpPersonAccess(personId: string, enabled: boolean): Promise<string | null> {
  return changeMcp(() => api.setMcpPersonEnabled(personId, enabled), loadPeople);
}

export function saveMcpGrants(agentId: string, connectionId: string, tools: string[]): Promise<string | null> {
  return changeMcp(() => api.setMcpGrants(agentId, connectionId, tools), () => loadMcpGrants(agentId));
}

export async function saveGoogleCredentials(input: SaveGoogleCredentialsRequest): Promise<boolean> {
  set({ error: null });
  try {
    const google = await api.saveGoogleCredentials(input);
    set({ integrations: { google } });
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

/** Opens Google's consent page for these services. Google keeps the services granted before. */
export async function connectGoogle(services: GoogleServiceId[]): Promise<boolean> {
  set({ error: null });
  // Open synchronously inside the click gesture so mobile browsers do not block popups.
  const tab = window.open("", "_blank");
  try {
    const { url } = await api.startGoogleConnect(services);
    if (tab) tab.location.href = url;
    else window.location.href = url;
    return true;
  } catch (error) {
    tab?.close();
    report(error);
    return false;
  }
}

export async function disconnectGoogle(clearCredentials = false): Promise<boolean> {
  set({ error: null });
  try {
    const google = await api.disconnectGoogle(clearCredentials);
    set({ integrations: { google } });
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

export async function saveSecret(input: SetSecretRequest): Promise<boolean> {
  set({ error: null });
  try {
    await api.setSecret(input);
    await loadSecrets();
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

export async function loadSkills(): Promise<void> {
  const newest = startLoad("skills");
  try {
    const skills = await api.listSkills();
    if (newest()) set({ skills });
  } catch (error) {
    report(error);
  }
}

/** Loads one skill with its SKILL.md text, for the editor. */
export async function fetchSkill(name: string): Promise<SkillDetail | null> {
  try {
    return await api.getSkill(name);
  } catch (error) {
    report(error);
    return null;
  }
}

/** Makes a new skill, or saves a skill's SKILL.md, and returns it. Errors go to the caller, so the editor can show them. */
export async function saveSkill(name: string | null, content: string): Promise<SkillDetail> {
  const skill = name ? await api.saveSkill(name, { content }) : await api.createSkill({ content });
  await loadSkills();
  return skill;
}

// Installing is two steps: a preview fetches or uploads the skill and scans it, and the person
// installs the preview after reading it. These throw, so that the Skills pane can show errors
// beside the form.

/** Uploads a picked folder or SKILL.md file to be checked and scanned. */
export function previewSkillUpload(files: readonly { path: string; file: Blob }[]): Promise<SkillPreviewResult> {
  return api.importSkill(files);
}

/** Fetches a skill from an address, such as a GitHub folder or a ClawHub page, and scans it. */
export function previewSkillSource(source: string): Promise<SkillPreviewResult> {
  return api.previewSkillInstall(source);
}

/** Installs a previewed skill. */
export async function installSkill(input: InstallSkillRequest): Promise<SkillDetail> {
  const skill = await api.installSkill(input);
  await loadSkills();
  return skill;
}

/** Searches skills.sh and ClawHub. */
export function searchSkillRegistries(query: string): Promise<SkillSearchResponse> {
  return api.searchSkillRegistries(query);
}

export async function deleteSkill(name: string): Promise<boolean> {
  const confirmed = await confirmAction({
    title: `Delete the skill ${name}?`,
    body: "Skishes turns it off for every Skish and moves its folder to the trash folder on the host.",
    confirmLabel: "Delete",
    danger: true,
  });
  if (!confirmed) return false;
  try {
    await api.deleteSkill(name);
    await Promise.all([loadSkills(), loadAgents()]);
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

/** Turns one skill on or off for one agent. */
export async function setAgentSkill(agentId: string, name: string, on: boolean): Promise<boolean> {
  const agent = state.agents.find((item) => item.id === agentId);
  if (!agent) return false;
  const skills = on ? [...new Set([...agent.skills, name])] : agent.skills.filter((skill) => skill !== name);
  // Show the change at once. The reload below brings the saved list.
  set((current) => ({ agents: current.agents.map((item) => (item.id === agentId ? { ...item, skills } : item)) }));
  try {
    await api.updateAgent(agentId, { skills });
    await loadAgents();
    return true;
  } catch (error) {
    report(error);
    await loadAgents().catch(() => {});
    return false;
  }
}

export async function deleteSecret(key: string): Promise<boolean> {
  set({ error: null });
  try {
    await api.deleteSecret(key);
    await loadSecrets();
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

/**
 * Shows an answered request where it is, even when its message is on a page that is not
 * loaded. A reload of the thread would leave such a request out, because older pages bring
 * their own requests.
 */
function storeRequest(request: PendingRequest): void {
  set((current) => ({
    pendingRequests: {
      ...current.pendingRequests,
      [request.threadId]: upsertRequests(current.pendingRequests[request.threadId], [request]),
    },
  }));
}

export async function approvePendingRequest(req: PendingRequest, note?: string): Promise<boolean> {
  set({ error: null });
  try {
    storeRequest(await api.approvePendingRequest(req.id, note ? { note } : undefined));
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

export async function rejectPendingRequest(req: PendingRequest, note?: string): Promise<boolean> {
  set({ error: null });
  try {
    storeRequest(await api.rejectPendingRequest(req.id, note ? { note } : undefined));
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

export async function submitSecretRequest(req: PendingRequest, values: Record<string, string>): Promise<boolean> {
  set({ error: null });
  try {
    storeRequest(await api.submitSecretRequest(req.id, { values }));
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

export async function cancelPendingRequest(req: PendingRequest, note?: string): Promise<boolean> {
  set({ error: null });
  try {
    storeRequest(await api.cancelPendingRequest(req.id, note ? { note } : undefined));
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

export async function loadHarnesses(): Promise<void> {
  const newest = startLoad("harnesses");
  const harnesses = await api.listHarnesses();
  if (newest()) set({ harnesses });
}

export async function loadModels(harness: string, options: { force?: boolean } = {}): Promise<void> {
  const current = state.models[harness];
  if (!options.force && current && current.status !== "error") return;
  // A list that is being refreshed stays on screen until the new one arrives.
  if (current?.status !== "ready") set((s) => ({ models: { ...s.models, [harness]: { status: "loading" } } }));
  try {
    const list = await api.listModels(harness);
    set((s) => ({ models: { ...s.models, [harness]: { status: "ready", list } } }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    set((s) => ({ models: { ...s.models, [harness]: { status: "error", error: message } } }));
  }
}

/** Reads a provider's plan usage. The host keeps a read for a minute unless `fresh` is set. */
export async function loadUsage(harness: string, options: { fresh?: boolean } = {}): Promise<void> {
  // A reading that is being refreshed stays on screen until the new one arrives.
  if (state.usage[harness]?.status !== "ready") set((s) => ({ usage: { ...s.usage, [harness]: { status: "loading" } } }));
  try {
    const usage = await api.usage(harness, options);
    set((s) => ({ usage: { ...s.usage, [harness]: { status: "ready", usage } } }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    set((s) => ({ usage: { ...s.usage, [harness]: { status: "error", error: message } } }));
  }
}

/** The model entry for a model ID, or for the default when the ID is null, once the list has loaded. */
export function modelInfo(models: Record<string, ModelList>, harness: string, model: string | null): ModelInfo | null {
  const list = models[harness];
  if (list?.status !== "ready") return null;
  return list.list.find((m) => (model ? m.id === model : m.isDefault)) ?? null;
}

const EFFORT_NAMES: Record<string, string> = { xhigh: "Extra high" };

/** The name to show for a reasoning level, such as "High" for "high". */
export function effortName(effort: string): string {
  return EFFORT_NAMES[effort] ?? effort.charAt(0).toUpperCase() + effort.slice(1);
}

/** The name to show for a model ID, from the loaded lists. */
export function modelName(models: Record<string, ModelList>, harness: string, model: string | null | undefined): string | null {
  if (!model) return null;
  const list = models[harness];
  if (list?.status === "ready") return list.list.find((m) => m.id === model)?.name ?? model;
  return model;
}

/**
 * Changes how answers are made: for the open conversation from its next message on, or
 * for the next new chat.
 */
export async function choose(change: Partial<Choice>): Promise<void> {
  const open = openConversation(state);
  if (open) {
    try {
      const thread = await api.updateThread(open, change);
      // The next new thread with this agent starts with the same choice.
      rememberChoice(thread.agentId, thread);
      if (thread.agentId === state.view.agentId) set({ draft: lastChoice(thread.agentId) });
    } catch (error) {
      report(error);
    }
    return;
  }
  const agent = state.agents.find((a) => a.id === state.view.agentId);
  const draft = { ...state.draft, ...change };
  if (agent) {
    rememberChoice(agent.id, {
      harness: draft.harness ?? agent.harness,
      model: draft.model === undefined ? agent.model : draft.model,
      effort: draft.effort === undefined ? agent.effort : draft.effort,
      fast: false,
    });
  }
  const same =
    agent &&
    (draft.harness ?? agent.harness) === agent.harness &&
    (draft.model === undefined ? agent.model : draft.model) === agent.model &&
    (draft.effort === undefined ? agent.effort : draft.effort) === agent.effort &&
    (draft.fast ?? agent.fast) === agent.fast;
  set({ draft: same ? {} : draft });
}

export function openSettings(view?: SettingsView): void {
  const isOwner = state.auth?.person?.role !== "member";
  const resolved: SettingsView = view ?? { section: isOwner ? "providers" : "integrations" };
  set({ settings: resolved, agentPanel: null });
}

export function closeSettings(): void {
  set({ settings: null });
}

export function openAgentPanel(view: AgentPanelView): void {
  set({ agentPanel: view, settings: null });
}

export function closeAgentPanel(): void {
  set({ agentPanel: null });
}

let preferencesMigrated = false;

function applyServerPreferences(preferences: UserPreferences): void {
  set({ preferences });
  writeCachedPreferences(preferences);
  applyPreferences(preferences);
}

async function loadPreferences(): Promise<void> {
  const newest = startLoad("preferences");
  const server = await api.getPreferences();
  if (!newest()) return;
  if (!preferencesMigrated) {
    preferencesMigrated = true;
    const patch = legacyPreferencesToMigrate(server, readCachedPreferences());
    if (patch) {
      markPreferencesSynced();
      const migrated = await api.updatePreferences(patch);
      applyServerPreferences(migrated);
      return;
    }
  }
  applyServerPreferences(server);
}

export async function updatePreferences(patch: UpdatePreferencesRequest): Promise<void> {
  const previous = state.preferences;
  const optimistic: UserPreferences = { ...previous, ...patch };
  applyServerPreferences(optimistic);
  try {
    const saved = await api.updatePreferences(patch);
    applyServerPreferences(saved);
  } catch (error) {
    applyServerPreferences(previous);
    report(error);
  }
}

/** Marks whether the person is typing to an agent, so its avatar can listen. */
export function setComposing(agentId: string | null): void {
  if (state.composingTo !== agentId) set({ composingTo: agentId });
}

/** Uploads a picture as an agent's avatar. Returns an error message, or null when it worked. */
export async function uploadAgentAvatar(agentId: string, image: Blob): Promise<string | null> {
  try {
    await api.uploadAgentAvatar(agentId, image, image.type === "image/webp" ? "avatar.webp" : "avatar.png");
    await loadAgents();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "Skishes could not save the picture.";
  }
}

export async function saveAgent(id: string | null, input: AgentInput): Promise<AgentSummary | null> {
  try {
    const agent = id ? await api.updateAgent(id, input) : await api.createAgent(input);
    // New defaults apply to the next new chat, ahead of the last choice in the pill.
    rememberChoice(agent.id, null);
    if (agent.id === state.view.agentId) set({ draft: {} });
    await loadAgents();
    return agent;
  } catch (error) {
    report(error);
    return null;
  }
}

/**
 * Makes the person's first agent from the walkthrough, which then offers Google before it
 * opens the agent's feed. Returns an error message, or null when the agent was made.
 */
export async function createFirstAgent(input: AgentInput): Promise<string | null> {
  try {
    const agent = await api.createAgent(input);
    setOnboarding({ agentId: agent.id });
    await loadAgents();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Ends the walkthrough and opens the feed of the agent that it made. */
export function finishOnboarding(): void {
  const agentId = state.onboarding?.agentId;
  setOnboarding(null);
  if (agentId && state.agents.some((agent) => agent.id === agentId)) navigate(feedView(agentId), { replace: true });
}

export async function removeAgent(id: string): Promise<boolean> {
  try {
    await api.deleteAgent(id);
    if (state.view.agentId === id) {
      // Open the next agent. With none left, the walkthrough shows once the list reloads.
      const next = state.agents.find((agent) => agent.id !== id);
      if (next) navigate(feedView(next.id), { replace: true });
      else showView(feedView(""), { replace: true });
    }
    await loadAgents();
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

export async function clearAgentFeed(agentId: string): Promise<void> {
  try {
    await api.clearFeed(agentId);
  } catch (error) {
    if (error instanceof SkishesApiError && error.status === 401) report(error);
    throw error;
  }
  if (state.connection !== "open" && state.feeds[agentId]) await loadFeed(agentId);
}

export async function loadAgentConnections(agentId: string): Promise<void> {
  try {
    const list = await api.listConnections(agentId);
    set((current) => ({ botConnections: { ...current.botConnections, [agentId]: list } }));
  } catch (error) {
    report(error);
  }
}

/** Runs one change to an agent's bots, then reloads them. Returns false if it failed. */
async function changeConnection(agentId: string, change: () => Promise<unknown>): Promise<boolean> {
  try {
    await change();
    await loadAgentConnections(agentId);
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

export function createConnection(agentId: string, input: CreateConnectionRequest): Promise<boolean> {
  return changeConnection(agentId, () => api.createConnection(agentId, input));
}

export function updateConnection(
  connection: ConnectionSummary,
  input: Parameters<typeof api.updateConnection>[1],
): Promise<boolean> {
  return changeConnection(connection.agentId, () => api.updateConnection(connection.id, input));
}

export function relinkConnection(connection: ConnectionSummary): Promise<boolean> {
  return changeConnection(connection.agentId, () => api.relinkConnection(connection.id));
}

export function removeConnection(connection: ConnectionSummary): Promise<boolean> {
  return changeConnection(connection.agentId, () => api.deleteConnection(connection.id));
}

export async function loadAgentTasks(agentId: string): Promise<void> {
  try {
    const list = await api.listScheduledTasks(agentId);
    set((current) => ({ tasks: { ...current.tasks, [agentId]: list } }));
  } catch (error) {
    report(error);
  }
}

export async function saveScheduledTask(
  agentId: string,
  taskId: string | null,
  input: CreateScheduledTaskRequest,
): Promise<ScheduledTask | null> {
  try {
    const saved = taskId
      ? await api.updateScheduledTask(taskId, input)
      : await api.createScheduledTask(agentId, input);
    await loadAgentTasks(agentId);
    return saved;
  } catch (error) {
    report(error);
    return null;
  }
}

export async function toggleScheduledTask(task: ScheduledTask): Promise<void> {
  try {
    await api.updateScheduledTask(task.id, { enabled: !task.enabled });
    await loadAgentTasks(task.agentId);
  } catch (error) {
    report(error);
  }
}

export async function removeScheduledTask(task: ScheduledTask): Promise<boolean> {
  try {
    await api.deleteScheduledTask(task.id);
    await loadAgentTasks(task.agentId);
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

export async function runScheduledTaskNow(task: ScheduledTask): Promise<ThreadSummary | null> {
  try {
    const result = await api.runScheduledTask(task.id);
    await loadAgentTasks(task.agentId);
    return result.thread;
  } catch (error) {
    report(error);
    return null;
  }
}

export async function loadAgentMemory(agentId: string): Promise<void> {
  try {
    const snapshot = await api.getAgentMemory(agentId);
    set((current) => ({ memories: { ...current.memories, [agentId]: snapshot } }));
  } catch (error) {
    report(error);
  }
}

export async function addMemory(agentId: string, block: MemoryBlock, text: string): Promise<boolean> {
  try {
    await api.createMemory(agentId, { block, text });
    await loadAgentMemory(agentId);
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

export async function editMemory(entry: MemoryEntry, text: string, block?: MemoryBlock): Promise<boolean> {
  try {
    await api.updateMemory(entry.id, { text, ...(block ? { block } : {}) });
    await loadAgentMemory(entry.agentId);
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

export async function removeMemory(entry: MemoryEntry): Promise<boolean> {
  try {
    await api.deleteMemory(entry.id);
    await loadAgentMemory(entry.agentId);
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

export async function approveMemoryProposal(
  entry: MemoryEntry,
  edit?: ApproveMemoryRequest,
): Promise<boolean> {
  try {
    await api.approveMemory(entry.id, edit);
    if (entry.agentId in state.memories) await loadAgentMemory(entry.agentId);
    const tid = entry.source.kind === "schedule" || entry.source.kind === "thread" ? entry.source.threadId : null;
    if (tid && (tid === openConversation(state) || tid in state.proposals)) await loadThread(tid);
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

export async function rejectMemoryProposal(entry: MemoryEntry): Promise<boolean> {
  try {
    await api.rejectMemory(entry.id);
    if (entry.agentId in state.memories) await loadAgentMemory(entry.agentId);
    const tid = entry.source.kind === "schedule" || entry.source.kind === "thread" ? entry.source.threadId : null;
    if (tid && (tid === openConversation(state) || tid in state.proposals)) await loadThread(tid);
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

export async function saveAgentMemorySettings(
  agentId: string,
  memory: Partial<AgentMemorySettings>,
): Promise<boolean> {
  try {
    await api.updateAgent(agentId, { memory });
    await Promise.all([loadAgents(), loadAgentMemory(agentId)]);
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

export async function saveAgentTools(
  agentId: string,
  tools: Partial<Record<SkishesToolId, boolean>>,
): Promise<boolean> {
  try {
    await api.updateAgent(agentId, { tools });
    await loadAgents();
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

export async function saveAgentVoice(agentId: string, voice: LocalSpeechVoice): Promise<boolean> {
  try {
    await api.updateAgent(agentId, { voice });
    await loadAgents();
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

export async function loadAgentArtifacts(agentId: string): Promise<void> {
  try {
    const data = await api.getAgentArtifacts(agentId);
    set((current) => ({ artifacts: { ...current.artifacts, [agentId]: data } }));
  } catch (error) {
    report(error);
  }
}

/** An app's saved versions, newest first, or null if they could not load. */
export async function listAppVersions(agentId: string, slug: string): Promise<AppVersion[] | null> {
  try {
    return await api.listAppVersions(agentId, slug);
  } catch (error) {
    report(error);
    return null;
  }
}

/** Shows a panel beside the open app, or hides it when it already shows. */
export function toggleAppPanel(panel: AppPanel): void {
  set((current) => ({ appPanel: current.appPanel === panel ? null : panel }));
}

export function showAppSource(open: boolean): void {
  set({ appSource: open });
}

/** Replaces an app in the list with a newer summary, or adds it, keeping the list sorted by name. */
function storeApp(app: AppSummary): void {
  set((current) => {
    const others = (current.apps[app.agentId] ?? []).filter((item) => item.slug !== app.slug);
    const list = [...others, app].sort((a, b) => a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug));
    return { apps: { ...current.apps, [app.agentId]: list } };
  });
}

export async function renameApp(agentId: string, slug: string, name: string): Promise<void> {
  await api.renameApp(agentId, slug, { name });
  await loadApps(agentId);
}

export async function deleteApp(agentId: string, slug: string): Promise<void> {
  try {
    await api.deleteApp(agentId, slug);
    await loadApps(agentId);
  } catch (error) {
    report(error);
  }
}

/** Restores an app's saved version as its current page. Returns false if it failed. */
export async function restoreAppVersion(agentId: string, slug: string, version: number): Promise<boolean> {
  try {
    storeApp(await api.restoreAppVersion(agentId, slug, version));
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

/** An app's page and its latest version, or null if they could not load. */
export async function getAppSource(agentId: string, slug: string): Promise<AppSource | null> {
  try {
    return await api.getAppSource(agentId, slug);
  } catch (error) {
    report(error);
    return null;
  }
}

/**
 * Saves the person's edit of an app's page. Returns false if Skishes refused it, such as when
 * the agent changed the page after `baseVersion`, and shows why.
 */
/** Saves an app's source. Returns null on success, or the message to show in the editor. */
export async function saveAppSource(agentId: string, slug: string, html: string, baseVersion: number): Promise<string | null> {
  try {
    storeApp(await api.saveAppSource(agentId, slug, { html, baseVersion }));
    return null;
  } catch (error) {
    if (error instanceof SkishesApiError && error.status === 401) {
      report(error);
      return "Sign in again to save.";
    }
    return error instanceof Error ? error.message : String(error);
  }
}

/** Makes an app from an HTML attachment on a reply, and opens it. */
export async function keepAsApp(attachmentId: string): Promise<void> {
  try {
    const app = await api.keepAttachmentAsApp(attachmentId);
    storeApp(app);
    openAgent(app.agentId, { kind: "app", slug: app.slug });
  } catch (error) {
    report(error);
  }
}

export async function deleteAgentWorkspaceFile(agentId: string, path: string): Promise<boolean> {
  try {
    await api.deleteWorkspaceFile(agentId, path);
    await loadAgentArtifacts(agentId);
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

/** Starts a provider sign-in and opens its page. A device-code sign-in returns the code to show. */
export async function signIn(harness: string): Promise<LoginStart | null> {
  try {
    const start = await api.startLogin(harness);
    window.open(start.url, "_blank", "noopener");
    return start;
  } catch (error) {
    report(error);
    return null;
  }
}

/**
 * Loads the person's agents. When the open page belongs to an agent that is gone, it opens
 * the first agent instead. With `openView`, it also loads the open page once the agent is
 * known, so the app never asks for the feed of an agent that does not exist.
 */
async function loadAgents(options: { openView?: boolean } = {}): Promise<void> {
  const newest = startLoad("agents");
  const agents = await api.listAgents();
  if (!newest()) return;
  set((current) => {
    const panel = current.agentPanel;
    const liveIds = new Set(agents.map((agent) => agent.id));
    const apps: Record<string, AppSummary[]> = {};
    for (const [id, list] of Object.entries(current.apps)) {
      if (liveIds.has(id)) apps[id] = list;
    }
    return {
      agents,
      agentsLoaded: true,
      apps,
      agentPanel: panel?.mode === "edit" && !liveIds.has(panel.agentId) ? null : panel,
    };
  });
  const made = state.onboarding;
  if (made && !agents.some((agent) => agent.id === made.agentId)) setOnboarding(null);
  // A thread's agent is known once the thread loads, so only the other pages move.
  const { view } = state;
  let loadedAppsFor: string | null = null;
  if (view.page.kind !== "thread") {
    if (agents.some((agent) => agent.id === view.agentId)) {
      if (options.openView) {
        loadView(view);
        loadedAppsFor = view.agentId;
      }
    } else if (agents[0]) {
      // The root keeps its address, because a phone shows the roster there.
      navigate({ agentId: agents[0].id, page: view.page }, { replace: true, keepPath: location.pathname === "/" });
      loadedAppsFor = agents[0].id;
    }
  }
  if (options.openView) {
    for (const agent of agents) {
      if (agent.id in state.apps && agent.id !== loadedAppsFor) void loadApps(agent.id);
    }
  }
}

// Actions

/**
 * Sends a message to the open thread or the feed. On the Threads tab and the new thread
 * page, it starts a thread with the current agent and opens it.
 */
export async function sendMessage(text: string, files: File[] = []): Promise<void> {
  if (!text.trim() && files.length === 0) return;
  const { view } = state;
  try {
    let id = openConversation(state);
    if (!id && view.page.kind === "feed") throw new Error("The feed has not loaded yet. Try again in a moment.");
    if (!id) {
      id = (await createThread({ agentId: view.agentId, ...state.draft })).id;
      set({ draft: lastChoice(view.agentId) });
      showView({ agentId: view.agentId, page: { kind: "thread", threadId: id } }, { replace: view.page.kind === "new-thread" });
    }
    await sendTo(id, text, files);
  } catch (error) {
    report(error);
  }
}

/** Sends a message in an app's thread. Without a thread, the message starts one about the app. */
export async function sendAppMessage(
  agentId: string,
  slug: string,
  threadId: string | null,
  text: string,
  files: File[] = [],
): Promise<void> {
  if (!text.trim() && files.length === 0) return;
  try {
    await sendTo(threadId ?? (await createThread({ agentId, app: slug })).id, text, files);
  } catch (error) {
    report(error);
  }
}

/** Creates a thread and keeps its messages, so that the answer's events show as they arrive. */
async function createThread(input: CreateThreadRequest): Promise<ThreadSummary> {
  const thread = await api.createThread(input);
  set((current) => ({
    threads: upsertThread(current.threads, thread),
    messages: { ...current.messages, [thread.id]: current.messages[thread.id] ?? [] },
  }));
  return thread;
}

async function sendTo(threadId: string, text: string, files: File[]): Promise<void> {
  const attachmentIds: string[] = [];
  for (const file of files) {
    const uploaded = await api.uploadAttachment(threadId, file, file.name);
    attachmentIds.push(uploaded.id);
  }
  await api.sendMessage(threadId, text, attachmentIds);
}

export async function renameThread(id: string, title: string): Promise<void> {
  const updated = await api.updateThread(id, { title });
  set((current) => ({
    threads: current.threads.map((thread) => (thread.id === id ? { ...thread, title: updated.title } : thread)),
  }));
}

export async function settleThread(id: string, settled: boolean): Promise<void> {
  const previous = state.threads;
  const optimisticAt = settled ? Date.now() : null;
  set({
    threads: previous.map((thread) =>
      thread.id === id ? { ...thread, settledAt: settled ? (thread.settledAt ?? optimisticAt) : null } : thread,
    ),
  });
  try {
    const updated = await api.updateThread(id, { settled });
    set((current) => ({ threads: upsertThread(current.threads, updated) }));
  } catch (error) {
    set({ threads: previous });
    report(error);
  }
}

/** Stops the answer in a thread: the open conversation unless another one is named. */
export async function stopAnswer(threadId = openConversation(state)): Promise<void> {
  if (!threadId) return;
  try {
    await api.interrupt(threadId);
  } catch (error) {
    report(error);
  }
}

/** Sets the person's reaction on an answer at once, or removes it with null, and saves it. */
export async function reactToMessage(threadId: string, messageId: string, reaction: string | null): Promise<void> {
  const before = state.messages[threadId]?.find((message) => message.id === messageId)?.reaction ?? null;
  setReaction(threadId, messageId, reaction);
  try {
    await api.setReaction(threadId, messageId, reaction);
  } catch (error) {
    setReaction(threadId, messageId, before);
    report(error);
  }
}

function setReaction(threadId: string, messageId: string, reaction: string | null): void {
  set((current) => ({
    messages: updateMessage(current.messages, threadId, messageId, ({ reaction: _old, ...message }) =>
      reaction === null ? message : { ...message, reaction },
    ),
  }));
}

export async function deleteThread(id: string): Promise<void> {
  try {
    await api.deleteThread(id);
    leaveThread(id);
  } catch (error) {
    report(error);
  }
}

export function dismissError(): void {
  set({ error: null });
}

// Live events

function updateMessage(
  messages: Record<string, Message[]>,
  threadId: string,
  messageId: string,
  update: (message: Message) => Message,
): Record<string, Message[]> {
  const list = messages[threadId];
  if (!list) return messages;
  const index = list.findIndex((message) => message.id === messageId);
  if (index < 0) return messages;
  const next = [...list];
  next[index] = update(list[index]!);
  return { ...messages, [threadId]: next };
}

function upsertActivity(activities: Activity[], activity: Activity): Activity[] {
  const index = activities.findIndex((item) => item.id === activity.id);
  if (index < 0) return [...activities, activity];
  const next = [...activities];
  next[index] = activity;
  return next;
}

function apply(event: StreamEvent): void {
  const change = phaseFromEvent(event);
  if (change) {
    const next = recordPhase(state.avatarSignals, change.threadId, change.phase, Date.now());
    if (next !== state.avatarSignals) set({ avatarSignals: next });
  }
  switch (event.type) {
    case "ready":
      set({ connection: "open" });
      loadEverything();
      return;
    case "thread.upserted":
      set((current) => ({ threads: upsertThread(current.threads, event.thread) }));
      return;
    case "thread.deleted":
      set((current) => {
        const { [event.threadId]: _removed, ...messages } = current.messages;
        const { [event.threadId]: _removedProposals, ...proposals } = current.proposals;
        const { [event.threadId]: _removedRequests, ...pendingRequests } = current.pendingRequests;
        return {
          threads: current.threads.filter((thread) => thread.id !== event.threadId),
          messages,
          proposals,
          pendingRequests,
        };
      });
      leaveThread(event.threadId);
      return;
    case "feed.cleared": {
      const { thread } = event;
      startLoad(`feed:${thread.agentId}`);
      startLoad(`thread:${thread.id}`);
      set((current) => ({
        ...storeDetail(current, { thread, messages: [], hasEarlier: false }),
        feeds: { ...current.feeds, [thread.agentId]: thread.id },
        threads: upsertThread(current.threads, thread),
      }));
      void loadThreads().catch(report);
      if (thread.agentId in state.artifacts) void loadAgentArtifacts(thread.agentId);
      if (thread.agentId in state.memories) void loadAgentMemory(thread.agentId);
      return;
    }
    case "message.created":
      set((current) => {
        const list = current.messages[event.message.threadId];
        if (!list && event.message.threadId !== openConversation(current)) return {};
        if (list?.some((message) => message.id === event.message.id)) return {};
        return {
          messages: {
            ...current.messages,
            [event.message.threadId]: [...(list ?? []), event.message],
          },
        };
      });
      return;
    case "message.delta":
      set((current) => ({
        messages: updateMessage(current.messages, event.threadId, event.messageId, (message) => ({
          ...message,
          text: message.text + event.text,
        })),
      }));
      return;
    case "message.text":
      set((current) => ({
        messages: updateMessage(current.messages, event.threadId, event.messageId, (message) => ({
          ...message,
          text: event.text,
        })),
      }));
      return;
    case "message.activity":
      set((current) => ({
        messages: updateMessage(current.messages, event.threadId, event.messageId, (message) => ({
          ...message,
          activities: upsertActivity(message.activities, event.activity),
        })),
      }));
      return;
    case "message.attachment": {
      set((current) => ({
        messages: updateMessage(current.messages, event.threadId, event.messageId, (message) => {
          if (message.attachments.some((item) => item.id === event.attachment.id)) return message;
          return { ...message, attachments: [...message.attachments, event.attachment] };
        }),
      }));
      const owner = state.threads.find((t) => t.id === event.threadId)?.agentId;
      if (owner && (owner in state.artifacts || (state.agentPanel?.mode === "edit" && state.agentPanel.agentId === owner))) {
        void loadAgentArtifacts(owner);
      }
      return;
    }
    case "message.reaction":
      setReaction(event.threadId, event.messageId, event.reaction);
      return;
    case "agents.changed":
      void loadAgents().catch(() => {});
      return;
    case "apps.changed":
      if (event.agentId in state.apps || loadingAppLists.has(event.agentId)) void loadApps(event.agentId);
      return;
    case "app.records.changed":
      for (const listener of recordListeners) listener(event);
      return;
    case "harnesses.changed": {
      void loadHarnesses().catch(() => {});
      // A sign-in can change which models a harness offers, so reload the lists in use.
      const inUse = Object.keys(state.models);
      for (const harness of inUse) void loadModels(harness, { force: true });
      return;
    }
    case "preferences.changed":
      applyServerPreferences(event.preferences);
      return;
    case "connections.changed":
      if (
        event.agentId in state.botConnections ||
        (state.agentPanel?.mode === "edit" && state.agentPanel.agentId === event.agentId)
      ) {
        void loadAgentConnections(event.agentId);
      }
      return;
    case "tasks.changed":
      if (
        event.agentId in state.tasks ||
        (state.agentPanel?.mode === "edit" && state.agentPanel.agentId === event.agentId)
      ) {
        void loadAgentTasks(event.agentId);
      }
      return;
    case "memories.changed":
      if (
        event.agentId in state.memories ||
        (state.agentPanel?.mode === "edit" && state.agentPanel.agentId === event.agentId)
      ) {
        void loadAgentMemory(event.agentId);
      }
      if (event.threadId && (event.threadId === openConversation(state) || event.threadId in state.proposals)) {
        void loadThread(event.threadId);
      }
      return;
    case "requests.changed":
      // The event carries each changed request, so a card under an older message updates too.
      if (event.threadId in state.pendingRequests) {
        set((current) => ({
          pendingRequests: {
            ...current.pendingRequests,
            [event.threadId]: upsertRequests(current.pendingRequests[event.threadId], event.requests),
          },
        }));
      } else if (event.threadId === openConversation(state)) {
        void loadThread(event.threadId);
      }
      return;
    case "skills.changed":
      void loadSkills();
      return;
    case "secrets.changed":
      if (state.settings?.section === "secrets" || state.secrets.length > 0) {
        void loadSecrets();
      }
      return;
    case "integrations.changed":
      void loadIntegrations();
      return;
    case "mcp.changed":
      reloadMcp();
      return;
    case "people.changed":
      if (state.auth?.person?.role === "owner") void loadPeople();
      return;
    case "updates.changed":
      if (state.auth?.person?.role === "owner") void loadUpdateStatus();
      return;
    case "push.changed":
      if (state.settings?.section === "notifications" || state.push !== null) {
        void loadPushStatus();
      }
      return;
    case "message.completed":
      set((current) => ({
        messages: updateMessage(
          current.messages,
          event.message.threadId,
          event.message.id,
          () => event.message,
        ),
      }));
      return;
  }
}

// Authentication and household people

let stopEvents: (() => void) | null = null;
let eventScope: string | null = null;

function startEventStream(): void {
  const scope = state.auth?.streamScope;
  if (!scope || eventScope === scope) return;
  stopEventStream();
  eventScope = scope;
  stopEvents = listenShared(api, scope, {
    event: apply,
    offline: () => set({ connection: "offline" }),
    joined: () => {
      set({ connection: "open" });
      loadEverything();
    },
    unauthorized: showSignIn,
  });
}

function stopEventStream(): void {
  stopEvents?.();
  stopEvents = null;
  eventScope = null;
}

function showSignIn(): void {
  stopEventStream();
  // Responses for the signed-out session must not fill the cleared state.
  newestLoad.clear();
  loadingAppLists.clear();
  preferencesMigrated = false;
  setOnboarding(null);
  set({
    auth: { authRequired: true, authenticated: false, ownerHasPassword: true, person: null, streamScope: null },
    view: feedView(""),
    feeds: {},
    threads: [],
    messages: {},
    earlier: {},
    loadingEarlier: {},
    proposals: {},
    pendingRequests: {},
    secrets: [],
    skills: [],
    integrations: null,
    mcpSettings: null,
    mcpSettingsError: null,
    mcpGrants: {},
    push: null,
    harnesses: null,
    agents: [],
    agentsLoaded: false,
    draft: {},
    models: {},
  usage: {},
    tasks: {},
    memories: {},
    artifacts: {},
    botConnections: {},
    apps: {},
    appPanel: null,
    appSource: false,
    people: [],
    updateStatus: null,
    updateChecking: false,
    updateSaving: false,
    updateInstall: null,
    updateError: null,
    settings: null,
    agentPanel: null,
    connection: "connecting",
    error: null,
  });
}

async function handleUnauthorized(): Promise<void> {
  const previous = state.auth?.streamScope;
  try {
    const auth = await api.authStatus();
    if (state.auth?.streamScope !== previous) return;
    if (auth.streamScope !== previous) {
      showSignIn();
    }
  } catch {
    set({ connection: "offline" });
  }
}

export async function loadAuthStatus(): Promise<AuthStatus | null> {
  try {
    const auth = await api.authStatus();
    set({ auth, bootError: null });
    if (auth.authenticated && !state.inviteToken) {
      startEventStream();
    } else {
      stopEventStream();
    }
    return auth;
  } catch (error) {
    set({
      connection: "offline",
      bootError: error instanceof Error ? error.message : "Could not reach Skishes.",
    });
    return null;
  }
}

export function dismissInviteToken(): void {
  if (location.search.includes("invite=")) {
    history.replaceState(null, "", "/");
  }
  set({ inviteToken: null });
  if (state.auth?.authenticated) startEventStream();
}

export async function loginWithPassword(username: string, password: string): Promise<string | null> {
  try {
    await api.login({ username, password, mode: "browser" });
    // Start with a fresh view so pending reads from the signed-out session cannot update it.
    location.replace(location.pathname.startsWith("/t/") ? location.pathname : "/");
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export async function acceptInviteAndSignIn(
  token: string,
  password: string,
  name?: string,
): Promise<string | null> {
  try {
    await api.acceptInvite(token, { password, ...(name?.trim() ? { name: name.trim() } : {}) });
    // Discard pending reads and UI state from any previous household member.
    location.replace("/");
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export async function logoutAccount(): Promise<void> {
  stopEventStream();
  void reportPresenceNow(null);
  // Unregister this browser's push endpoint for the outgoing person so shared devices do not leak alerts.
  if ("serviceWorker" in navigator) {
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager?.getSubscription();
      if (sub) {
        await api.unsubscribePush({ endpoint: sub.endpoint }).catch(() => {});
        await sub.unsubscribe().catch(() => {});
      }
    } catch {
      // Best-effort cleanup.
    }
  }
  try {
    await api.logout();
    location.replace("/");
  } catch (error) {
    startEventStream();
    report(error);
  }
}

export async function updateMyAccount(input: UpdateAccountRequest): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await api.updateAccount(input);
    const auth = await api.authStatus();
    set({ auth });
    startEventStream();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Loads the host's update status. Background loads leave the sidebar quiet on failure. */
export async function loadUpdateStatus(options?: { reportError?: boolean }): Promise<void> {
  const newest = startLoad("updates");
  try {
    const status = await api.getUpdates();
    if (newest()) {
      set(options?.reportError ? { updateStatus: status, updateError: null } : { updateStatus: status });
    }
  } catch (err) {
    if (!newest()) return;
    if (options?.reportError) {
      set({ updateError: errorMessage(err) });
    } else {
      set({ updateStatus: null });
    }
  }
}

export async function checkForUpdates(): Promise<void> {
  if (state.updateChecking || state.updateSaving || state.updateInstall) return;
  set({ updateChecking: true, updateError: null });
  try {
    const status = await api.checkForUpdates();
    set({ updateStatus: status });
  } catch (err) {
    set({ updateError: errorMessage(err) });
  } finally {
    set({ updateChecking: false });
  }
}

export async function saveUpdateSettings(patch: UpdateSettingsPatch): Promise<void> {
  if (state.updateChecking || state.updateSaving || state.updateInstall) return;
  set({ updateSaving: true, updateError: null });
  try {
    const status = await api.updateUpdateSettings(patch);
    set({ updateStatus: status });
  } catch (err) {
    set({ updateError: errorMessage(err) });
  } finally {
    set({ updateSaving: false });
  }
}

export async function installAvailableUpdate(): Promise<void> {
  if (state.updateInstall) return;
  const status = state.updateStatus;
  const available = status?.available;
  if (!status || !available || status.cannotInstall) return;
  const request = updateConfirmRequest(status);
  if (!request) return;
  const ok = await confirmAction(request);
  if (!ok || state.updateInstall) return;

  set({ updateError: null, updateInstall: { version: available.version, step: "checking" } });
  try {
    set({ updateStatus: await api.applyUpdate({ allowOlder: available.older }) });
  } catch (err) {
    set({ updateInstall: null, updateError: errorMessage(err) });
    return;
  }

  for (;;) {
    await sleep(1000);
    if (!state.updateInstall) return;
    const next = await api.getUpdates().catch(() => null);
    if (!next) break;
    set({ updateStatus: next });
    const progress = next.progress;
    if (progress?.phase === "failed") {
      set({ updateInstall: null, updateError: progress.error });
      return;
    }
    if (progress) set({ updateInstall: { version: available.version, step: progress.phase } });
    if (progress?.phase === "restarting") break;
  }

  set({ updateInstall: { version: available.version, step: "reconnecting" } });
  for (;;) {
    await sleep(1000);
    if (!state.updateInstall) return;
    const health = await api.health().catch(() => null);
    if (health?.version === available.version) break;
  }

  if (state.settings?.section === "updates") {
    reopenSettingsAfterReload("updates");
  }
  location.reload();
}

export async function loadPeople(): Promise<void> {
  const newest = startLoad("people");
  try {
    const people = await api.listPeople();
    if (newest()) set({ people });
  } catch (error) {
    report(error);
  }
}

export async function createHouseholdPerson(input: CreatePersonRequest): Promise<CreatePersonResponse | null> {
  try {
    const created = await api.createPerson(input);
    await loadPeople();
    return created;
  } catch (error) {
    report(error);
    return null;
  }
}

export async function createInviteForPerson(personId: string): Promise<CreateInviteResponse | null> {
  try {
    const invite = await api.createPersonInvite(personId);
    await loadPeople();
    return invite;
  } catch (error) {
    report(error);
    return null;
  }
}

export async function removeHouseholdPerson(personId: string): Promise<boolean> {
  try {
    await api.deletePerson(personId);
    await loadPeople();
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

export async function loadPushStatus(): Promise<PushStatus | null> {
  try {
    const push = await api.pushStatus();
    set({ push });
    return push;
  } catch (error) {
    report(error);
    return null;
  }
}

export async function subscribePushDevice(input: SubscribePushRequest): Promise<boolean> {
  try {
    await api.subscribePush(input);
    await loadPushStatus();
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

export async function unsubscribePushDevice(target: { id?: string; endpoint?: string }): Promise<boolean> {
  try {
    await api.unsubscribePush(target);
    await loadPushStatus();
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

export async function updatePushPreferences(patch: Partial<PushPreferences>): Promise<void> {
  try {
    const preferences = await api.updatePushPreferences(patch);
    set((current) => (current.push ? { push: { ...current.push, preferences } } : {}));
  } catch (error) {
    report(error);
  }
}

export async function sendTestPush(): Promise<TestPushResponse | null> {
  try {
    const result = await api.testPush();
    await loadPushStatus();
    return result;
  } catch (error) {
    report(error);
    return null;
  }
}

/**
 * Loads the current state. Only the event stream calls it: once the stream is open, or once
 * this tab joins another tab's stream, and again after each reconnect, when events may have
 * been missed. Loading after the stream opens leaves no gap between the snapshot and the
 * events that follow it.
 */
function loadEverything(): void {
  void loadThreads().catch(report);
  void loadHarnesses().catch(() => {});
  void loadAgents({ openView: true }).catch(report);
  void loadSkills();
  void loadPreferences().catch(() => {});
  void loadIntegrations().catch(() => {});
  reloadMcp();
  if (state.auth?.person?.role === "owner") {
    void loadPeople().catch(() => {});
    void loadUpdateStatus();
  }
  // A thread names itself, so it loads at once. Other pages wait for the agent list.
  if (state.view.page.kind === "thread") loadView(state.view);
  // An open app's records may have changed while the stream was down.
  for (const listener of recordListeners) listener({ type: "resync" });
}

void loadAuthStatus();

// A choice for new threads that another tab makes applies to this tab as well.
window.addEventListener("storage", (event) => {
  if (event.key === LAST_CHOICE_KEY && !openConversation(state)) {
    set({ draft: lastChoice(state.view.agentId) });
  }
});

// Active-thread presence: tells the host which thread this visible tab is currently reading so
// push notifications are skipped on the host (keeping Safari and Chrome userVisibleOnly clean).
const TAB_CLIENT_ID =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `tab-${Math.random().toString(36).slice(2)}`;
let lastReportedThread: string | null = null;
let presenceTimer: ReturnType<typeof setInterval> | null = null;

function reportPresenceNow(threadId: string | null, keepalive = false): void {
  lastReportedThread = threadId;
  if (keepalive) {
    void fetch(`${location.origin}/api/push/presence`, {
      method: "POST",
      keepalive: true,
      headers: { "content-type": "application/json", "x-skishes-client": "1" },
      body: JSON.stringify({ clientId: TAB_CLIENT_ID, threadId }),
    }).catch(() => {});
    return;
  }
  void api.reportPushPresence(TAB_CLIENT_ID, threadId).catch(() => {});
}

function syncPushPresence(): void {
  const activeThreadId =
    state.auth?.authenticated && document.visibilityState === "visible" ? visibleConversation(state) : null;
  if (activeThreadId !== lastReportedThread) {
    reportPresenceNow(activeThreadId);
  }
  if (activeThreadId && !presenceTimer) {
    presenceTimer = setInterval(() => {
      const open = visibleConversation(state);
      if (state.auth?.authenticated && document.visibilityState === "visible" && open) {
        reportPresenceNow(open);
      } else if (presenceTimer) {
        clearInterval(presenceTimer);
        presenceTimer = null;
      }
    }, 25_000);
  } else if (!activeThreadId && presenceTimer) {
    clearInterval(presenceTimer);
    presenceTimer = null;
  }
}

subscribeToPhoneLayout(() => {
  syncPushPresence();
});

document.addEventListener("visibilitychange", () => {
  syncPushPresence();
});
window.addEventListener("pagehide", () => {
  if (lastReportedThread !== null) {
    reportPresenceNow(null, true);
  }
});
