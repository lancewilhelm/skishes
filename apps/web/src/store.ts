import {
  DEFAULT_PREFERENCES,
  retiredProviderReplacement,
  type Activity,
  type AgentArtifactsResponse,
  type WorkspaceListing,
  type WorkspaceSearchResult,
  type AgentInput,
  type AgentModelInput,
  defaultModelChoice,
  type NewAgentModel,
  type AgentMemorySettings,
  type AgentMemorySnapshot,
  type PersonProfileSnapshot,
  type AgentSummary,
  type LockCheck,
  type MoveInResult,
  type PrivateSpaceStatus,
  type AppSummary,
  type AppSource,
  type AppVersion,
  type ApproveMemoryRequest,
  type AuthStatus,
  type ConnectMcpInput,
  type ConnectionSummary,
  type CustomEmoji,
  type MessageReaction,
  type CreateConnectionRequest,
  type CreateInviteResponse,
  type CreatePersonRequest,
  type CreatePersonResponse,
  type CreateGroupRequest,
  type CreateThreadRequest,
  type CreateScheduledTaskRequest,
  type FollowUpMode,
  type GoogleServiceId,
  type HarnessInfo,
  type HostState,
  type IntegrationsSummary,
  type LoginStart,
  type McpGrant,
  type McpSettings,
  type MemoryBlock,
  type MemoryEntry,
  type Message,
  type ModelInfo,
  type ProviderUsage,
  type PendingFollowUp,
  type PendingRequest,
  type PersonSummary,
  type PushPreferences,
  type PushStatus,
  type SaveGoogleCredentialsRequest,
  type ScheduledTask,
  type SecretSummary,
  type InstallSkillRequest,
  type SkillDetail,
  type SkillSummary,
  type SetSecretRequest,
  type LocalSpeechVoice,
  type SkishesToolId,
  type SkillPermission,
  type WebPermission,
  type TaskPreauthorization,
  type BuiltInTools,
  type QuestionAnswer,
  SkishesApiError,
  SkishesClient,
  type SettingsSection,
  type StreamEvent,
  type SubscribePushRequest,
  type TestPushResponse,
  type ThreadDetail,
  type ThreadSummary,
  type UpdateAccountRequest,
  type UpdatePreferencesRequest,
  type UpdateSettingsPatch,
  type UpdateStatus,
  type UpdateThreadRequest,
  type UserPreferences,
  type HostAccessChange,
  type HostAccessEntry,
  type MissingFolder,
} from "@skishes/protocol";
import { type AvatarGesture, gestureDurationMs } from "./avatar/engine.ts";
import { gesturesFromEvent, phaseFromEvent, recordPhase, type ThreadSignal } from "./avatar/mood.ts";
import { confirmAction } from "./confirm.ts";
import { errorMessage } from "./errors.ts";
import { createPasskey, passkeyError, readPasskey } from "./passkey.ts";
import { listenShared } from "./events.ts";
import { mergeNewest, withoutThreadNotices } from "./transcript.ts";
import { hasOwnRow, newestFirst } from "./sidebar.ts";
import { readStorage, writeStorage } from "./storage.ts";
import { isPhoneViewport, subscribeToPhoneLayout } from "./hooks.ts";
import {
  initialMobileSurface,
  nextSettingsEntry,
  readMobileHistoryState,
  type SettingsEntry,
  visibleConversationId,
} from "./mobile.ts";
import { type UpdateInstallState, updateConfirmRequest } from "./updates.ts";
import { withLatestRead } from "./unread.ts";
import { type AgentSettingsSection, conversationId, feedView, pathForView, type View, viewFromPath } from "./view.ts";
import { useSyncExternalStore } from "react";
import { avatarAccent } from "./accent.ts";
import { setRestGaze } from "./avatar/gaze.ts";
import { mayShowSiteIcons, type Place, placeFromPath } from "./links.ts";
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
  /** Host-wide state, such as a restored copy that is still inactive. */
  hostState: HostState | null;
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
  /** The Skish that each loaded thread belongs to, so that locking a private one removes them all. */
  threadOwners: Record<string, string>;
  /** Whether the host has older messages than the ones loaded for each thread. */
  earlier: Record<string, boolean>;
  /** The threads whose older page is loading. */
  loadingEarlier: Record<string, boolean>;
  /**
   * A message that the open conversation should scroll to, such as a search result. The
   * conversation clears it once the message shows, and any other navigation clears it too.
   */
  messageTarget: { threadId: string; messageId: string } | null;
  /** Pending memory proposals for each thread that has been opened. */
  proposals: Record<string, MemoryEntry[]>;
  /** Interactive approvals and secret requests for each thread that has been opened. */
  pendingRequests: Record<string, PendingRequest[]>;
  /** Messages that the person sent during each thread's answer and that the agent has not received yet. */
  followUps: Record<string, PendingFollowUp[]>;
  /** Safe metadata for person-scoped secrets saved on the host. */
  secrets: SecretSummary[];
  /** The person's skill library. Agents list the ones that are turned on for them. */
  skills: SkillSummary[];
  /** The custom emoji that everyone on this host shares. */
  emoji: CustomEmoji[];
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
  /** Whether the person went into their private space on this page. See `inPrivateSpace`. */
  privateSide: boolean;
  /** The person's private space and whether this session has it open. Null when they have none. */
  privateSpace: PrivateSpaceStatus | null;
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
  /** Whether the Temporary switch is on for the new thread that is open. Leaving the page turns it off. */
  temporaryDraft: boolean;
  /** Model lists by harness, loaded when someone opens a picker. */
  models: Record<string, ModelList>;
  /** Plan usage for each subscription provider, read when a view shows it. */
  usage: Record<string, UsageState>;
  /** Scheduled tasks loaded per agent ID. */
  tasks: Record<string, ScheduledTask[]>;
  /** Memory snapshots loaded per agent ID. */
  memories: Record<string, AgentMemorySnapshot>;
  /** The person's About you block, once About you on the You page has loaded it. */
  profileMemory: PersonProfileSnapshot | null;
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
  avatarGestures: Record<string, { gesture: AvatarGesture }>;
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

/**
 * What Settings shows. With no section, a phone lists the sections, and a wider screen opens the
 * person's first one. Account, Notifications, and About you are on the You page.
 */
export type SettingsView = { section: SettingsSection | null };

const REOPEN_SETTINGS_KEY = "skishes.reopenSettings";
const ONBOARDING_KEY = "skishes.onboarding";

/** Opens this settings section once after the next page load, such as after an update restarts the host. */
function reopenSettingsAfterReload(section: "updates"): void {
  writeStorage("sessionStorage", REOPEN_SETTINGS_KEY, section);
}

function takeReopenedSettings(): SettingsView | null {
  const section = readStorage("sessionStorage", REOPEN_SETTINGS_KEY);
  writeStorage("sessionStorage", REOPEN_SETTINGS_KEY, null);
  return section === "updates" ? { section } : null;
}

/**
 * Opens Settings for an address such as `/settings/skills`, which a link opened in a new tab.
 * The window has no address while it is open, so the page behind it takes the root.
 */
function takeSettingsAddress(): SettingsView | null {
  const place = placeFromPath(location.pathname);
  if (place?.kind !== "settings") return null;
  history.replaceState(null, "", "/");
  return { section: place.section };
}

/** The Settings step that the browser's current history entry holds. Only a phone adds them. */
function settingsEntry(): SettingsEntry | null {
  return readMobileHistoryState(history.state).skishesSettings ?? null;
}

/** Saves a Settings step on a history entry, and keeps what the entry says about the page below. */
function writeSettingsEntry(entry: SettingsEntry, method: "pushState" | "replaceState"): void {
  history[method]({ ...readMobileHistoryState(history.state), skishesSettings: entry }, "");
}

/** Whether Settings is open when the page loads: from its address, after an update, or after a reload on a phone. */
function takeInitialSettings(): SettingsView | null {
  const entry = settingsEntry();
  const settings = takeSettingsAddress() ?? takeReopenedSettings() ?? (entry && { section: entry.section });
  if (settings && isPhoneViewport()) {
    if (entry) writeSettingsEntry({ ...entry, section: settings.section }, "replaceState");
    else writeSettingsEntry(nextSettingsEntry(null, settings.section), "pushState");
  }
  return settings;
}

/** The New Skish or New group window. An agent's own settings are a page: see `openAgentSettings`. */
export type AgentPanelView = { mode: "create" | "group" };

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
  return new URLSearchParams(search).get("invite")?.trim() || null;
}

const initialPreferences = readCachedPreferences();
const initialView = viewFromPath(location.pathname, readSavedAgent());
const initialSettings = takeInitialSettings();

/** The state of a session before anything loads, which signing out returns to. */
function emptySession() {
  return {
    people: [],
    hostState: null,
    updateStatus: null,
    updateChecking: false,
    updateSaving: false,
    updateInstall: null,
    updateError: null,
    feeds: {},
    threads: [],
    messages: {},
    threadOwners: {},
    earlier: {},
    loadingEarlier: {},
    messageTarget: null,
    proposals: {},
    pendingRequests: {},
    followUps: {},
    secrets: [],
    skills: [],
    emoji: [],
    integrations: null,
    mcpSettings: null,
    mcpSettingsError: null,
    mcpGrants: {},
    push: null,
    harnesses: null,
    agents: [],
    agentsLoaded: false,
    privateSide: false,
    privateSpace: null,
    models: {},
    usage: {},
    tasks: {},
    memories: {},
    profileMemory: null,
    artifacts: {},
    botConnections: {},
    apps: {},
    appPanel: null,
    appSource: false,
    agentPanel: null,
    connection: "connecting",
    error: null,
  } satisfies Partial<State>;
}

let state: State = {
  ...emptySession(),
  auth: null,
  bootError: null,
  inviteToken: inviteFromSearch(location.search),
  view: initialView,
  onboarding: readOnboarding(),
  draft: lastChoice(initialView.agentId),
  temporaryDraft: false,
  preferences: {
    ...DEFAULT_PREFERENCES,
    theme: initialPreferences.theme,
    palette: initialPreferences.palette,
    avatarAccent: initialPreferences.avatarAccent,
    accentCursor: initialPreferences.accentCursor,
    font: initialPreferences.font,
  },
  settings: initialSettings,
  avatarSignals: {},
  avatarGestures: {},
  composingTo: null,
};
const listeners = new Set<() => void>();

function set(patch: Partial<State> | ((current: State) => Partial<State>)): void {
  const prevThread = visibleConversation(state);
  const prevAuthed = Boolean(state.auth?.authenticated);
  // Every change starts from the pieces that came before it, so none is lost or added twice.
  const current = withStreamedText(state);
  state = { ...current, ...(typeof patch === "function" ? patch(current) : patch) };
  for (const listener of listeners) listener();
  syncAvatarAccent();
  if (visibleConversation(state) !== prevThread || Boolean(state.auth?.authenticated) !== prevAuthed) {
    syncPushPresence();
  }
}

/** The pieces of streaming answers that the state does not hold yet, by message. */
const streamedText = new Map<string, { threadId: string; text: string }>();
let streamTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Collects the pieces of an answer for about one frame. Each change to an answer renders all of
 * its Markdown again, so rendering once per frame costs less than once per piece.
 */
function queueStreamedText(threadId: string, messageId: string, text: string): void {
  const queued = streamedText.get(messageId);
  streamedText.set(messageId, { threadId, text: (queued?.text ?? "") + text });
  streamTimer ??= setTimeout(() => set({}), 16);
}

function withStreamedText(current: State): State {
  if (streamTimer !== null) clearTimeout(streamTimer);
  streamTimer = null;
  if (streamedText.size === 0) return current;
  let { messages } = current;
  for (const [messageId, { threadId, text }] of streamedText) {
    messages = patchedMessages(messages, threadId, messageId, (message) => ({ ...message, text: message.text + text }));
  }
  streamedText.clear();
  return { ...current, messages };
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

export function useProfileMemory(): PersonProfileSnapshot | null {
  return useStore((s) => s.profileMemory);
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

const NO_FOLLOW_UPS: PendingFollowUp[] = [];

export function useThreadFollowUps(threadId: string | null): PendingFollowUp[] {
  return useStore((s) => (threadId ? (s.followUps[threadId] ?? NO_FOLLOW_UPS) : NO_FOLLOW_UPS));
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

// React subscribes again whenever this function changes, so it stays the same for every render.
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useStore<T>(select: (state: State) => T): T {
  return useSyncExternalStore(subscribe, () => select(state));
}

/** Whether links in the open chat show website icons. */
export function useSiteIcons(): boolean {
  return useStore((s) => s.preferences.siteIcons && mayShowSiteIcons(s.agents, s.view.agentId));
}

/** The walkthrough's last step survives a reload in this tab, such as after a Google sign-in. */
function readOnboarding(): State["onboarding"] {
  const agentId = readStorage("sessionStorage", ONBOARDING_KEY);
  return agentId ? { agentId } : null;
}

function setOnboarding(onboarding: State["onboarding"]): void {
  writeStorage("sessionStorage", ONBOARDING_KEY, onboarding ? onboarding.agentId : null);
  set({ onboarding });
}

/** The agent that this browser last opened, or "" until the agent list names one. */
function readSavedAgent(): string {
  return readStorage("localStorage", "skishes.agent") ?? "";
}

function rememberAgent(agentId: string): void {
  writeStorage("localStorage", "skishes.agent", agentId || null);
}

function upsertThread(threads: ThreadSummary[], thread: ThreadSummary): ThreadSummary[] {
  const known = threads.find((item) => item.id === thread.id);
  return newestFirst([withLatestRead(known, thread), ...threads.filter((item) => item !== known)]);
}

function report(error: unknown): void {
  if (error instanceof SkishesApiError && error.status === 401) {
    void handleUnauthorized();
    return;
  }
  set({ error: errorMessage(error) });
}

/** Runs an action and reports its error. Returns whether it worked. */
async function attempt(action: () => Promise<unknown>): Promise<boolean> {
  try {
    await action();
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

/** Runs an action and reports its error. Returns its result, or null when it failed. */
async function attemptOrNull<T>(action: () => Promise<T>): Promise<T | null> {
  try {
    return await action();
  } catch (error) {
    report(error);
    return null;
  }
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
  const left = openTemporaryChat(state.view);
  if (left && !(view.page.kind === "thread" && view.page.threadId === left)) discardTemporaryChat(left);
  const path = pathForView(view);
  if (!options.keepPath && location.pathname !== path) {
    const entryState = options.historyState ?? null;
    if (options.replace) history.replaceState(entryState, "", path);
    else history.pushState(entryState, "", path);
  } else if (!options.keepPath) {
    leaveSettingsEntries();
  }
  const next = state.agents.find((agent) => agent.id === view.agentId);
  // The You page belongs to no Skish, and it opens from inside the private space too.
  const leavesSpace = inPrivateSpace(state) && next !== undefined && !next.locked && view.page.kind !== "you";
  // A private Skish must not be what the root address opens later.
  if (view.agentId !== state.view.agentId && !next?.locked) rememberAgent(view.agentId);
  set({
    view,
    ...(view.agentId !== state.view.agentId ? { draft: lastChoice(view.agentId) } : {}),
    temporaryDraft: false,
    settings: null,
    agentPanel: null,
    appPanel: null,
    appSource: false,
    error: null,
    messageTarget: null,
    ...(leavesSpace ? { privateSide: false } : next?.locked ? { privateSide: true } : {}),
  });
  syncPushPresence();
  if (leavesSpace) void lockPrivateSpace();
}

function loadView(view: View): void {
  // A private Skish that this session has not opened shows its lock screen, and the app asks for none of its content.
  if (isClosed(state.agents.find((agent) => agent.id === view.agentId))) return;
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
  // A conversation that several agents share opens under the open agent when it is one of them.
  const agentId = thread?.memberIds?.includes(state.view.agentId) ? state.view.agentId : (thread?.agentId ?? state.view.agentId);
  navigate(
    thread?.source === "feed" ? feedView(agentId) : { agentId, page: { kind: "thread", threadId: id } },
    options,
  );
}

/**
 * Opens a conversation that agents share from its own row. It opens under its first agent: a
 * group's lead, or the one of two agents that the title names first.
 */
export function openGroup(thread: ThreadSummary, options: Pick<NavigateOptions, "historyState"> = {}): void {
  navigate({ agentId: thread.memberIds?.[0] ?? thread.agentId, page: { kind: "thread", threadId: thread.id } }, options);
}

/**
 * Opens the conversation that holds a message and scrolls to it. The thread opens under its
 * agent, even when this tab has not loaded it yet, and a message in the feed opens the feed.
 */
export function openMessage(
  target: { threadId: string; messageId: string; agentId: string | null; inFeed: boolean },
  options: Pick<NavigateOptions, "historyState"> = {},
): void {
  const { threadId, messageId, agentId } = target;
  if (agentId && !state.threads.some((thread) => thread.id === threadId)) {
    navigate({ agentId, page: target.inFeed ? { kind: "feed" } : { kind: "thread", threadId } }, options);
  } else {
    openThread(threadId, options);
  }
  set({ messageTarget: { threadId, messageId } });
}

/** Forgets the message to scroll to, once it shows or turns out to be gone. */
export function clearMessageTarget(): void {
  if (state.messageTarget) set({ messageTarget: null });
}

/** Opens an empty page that starts a new thread with an agent, the current one by default. */
export function startThread(agentId = state.view.agentId): void {
  navigate({ agentId, page: { kind: "new-thread" } });
}

/** Turns the Temporary switch of the open new thread on or off. */
export function setTemporaryDraft(on: boolean): void {
  set({ temporaryDraft: on });
}

/**
 * Whether the open page is a temporary chat, or a new thread whose Temporary switch is on, so that
 * its header shows the stripes before the first message as well as after.
 */
export function inTemporaryChat(s: State): boolean {
  const { page } = s.view;
  if (page.kind === "new-thread") return s.temporaryDraft;
  return page.kind === "thread" && s.threads.some((thread) => thread.id === page.threadId && thread.temporary === true);
}

/** The open thread when it is a temporary chat, or null. */
function openTemporaryChat(view: View): string | null {
  if (view.page.kind !== "thread") return null;
  const { threadId } = view.page;
  return state.threads.some((thread) => thread.id === threadId && thread.temporary) ? threadId : null;
}

/** Forgets a thread and what this tab loaded for it, as when the host deletes it. */
function forgetThread(id: string): void {
  set((current) => {
    const { [id]: _removed, ...kept } = current.messages;
    const messages = withoutThreadNotices(kept, id);
    const { [id]: _removedProposals, ...proposals } = current.proposals;
    const { [id]: _removedRequests, ...pendingRequests } = current.pendingRequests;
    const { [id]: _removedFollowUps, ...followUps } = current.followUps;
    return {
      threads: current.threads.filter((thread) => thread.id !== id),
      messages,
      proposals,
      pendingRequests,
      followUps,
    };
  });
}

/**
 * Deletes a temporary chat that the person left. The host stops its answer first. When the host
 * cannot delete it now, its sweep deletes it later, so the person sees no error.
 */
function discardTemporaryChat(id: string): void {
  forgetThread(id);
  void api.deleteThread(id).catch((error: unknown) => console.warn("Skishes could not delete the temporary chat yet.", error));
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
  const entry = settingsEntry();
  const settings = entry && { section: entry.section };
  const wasInSettings = state.settings !== null || leavingSettings;
  leavingSettings = false;
  // A step inside Settings, or out of it, leaves the page below as it is.
  if ((settings || wasInSettings) && pathForView(view) === pathForView(state.view)) {
    set({ settings });
    syncPushPresence();
    return;
  }
  navigate(view, { keepPath: true });
  if (settings) set({ settings });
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

/** Loads something and stores it, unless a newer load of the same kind has started since. */
async function loadNewest<T>(
  kind: string,
  load: () => Promise<T>,
  store: (value: T, current: State) => Partial<State>,
): Promise<void> {
  const newest = startLoad(kind);
  await attempt(async () => {
    const value = await load();
    if (newest()) set((current) => store(value, current));
  });
}

async function loadThreads(): Promise<void> {
  const newest = startLoad("threads");
  const threads = await api.listThreads();
  if (!newest()) return;
  set((current) => {
    // Keep the feeds that this tab has loaded, in case the list leaves them out, and the
    // temporary chat that it has open, which the list always leaves out.
    const listed = new Set(threads.map((thread) => thread.id));
    const feeds = new Set(Object.values(current.feeds));
    const open = openTemporaryChat(current.view);
    const kept = current.threads.filter((thread) => (feeds.has(thread.id) || thread.id === open) && !listed.has(thread.id));
    const known = new Map(current.threads.map((thread) => [thread.id, thread]));
    return { threads: newestFirst([...threads.map((thread) => withLatestRead(known.get(thread.id), thread)), ...kept]) };
  });
}

/**
 * Stores a loaded thread's newest messages, proposals, and requests. `before` holds the messages
 * from when the load started, so that a message which arrived since then stays.
 */
export function storeDetail(current: State, detail: ThreadDetail, before?: State["messages"]): Partial<State> {
  const id = detail.thread.id;
  // A private Skish may have locked while this was on its way.
  if (isClosed(current.agents.find((agent) => agent.id === detail.thread.agentId))) return {};
  const loaded = current.messages[id];
  const merged = mergeNewest(
    loaded && { messages: loaded, hasEarlier: current.earlier[id] ?? false },
    detail,
    before && (before[id] ?? []),
  );
  return {
    messages: { ...current.messages, [id]: merged.messages },
    threadOwners: { ...current.threadOwners, [id]: detail.thread.agentId },
    earlier: { ...current.earlier, [id]: merged.hasEarlier },
    proposals: { ...current.proposals, [id]: detail.proposals ?? [] },
    pendingRequests: {
      ...current.pendingRequests,
      [id]: requestsForNewest(current.pendingRequests[id], detail, merged.messages),
    },
    followUps: { ...current.followUps, [id]: detail.followUps ?? [] },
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
  const before = state.messages;
  const temporary = state.threads.some((thread) => thread.id === id && thread.temporary);
  await attempt(async () => {
    let detail: ThreadDetail;
    try {
      detail = await api.getThread(id);
    } catch (error) {
      // A temporary chat that the host deleted meanwhile, such as at a restart, closes quietly.
      if (!temporary || !(error instanceof SkishesApiError && error.status === 404)) throw error;
      forgetThread(id);
      leaveThread(id);
      return;
    }
    if (!newest()) return;
    set((current) => storeDetail(current, detail, before));
    // A thread link does not name its agent, and a link to a feed opens the feed.
    const { view } = state;
    if (view.page.kind !== "thread" || view.page.threadId !== id) return;
    const { source, memberIds } = detail.thread;
    // A conversation that has its own row opens under the agent that the row names first.
    const agentId = (hasOwnRow(detail.thread) && memberIds?.[0]) || detail.thread.agentId;
    if (source === "feed") {
      set((current) => ({ feeds: { ...current.feeds, [agentId]: id } }));
      showView(feedView(agentId), { replace: true });
    } else if (detail.thread.agentId !== view.agentId && !memberIds?.includes(view.agentId)) {
      // A conversation that several agents share stays under whichever of them is open.
      showView({ agentId, page: view.page }, { replace: true });
    }
    lockSpaceOnArrival();
  });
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
 * Loads the page of a thread's messages before the oldest one that is loaded, one page at a
 * time, or with `through`, every older message back to that one. A page that arrives after
 * the thread was reloaded from scratch, such as a cleared feed, is dropped.
 */
export async function loadEarlier(threadId: string, options: { through?: string } = {}): Promise<void> {
  const cursor = state.messages[threadId]?.[0]?.id;
  if (!cursor || !state.earlier[threadId] || state.loadingEarlier[threadId]) return;
  set((current) => ({ loadingEarlier: { ...current.loadingEarlier, [threadId]: true } }));
  try {
    const page = await api.listMessages(threadId, { before: cursor, ...options });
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

/**
 * Loads an agent's apps. An open app that is gone leaves for the agent's Pages tab. A private Skish
 * that is closed keeps its apps to itself, so this asks for nothing until it is unlocked.
 */
async function loadApps(agentId: string): Promise<void> {
  const closed = () => isClosed(state.agents.find((agent) => agent.id === agentId));
  if (closed()) return;
  const newest = startLoad(`apps:${agentId}`);
  const token = Symbol(agentId);
  loadingAppLists.set(agentId, token);
  try {
    const list = await api.listApps(agentId);
    if (!newest() || closed()) return;
    set((current) => ({ apps: { ...current.apps, [agentId]: list } }));
    const { agentId: openAgentId, page } = state.view;
    const onPhoneRoot = isPhoneViewport() && initialMobileSurface(location.pathname).kind !== "agent";
    if (!onPhoneRoot && openAgentId === agentId && page.kind === "app" && !list.some((app) => app.slug === page.slug)) {
      navigate({ agentId, page: { kind: "apps" } }, { replace: true });
    }
  } catch (error) {
    // The Skish can lock before this page hears of it. Its lock screen says so, and other Skishes' pages must not.
    if (error instanceof SkishesApiError && error.status === 423) return;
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
  const before = state.messages;
  await attempt(async () => {
    const detail = await api.getFeed(agentId);
    if (!newest()) return;
    set((current) => ({
      ...storeDetail(current, detail, before),
      feeds: { ...current.feeds, [agentId]: detail.thread.id },
      threads: upsertThread(current.threads, detail.thread),
    }));
  });
}

export function loadSecrets(): Promise<void> {
  return loadNewest("secrets", () => api.listSecrets(), (secrets) => ({ secrets }));
}

export function loadIntegrations(): Promise<void> {
  return loadNewest("integrations", () => api.getIntegrations(), (integrations) => ({ integrations }));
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
    // The app asks before it knows that the Skish is locked, and its lock screen already says so.
    // The Tools pane asks again once it is unlocked.
    if (error instanceof SkishesApiError && error.status === 423) return;
    if (newest()) report(error);
  }
}

function reloadMcp(): void {
  // An agent's settings page shows its Tools, including its MCP grants.
  const tools = state.view.page.kind === "settings" && state.view.page.section === null ? state.view.agentId : null;
  if (state.mcpSettings || state.settings?.section === "mcp" || tools) {
    void loadMcpSettings();
  }
  if (tools) void loadMcpGrants(tools);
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

export function saveMcpHostSettings(patch: { localAllowed?: boolean; commandsAllowed?: boolean }): Promise<string | null> {
  return changeMcp(() => api.updateMcpHostSettings(patch), loadMcpSettings);
}

/** Connects a server. A server that uses OAuth returns a sign-in link instead of a connection. */
export async function connectMcp(input: ConnectMcpInput): Promise<{ error: string | null; signIn?: { connectionId: string; url: string } }> {
  let signIn: { connectionId: string; url: string } | undefined;
  const error = await changeMcp(async () => {
    const result = await api.connectMcp(input);
    if (result.status === "sign-in") signIn = { connectionId: result.connectionId, url: result.signInUrl };
  }, loadMcpSettings);
  return { error, ...(signIn ? { signIn } : {}) };
}

export async function signInToMcp(connectionId: string): Promise<{ error: string | null; url?: string }> {
  let url: string | undefined;
  const error = await changeMcp(async () => {
    url = (await api.signInToMcp(connectionId)).signInUrl;
  }, async () => {});
  return { error, ...(url ? { url } : {}) };
}

export function refreshMcpConnection(connectionId: string): Promise<string | null> {
  return changeMcp(() => api.refreshMcpConnection(connectionId), loadMcpSettings);
}

export function disconnectMcp(connectionId: string): Promise<string | null> {
  return changeMcp(() => api.disconnectMcp(connectionId), loadMcpSettings);
}

/** Every person's agents with their host access, for the host owner's settings. Returns null when the list failed to load. */
export function fetchHostAccess(): Promise<HostAccessEntry[] | null> {
  return attemptOrNull(() => api.listHostAccess());
}

/** The private places that all of the owner's Skishes may open, or null when the list failed to load. */
export function fetchHostPlaces(): Promise<string[] | null> {
  return attemptOrNull(async () => (await api.listHostPlaces()).allowed);
}

/** Keeps only these places on that list. Returns the new list, or null when it failed. */
export function keepHostPlaces(places: string[]): Promise<string[] | null> {
  set({ error: null });
  return attemptOrNull(async () => (await api.keepHostPlaces(places)).allowed);
}

/** Changes how much of the host one agent's commands can reach. Returns the new entry, or null when it failed. */
export function saveHostAccess(personId: string, agentId: string, change: HostAccessChange): Promise<HostAccessEntry | null> {
  set({ error: null });
  return attemptOrNull(() => api.setHostAccess(personId, agentId, change));
}

/** Takes a missing folder out of an agent's folder grants. The list of agents reloads from the host's event. */
export function removeMissingFolder(personId: string, agentId: string, folder: MissingFolder): Promise<boolean> {
  set({ error: null });
  return attempt(() => api.removeMissingFolder(personId, agentId, folder));
}

export function saveMcpPersonAccess(personId: string, enabled: boolean): Promise<string | null> {
  return changeMcp(() => api.setMcpPersonEnabled(personId, enabled), loadPeople);
}

/** Without `alwaysAllowed`, the tools that stay granted keep whether they ask first. */
export function saveMcpGrants(agentId: string, connectionId: string, tools: string[], alwaysAllowed?: string[]): Promise<string | null> {
  return changeMcp(() => api.setMcpGrants(agentId, connectionId, tools, alwaysAllowed), () => loadMcpGrants(agentId));
}

export function saveGoogleCredentials(input: SaveGoogleCredentialsRequest): Promise<boolean> {
  set({ error: null });
  return attempt(async () => set({ integrations: { google: await api.saveGoogleCredentials(input) } }));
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

export function disconnectGoogle(clearCredentials = false): Promise<boolean> {
  set({ error: null });
  return attempt(async () => set({ integrations: { google: await api.disconnectGoogle(clearCredentials) } }));
}

export function saveSecret(input: SetSecretRequest): Promise<boolean> {
  set({ error: null });
  return attempt(async () => {
    await api.setSecret(input);
    await loadSecrets();
  });
}

export function loadSkills(): Promise<void> {
  return loadNewest("skills", () => api.listSkills(), (skills) => ({ skills }));
}

export function loadEmoji(): Promise<void> {
  return loadNewest("emoji", () => api.listEmoji(), (emoji) => ({ emoji }));
}

/** Adds a custom emoji. It throws when the host refuses it, so that the form can say why. */
export async function addEmoji(input: { name: string; description: string; image: Blob }): Promise<void> {
  await api.addEmoji(input);
  await loadEmoji();
}

export function describeEmoji(name: string, description: string): Promise<boolean> {
  return attempt(async () => {
    await api.describeEmoji(name, description);
    await loadEmoji();
  });
}

export function deleteEmoji(name: string): Promise<boolean> {
  return attempt(async () => {
    await api.deleteEmoji(name);
    await loadEmoji();
  });
}

/** Loads one skill with its SKILL.md text, for the editor. */
export function fetchSkill(name: string): Promise<SkillDetail | null> {
  return attemptOrNull(() => api.getSkill(name));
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

/** Installs a previewed skill. */
export async function installSkill(input: InstallSkillRequest): Promise<SkillDetail> {
  const skill = await api.installSkill(input);
  await loadSkills();
  return skill;
}

export async function deleteSkill(name: string): Promise<boolean> {
  const confirmed = await confirmAction({
    title: `Delete the skill ${name}?`,
    body: "Skishes turns it off for every Skish and moves its folder to the trash folder on the host.",
    confirmLabel: "Delete",
    danger: true,
  });
  if (!confirmed) return false;
  return attempt(async () => {
    await api.deleteSkill(name);
    await Promise.all([loadSkills(), loadAgents()]);
  });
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

export function deleteSecret(key: string): Promise<boolean> {
  set({ error: null });
  return attempt(async () => {
    await api.deleteSecret(key);
    await loadSecrets();
  });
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

/** Sends one answer to a request and shows the request that the host returns. */
function answerRequest(answer: () => Promise<PendingRequest>): Promise<boolean> {
  set({ error: null });
  return attempt(async () => storeRequest(await answer()));
}

/** Approves a request. `always` is the ID of one of its options for not asking again. */
export function approvePendingRequest(req: PendingRequest, always?: string): Promise<boolean> {
  return answerRequest(() => api.approvePendingRequest(req.id, always ? { always } : undefined));
}

export function rejectPendingRequest(req: PendingRequest, note?: string): Promise<boolean> {
  return answerRequest(() => api.rejectPendingRequest(req.id, note ? { note } : undefined));
}

export function submitSecretRequest(req: PendingRequest, values: Record<string, string>): Promise<boolean> {
  return answerRequest(() => api.submitSecretRequest(req.id, { values }));
}

export function answerQuestions(req: PendingRequest, answers: Record<string, QuestionAnswer>): Promise<boolean> {
  return answerRequest(() => api.answerQuestions(req.id, { answers }));
}

export function cancelPendingRequest(req: PendingRequest, note?: string): Promise<boolean> {
  return answerRequest(() => api.cancelPendingRequest(req.id, note ? { note } : undefined));
}

export async function loadHarnesses(): Promise<void> {
  const newest = startLoad("harnesses");
  const harnesses = await api.listHarnesses();
  if (newest()) set({ harnesses });
}

export async function loadModels(harness: string, options: { force?: boolean } = {}): Promise<void> {
  const current = state.models[harness];
  if (!options.force && current && current.status !== "error") return;
  const newest = startLoad(`models:${harness}`);
  // A list that is being refreshed stays on screen until the new one arrives.
  if (current?.status !== "ready") set((s) => ({ models: { ...s.models, [harness]: { status: "loading" } } }));
  try {
    const list = await api.listModels(harness);
    if (newest()) set((s) => ({ models: { ...s.models, [harness]: { status: "ready", list } } }));
  } catch (error) {
    if (newest()) set((s) => ({ models: { ...s.models, [harness]: { status: "error", error: errorMessage(error) } } }));
  }
}

/** Reads a provider's plan usage. The host keeps a read for a minute unless `fresh` is set. */
export async function loadUsage(harness: string, options: { fresh?: boolean } = {}): Promise<void> {
  const newest = startLoad(`usage:${harness}`);
  // A reading that is being refreshed stays on screen until the new one arrives.
  if (state.usage[harness]?.status !== "ready") set((s) => ({ usage: { ...s.usage, [harness]: { status: "loading" } } }));
  try {
    const usage = await api.usage(harness, options);
    if (newest()) set((s) => ({ usage: { ...s.usage, [harness]: { status: "ready", usage } } }));
  } catch (error) {
    if (newest()) set((s) => ({ usage: { ...s.usage, [harness]: { status: "error", error: errorMessage(error) } } }));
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

/** Opens Settings on a section, or on the list of sections (see `SettingsView`). */
export function openSettings(view: SettingsView = { section: null }): void {
  const alreadyThere = state.settings?.section === view.section;
  if (isPhoneViewport() && !alreadyThere) writeSettingsEntry(nextSettingsEntry(settingsEntry(), view.section), "pushState");
  set({ settings: view, agentPanel: null });
}

/** The Back button of a section on a phone: the section that linked here, or the list. */
export function backInSettings(): void {
  const entry = settingsEntry();
  if (entry && entry.depth > 1) {
    history.back();
    return;
  }
  // A link opened this section directly, so the list takes its place.
  writeSettingsEntry({ section: null, from: null, depth: 1 }, entry ? "replaceState" : "pushState");
  set({ settings: { section: null } });
}

/** Opens the You page: the person's account, notifications, About you, and what they have. */
export function openYou(options: Pick<NavigateOptions, "historyState"> = {}): void {
  navigate({ agentId: state.view.agentId, page: { kind: "you" } }, options);
}

/** Opens an agent's settings page, or one of its Memory, Scheduled tasks, or Artifacts pages. */
export function openAgentSettings(agentId: string, section: AgentSettingsSection | null = null): void {
  navigate({ agentId, page: { kind: "settings", section } });
}

/** Opens the form for a scheduled task, or for a new one with "new", as a page under Scheduled tasks. */
export function openTaskEditor(agentId: string, task: string): void {
  navigate({ agentId, page: { kind: "settings", section: "tasks", task } }, { historyState: { skishesTaskForm: true } });
}

/**
 * Returns from a task form to the list of tasks. When the list opened the form, this steps back,
 * so that the form leaves no entry in the browser's history.
 */
export function closeTaskEditor(agentId: string): void {
  const entry = history.state as { skishesTaskForm?: unknown } | null;
  if (entry?.skishesTaskForm === true) history.back();
  else navigate({ agentId, page: { kind: "settings", section: "tasks" } }, { replace: true });
}

/** Opens a place that a link names. A link to an agent that is gone says so and stays here. */
export function openPlace(place: Place): void {
  if (place.kind === "settings") return openSettings({ section: place.section });
  const { agentId, page } = place.view;
  if (page.kind === "thread") return openThread(page.threadId);
  if (page.kind === "you") return openYou();
  if (!state.agents.some((agent) => agent.id === agentId)) return report(new Error("That Skish no longer exists."));
  openAgent(agentId, page);
}

export function closeSettings(): void {
  if (!state.settings) return;
  set({ settings: null });
  leaveSettingsEntries();
}

/** True between closing Settings and the browser's report that it has gone back. */
let leavingSettings = false;

/** Takes the browser back to the page below Settings, so that Back does not open Settings again. */
function leaveSettingsEntries(): void {
  const entry = settingsEntry();
  if (!entry || leavingSettings) return;
  leavingSettings = true;
  history.go(-entry.depth);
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
  setRestGaze(preferences.avatarGaze);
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
    // Only these choices go back, because others may have changed in the meantime.
    const restored = Object.fromEntries(Object.keys(patch).map((key) => [key, previous[key as keyof UserPreferences]]));
    applyServerPreferences({ ...state.preferences, ...restored });
    report(error);
  }
}

/**
 * Pins an agent to the top of the sidebar, after the agents already pinned, or unpins it. The
 * saved list also drops agents that no longer exist.
 */
export function pinAgent(agentId: string, pinned: boolean): Promise<void> {
  const existing = new Set(state.agents.map((agent) => agent.id));
  const kept = state.preferences.pinnedAgents.filter((id) => id !== agentId && existing.has(id));
  return updatePreferences({ pinnedAgents: pinned ? [...kept, agentId] : kept });
}

/** Saves a new order for the pinned agents that show. The pinned Skishes on the other side of the private space stay pinned, after them. */
export function reorderPinnedAgents(pinnedIds: string[]): Promise<void> {
  const hidden = state.preferences.pinnedAgents.filter((id) => !pinnedIds.includes(id) && state.agents.some((agent) => agent.id === id));
  return updatePreferences({ pinnedAgents: [...pinnedIds, ...hidden] });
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
    return errorMessage(error, "Skishes could not save the picture.");
  }
}

/** The person's default model, which the agents that follow it use. */
export function useDefaultModel(): NewAgentModel {
  const harnesses = useHarnesses();
  const saved = useStore((s) => s.preferences.newAgentModel);
  return defaultModelChoice(harnesses, saved);
}

/** Changes the default model. New chats with the agents that follow it start with it, ahead of the last choice in the pill. */
export async function setDefaultModel(choice: NewAgentModel): Promise<void> {
  await updatePreferences({ newAgentModel: choice });
  forgetChoices(state.agents.filter((agent) => agent.followsDefaultModel).map((agent) => agent.id));
  await attempt(loadAgents);
}

/** Changes the models of several agents. Returns false, after it reports the error, when one could not be saved. */
export async function saveAgentModels(changes: { id: string; model: AgentModelInput }[]): Promise<boolean> {
  const results = await Promise.allSettled(changes.map(({ id, model }) => api.updateAgent(id, model)));
  forgetChoices(changes.map(({ id }) => id));
  await attempt(loadAgents);
  const failed = results.find((result) => result.status === "rejected");
  if (failed) report(failed.reason);
  return !failed;
}

function forgetChoices(agentIds: string[]): void {
  for (const id of agentIds) rememberChoice(id, null);
  if (state.view.agentId && agentIds.includes(state.view.agentId)) set({ draft: {} });
}

/** Creates an agent when `id` is null, or changes the fields in `input`. */
export function saveAgent(id: null, input: AgentInput): Promise<AgentSummary | null>;
export function saveAgent(id: string, input: Partial<AgentInput>): Promise<AgentSummary | null>;
export function saveAgent(id: string | null, input: Partial<AgentInput>): Promise<AgentSummary | null> {
  return attemptOrNull(async () => {
    const inside = inPrivateSpace(state) && state.privateSpace?.open === true;
    const agent = id
      ? await api.updateAgent(id, input)
      : await (inside ? api.createPrivateAgent(input as AgentInput) : api.createAgent(input as AgentInput));
    // New defaults apply to the next new chat, ahead of the last choice in the pill.
    rememberChoice(agent.id, null);
    if (agent.id === state.view.agentId) set({ draft: {} });
    await loadAgents();
    return agent;
  });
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
    return errorMessage(error);
  }
}

/** Ends the walkthrough and opens the feed of the agent that it made. */
export function finishOnboarding(): void {
  const agentId = state.onboarding?.agentId;
  setOnboarding(null);
  if (agentId && state.agents.some((agent) => agent.id === agentId)) navigate(feedView(agentId), { replace: true });
}

// Private Skishes

/** Whether a private Skish is closed in this session, so that the app shows its lock screen. */
export function isClosed(agent: AgentSummary | null | undefined): boolean {
  return Boolean(agent?.locked && !agent.unlocked);
}

/**
 * Drops what this page holds of each private Skish that is closed now, such as after it locked
 * itself when idle: its threads, their messages, its apps, and its memory and tasks.
 */
export function forgetClosed(current: State, agents: readonly AgentSummary[]): Partial<State> {
  const closed = new Set(agents.filter(isClosed).map((agent) => agent.id));
  if (closed.size === 0) return {};
  // The thread list may have loaded first, without this Skish's threads, so the owner of each loaded thread counts too.
  const gone = new Set([
    ...current.threads.filter((thread) => closed.has(thread.agentId)).map((thread) => thread.id),
    ...Object.entries(current.threadOwners).filter(([, agentId]) => closed.has(agentId)).map(([id]) => id),
  ]);
  if (gone.size === 0 && ![...closed].some((id) => id in current.feeds || id in current.apps || id in current.memories || id in current.tasks)) return {};
  const keep = <T,>(record: Record<string, T>, byThread: boolean): Record<string, T> =>
    Object.fromEntries(Object.entries(record).filter(([key]) => !(byThread ? gone.has(key) : closed.has(key))));
  return {
    threads: current.threads.filter((thread) => !gone.has(thread.id)),
    messages: keep(current.messages, true),
    threadOwners: keep(current.threadOwners, true),
    earlier: keep(current.earlier, true),
    proposals: keep(current.proposals, true),
    pendingRequests: keep(current.pendingRequests, true),
    followUps: keep(current.followUps, true),
    feeds: keep(current.feeds, false),
    apps: keep(current.apps, false),
    memories: keep(current.memories, false),
    tasks: keep(current.tasks, false),
    artifacts: keep(current.artifacts, false),
  };
}

/** Why the private space did not open, and when the next try may start. */
export interface UnlockFailure {
  error: string;
  retryAt: number | null;
}

/** Makes the person's private space. Returns its recovery key, which the page shows once, or an error message. */
export async function createPrivateSpace(passcode: string): Promise<{ recoveryKey: string } | { error: string }> {
  try {
    const { recoveryKey, space } = await api.createPrivateSpace(passcode);
    set({ privateSpace: space });
    return { recoveryKey };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

/** Opens the private space in this session with its passcode, or without one, with a passkey such as Touch ID. */
export async function unlockPrivateSpace(passcode?: string): Promise<UnlockFailure | null> {
  try {
    const proof = passcode === undefined ? { passkey: await readPasskey(state.privateSpace?.passkeys ?? []) } : { passcode };
    await api.unlockPrivateSpace(proof);
    await loadAgents();
    openPrivateAgent();
    return null;
  } catch (error) {
    const space = await api.getPrivateSpace().catch(() => null);
    return {
      error: passcode !== undefined || error instanceof SkishesApiError ? errorMessage(error) : passkeyError(error),
      retryAt: space?.retryAt ?? null,
    };
  }
}

/**
 * Makes a passkey on this device for the private space and adds it, after the host checks the passcode.
 * Returns an error message, or null.
 */
export async function addPasskey(passcode: string, label: string): Promise<string | null> {
  try {
    const made = await createPasskey("Private space (Skishes)");
    set({ privateSpace: await api.addPasskey({ ...made, passcode, label }) });
    return null;
  } catch (error) {
    return error instanceof SkishesApiError ? errorMessage(error) : passkeyError(error);
  }
}

export function removePasskey(credentialId: string): Promise<boolean> {
  return attempt(async () => set({ privateSpace: await api.removePasskey(credentialId) }));
}

/** Changes the private space's passcode with the current one or its recovery key. Returns an error message, or null. */
export async function changeSpacePasscode(
  proof: { currentPasscode: string } | { recoveryKey: string },
  passcode: string,
): Promise<string | null> {
  try {
    set({ privateSpace: await api.changeSpacePasscode(proof, passcode) });
    return null;
  } catch (error) {
    return errorMessage(error);
  }
}

/** Makes a new recovery key for the private space. Returns the key to show once, or an error message. */
export async function newRecoveryKey(passcode: string): Promise<{ recoveryKey: string } | { error: string }> {
  try {
    const { recoveryKey, space } = await api.newRecoveryKey(passcode);
    set({ privateSpace: space });
    return { recoveryKey };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

/** Moves every Skish out of the private space and removes it. Returns an error message, or null. */
export async function removePrivateSpace(passcode: string): Promise<string | null> {
  try {
    await api.removePrivateSpace(passcode);
    set({ privateSide: false });
    return null;
  } catch (error) {
    return errorMessage(error);
  } finally {
    await loadAgents().catch(report);
    void loadThreads().catch(() => {});
  }
}

/** Keeps a private Skish open until the host restarts, so that its scheduled tasks run while it is locked. */
export function setRunWhileLocked(agentId: string, on: boolean): Promise<boolean> {
  return attempt(async () => {
    await api.updateAgent(agentId, { runWhileLocked: on });
    await loadAgents();
  });
}

/** What stops a Skish from moving into the private space, and what of it is already shared. */
export function checkLock(agentId: string): Promise<LockCheck> {
  return api.getLockCheck(agentId);
}

/**
 * Moves a Skish into the private space, which this session has open. Its threads reload from its
 * vault. Returns an error message, or the result.
 */
export async function moveIntoPrivateSpace(agentId: string): Promise<MoveInResult | string> {
  try {
    const result = await api.moveIntoPrivateSpace(agentId);
    await loadAgents();
    await loadThreads();
    return result;
  } catch (error) {
    return errorMessage(error);
  }
}

/** Moves a Skish out of the private space, and opens its settings among the other Skishes, which locks the space. */
export function moveOutOfPrivateSpace(agentId: string): Promise<boolean> {
  return attempt(async () => {
    await api.moveOutOfPrivateSpace(agentId);
    await loadAgents();
    await loadThreads();
    openAgentSettings(agentId);
    // Leaving locks the space, but a page that came in by address may not have counted as inside.
    await lockPrivateSpace();
  });
}

/** Deletes a thread that a Skish shares with other Skishes, before it moves into the private space. Returns whether it worked. */
export async function deleteSharedThread(id: string): Promise<boolean> {
  return attempt(async () => {
    await api.deleteThread(id);
    leaveThread(id);
  });
}

/** Deletes an About you entry by its ID, before a Skish that saved it moves into the private space. */
export function deleteProfileEntry(id: string): Promise<boolean> {
  return attempt(() => api.deleteMemory(id));
}

/** Whether the page shows the private space: the person went into it, or the open page is a private Skish's. */
export function inPrivateSpace(current: Pick<State, "privateSide" | "agents" | "view">): boolean {
  return current.privateSide || current.agents.some((agent) => agent.locked && agent.id === current.view.agentId);
}

/** Goes into the private space, which shows its lock screen until this session unlocks it. */
export function enterPrivateSpace(): void {
  // The You page would stay in front of the lock screen. This comes first, because opening another Skish leaves the space.
  if (state.view.page.kind === "you") openAgent(state.view.agentId);
  set({ privateSide: true, agentPanel: null });
  openPrivateAgent();
}

/** On a computer, opens a Skish of the private space once it is open. A phone shows the space's list instead. */
function openPrivateAgent(): void {
  if (!state.privateSide || !state.privateSpace?.open || isPhoneViewport()) return;
  const inside = state.agents.filter((agent) => agent.locked);
  if (inside.some((agent) => agent.id === state.view.agentId)) return;
  const first = state.preferences.pinnedAgents.find((id) => inside.some((agent) => agent.id === id)) ?? inside[0]?.id;
  if (first) openAgent(first);
}

/** Goes back to the other Skishes, and locks the private space. */
export function leavePrivateSpace(): void {
  // Leaving a private Skish's page for another Skish locks the space too. See showView.
  if (openPublicAgent()) return;
  set({ privateSide: false });
  void lockPrivateSpace();
}

/**
 * When a private Skish's page is open, opens the last other Skish at the root address, where a phone
 * shows the roster. Returns false when there was nothing to leave, or no other Skish to open.
 */
function openPublicAgent(): boolean {
  const isPublic = (id: string) => state.agents.some((agent) => agent.id === id && !agent.locked);
  if (isPublic(state.view.agentId)) return false;
  const saved = readSavedAgent();
  const agentId = isPublic(saved) ? saved : state.agents.find((agent) => !agent.locked)?.id;
  if (!agentId) return false;
  const { settings } = state;
  if (!settings) history.replaceState(null, "", "/");
  navigate(feedView(agentId), { keepPath: true });
  set({ settings });
  return true;
}

/**
 * Locks the space once when the page loads outside it, such as after a reload at the root address.
 * Otherwise the other Skishes would show while the lock beside them opened the space without a passcode.
 * A thread's address does not name its Skish, so there it waits for the thread. Later loads, such as
 * after a reconnect, lock nothing.
 */
let arrived = false;
function lockSpaceOnArrival(): void {
  const { page } = state.view;
  if (arrived || !state.agentsLoaded || (page.kind === "thread" && !(page.threadId in state.messages))) return;
  arrived = true;
  if (!inPrivateSpace(state)) void lockPrivateSpace();
}

/** Locks the private space in every session. */
export function lockPrivateSpace(): Promise<boolean> {
  if (!state.privateSpace?.open) return Promise.resolve(true);
  return attempt(async () => {
    await api.lockPrivateSpace();
    await loadAgents();
  });
}

export function removeAgent(id: string): Promise<boolean> {
  return attempt(async () => {
    await api.deleteAgent(id);
    if (state.view.agentId === id) {
      // Open the next agent. With none left, the walkthrough shows once the list reloads.
      const left = state.agents.filter((agent) => agent.id !== id);
      const gone = state.agents.find((agent) => agent.id === id);
      const next = left.find((agent) => agent.locked === gone?.locked) ?? left[0];
      if (next) navigate(feedView(next.id), { replace: true });
      else showView(feedView(""), { replace: true });
    }
    await loadAgents();
  });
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

export function loadAgentConnections(agentId: string): Promise<void> {
  return loadNewest(
    `connections:${agentId}`,
    () => api.listConnections(agentId),
    (value, current) => ({ botConnections: { ...current.botConnections, [agentId]: value } }),
  );
}

/** Runs one change to an agent's bots, then reloads them. Returns false if it failed. */
function changeConnection(agentId: string, change: () => Promise<unknown>): Promise<boolean> {
  return attempt(async () => {
    await change();
    await loadAgentConnections(agentId);
  });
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

export function loadAgentTasks(agentId: string): Promise<void> {
  return loadNewest(
    `tasks:${agentId}`,
    () => api.listScheduledTasks(agentId),
    (value, current) => ({ tasks: { ...current.tasks, [agentId]: value } }),
  );
}

export function saveScheduledTask(
  agentId: string,
  taskId: string | null,
  input: CreateScheduledTaskRequest,
): Promise<ScheduledTask | null> {
  return attemptOrNull(async () => {
    const saved = taskId
      ? await api.updateScheduledTask(taskId, input)
      : await api.createScheduledTask(agentId, input);
    await loadAgentTasks(agentId);
    return saved;
  });
}

export async function toggleScheduledTask(task: ScheduledTask): Promise<void> {
  await attempt(async () => {
    await api.updateScheduledTask(task.id, { enabled: !task.enabled });
    await loadAgentTasks(task.agentId);
  });
}

export function removeScheduledTask(task: ScheduledTask): Promise<boolean> {
  return attempt(async () => {
    await api.deleteScheduledTask(task.id);
    await loadAgentTasks(task.agentId);
  });
}

export function runScheduledTaskNow(task: ScheduledTask): Promise<ThreadSummary | null> {
  return attemptOrNull(async () => {
    const result = await api.runScheduledTask(task.id);
    await loadAgentTasks(task.agentId);
    return result.thread;
  });
}

export function loadAgentMemory(agentId: string): Promise<void> {
  return loadNewest(
    `memory:${agentId}`,
    () => api.getAgentMemory(agentId),
    (value, current) => ({ memories: { ...current.memories, [agentId]: value } }),
  );
}

export function addMemory(agentId: string, block: MemoryBlock, text: string): Promise<boolean> {
  return attempt(async () => {
    await api.createMemory(agentId, { block, text });
    await loadAgentMemory(agentId);
  });
}

export function editMemory(entry: MemoryEntry, text: string, block?: MemoryBlock): Promise<boolean> {
  return attempt(async () => {
    await api.updateMemory(entry.id, { text, ...(block ? { block } : {}) });
    await refreshMemoryViews(entry);
  });
}

export function removeMemory(entry: MemoryEntry): Promise<boolean> {
  return attempt(async () => {
    await api.deleteMemory(entry.id);
    await refreshMemoryViews(entry);
  });
}

/** Answers a memory proposal, then reloads the memory and the proposal's thread where they show. */
function answerProposal(entry: MemoryEntry, answer: () => Promise<unknown>): Promise<boolean> {
  return attempt(async () => {
    await answer();
    await refreshMemoryViews(entry);
    const tid = entry.source.kind === "schedule" || entry.source.kind === "thread" ? entry.source.threadId : null;
    if (tid && (tid === openConversation(state) || tid in state.proposals)) await loadThread(tid);
  });
}

export function approveMemoryProposal(
  entry: MemoryEntry,
  edit?: ApproveMemoryRequest,
): Promise<boolean> {
  return answerProposal(entry, () => api.approveMemory(entry.id, edit));
}

export function rejectMemoryProposal(entry: MemoryEntry): Promise<boolean> {
  return answerProposal(entry, () => api.rejectMemory(entry.id));
}

export function saveAgentMemorySettings(
  agentId: string,
  memory: Partial<AgentMemorySettings>,
): Promise<boolean> {
  return attempt(async () => {
    await api.updateAgent(agentId, { memory });
    await Promise.all([loadAgents(), loadAgentMemory(agentId)]);
  });
}

/** Saves the limit of the person's About you block, which all of their agents share. */
/** Saves the limit of the person's About you block, which all of their agents share. */
export function saveProfileLimit(profileLimit: number): Promise<boolean> {
  return attempt(async () => {
    await api.updateMemorySettings({ profileLimit });
    await loadProfileMemory();
  });
}

export function loadProfileMemory(): Promise<void> {
  return loadNewest("profile-memory", () => api.getProfileMemory(), (profileMemory) => ({ profileMemory }));
}

/** Adds an About you entry for all of the person's agents, from Settings. */
export function addProfileMemory(text: string): Promise<boolean> {
  return attempt(async () => {
    await api.createProfileMemory(text);
    await loadProfileMemory();
  });
}

/**
 * Reloads the views that show an entry after it changed. An About you entry shows in Settings and
 * in every agent's Memory section, and the server's events reload the agents' sections.
 */
async function refreshMemoryViews(entry: MemoryEntry): Promise<void> {
  if (entry.agentId && (entry.agentId in state.memories || panelOpenFor(entry.agentId))) await loadAgentMemory(entry.agentId);
  if (entry.block === "profile" && state.profileMemory) await loadProfileMemory();
}

export function saveAgentTools(
  agentId: string,
  tools: Partial<Record<SkishesToolId, boolean>>,
): Promise<boolean> {
  return attempt(async () => {
    await api.updateAgent(agentId, { tools });
    await loadAgents();
  });
}

/** Turns the agent's web, shell, or file tools on or off. Needs a signed-in session. */
export function saveAgentBuiltInTools(agentId: string, builtInTools: Partial<BuiltInTools>): Promise<boolean> {
  return attempt(async () => {
    await api.updateAgent(agentId, { builtInTools });
    await loadAgents();
  });
}

export function saveAgentTaskPreauthorization(
  agentId: string,
  taskPreauthorization: Partial<TaskPreauthorization>,
): Promise<boolean> {
  return attempt(async () => {
    await api.updateAgent(agentId, { taskPreauthorization });
    await loadAgents();
  });
}

/** How much the agent may do with skills without asking. Null follows the choice in Settings → Skills. */
export function saveAgentSkillPermission(agentId: string, skillPermission: SkillPermission | null): Promise<boolean> {
  return attempt(async () => {
    await api.updateAgent(agentId, { skillPermission });
    await loadAgents();
  });
}

/** Whether the agent asks before it opens an address of its own making. Null follows the choice in Settings → Defaults. */
export function saveAgentWebPermission(agentId: string, webPermission: WebPermission | null): Promise<boolean> {
  return attempt(async () => {
    await api.updateAgent(agentId, { webPermission });
    await loadAgents();
  });
}

/** Whether the agent saves new work for the person's other Skishes without a card. */
export function saveAgentNewWorkAllowed(agentId: string, newWorkAllowed: boolean): Promise<boolean> {
  return attempt(async () => {
    await api.updateAgent(agentId, { newWorkAllowed });
    await loadAgents();
  });
}

/** Which Google changes the agent makes without a card. */
export function saveAgentGoogleWrites(
  agentId: string,
  choice: Pick<AgentSummary, "autoGmailLabels" | "autoCalendarWrites">,
): Promise<boolean> {
  return attempt(async () => {
    await api.updateAgent(agentId, choice);
    await loadAgents();
  });
}

/** The context window of the agent's model in tokens. Null uses what the endpoint says. */
export function saveAgentContextWindow(agentId: string, contextWindow: number | null): Promise<boolean> {
  return attempt(async () => {
    await api.updateAgent(agentId, { contextWindow });
    await loadAgents();
  });
}

export function saveAgentVoice(agentId: string, voice: LocalSpeechVoice): Promise<boolean> {
  return attempt(async () => {
    await api.updateAgent(agentId, { voice });
    await loadAgents();
  });
}

export function saveAgentNotifications(agentId: string, notifications: boolean): Promise<boolean> {
  return attempt(async () => {
    await api.updateAgent(agentId, { notifications });
    await loadAgents();
  });
}

export function loadAgentArtifacts(agentId: string): Promise<void> {
  return loadNewest(
    `artifacts:${agentId}`,
    () => api.getAgentArtifacts(agentId),
    (value, current) => ({ artifacts: { ...current.artifacts, [agentId]: value } }),
  );
}

/** An app's saved versions, newest first, or null if they could not load. */
export function listAppVersions(agentId: string, slug: string): Promise<AppVersion[] | null> {
  return attemptOrNull(() => api.listAppVersions(agentId, slug));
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
  await attempt(async () => {
    await api.deleteApp(agentId, slug);
    await loadApps(agentId);
  });
}

/** Restores an app's saved version as its current page. Returns false if it failed. */
export function restoreAppVersion(agentId: string, slug: string, version: number): Promise<boolean> {
  return attempt(async () => storeApp(await api.restoreAppVersion(agentId, slug, version)));
}

/** An app's page and its latest version, or null if they could not load. */
export function getAppSource(agentId: string, slug: string): Promise<AppSource | null> {
  return attemptOrNull(() => api.getAppSource(agentId, slug));
}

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
    return errorMessage(error);
  }
}

/** Makes an app from an HTML attachment on a reply, and opens it. */
export async function keepAsApp(attachmentId: string): Promise<void> {
  await attempt(async () => {
    const app = await api.keepAttachmentAsApp(attachmentId);
    storeApp(app);
    openAgent(app.agentId, { kind: "app", slug: app.slug });
  });
}

/** One folder of an agent's workspace, or null if it could not load. */
export function listAgentWorkspace(agentId: string, path: string, hidden: boolean): Promise<WorkspaceListing | null> {
  return attemptOrNull(() => api.listWorkspace(agentId, path, { hidden }));
}

/** Files and folders in an agent's workspace whose names match, or null if the search failed. */
export function searchAgentWorkspace(agentId: string, query: string, hidden: boolean): Promise<WorkspaceSearchResult | null> {
  return attemptOrNull(() => api.searchWorkspace(agentId, query, { hidden }));
}

/** A workspace file's text. It throws instead of reporting, so that the preview can show the error in place. */
export function readAgentWorkspaceText(agentId: string, path: string): Promise<string> {
  return api.readWorkspaceText(agentId, path);
}

export function deleteAgentWorkspaceFile(agentId: string, path: string): Promise<boolean> {
  return attempt(() => api.deleteWorkspaceFile(agentId, path));
}

/** Starts a provider sign-in and opens its page. The result says whether there is a code to show or to paste. */
export function signIn(harness: string): Promise<LoginStart | null> {
  return attemptOrNull(async () => {
    const start = await api.startLogin(harness);
    window.open(start.url, "_blank", "noopener");
    return start;
  });
}

/**
 * Loads the person's agents. When the open page belongs to an agent that is gone, it opens
 * the first agent instead. With `openView`, it also loads the open page once the agent is
 * known, so the app never asks for the feed of an agent that does not exist.
 */
async function loadAgents(options: { openView?: boolean } = {}): Promise<void> {
  const newest = startLoad("agents");
  const [agents, privateSpace] = await Promise.all([api.listAgents(), api.getPrivateSpace()]);
  if (!newest()) return;
  const wasClosed = new Set(state.agents.filter(isClosed).map((agent) => agent.id));
  const opened = agents.filter((agent) => agent.locked && agent.unlocked && wasClosed.has(agent.id)).map((agent) => agent.id);
  const justLocked = state.privateSpace?.open === true && !privateSpace?.open;
  set((current) => {
    const liveIds = new Set(agents.map((agent) => agent.id));
    const apps: Record<string, AppSummary[]> = {};
    for (const [id, list] of Object.entries(current.apps)) {
      if (liveIds.has(id)) apps[id] = list;
    }
    return {
      agents,
      privateSpace,
      agentsLoaded: true,
      apps,
      ...forgetClosed({ ...current, apps }, agents),
    };
  });
  // Each page load has its own ID, and the page that it replaced reported itself hidden as it
  // went, so this page says that it shows. Otherwise an unlock would end a minute after a reload.
  reportUnlockPresence(false);
  // A Skish that this session just unlocked brings its conversations back.
  if (opened.length > 0) {
    void loadThreads().catch(() => {});
    if (opened.includes(state.view.agentId) && !options.openView) loadView(state.view);
  }
  // When the space locks, by hand or when idle, the page goes back to the other Skishes.
  if (justLocked && inPrivateSpace(state)) leavePrivateSpace();
  // Nor does the root address open a private Skish that this browser remembers from before it moved in.
  if (options.openView && location.pathname === "/" && isClosed(agents.find((agent) => agent.id === state.view.agentId))) {
    openPublicAgent();
  }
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
      // A browser that remembers no agent can still open on Settings, which stays open.
      const { settings } = state;
      navigate({ agentId: agents[0].id, page: view.page }, { replace: true, keepPath: location.pathname === "/" });
      set({ settings });
      loadedAppsFor = agents[0].id;
    }
  }
  if (options.openView) {
    for (const agent of agents) {
      if (agent.id in state.apps && agent.id !== loadedAppsFor) void loadApps(agent.id);
    }
    lockSpaceOnArrival();
  }
}

// Actions

/**
 * Sends a message to the open thread or the feed. On the Threads tab and the new thread
 * page, it starts a thread with the current agent and opens it. With `workItOut`, a group takes
 * the message as a goal and works it out without the person.
 */
export async function sendMessage(
  text: string,
  files: File[] = [],
  workItOut = false,
  options: { temporary?: boolean } = {},
): Promise<void> {
  if (!text.trim() && files.length === 0) return;
  const { view } = state;
  await attempt(async () => {
    let id = openConversation(state);
    if (!id && view.page.kind === "feed") throw new Error("The feed has not loaded yet. Try again in a moment.");
    if (!id) {
      id = (await createThread({ agentId: view.agentId, ...state.draft, ...(options.temporary ? { temporary: true } : {}) })).id;
      set({ draft: lastChoice(view.agentId) });
      showView({ agentId: view.agentId, page: { kind: "thread", threadId: id } }, { replace: view.page.kind === "new-thread" });
    }
    await sendTo(id, text, files, workItOut);
  });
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
  await attempt(async () => sendTo(threadId ?? (await createThread({ agentId, app: slug })).id, text, files));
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

/** Starts a conversation with several agents and opens it. Two agents open the one that they share. */
export async function createGroup(input: CreateGroupRequest): Promise<void> {
  await attempt(async () => {
    const thread = await api.createGroup(input);
    set((current) => ({ threads: upsertThread(current.threads, thread), agentPanel: null }));
    openGroup(thread, { historyState: { skishesFromRoot: true } });
  });
}

/** Lets the agents of a paused conversation go on. */
export async function continueGroup(threadId: string): Promise<void> {
  await attempt(async () => {
    const thread = await api.continueGroup(threadId);
    set((current) => ({ threads: upsertThread(current.threads, thread) }));
  });
}

/**
 * Sends a message. While the agent is still answering, the host keeps it as a follow-up that
 * steers the answer or waits, as the person's preference says.
 */
async function sendTo(threadId: string, text: string, files: File[], workItOut = false): Promise<void> {
  const attachmentIds: string[] = [];
  for (const file of files) {
    const uploaded = await api.uploadAttachment(threadId, file, file.name);
    attachmentIds.push(uploaded.id);
  }
  const sent = await api.sendFollowUp(threadId, text, state.preferences.followUp, attachmentIds, workItOut);
  if ("followUp" in sent) {
    const { followUp } = sent;
    set((current) => {
      const list = current.followUps[threadId] ?? [];
      // The event may have arrived first.
      if (list.some((item) => item.id === followUp.id)) return {};
      return { followUps: { ...current.followUps, [threadId]: [...list, followUp] } };
    });
  }
}

/** Changes whether a waiting message steers the running answer or waits for it to end. */
export async function setFollowUpMode(threadId: string, followUpId: string, mode: FollowUpMode): Promise<void> {
  await attempt(async () => {
    const updated = await api.updateFollowUp(threadId, followUpId, mode);
    set((current) => ({
      followUps: {
        ...current.followUps,
        [threadId]: (current.followUps[threadId] ?? []).map((item) => (item.id === updated.id ? updated : item)),
      },
    }));
  });
}

/** Takes back a waiting message before the agent receives it. */
export async function removeFollowUp(threadId: string, followUpId: string): Promise<void> {
  await attempt(async () => {
    await api.removeFollowUp(threadId, followUpId);
    set((current) => ({
      followUps: {
        ...current.followUps,
        [threadId]: (current.followUps[threadId] ?? []).filter((item) => item.id !== followUpId),
      },
    }));
  });
}

export async function renameThread(id: string, title: string): Promise<void> {
  const updated = await api.updateThread(id, { title });
  set((current) => ({
    threads: current.threads.map((thread) => (thread.id === id ? { ...thread, title: updated.title } : thread)),
  }));
}

/**
 * Records that the person has read a thread. Its mark goes away at once, and the host clears it on
 * the person's other devices. A failure only leaves the mark for the next time, so it shows no error.
 */
export function markThreadRead(id: string): void {
  set((current) => ({
    threads: current.threads.map((thread) =>
      thread.id === id ? { ...thread, unread: undefined, unseenProposals: undefined } : thread),
  }));
  void api.markThreadRead(id).catch(() => {});
}

/** Settles a thread, which also unpins it, or moves it back to open. */
export function settleThread(id: string, settled: boolean): Promise<void> {
  return changeThread(id, { settled }, (thread) =>
    settled ? { settledAt: thread.settledAt ?? Date.now(), pinnedAt: undefined } : { settledAt: null },
  );
}

/** Pins a thread under its agent in the sidebar, which also moves a settled thread back to open, or unpins it. */
export function pinThread(id: string, pinned: boolean): Promise<void> {
  return changeThread(id, { pinned }, (thread) =>
    pinned ? { pinnedAt: thread.pinnedAt ?? Date.now(), settledAt: null } : { pinnedAt: undefined },
  );
}

/** Shows a change to a thread at once, saves it, and takes it back when the host refuses it. */
async function changeThread(
  id: string,
  change: UpdateThreadRequest,
  optimistic: (thread: ThreadSummary) => Partial<ThreadSummary>,
): Promise<void> {
  const previous = state.threads.find((thread) => thread.id === id);
  const replace = (change: (thread: ThreadSummary) => ThreadSummary) =>
    set((current) => ({ threads: current.threads.map((thread) => (thread.id === id ? change(thread) : thread)) }));
  replace((thread) => ({ ...thread, ...optimistic(thread) }));
  try {
    const updated = await api.updateThread(id, change);
    set((current) => ({ threads: upsertThread(current.threads, updated) }));
  } catch (error) {
    // Only this thread goes back, because others may have changed in the meantime.
    if (previous) replace(() => previous);
    report(error);
  }
}

/** Asks the agent to go on after its newest answer failed. The new answer arrives as an event. */
export async function retryAnswer(threadId: string, messageId: string): Promise<void> {
  await attempt(() => api.retryAnswer(threadId, messageId));
}

/** Stops the answer in a thread: the open conversation unless another one is named. */
export async function stopAnswer(threadId = openConversation(state)): Promise<void> {
  if (!threadId) return;
  await attempt(() => api.interrupt(threadId));
}

/** Adds the person's reaction to an answer at once, or removes it, and saves the change. */
export async function reactToMessage(threadId: string, messageId: string, emoji: string, on: boolean): Promise<void> {
  const change = (add: boolean) =>
    patchMessage(threadId, messageId, (message) => {
      const others = (message.reactions ?? []).filter((reaction) => reaction.agentId || reaction.emoji !== emoji);
      return withReactions(message, add ? [...others, { emoji }] : others);
    });
  change(on);
  try {
    await api.setReaction(threadId, messageId, emoji, on);
  } catch (error) {
    change(!on);
    report(error);
  }
}

/** Starts the group that an answer suggests, or turns it down. The message event shows the outcome. */
export async function answerGroupSuggestion(threadId: string, messageId: string, start: boolean): Promise<void> {
  await attempt(async () => {
    const { groupSuggestion } = await api.answerGroupSuggestion(threadId, messageId, start);
    patchMessage(threadId, messageId, (message) => ({ ...message, groupSuggestion }));
  });
}

/** Cancels the check-in that an answer planned, or brings it back. */
export async function setCheckIn(threadId: string, messageId: string, active: boolean): Promise<void> {
  await attempt(async () => {
    const { checkIn } = await api.setCheckIn(threadId, messageId, active);
    patchMessage(threadId, messageId, (message) => ({ ...message, checkIn }));
  });
}

function withReactions({ reactions: _old, ...message }: Message, reactions: MessageReaction[]): Message {
  return reactions.length ? { ...message, reactions } : message;
}

export async function deleteThread(id: string): Promise<void> {
  await attempt(async () => {
    await api.deleteThread(id);
    leaveThread(id);
  });
}

export function dismissError(): void {
  set({ error: null });
}

// Live events

/** Changes one loaded message. A message that is not loaded stays unloaded. */
function patchMessage(threadId: string, messageId: string, update: (message: Message) => Message): void {
  set((current) => ({ messages: patchedMessages(current.messages, threadId, messageId, update) }));
}

function patchedMessages(
  messages: State["messages"],
  threadId: string,
  messageId: string,
  update: (message: Message) => Message,
): State["messages"] {
  const list = messages[threadId];
  const index = list ? list.findIndex((message) => message.id === messageId) : -1;
  if (!list || index < 0) return messages;
  const next = [...list];
  next[index] = update(list[index]!);
  return { ...messages, [threadId]: next };
}

let profileReload: ReturnType<typeof setTimeout> | null = null;

/** Whether this agent's settings page is open. */
function panelOpenFor(agentId: string): boolean {
  return state.view.page.kind === "settings" && state.view.agentId === agentId;
}

function upsertActivity(activities: Activity[], activity: Activity): Activity[] {
  const index = activities.findIndex((item) => item.id === activity.id);
  if (index < 0) return [...activities, activity];
  const next = [...activities];
  next[index] = activity;
  return next;
}

// Keep the full gesture visible even if the reply immediately changes phase.
function showGesture(agentId: string, gesture: AvatarGesture): void {
  if (state.avatarGestures[agentId]?.gesture === gesture) return;
  const cue = { gesture };
  set({ avatarGestures: { ...state.avatarGestures, [agentId]: cue } });
  window.setTimeout(() => {
    if (state.avatarGestures[agentId] !== cue) return;
    const { [agentId]: _finished, ...avatarGestures } = state.avatarGestures;
    set({ avatarGestures });
  }, gestureDurationMs(gesture));
}

function apply(event: StreamEvent): void {
  if (event.type === "message.created" || event.type === "memories.changed" || event.type === "tasks.changed") {
    for (const [agentId, gesture] of gesturesFromEvent(event, state.threads)) showGesture(agentId, gesture);
  }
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
      // Another tab's temporary chat stays out of this one, unless this tab opened it too.
      if (event.thread.temporary && !state.threads.some((thread) => thread.id === event.thread.id)) return;
      set((current) => ({ threads: upsertThread(current.threads, event.thread) }));
      return;
    case "thread.deleted":
      forgetThread(event.threadId);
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
      queueStreamedText(event.threadId, event.messageId, event.text);
      return;
    case "message.text":
      patchMessage(event.threadId, event.messageId, (message) => ({ ...message, text: event.text }));
      return;
    case "message.activity":
      patchMessage(event.threadId, event.messageId, (message) => ({
        ...message,
        activities: upsertActivity(message.activities, event.activity),
      }));
      return;
    case "message.attachment": {
      patchMessage(event.threadId, event.messageId, (message) => {
        if (message.attachments.some((item) => item.id === event.attachment.id)) return message;
        return { ...message, attachments: [...message.attachments, event.attachment] };
      });
      const owner = state.threads.find((t) => t.id === event.threadId)?.agentId;
      if (owner && (owner in state.artifacts || panelOpenFor(owner))) void loadAgentArtifacts(owner);
      return;
    }
    case "message.reactions":
      patchMessage(event.threadId, event.messageId, (message) => withReactions(message, event.reactions));
      return;
    case "emoji.changed":
      void loadEmoji();
      return;
    case "message.suggestion":
      patchMessage(event.threadId, event.messageId, (message) => ({ ...message, groupSuggestion: event.suggestion }));
      return;
    case "message.check-in":
      patchMessage(event.threadId, event.messageId, (message) => ({ ...message, checkIn: event.checkIn }));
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
      if (event.agentId in state.botConnections || panelOpenFor(event.agentId)) void loadAgentConnections(event.agentId);
      return;
    case "tasks.changed":
      if (event.agentId in state.tasks || panelOpenFor(event.agentId)) void loadAgentTasks(event.agentId);
      return;
    case "memories.changed":
      if (event.agentId in state.memories || panelOpenFor(event.agentId)) void loadAgentMemory(event.agentId);
      // A change to About you sends one event per agent, so Settings reloads once for all of them.
      if (state.profileMemory && !profileReload) {
        profileReload = setTimeout(() => {
          profileReload = null;
          void loadProfileMemory();
        }, 50);
      }
      if (event.threadId && (event.threadId === openConversation(state) || event.threadId in state.proposals)) {
        void loadThread(event.threadId);
      }
      return;
    case "thread.followups":
      set((current) => ({ followUps: { ...current.followUps, [event.threadId]: event.followUps } }));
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
    case "host.changed":
      void loadHostState();
      return;
    case "push.changed":
      if (state.view.page.kind === "you" || state.push !== null) {
        void loadPushStatus();
      }
      return;
    case "message.completed":
      patchMessage(event.message.threadId, event.message.id, () => event.message);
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
    ...emptySession(),
    auth: { authRequired: true, authenticated: false, ownerHasPassword: true, person: null, streamScope: null },
    view: feedView(""),
    draft: {},
    settings: null,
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
      bootError: errorMessage(error, "Could not reach Skishes."),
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
    return errorMessage(error);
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
    return errorMessage(error);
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
      // Alerts that already arrived can show message text to the next person.
      for (const notification of (await reg?.getNotifications?.()) ?? []) notification.close();
    } catch {
      // Best-effort cleanup.
    }
  }
  try {
    await api.logout();
    // The browser may keep this page and show it again on Back, so nothing of this person stays in it.
    showSignIn();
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
    // A new password gives this browser a new sign-in.
    void resumePushDevice().catch(() => {});
    return { ok: true };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Loads host-wide state. A failure keeps the last state, because the banner is not essential. */
export async function loadHostState(): Promise<void> {
  const newest = startLoad("host-state");
  try {
    const hostState = await api.hostState();
    if (newest()) set({ hostState });
  } catch {
    // The next reconnect loads it again.
  }
}

/** Asks the owner to confirm, then activates a restored copy so that its jobs, bots, and notifications start. */
export async function activateRestoredCopy(): Promise<void> {
  const confirmed = await confirmAction({
    title: "Activate this restored copy?",
    body:
      "Scheduled tasks, summary retries, Discord and Slack bots, push notifications, and automatic update checks " +
      "start now. A task that is more than five minutes overdue does not catch up. Its missed times are recorded once. " +
      "Stop the host that this backup came from first, or both will do the same work.",
    confirmLabel: "Activate",
  });
  if (!confirmed) return;
  try {
    set({ hostState: await api.activateHost() });
  } catch (error) {
    report(error);
  }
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

/** Runs one update request while no other one runs, with `flag` set until it ends. */
async function runUpdateRequest(flag: "updateChecking" | "updateSaving", request: () => Promise<UpdateStatus>): Promise<void> {
  if (state.updateChecking || state.updateSaving || state.updateInstall) return;
  set({ [flag]: true, updateError: null });
  try {
    set({ updateStatus: await request() });
  } catch (err) {
    set({ updateError: errorMessage(err) });
  } finally {
    set({ [flag]: false });
  }
}

export function checkForUpdates(): Promise<void> {
  return runUpdateRequest("updateChecking", () => api.checkForUpdates());
}

export function saveUpdateSettings(patch: UpdateSettingsPatch): Promise<void> {
  return runUpdateRequest("updateSaving", () => api.updateUpdateSettings(patch));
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

export function loadPeople(): Promise<void> {
  return loadNewest("people", () => api.listPeople(), (people) => ({ people }));
}

export function createHouseholdPerson(input: CreatePersonRequest): Promise<CreatePersonResponse | null> {
  return attemptOrNull(async () => {
    const created = await api.createPerson(input);
    await loadPeople();
    return created;
  });
}

export function createInviteForPerson(personId: string): Promise<CreateInviteResponse | null> {
  return attemptOrNull(async () => {
    const invite = await api.createPersonInvite(personId);
    await loadPeople();
    return invite;
  });
}

/** Sets another person's password for the host owner. Returns an error message, or null when it worked. */
export async function setPasswordForPerson(personId: string, password: string): Promise<string | null> {
  try {
    await api.setPersonPassword(personId, password);
    await loadPeople();
    return null;
  } catch (error) {
    return errorMessage(error);
  }
}

export function removeHouseholdPerson(personId: string): Promise<boolean> {
  return attempt(async () => {
    await api.deletePerson(personId);
    await loadPeople();
  });
}

export function loadPushStatus(): Promise<PushStatus | null> {
  const newest = startLoad("push-status");
  return attemptOrNull(async () => {
    const push = await api.pushStatus();
    if (newest()) set({ push });
    return push;
  });
}

export function subscribePushDevice(input: SubscribePushRequest): Promise<boolean> {
  return attempt(async () => {
    await api.subscribePush(input);
    await loadPushStatus();
  });
}

/**
 * Signing out stops this browser's notifications, and signing in again continues them. The host does
 * nothing when this person never turned them on here, or removed this device.
 */
async function resumePushDevice(): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration("/");
  const subscription = await registration?.pushManager?.getSubscription();
  if (subscription) await api.resumePush(subscription.endpoint);
}

export function unsubscribePushDevice(target: { id?: string; endpoint?: string }): Promise<boolean> {
  return attempt(async () => {
    await api.unsubscribePush(target);
    await loadPushStatus();
  });
}

export async function updatePushPreferences(patch: Partial<PushPreferences>): Promise<void> {
  await attempt(async () => {
    const preferences = await api.updatePushPreferences(patch);
    set((current) => (current.push ? { push: { ...current.push, preferences } } : {}));
  });
}

export function sendTestPush(): Promise<TestPushResponse | null> {
  return attemptOrNull(async () => {
    const result = await api.testPush();
    await loadPushStatus();
    return result;
  });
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
  void loadPreferences().catch(() => {});
  void loadAgents({ openView: true }).catch(report);
  void loadSkills();
  void loadEmoji();
  void loadIntegrations().catch(() => {});
  void loadHostState();
  void resumePushDevice().catch(() => {});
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

subscribeToPhoneLayout(syncPushPresence);

document.addEventListener("visibilitychange", syncPushPresence);

/**
 * Tells the host whether this page is visible and whether the person is using the private space, so
 * that an unlock ends after five idle minutes or a minute with every page hidden. Typing,
 * pointing, and scrolling in the space count as activity, at most once every 30 seconds.
 */
let lastUnlockReport = 0;
function reportUnlockPresence(activity: boolean): void {
  // A page reports even before it unlocks anything, so that the host knows it shows.
  if (!state.privateSpace) return;
  const visible = document.visibilityState === "visible";
  const using = visible && state.privateSpace.open && inPrivateSpace(state);
  const now = Date.now();
  if (activity && (!using || now - lastUnlockReport < 30_000)) return;
  lastUnlockReport = now;
  void api.reportUnlockPresence(TAB_CLIENT_ID, visible, using).catch(() => {});
}
document.addEventListener("visibilitychange", () => reportUnlockPresence(false));
for (const type of ["pointerdown", "keydown", "wheel", "touchstart"] as const) {
  window.addEventListener(type, () => reportUnlockPresence(true), { passive: true, capture: true });
}

/** The temporary chat that this page deleted as it was hidden, in case the browser shows the page again. */
let hiddenTemporaryChat: string | null = null;

window.addEventListener("pagehide", () => {
  if (lastReportedThread !== null) {
    reportPresenceNow(null, true);
  }
  // Closing or reloading the page leaves a temporary chat too. A plain request could be cut off
  // as the page goes, so this one is kept alive.
  const temporary = openTemporaryChat(state.view);
  if (temporary) {
    hiddenTemporaryChat = temporary;
    void fetch(`${location.origin}/api/threads/${encodeURIComponent(temporary)}`, {
      method: "DELETE",
      keepalive: true,
      headers: { "x-skishes-client": "1" },
    }).catch(() => {});
  }
});

// A browser that kept the page in its cache shows it again as it was, so the deleted chat closes.
window.addEventListener("pageshow", (event) => {
  const id = hiddenTemporaryChat;
  hiddenTemporaryChat = null;
  if (!event.persisted) return;
  // The person may have signed out in another tab while the browser kept this page.
  void handleUnauthorized();
  if (!id) return;
  forgetThread(id);
  leaveThread(id);
});
