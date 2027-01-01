import type { AgentComputer, ComputerInput, ComputerInputResult, ComputerLab } from "./computers.ts";
import type { CustomEmoji } from "./reactions.ts";
import type { ConnectMcpInput, McpConnectionSummary, McpConnectResult, McpGrant, McpSettings } from "./mcp.ts";
// A small API client that works in browsers, Bun, and (later) React Native.

import type {
  AcceptInviteRequest,
  AgentArtifactsResponse,
  AgentInput,
  AgentMemorySnapshot,
  PersonMemorySettings,
  PersonProfileSnapshot,
  AgentSummary,
  LockCheck,
  MoveInResult,
  PrivateSpaceStatus,
  HostAccessChange,
  MissingFolder,
  HostAccessEntry,
  ApiErrorBody,
  AppSource,
  AppSummary,
  AppVersion,
  ApproveMemoryRequest,
  Attachment,
  AuthStatus,
  ConnectionSummary,
  ConfigureModelProvider,
  CreateConnectionRequest,
  CreateInviteResponse,
  CreateMemoryRequest,
  CreatePersonRequest,
  CreatePersonResponse,
  CreateScheduledTaskRequest,
  CreateGroupRequest,
  CreateThreadRequest,
  FollowUpMode,
  GoogleIntegrationStatus,
  HarnessInfo,
  HealthInfo,
  IntegrationsSummary,
  LoginRequest,
  LoginResponse,
  LoginStart,
  MemoryEntry,
  MessageSearchResult,
  ModelInfo,
  ProviderUsage,
  ModelProviderConfiguration,
  RemovedModelEndpoint,
  PendingFollowUp,
  PendingRequest,
  PendingRequestDecisionInput,
  PersonInviteInfo,
  PersonSummary,
  PushPreferences,
  PushStatus,
  PushSubscriptionSummary,
  RenameAppRequest,
  RunScheduledTaskResponse,
  SaveAppSourceRequest,
  SaveGoogleCredentialsRequest,
  ScheduledTask,
  ScheduledRun,
  SecretSummary,
  SpeechDevice,
  SpeechSetup,
  Message,
  MessagePage,
  SendFollowUpResponse,
  SendMessageResponse,
  SetSecretRequest,
  StartGoogleConnectRequest,
  StartGoogleConnectResponse,
  StreamEvent,
  SubmitSecretRequestInput,
  AnswerQuestionsInput,
  SubscribePushRequest,
  TestPushResponse,
  ThreadDetail,
  ThreadSummary,
  UnsubscribePushRequest,
  UpdateAccountRequest,
  UpdateConnectionRequest,
  UpdateMemoryRequest,
  UpdatePreferencesRequest,
  UpdateScheduledTaskRequest,
  UpdateThreadRequest,
  UserPreferences,
  WorkspaceListing,
  WorkspaceSearchResult,
} from "./types.ts";
import type { AppMcpCallRequest, AppMcpCallResult, AppPermissions, AppRecord, AppRecordCollection, PutAppRecordRequest } from "./app-records.ts";
import type {
  ApplyUpdateRequest,
  PruneBackupsRequest,
  PruneBackupsResult,
  UpdateBackups,
  UpdateSettingsPatch,
  UpdateStatus,
} from "./updates.ts";
import type { HostState } from "./host.ts";
import type { ConfigureWebProvider, LocalSearchAction, WebProviderId, WebSearchSettings } from "./web-search.ts";
import type { CompactionSettings, CompactionSettingsPatch } from "./compaction.ts";
import type { SystemPromptPatch, SystemPromptPreview, SystemPromptSettings } from "./system-prompt.ts";
import type { TitleSettings, TitleSettingsPatch } from "./titles.ts";
import type { HostLogEntry, HostLogQuery } from "./logs.ts";
import type { StorageReport, UsagePeriod, UsageReport } from "./usage.ts";
import type { GoogleServiceId } from "./tools.ts";
import type { LocalSpeechVoice, SpeechEngine } from "./preferences.ts";
import type { InstallSkillRequest, SaveSkillRequest, SkillDetail, SkillPreviewResult, SkillSearchResponse, SkillSummary } from "./skills.ts";

export class SkishesApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "SkishesApiError";
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class SkishesClient {
  private readonly fetchImpl: FetchLike;
  private authToken: string | null;

  constructor(
    readonly baseUrl: string,
    fetchImpl?: FetchLike,
    options?: { token?: string | null },
  ) {
    this.fetchImpl = fetchImpl ?? ((input, init) => fetch(input, init));
    this.authToken = options?.token ?? null;
  }

  setToken(token: string | null): void {
    this.authToken = token;
  }

  health(): Promise<HealthInfo> {
    return this.request("GET", "/api/health");
  }

  /** Each harness's readiness. Only the host owner sees which provider account is signed in. */
  listHarnesses(): Promise<HarnessInfo[]> {
    return this.request("GET", "/api/harnesses");
  }

  configureModelProvider(id: string, input: ConfigureModelProvider): Promise<ModelProviderConfiguration> {
    return this.request("PUT", `/api/harnesses/${encodeURIComponent(id)}/configuration`, input);
  }

  clearModelProvider(id: string): Promise<void> {
    return this.request("DELETE", `/api/harnesses/${encodeURIComponent(id)}/configuration`);
  }

  /** The host's web search providers. Only the host owner can read and change them. */
  webSearch(): Promise<WebSearchSettings> {
    return this.request("GET", "/api/web-search");
  }

  setWebSearchOrder(order: WebProviderId[]): Promise<WebSearchSettings> {
    return this.request("PUT", "/api/web-search", { order });
  }

  /** Chooses whether a search for recent pages asks every provider at once. */
  setCombineNews(combineNews: boolean): Promise<WebSearchSettings> {
    return this.request("PUT", "/api/web-search", { combineNews });
  }

  /** Saves the sites that the owner leaves out of search results, besides the ones that Skishes ships. */
  setBlockedSites(blockedSites: string[]): Promise<WebSearchSettings> {
    return this.request("PUT", "/api/web-search", { blockedSites });
  }

  /** Saves which of the sites that Skishes ships as left out may appear in search results after all. */
  setAllowedSites(allowedSites: string[]): Promise<WebSearchSettings> {
    return this.request("PUT", "/api/web-search", { allowedSites });
  }

  configureWebProvider(id: WebProviderId, input: ConfigureWebProvider): Promise<WebSearchSettings> {
    return this.request("PUT", `/api/web-search/${id}`, input);
  }

  /** Starts SearXNG on the host, and first downloads it if it is missing. Or cancels that, stops it, or removes it. */
  changeLocalSearch(action: LocalSearchAction): Promise<WebSearchSettings> {
    return this.request("POST", "/api/web-search/local/server", { action });
  }

  clearWebProvider(id: WebProviderId): Promise<WebSearchSettings> {
    return this.request("DELETE", `/api/web-search/${id}`);
  }

  /** Adds an OpenAI-compatible endpoint, which becomes its own provider. Returns its new ID. */
  addModelEndpoint(input: ConfigureModelProvider): Promise<{ id: string; configuration: ModelProviderConfiguration }> {
    return this.request("POST", "/api/model-endpoints", input);
  }

  /** Removes an endpoint and moves the agents, tasks, and conversations that used it. */
  removeModelEndpoint(id: string): Promise<RemovedModelEndpoint> {
    return this.request("DELETE", `/api/model-endpoints/${encodeURIComponent(id)}`);
  }

  authStatus(): Promise<AuthStatus> {
    return this.request("GET", "/api/auth/status");
  }

  login(input: LoginRequest): Promise<LoginResponse> {
    return this.request("POST", "/api/auth/login", input);
  }

  logout(): Promise<void> {
    return this.request("POST", "/api/auth/logout");
  }

  updateAccount(input: UpdateAccountRequest): Promise<PersonSummary> {
    return this.request("PATCH", "/api/auth/me", input);
  }

  getInvite(token: string): Promise<PersonInviteInfo> {
    return this.request("GET", `/api/auth/invite/${encodeURIComponent(token)}`);
  }

  acceptInvite(token: string, input: AcceptInviteRequest): Promise<LoginResponse> {
    return this.request("POST", `/api/auth/invite/${encodeURIComponent(token)}`, input);
  }

  /** Host-wide state, such as whether this host is a restored copy that is still inactive. */
  hostState(): Promise<HostState> {
    return this.request("GET", "/api/host");
  }

  /** Activates a restored copy, so that its scheduled tasks, bots, and notifications start. Owner only. */
  activateHost(): Promise<HostState> {
    return this.request("POST", "/api/host/activate");
  }

  /** The host owner's view of this build, the update settings, and any update in progress. */
  getUpdates(): Promise<UpdateStatus> {
    return this.request("GET", "/api/updates");
  }

  updateUpdateSettings(patch: UpdateSettingsPatch): Promise<UpdateStatus> {
    return this.request("PATCH", "/api/updates", patch);
  }

  checkForUpdates(): Promise<UpdateStatus> {
    return this.request("POST", "/api/updates/check");
  }

  /** Starts installing the channel's build. The host restarts when it finishes. */
  applyUpdate(input: ApplyUpdateRequest = {}): Promise<UpdateStatus> {
    return this.request("POST", "/api/updates/apply", input);
  }

  /** How many database backups from before updates the host keeps, and their size. Owner only. */
  getUpdateBackups(): Promise<UpdateBackups> {
    return this.request("GET", "/api/updates/backups");
  }

  /** Deletes all but the newest backups from before updates. Owner only. */
  pruneUpdateBackups(input: PruneBackupsRequest = {}): Promise<PruneBackupsResult> {
    return this.request("POST", "/api/updates/backups/prune", input);
  }

  /** The host owner's compaction settings. */
  computerLab(): Promise<ComputerLab> {
    return this.request("GET", "/api/settings/labs/computers");
  }

  setComputerLab(enabled: boolean): Promise<ComputerLab> {
    return this.request("PATCH", "/api/settings/labs/computers", { enabled });
  }

  /** Installs the packages. The password is the host account's own, for when a first try answered that it needs one. */
  installComputer(password?: string): Promise<ComputerLab> {
    return this.request("POST", "/api/settings/labs/computers/install", password === undefined ? undefined : { password });
  }

  agentComputer(agentId: string): Promise<AgentComputer> {
    return this.request("GET", `/api/agents/${encodeURIComponent(agentId)}/computer`);
  }

  setAgentComputer(agentId: string, enabled: boolean): Promise<AgentComputer> {
    return this.request("PATCH", `/api/agents/${encodeURIComponent(agentId)}/computer`, { enabled });
  }

  /** Takes control of the agent's browser, which starts it if needed, or gives control back. */
  controlAgentComputer(agentId: string, control: boolean): Promise<AgentComputer> {
    return this.request("POST", `/api/agents/${encodeURIComponent(agentId)}/computer/control`, { control });
  }

  sendComputerInput(agentId: string, events: ComputerInput[]): Promise<ComputerInputResult> {
    return this.request("POST", `/api/agents/${encodeURIComponent(agentId)}/computer/input`, { events });
  }

  /** Deletes the browser's profile, with its sign-ins and history. */
  clearAgentComputer(agentId: string): Promise<AgentComputer> {
    return this.request("DELETE", `/api/agents/${encodeURIComponent(agentId)}/computer`);
  }

  async agentComputerFrame(agentId: string, signal: AbortSignal): Promise<Blob> {
    const headers: Record<string, string> = { "x-skishes-client": "1" };
    if (this.authToken) headers.authorization = `Bearer ${this.authToken}`;
    const response = await this.fetchImpl(this.baseUrl + `/api/agents/${encodeURIComponent(agentId)}/computer/frame`, {
      headers, cache: "no-store", signal,
    });
    if (!response.ok) throw new SkishesApiError(response.status, "The agent’s computer is unavailable.");
    return response.blob();
  }

  /** The host log, newest first. Only the host owner can read it. */
  getHostLog(query: HostLogQuery = {}): Promise<HostLogEntry[]> {
    const params = new URLSearchParams();
    if (query.filter) params.set("filter", query.filter);
    if (query.limit) params.set("limit", String(query.limit));
    const search = params.toString();
    return this.request("GET", `/api/logs${search ? `?${search}` : ""}`);
  }

  /** Model use and scheduled runs across the household over a period. Only the host owner can read it. */
  getUsage(period: UsagePeriod): Promise<UsageReport> {
    return this.request("GET", `/api/usage?period=${encodeURIComponent(period)}`);
  }

  /** The data folder's size by category. `fresh` measures again instead of using the last few minutes' answer. */
  getStorageUsage(options: { fresh?: boolean } = {}): Promise<StorageReport> {
    return this.request("GET", `/api/usage/storage${options.fresh ? "?fresh=1" : ""}`);
  }

  getCompactionSettings(): Promise<CompactionSettings> {
    return this.request("GET", "/api/settings/compaction");
  }

  updateCompactionSettings(patch: CompactionSettingsPatch): Promise<CompactionSettings> {
    return this.request("PATCH", "/api/settings/compaction", patch);
  }

  getTitleSettings(): Promise<TitleSettings> {
    return this.request("GET", "/api/settings/titles");
  }

  updateTitleSettings(patch: TitleSettingsPatch): Promise<TitleSettings> {
    return this.request("PATCH", "/api/settings/titles", patch);
  }

  /** Skishes' built-in prompt sections with the owner's changes. Only the host owner can read it. */
  getSystemPrompt(): Promise<SystemPromptSettings> {
    return this.request("GET", "/api/settings/system-prompt");
  }

  updateSystemPrompt(patch: SystemPromptPatch): Promise<SystemPromptSettings> {
    return this.request("PATCH", "/api/settings/system-prompt", patch);
  }

  /** The assembled prompt for one of the owner's agents, without its conversation memory. */
  previewSystemPrompt(agentId: string): Promise<SystemPromptPreview> {
    return this.request("GET", `/api/settings/system-prompt/preview/${encodeURIComponent(agentId)}`);
  }

  listPeople(): Promise<PersonSummary[]> {
    return this.request("GET", "/api/people");
  }

  /** Every person's agents and where their commands run. The host owner only. */
  listHostAccess(): Promise<HostAccessEntry[]> {
    return this.request("GET", "/api/host-access");
  }

  /** Changes how much of the host one agent's commands can reach. The host owner only. */
  setHostAccess(personId: string, agentId: string, change: HostAccessChange): Promise<HostAccessEntry> {
    return this.request("PUT", `/api/host-access/${encodeURIComponent(personId)}/${encodeURIComponent(agentId)}`, change);
  }

  /** Takes a folder that is not on the host out of one agent's folder grants. The host owner only. */
  removeMissingFolder(personId: string, agentId: string, folder: MissingFolder): Promise<void> {
    return this.request("DELETE", `/api/host-access/${encodeURIComponent(personId)}/${encodeURIComponent(agentId)}/missing-folders`, folder);
  }

  /** The private places that the host owner allowed for all of their agents that ask. */
  listHostPlaces(): Promise<{ allowed: string[] }> {
    return this.request("GET", "/api/host-places");
  }

  /** Keeps only these places from that list. */
  keepHostPlaces(allowed: string[]): Promise<{ allowed: string[] }> {
    return this.request("PUT", "/api/host-places", { allowed });
  }

  setMcpPersonEnabled(personId: string, enabled: boolean): Promise<{ enabled: boolean }> {
    return this.request("PATCH", `/api/people/${encodeURIComponent(personId)}/mcp`, { enabled });
  }

  createPerson(input: CreatePersonRequest): Promise<CreatePersonResponse> {
    return this.request("POST", "/api/people", input);
  }

  createPersonInvite(personId: string): Promise<CreateInviteResponse> {
    return this.request("POST", `/api/people/${encodeURIComponent(personId)}/invite`);
  }

  /** Sets another person's password and signs them out everywhere. The host owner only. */
  setPersonPassword(personId: string, password: string): Promise<PersonSummary> {
    return this.request("PUT", `/api/people/${encodeURIComponent(personId)}/password`, { password });
  }

  deletePerson(personId: string): Promise<void> {
    return this.request("DELETE", `/api/people/${encodeURIComponent(personId)}`);
  }

  getPreferences(): Promise<UserPreferences> {
    return this.request("GET", "/api/preferences");
  }

  speechSetup(): Promise<SpeechSetup> {
    return this.request("GET", "/api/settings/labs/speech");
  }

  installSpeech(engine: SpeechEngine, device: SpeechDevice): Promise<SpeechSetup> {
    return this.request("POST", "/api/settings/labs/speech/install", { engine, device });
  }

  /** Stops an engine and deletes its files from the host. */
  uninstallSpeech(engine: SpeechEngine): Promise<SpeechSetup> {
    return this.request("POST", "/api/settings/labs/speech/uninstall", { engine });
  }

  /** Starts the speech process for an agent's voice. */
  async checkLocalVoice(voice: LocalSpeechVoice, signal: AbortSignal): Promise<void> {
    await this.voiceRequest(`/api/voice?voice=${encodeURIComponent(voice)}`, signal);
  }

  /** Turns speech into text. The voice picks the speech process, so that a call uses only one. */
  async transcribeVoice(audio: ArrayBuffer, voice: LocalSpeechVoice, signal: AbortSignal): Promise<string> {
    const path = `/api/voice/transcribe?voice=${encodeURIComponent(voice)}`;
    const response = await this.voiceRequest(path, signal, { data: audio, type: "application/octet-stream" });
    const result: unknown = await response.json();
    if (!result || typeof result !== "object" || !("text" in result) || typeof result.text !== "string") {
      throw new SkishesApiError(502, "Skishes did not return a transcript.");
    }
    return result.text;
  }

  /** Reads text aloud in an agent's voice. */
  async synthesizeVoice(text: string, voice: LocalSpeechVoice, signal: AbortSignal): Promise<ArrayBuffer> {
    const path = `/api/voice/speak?voice=${encodeURIComponent(voice)}`;
    const response = await this.voiceRequest(path, signal, { data: text, type: "text/plain" });
    return response.arrayBuffer();
  }

  private async voiceRequest(
    path: string,
    signal: AbortSignal,
    body?: { data: ArrayBuffer | string; type: string },
  ): Promise<Response> {
    const headers: Record<string, string> = { "x-skishes-client": "1" };
    if (this.authToken) headers.authorization = `Bearer ${this.authToken}`;
    if (body) headers["content-type"] = body.type;
    const response = await this.fetchImpl(this.baseUrl + path, {
      method: body ? "POST" : "GET",
      headers,
      body: body?.data,
      cache: "no-store",
      signal,
    });
    if (!response.ok) {
      const error: unknown = await response.json().catch(() => null);
      const detail = error && typeof error === "object" && "error" in error && typeof error.error === "string"
        ? error.error
        : "Local voice is unavailable.";
      throw new SkishesApiError(response.status, detail);
    }
    return response;
  }

  updatePreferences(input: UpdatePreferencesRequest): Promise<UserPreferences> {
    return this.request("PATCH", "/api/preferences", input);
  }

  listAgents(): Promise<AgentSummary[]> {
    return this.request("GET", "/api/agents");
  }

  createAgent(input: AgentInput): Promise<AgentSummary> {
    return this.request("POST", "/api/agents", input);
  }

  /** The person's private space, or null when they have none. It answers while the space is locked. */
  getPrivateSpace(): Promise<PrivateSpaceStatus | null> {
    return this.request("GET", "/api/private-space");
  }

  /** Makes the person's private space, and returns its recovery key, which Skishes shows once. This session has it open. */
  createPrivateSpace(passcode: string): Promise<{ recoveryKey: string; space: PrivateSpaceStatus }> {
    return this.request("POST", "/api/private-space", { passcode });
  }

  /** Moves every Skish out of the private space and removes it, after checking its passcode. */
  removePrivateSpace(passcode: string): Promise<void> {
    return this.request("DELETE", "/api/private-space", { passcode });
  }

  /**
   * Opens the private space in this session, with its passcode or a passkey's PRF output, such as after
   * Touch ID. A wrong passcode fails, and after five the host makes the person wait.
   */
  unlockPrivateSpace(proof: { passcode: string } | { passkey: { credentialId: string; secret: string } }): Promise<PrivateSpaceStatus> {
    return this.request("POST", "/api/private-space/unlock", proof);
  }

  /** Locks the private space in every session. */
  lockPrivateSpace(): Promise<void> {
    return this.request("POST", "/api/private-space/lock");
  }

  /** Changes the private space's passcode, with the current one or its recovery key. */
  changeSpacePasscode(proof: { currentPasscode: string } | { recoveryKey: string }, passcode: string): Promise<PrivateSpaceStatus> {
    return this.request("PUT", "/api/private-space/passcode", { ...proof, passcode });
  }

  /** Makes a new recovery key for the private space, after checking its passcode. The old one stops working. */
  newRecoveryKey(passcode: string): Promise<{ recoveryKey: string; space: PrivateSpaceStatus }> {
    return this.request("POST", "/api/private-space/recovery-key", { passcode });
  }

  /** Adds a passkey that opens the private space, after checking its passcode. */
  addPasskey(input: { passcode: string; credentialId: string; salt: string; secret: string; label: string }): Promise<PrivateSpaceStatus> {
    return this.request("POST", "/api/private-space/passkeys", input);
  }

  removePasskey(credentialId: string): Promise<PrivateSpaceStatus> {
    return this.request("DELETE", `/api/private-space/passkeys/${encodeURIComponent(credentialId)}`);
  }

  /** Creates a Skish in the private space, which this session has to have open. */
  createPrivateAgent(input: AgentInput): Promise<AgentSummary> {
    return this.request("POST", "/api/agents", { ...input, private: true });
  }

  /** What stops a Skish from moving into the private space, and what of it is already shared. */
  getLockCheck(id: string): Promise<LockCheck> {
    return this.request("GET", `/api/agents/${encodeURIComponent(id)}/lock-check`);
  }

  /** Moves a Skish into the private space, which this session has to have open. */
  moveIntoPrivateSpace(id: string): Promise<MoveInResult> {
    return this.request("POST", `/api/agents/${encodeURIComponent(id)}/move-in`);
  }

  /** Moves a Skish out of the private space. Its data goes back into skishes.db as plain text. */
  moveOutOfPrivateSpace(id: string): Promise<AgentSummary> {
    return this.request("POST", `/api/agents/${encodeURIComponent(id)}/move-out`);
  }

  /** Says whether this page is visible, and whether the person is using the private space, so that unlocks end when idle. */
  reportUnlockPresence(pageId: string, visible: boolean, inPrivateSpace: boolean): Promise<void> {
    return this.request("POST", "/api/private-space/presence", { pageId, visible, inPrivateSpace });
  }

  updateAgent(id: string, input: Partial<AgentInput>): Promise<AgentSummary> {
    return this.request("PATCH", `/api/agents/${encodeURIComponent(id)}`, input);
  }

  deleteAgent(id: string): Promise<void> {
    return this.request("DELETE", `/api/agents/${encodeURIComponent(id)}`);
  }

  scheduledRuns(id: string): Promise<ScheduledRun[]> {
    return this.request("GET", `/api/tasks/${encodeURIComponent(id)}/runs`);
  }

  listScheduledTasks(agentId: string): Promise<ScheduledTask[]> {
    return this.request("GET", `/api/agents/${encodeURIComponent(agentId)}/tasks`);
  }

  createScheduledTask(agentId: string, input: CreateScheduledTaskRequest): Promise<ScheduledTask> {
    return this.request("POST", `/api/agents/${encodeURIComponent(agentId)}/tasks`, input);
  }

  updateScheduledTask(id: string, input: UpdateScheduledTaskRequest): Promise<ScheduledTask> {
    return this.request("PATCH", `/api/tasks/${encodeURIComponent(id)}`, input);
  }

  deleteScheduledTask(id: string): Promise<void> {
    return this.request("DELETE", `/api/tasks/${encodeURIComponent(id)}`);
  }

  runScheduledTask(id: string): Promise<RunScheduledTaskResponse> {
    return this.request("POST", `/api/tasks/${encodeURIComponent(id)}/run`);
  }

  listConnections(agentId: string): Promise<ConnectionSummary[]> {
    return this.request("GET", `/api/agents/${encodeURIComponent(agentId)}/connections`);
  }

  createConnection(agentId: string, input: CreateConnectionRequest): Promise<ConnectionSummary> {
    return this.request("POST", `/api/agents/${encodeURIComponent(agentId)}/connections`, input);
  }

  updateConnection(id: string, input: UpdateConnectionRequest): Promise<ConnectionSummary> {
    return this.request("PATCH", `/api/connections/${encodeURIComponent(id)}`, input);
  }

  /** Forgets the linked account and makes a new one-time link code. */
  relinkConnection(id: string): Promise<ConnectionSummary> {
    return this.request("POST", `/api/connections/${encodeURIComponent(id)}/relink`);
  }

  deleteConnection(id: string): Promise<void> {
    return this.request("DELETE", `/api/connections/${encodeURIComponent(id)}`);
  }

  listSkills(): Promise<SkillSummary[]> {
    return this.request("GET", "/api/skills");
  }

  getSkill(name: string): Promise<SkillDetail> {
    return this.request("GET", `/api/skills/${encodeURIComponent(name)}`);
  }

  /** Makes a skill from SKILL.md text. The name comes from its frontmatter. */
  createSkill(input: SaveSkillRequest): Promise<SkillDetail> {
    return this.request("POST", "/api/skills", input);
  }

  /** Replaces a skill's SKILL.md. The name in its frontmatter must stay the same. */
  saveSkill(name: string, input: SaveSkillRequest): Promise<SkillDetail> {
    return this.request("PUT", `/api/skills/${encodeURIComponent(name)}`, input);
  }

  /** Moves a skill to the host's trash, and turns it off for every agent. */
  deleteSkill(name: string): Promise<void> {
    return this.request("DELETE", `/api/skills/${encodeURIComponent(name)}`);
  }

  /**
   * Sends a folder's files or a single SKILL.md to be checked and scanned. Each file's path is
   * relative to the picked folder, such as "meal-plan/SKILL.md". Install the preview with
   * installSkill.
   */
  async importSkill(files: readonly { path: string; file: Blob }[]): Promise<SkillPreviewResult> {
    const form = new FormData();
    for (const { path, file } of files) {
      form.append("file", file, path.split("/").pop() || "file");
      form.append("path", path);
    }
    return this.request("POST", "/api/skills/import", form);
  }

  /**
   * Fetches a skill from a GitHub, skills.sh, ClawHub, /.well-known/skills/, or SKILL.md address,
   * and scans it. Returns the skills to pick from when the address holds several.
   */
  previewSkillInstall(source: string): Promise<SkillPreviewResult> {
    return this.request("POST", "/api/skills/install/preview", { source });
  }

  /** Installs a previewed skill. */
  installSkill(input: InstallSkillRequest): Promise<SkillDetail> {
    return this.request("POST", "/api/skills/install", input);
  }

  /** Searches skills.sh and ClawHub. */
  searchSkillRegistries(query: string): Promise<SkillSearchResponse> {
    return this.request("GET", `/api/skills/registry?q=${encodeURIComponent(query)}`);
  }

  /** The person's memory settings, which all of their agents share, such as the About you limit. */
  getMemorySettings(): Promise<PersonMemorySettings> {
    return this.request("GET", "/api/memory/settings");
  }

  updateMemorySettings(input: Partial<PersonMemorySettings>): Promise<PersonMemorySettings> {
    return this.request("PATCH", "/api/memory/settings", input);
  }

  /** The person's About you block, which all of their agents share. */
  getProfileMemory(): Promise<PersonProfileSnapshot> {
    return this.request("GET", "/api/memory/profile");
  }

  /** Adds an About you entry for all of the person's agents. */
  createProfileMemory(text: string): Promise<MemoryEntry> {
    return this.request("POST", "/api/memory/profile", { text });
  }

  getAgentMemory(agentId: string): Promise<AgentMemorySnapshot> {
    return this.request("GET", `/api/agents/${encodeURIComponent(agentId)}/memories`);
  }

  createMemory(agentId: string, input: CreateMemoryRequest): Promise<MemoryEntry> {
    return this.request("POST", `/api/agents/${encodeURIComponent(agentId)}/memories`, input);
  }

  updateMemory(id: string, input: UpdateMemoryRequest): Promise<MemoryEntry> {
    return this.request("PATCH", `/api/memories/${encodeURIComponent(id)}`, input);
  }

  deleteMemory(id: string): Promise<void> {
    return this.request("DELETE", `/api/memories/${encodeURIComponent(id)}`);
  }

  approveMemory(id: string, input?: ApproveMemoryRequest): Promise<MemoryEntry | null> {
    return this.request("POST", `/api/memories/${encodeURIComponent(id)}/approve`, input ?? {});
  }

  rejectMemory(id: string): Promise<void> {
    return this.request("POST", `/api/memories/${encodeURIComponent(id)}/reject`);
  }

  getAgentArtifacts(agentId: string): Promise<AgentArtifactsResponse> {
    return this.request("GET", `/api/agents/${encodeURIComponent(agentId)}/artifacts`);
  }

  /** Lists one folder of an agent's workspace. `path` is relative to the workspace, and "" is its root. */
  listWorkspace(agentId: string, path = "", options: { hidden?: boolean } = {}): Promise<WorkspaceListing> {
    return this.request("GET", `${workspacePath(agentId, "entries")}?${workspaceQuery({ path, hidden: options.hidden })}`);
  }

  /** Finds messages in the signed-in person's threads, newest first. The last word may be partly typed. */
  searchMessages(query: string, options: { limit?: number } = {}): Promise<MessageSearchResult> {
    const params = new URLSearchParams({ q: query });
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    return this.request("GET", `/api/search/messages?${params}`);
  }

  /** Finds files and folders anywhere in an agent's workspace whose names contain `query`. */
  searchWorkspace(agentId: string, query: string, options: { hidden?: boolean } = {}): Promise<WorkspaceSearchResult> {
    return this.request("GET", `${workspacePath(agentId, "search")}?${workspaceQuery({ q: query, hidden: options.hidden })}`);
  }

  /** Reads a workspace file as text. */
  async readWorkspaceText(agentId: string, path: string): Promise<string> {
    const headers: Record<string, string> = {};
    if (this.authToken) headers.authorization = `Bearer ${this.authToken}`;
    const res = await this.fetchImpl(`${this.baseUrl}${workspacePath(agentId)}?${workspaceQuery({ path, download: true })}`, { headers });
    if (!res.ok) {
      const payload = (await res.json().catch(() => null)) as ApiErrorBody | null;
      throw new SkishesApiError(res.status, payload?.error ?? `Request failed (${res.status}).`);
    }
    return res.text();
  }

  deleteWorkspaceFile(agentId: string, path: string): Promise<void> {
    return this.request(
      "DELETE",
      `/api/agents/${encodeURIComponent(agentId)}/workspace?path=${encodeURIComponent(path)}`,
    );
  }

  listApps(agentId: string): Promise<AppSummary[]> {
    return this.request("GET", `/api/agents/${encodeURIComponent(agentId)}/apps`);
  }

  renameApp(agentId: string, slug: string, input: RenameAppRequest): Promise<AppSummary> {
    return this.request("PATCH", appPath(agentId, slug), input);
  }

  deleteApp(agentId: string, slug: string): Promise<void> {
    return this.request("DELETE", appPath(agentId, slug));
  }

  listAppVersions(agentId: string, slug: string): Promise<AppVersion[]> {
    return this.request("GET", `${appPath(agentId, slug)}/versions`);
  }

  restoreAppVersion(agentId: string, slug: string, version: number): Promise<AppSummary> {
    return this.request("POST", `${appPath(agentId, slug)}/versions/${version}/restore`);
  }

  getAppSource(agentId: string, slug: string): Promise<AppSource> {
    return this.request("GET", `${appPath(agentId, slug)}/source`);
  }

  /** Saves the person's edit of an app's page. A 409 means the agent changed the page after `baseVersion`. */
  saveAppSource(agentId: string, slug: string, input: SaveAppSourceRequest): Promise<AppSummary> {
    return this.request("PUT", `${appPath(agentId, slug)}/source`, input);
  }

  /** Makes a personal app on the thread's agent from an HTML attachment. */
  keepAttachmentAsApp(attachmentId: string): Promise<AppSummary> {
    return this.request("POST", `/api/attachments/${encodeURIComponent(attachmentId)}/keep-as-app`);
  }

  /** The collections of an app's records, with how many records each one holds. */
  listAppRecordCollections(agentId: string, slug: string): Promise<AppRecordCollection[]> {
    return this.request("GET", `${appPath(agentId, slug)}/records`);
  }

  /** The records of one collection, oldest first. */
  listAppRecords(agentId: string, slug: string, collection: string): Promise<AppRecord[]> {
    return this.request("GET", recordPath(agentId, slug, collection));
  }

  /** Writes a whole record. Without an ID, Skishes makes a new record with its own ID. */
  putAppRecord(agentId: string, slug: string, collection: string, input: PutAppRecordRequest, id?: string): Promise<AppRecord> {
    return id === undefined
      ? this.request("POST", recordPath(agentId, slug, collection), input)
      : this.request("PUT", recordPath(agentId, slug, collection, id), input);
  }

  deleteAppRecord(agentId: string, slug: string, collection: string, id: string): Promise<void> {
    return this.request("DELETE", recordPath(agentId, slug, collection, id));
  }

  /** What the person lets an app's page reach. */
  getAppPermissions(agentId: string, slug: string): Promise<Required<AppPermissions>> {
    return this.request("GET", `${appPath(agentId, slug)}/permissions`);
  }

  /** Replaces what an app's page may reach. A list that is left out becomes empty. */
  setAppPermissions(agentId: string, slug: string, input: AppPermissions): Promise<Required<AppPermissions>> {
    return this.request("PUT", `${appPath(agentId, slug)}/permissions`, input);
  }

  /** Runs an MCP tool for an app's page, when the person allowed it for that page. */
  callAppMcp(agentId: string, slug: string, input: AppMcpCallRequest): Promise<AppMcpCallResult> {
    return this.request("POST", `${appPath(agentId, slug)}/mcp`, input);
  }

  /** The address of an app's sandboxed page: the current file, or one saved version. */
  appUrl(agentId: string, slug: string, version?: number): string {
    return this.baseUrl + appPath(agentId, slug) + (version === undefined ? "" : `/versions/${version}`);
  }

  listSecrets(): Promise<SecretSummary[]> {
    return this.request("GET", "/api/secrets");
  }

  setSecret(input: SetSecretRequest): Promise<SecretSummary> {
    return this.request("PUT", "/api/secrets", input);
  }

  deleteSecret(key: string): Promise<void> {
    return this.request("DELETE", `/api/secrets/${encodeURIComponent(key)}`);
  }

  approvePendingRequest(id: string, input?: PendingRequestDecisionInput): Promise<PendingRequest> {
    return this.request("POST", `/api/requests/${encodeURIComponent(id)}/approve`, input ?? {});
  }

  rejectPendingRequest(id: string, input?: PendingRequestDecisionInput): Promise<PendingRequest> {
    return this.request("POST", `/api/requests/${encodeURIComponent(id)}/reject`, input ?? {});
  }

  submitSecretRequest(id: string, input: SubmitSecretRequestInput): Promise<PendingRequest> {
    return this.request("POST", `/api/requests/${encodeURIComponent(id)}/submit`, input);
  }

  answerQuestions(id: string, input: AnswerQuestionsInput): Promise<PendingRequest> {
    return this.request("POST", `/api/requests/${encodeURIComponent(id)}/answer`, input);
  }

  cancelPendingRequest(id: string, input?: PendingRequestDecisionInput): Promise<PendingRequest> {
    return this.request("POST", `/api/requests/${encodeURIComponent(id)}/cancel`, input ?? {});
  }

  getIntegrations(): Promise<IntegrationsSummary> {
    return this.request("GET", "/api/integrations");
  }

  mcpSettings(): Promise<McpSettings> {
    return this.request("GET", "/api/integrations/mcp");
  }

  setMcpHostEnabled(enabled: boolean): Promise<McpSettings> {
    return this.request("PATCH", "/api/integrations/mcp", { enabled });
  }

  /** Changes the host owner's MCP settings. Fields left out keep their values. */
  updateMcpHostSettings(patch: { enabled?: boolean; localAllowed?: boolean; commandsAllowed?: boolean }): Promise<McpSettings> {
    return this.request("PATCH", "/api/integrations/mcp", patch);
  }

  connectMcp(input: ConnectMcpInput): Promise<McpConnectResult> {
    return this.request("POST", "/api/integrations/mcp", input);
  }

  signInToMcp(id: string): Promise<{ signInUrl: string }> {
    return this.request("POST", `/api/integrations/mcp/${encodeURIComponent(id)}/sign-in`);
  }

  refreshMcpConnection(id: string): Promise<McpConnectionSummary> {
    return this.request("POST", `/api/integrations/mcp/${encodeURIComponent(id)}/refresh`);
  }

  disconnectMcp(id: string): Promise<void> {
    return this.request("DELETE", `/api/integrations/mcp/${encodeURIComponent(id)}`);
  }

  mcpGrants(agentId: string): Promise<McpGrant[]> {
    return this.request("GET", `/api/agents/${encodeURIComponent(agentId)}/mcp`);
  }

  /** Without `alwaysAllowed`, the tools that stay granted keep whether they ask first. */
  setMcpGrants(agentId: string, connectionId: string, tools: string[], alwaysAllowed?: string[]): Promise<McpGrant[]> {
    return this.request("PUT", `/api/agents/${encodeURIComponent(agentId)}/mcp/${encodeURIComponent(connectionId)}`,
      alwaysAllowed ? { tools, alwaysAllowed } : { tools });
  }

  // The Google routes keep their /gmail/ paths, because live installs registered the callback URL.
  saveGoogleCredentials(input: SaveGoogleCredentialsRequest): Promise<GoogleIntegrationStatus> {
    return this.request("PUT", "/api/plugins/gmail/credentials", input);
  }

  startGoogleConnect(services: GoogleServiceId[] = ["gmail"]): Promise<StartGoogleConnectResponse> {
    const body: StartGoogleConnectRequest = { services };
    return this.request("POST", "/api/plugins/gmail/connect", body);
  }

  disconnectGoogle(clearCredentials = false): Promise<GoogleIntegrationStatus> {
    const query = clearCredentials ? "?clearCredentials=1" : "";
    return this.request("POST", `/api/plugins/gmail/disconnect${query}`);
  }

  listModels(harness: string): Promise<ModelInfo[]> {
    return this.request("GET", `/api/harnesses/${encodeURIComponent(harness)}/models`);
  }

  /** The plan usage of a subscription provider, or null when the provider reports none. */
  usage(harness: string, options: { fresh?: boolean } = {}): Promise<ProviderUsage | null> {
    const query = options.fresh ? "?fresh=1" : "";
    return this.request("GET", `/api/harnesses/${encodeURIComponent(harness)}/usage${query}`);
  }

  startLogin(harness: string): Promise<LoginStart> {
    return this.request("POST", `/api/harnesses/${encodeURIComponent(harness)}/login`);
  }

  /** Finishes a sign-in that `startLogin` returned with `pasteCode`. */
  finishLogin(harness: string, code: string): Promise<void> {
    return this.request("POST", `/api/harnesses/${encodeURIComponent(harness)}/login/code`, { code });
  }

  listThreads(): Promise<ThreadSummary[]> {
    return this.request("GET", "/api/threads");
  }

  createThread(input: CreateThreadRequest = {}): Promise<ThreadSummary> {
    return this.request("POST", "/api/threads", input);
  }

  /** The agent's feed, which the host creates the first time that it is asked for. */
  getFeed(agentId: string): Promise<ThreadDetail> {
    return this.request("GET", `/api/agents/${encodeURIComponent(agentId)}/feed`);
  }

  clearFeed(agentId: string): Promise<void> {
    return this.request("POST", `/api/agents/${encodeURIComponent(agentId)}/feed/clear`);
  }

  /**
   * Compacts the feed now: Skishes writes a summary, and the next message starts a fresh session
   * from it. Resolves with the summary card when it is posted.
   */
  compactThread(id: string): Promise<Message> {
    return this.request("POST", `/api/threads/${encodeURIComponent(id)}/compact`);
  }

  /** A thread with its newest page of messages. `listMessages` fetches the pages before it. */
  getThread(id: string): Promise<ThreadDetail> {
    return this.request("GET", `/api/threads/${encodeURIComponent(id)}`);
  }

  /**
   * One page of a thread's messages: the newest ones, or the ones before the message `before`.
   * With `through`, the page reaches back to that message, however far it is.
   */
  listMessages(threadId: string, options: { before?: string; through?: string; limit?: number } = {}): Promise<MessagePage> {
    const query = new URLSearchParams();
    if (options.before !== undefined) query.set("before", options.before);
    if (options.through !== undefined) query.set("through", options.through);
    if (options.limit !== undefined) query.set("limit", String(options.limit));
    const search = query.toString();
    return this.request("GET", `/api/threads/${encodeURIComponent(threadId)}/messages${search ? `?${search}` : ""}`);
  }

  /** Starts a conversation with several agents. Two agents open the one that they share. */
  createGroup(input: CreateGroupRequest): Promise<ThreadSummary> {
    return this.request("POST", "/api/groups", input);
  }

  /** Lets the agents of a paused conversation go on without a message from the person. */
  continueGroup(id: string): Promise<ThreadSummary> {
    return this.request("POST", `/api/threads/${encodeURIComponent(id)}/continue`);
  }

  updateThread(id: string, input: UpdateThreadRequest): Promise<ThreadSummary> {
    return this.request("PATCH", `/api/threads/${encodeURIComponent(id)}`, input);
  }

  /** Records that the person has read everything in a thread so far. */
  markThreadRead(id: string): Promise<void> {
    return this.request("POST", `/api/threads/${encodeURIComponent(id)}/read`);
  }

  deleteThread(id: string): Promise<void> {
    return this.request("DELETE", `/api/threads/${encodeURIComponent(id)}`);
  }

  sendMessage(threadId: string, text: string, attachmentIds?: string[]): Promise<SendMessageResponse> {
    return this.request("POST", `/api/threads/${encodeURIComponent(threadId)}/messages`, {
      text,
      ...(attachmentIds?.length ? { attachmentIds } : {}),
    });
  }

  /**
   * Sends a message that may arrive while the agent is still answering. An idle thread starts a
   * turn at once. A running one keeps the message as a follow-up that steers the answer or waits.
   * With `workItOut`, the message is a goal that a group works out without the person.
   */
  sendFollowUp(
    threadId: string,
    text: string,
    mode: FollowUpMode,
    attachmentIds?: string[],
    workItOut = false,
  ): Promise<SendFollowUpResponse> {
    return this.request("POST", `/api/threads/${encodeURIComponent(threadId)}/messages`, {
      text,
      followUp: mode,
      ...(attachmentIds?.length ? { attachmentIds } : {}),
      ...(workItOut ? { workItOut } : {}),
    });
  }

  /** Changes whether a pending follow-up steers the running answer or waits for it to end. */
  updateFollowUp(threadId: string, followUpId: string, mode: FollowUpMode): Promise<PendingFollowUp> {
    return this.request("PATCH", `/api/threads/${encodeURIComponent(threadId)}/follow-ups/${encodeURIComponent(followUpId)}`, { mode });
  }

  /** Takes back a pending follow-up before the agent receives it. */
  removeFollowUp(threadId: string, followUpId: string): Promise<void> {
    return this.request("DELETE", `/api/threads/${encodeURIComponent(threadId)}/follow-ups/${encodeURIComponent(followUpId)}`);
  }

  sendVoiceMessage(threadId: string, input: { text: string; voiceCallId: string }): Promise<SendMessageResponse> {
    return this.request("POST", `/api/threads/${encodeURIComponent(threadId)}/messages`, input);
  }

  getVoiceTranscript(threadId: string, callId: string): Promise<Message[]> {
    return this.request("GET", `/api/threads/${encodeURIComponent(threadId)}/voice-calls/${encodeURIComponent(callId)}`);
  }

  /** Adds one of the person's reactions to one of the agent's answers, or removes it. */
  setReaction(threadId: string, messageId: string, emoji: string, on: boolean): Promise<Message> {
    return this.request(
      "PUT",
      `/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}/reactions`,
      { emoji, on },
    );
  }

  /** The custom emoji that everyone on this host shares, in the order of their names. */
  listEmoji(): Promise<CustomEmoji[]> {
    return this.request("GET", "/api/emoji");
  }

  async addEmoji(input: { name: string; description: string; image: Blob }): Promise<CustomEmoji> {
    const form = new FormData();
    form.append("file", input.image, "emoji");
    form.append("name", input.name);
    form.append("description", input.description);
    return this.request("POST", "/api/emoji", form);
  }

  /** Changes what a custom emoji means. Its name and picture stay. */
  describeEmoji(name: string, description: string): Promise<CustomEmoji> {
    return this.request("PATCH", `/api/emoji/${encodeURIComponent(name)}`, { description });
  }

  /** Deletes a custom emoji. Messages that have it show its name instead. */
  deleteEmoji(name: string): Promise<void> {
    return this.request("DELETE", `/api/emoji/${encodeURIComponent(name)}`);
  }

  /** Starts the group that an answer suggests, or turns it down. Returns the answer with the suggestion as it is now. */
  answerGroupSuggestion(threadId: string, messageId: string, start: boolean): Promise<Message> {
    return this.request(
      "POST",
      `/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}/group-suggestion`,
      { start },
    );
  }

  /** Cancels the check-in that an answer planned, or brings it back. Returns the answer with the check-in as it is now. */
  setCheckIn(threadId: string, messageId: string, active: boolean): Promise<Message> {
    return this.request(
      "POST",
      `/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}/check-in`,
      { active },
    );
  }

  /**
   * Uploads a file to a thread (pending for the next message) or directly onto an existing message.
   */
  async uploadAttachment(
    threadId: string,
    file: Blob,
    name: string,
    messageId?: string,
  ): Promise<Attachment> {
    const form = new FormData();
    form.append("file", file, name);
    const path = messageId
      ? `/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}/attachments`
      : `/api/threads/${encodeURIComponent(threadId)}/attachments`;
    return this.request("POST", path, form);
  }

  /** Uploads a picture for an agent's avatar and makes it the agent's avatar. */
  async uploadAgentAvatar(agentId: string, image: Blob, name = "avatar.png"): Promise<AgentSummary> {
    const form = new FormData();
    form.append("file", image, name);
    return this.request("POST", `/api/agents/${encodeURIComponent(agentId)}/avatar`, form);
  }

  /** The path of an agent's uploaded picture. The version keeps caches correct. */
  agentAvatarPath(agentId: string, version: number): string {
    return `/api/agents/${encodeURIComponent(agentId)}/avatar?v=${version}`;
  }

  /** Asks the agent to go on after its latest answer failed, without a new message from the person. */
  retryAnswer(threadId: string, messageId: string): Promise<SendMessageResponse> {
    return this.request("POST", `/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}/retry`);
  }

  interrupt(threadId: string): Promise<void> {
    return this.request("POST", `/api/threads/${encodeURIComponent(threadId)}/interrupt`);
  }

  pushStatus(): Promise<PushStatus> {
    return this.request("GET", "/api/push/status");
  }

  subscribePush(input: SubscribePushRequest): Promise<PushSubscriptionSummary> {
    return this.request("POST", "/api/push/subscriptions", input);
  }

  /** Continues notifications on a device that this person added before, once they signed in on it again. */
  resumePush(endpoint: string): Promise<void> {
    return this.request("POST", "/api/push/resume", { endpoint });
  }

  unsubscribePush(input: UnsubscribePushRequest): Promise<void> {
    return this.request("DELETE", "/api/push/subscriptions", input);
  }

  updatePushPreferences(patch: Partial<PushPreferences>): Promise<PushPreferences> {
    return this.request("PATCH", "/api/push/preferences", patch);
  }

  testPush(): Promise<TestPushResponse> {
    return this.request("POST", "/api/push/test");
  }

  reportPushPresence(clientId: string, threadId: string | null): Promise<void> {
    return this.request("POST", "/api/push/presence", { clientId, threadId });
  }

  /**
   * Streams host events until the connection closes or `signal` aborts.
   * The first event on every connection is `{ type: "ready" }`.
   */
  async *events(signal?: AbortSignal, expectedSession?: string): AsyncGenerator<StreamEvent> {
    const res = await this.fetchImpl(this.baseUrl + "/api/events", {
      headers: {
        accept: "text/event-stream",
        ...(expectedSession ? { "x-skishes-session": expectedSession } : {}),
        ...(this.authToken ? { authorization: `Bearer ${this.authToken}` } : {}),
      },
      signal,
    });
    if (!res.ok || !res.body) {
      throw new SkishesApiError(res.status, `Could not open the event stream (${res.status}).`);
    }
    const reader = res.body.getReader();
    const parser = new SseParser();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        for (const data of parser.push(value)) {
          yield JSON.parse(data) as StreamEvent;
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { "x-skishes-client": "1" };
    if (this.authToken) headers.authorization = `Bearer ${this.authToken}`;
    // A FormData body is an upload, and fetch sets its multipart content type.
    const form = body instanceof FormData;
    if (body !== undefined && !form) headers["content-type"] = "application/json";
    const res = await this.fetchImpl(this.baseUrl + path, {
      method,
      headers,
      body: body === undefined || form ? body : JSON.stringify(body),
    });
    if (!res.ok) {
      const payload = (await res.json().catch(() => null)) as ApiErrorBody | null;
      throw new SkishesApiError(res.status, payload?.error ?? `Request failed (${res.status}).`);
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }
}

function workspacePath(agentId: string, child?: "entries" | "search"): string {
  return `/api/agents/${encodeURIComponent(agentId)}/workspace${child ? `/${child}` : ""}`;
}

function workspaceQuery(values: { path?: string; q?: string; hidden?: boolean; download?: boolean }): string {
  const params = new URLSearchParams();
  if (values.path !== undefined) params.set("path", values.path);
  if (values.q !== undefined) params.set("q", values.q);
  if (values.hidden) params.set("hidden", "1");
  if (values.download) params.set("download", "1");
  return params.toString();
}

function appPath(agentId: string, slug: string): string {
  return `/api/agents/${encodeURIComponent(agentId)}/apps/${encodeURIComponent(slug)}`;
}

function recordPath(agentId: string, slug: string, collection: string, id?: string): string {
  const path = `${appPath(agentId, slug)}/records/${encodeURIComponent(collection)}`;
  return id === undefined ? path : `${path}/${encodeURIComponent(id)}`;
}

/** Collects the `data:` payload of each server-sent event from raw byte chunks. */
export class SseParser {
  private buffer = "";
  private heldReturn = "";
  private readonly decoder = new TextDecoder();

  push(chunk: Uint8Array): string[] {
    let text = this.heldReturn + this.decoder.decode(chunk, { stream: true });
    // A chunk can end between the two characters of a line ending, so a last "\r" waits for the next chunk.
    this.heldReturn = text.endsWith("\r") ? "\r" : "";
    if (this.heldReturn) text = text.slice(0, -1);
    this.buffer += text.replaceAll("\r\n", "\n");
    const out: string[] = [];
    let end: number;
    while ((end = this.buffer.indexOf("\n\n")) >= 0) {
      const block = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 2);
      const data = block
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n");
      if (data) out.push(data);
    }
    return out;
  }
}
