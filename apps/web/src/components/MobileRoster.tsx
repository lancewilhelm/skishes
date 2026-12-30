import type { AgentSummary, ThreadSummary } from "@skishes/protocol";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useFoldedAgents } from "../folded-agents.ts";
import { useDismiss, useLongPress, useNow } from "../hooks.ts";
import {
  allAppsList,
  type HomeSurface,
  initialMobileSurface,
  readMobileHistoryState,
  rosterAttentionCount,
  type RosterRow,
  rosterRows,
  runningLabel,
} from "../mobile.ts";
import { useMessageSearch } from "../message-search.ts";
import { hostMessageResults, localSearchResults, matchParts, messageResultLine, threadResultLine } from "../search.ts";
import { activeTimeLabel, formatThreadAge, isAgentRow, membersOf, rowId, rowName, sidebarModel, threadDot, threadTimeLabel, withoutHidden } from "../sidebar.ts";
import {
  loadAllApps,
  logoutAccount,
  openAgent,
  openMessage,
  openGroup,
  openRoot,
  openSettings,
  openThread,
  openYou,
  useAuth,
  useStore,
} from "../store.ts";
import { personInitial } from "../person.ts";
import { YouHeaderActions } from "./YouHeaderActions.tsx";
import { AgentActions } from "./AgentActions.tsx";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { Icon, RowTime, StatusDotMark, useActivityScope } from "./Icon.tsx";
import { SearchField } from "./SearchField.tsx";
import { type AppReturn, MobileAgentSurface } from "./MobileAgent.tsx";
import { PageThumbnail } from "./PageThumbnail.tsx";
import { NewChatMenu } from "./NewChatMenu.tsx";
import { LockScreen } from "./LockScreen.tsx";
import { EmptyPrivateSpace, LeaveButton, PrivateSpaceButton, usePrivateSpaceOpen, useShownAgents } from "./PrivateSpace.tsx";
import { SpaceLockSettings } from "./SpaceLockSettings.tsx";
import { FoldThreads } from "./FoldThreads.tsx";
import { ThreadActions } from "./ThreadActions.tsx";
import { GroupMark, ThreadMark } from "./ThreadMark.tsx";
import { Highlight } from "./Highlight.tsx";
import { PageSearchIcon } from "./SearchDialog.tsx";
import { EmptyState, Loading } from "./EmptyState.tsx";

const ROSTER: HomeSurface = { kind: "roster" };
const APPS: HomeSurface = { kind: "apps" };

type OpenApp = (agentId: string, slug: string) => void;

/**
 * Skishes on a phone. The roster, All pages, and Search share the root address, and each of an
 * agent's pages has its own, so the browser's back gesture moves between them.
 */
export function MobileApp({ notices, page }: { notices: ReactNode; page: ReactNode }) {
  // The store notifies after every change of address, including the browser's back and forward.
  const path = useStore(() => location.pathname);
  const [home, setHome] = useState<HomeSurface>(ROSTER);
  const threads = useStore((s) => s.threads);
  const { agents, shown, inside } = useShownAgents();
  // Going into the private space or out of it, also when it locks itself, drops a search and its words.
  const [wasInside, setWasInside] = useState(inside);
  if (wasInside !== inside) {
    setWasInside(inside);
    setHome(ROSTER);
  }
  const currentAgentId = useStore((s) => s.view.agentId);
  const pinnedAgents = useStore((s) => s.preferences.pinnedAgents);
  const model = sidebarModel(withoutHidden(threads, agents, shown), shown, currentAgentId, pinnedAgents);
  const rows = rosterRows([...model.agents, ...model.groups], threads);
  const historyState = readMobileHistoryState(history.state);

  const returnToHome = (next: HomeSurface, useHistoryBack: boolean) => {
    setHome(next);
    if (useHistoryBack) history.back();
    else openRoot();
  };
  const openApp: OpenApp = (agentId, slug) => {
    openAgent(
      agentId,
      { kind: "app", slug },
      { historyState: { skishesFromRoot: true, skishesAppOrigin: home.kind === "search" ? "search" : "apps" } },
    );
  };

  if (initialMobileSurface(path).kind === "you") {
    return (
      <div className="main mobile-agent page-you">
        <header className="mobile-head">
          <button
            type="button"
            className="icon-button mobile-icon-button"
            aria-label="Back to Skishes"
            onClick={() => returnToHome(ROSTER, Boolean(historyState.skishesFromRoot))}
          >
            <Icon name="back" size={22} />
          </button>
          <div className="mobile-title"><h1>You</h1></div>
          <YouHeaderActions iconOnly />
        </header>
        <div className="main-body">
          {notices}
          {page}
        </div>
      </div>
    );
  }

  if (initialMobileSurface(path).kind === "agent") {
    const origin = historyState.skishesAppOrigin;
    const appReturn: AppReturn | null = origin
      ? {
          label: origin === "search" ? "Back to search" : "Back to all pages",
          go: () =>
            returnToHome(
              origin === "search" ? (home.kind === "search" ? home : { kind: "search", query: "" }) : APPS,
              Boolean(historyState.skishesFromRoot),
            ),
        }
      : null;
    return (
      <MobileAgentSurface
        notices={notices}
        page={page}
        attention={rosterAttentionCount(rows, currentAgentId)}
        onRoster={() => returnToHome(ROSTER, Boolean(historyState.skishesFromRoot))}
        appReturn={appReturn}
      />
    );
  }

  return <MobileHome surface={home} rows={rows} notices={notices} onChange={setHome} onOpenApp={openApp} />;
}

function MobileHome({
  surface,
  rows,
  notices,
  onChange,
  onOpenApp,
}: {
  surface: HomeSurface;
  rows: RosterRow[];
  notices: ReactNode;
  onChange: (surface: HomeSurface) => void;
  onOpenApp: OpenApp;
}) {
  const agents = useStore((s) => s.agents);
  const { inside } = useShownAgents();
  const input = useRef<HTMLInputElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const searching = surface.kind === "search";

  useEffect(() => {
    if (surface.kind !== "roster") void loadAllApps();
  }, [surface.kind, agents]);

  // The field has to exist and take the cursor inside the tap, or iOS does not open its keyboard.
  const openSearch = () => {
    flushSync(() => onChange({ kind: "search", query: "" }));
    input.current?.focus();
  };

  return (
    <div className={`mobile-home ${surface.kind}`}>
      <div className="mobile-scroll" key={surface.kind}>
        {notices}
        {surface.kind === "roster" ? (
          <Roster rows={rows} />
        ) : surface.kind === "apps" ? (
          <AllApps onOpenApp={onOpenApp} />
        ) : (
          <SearchResults query={surface.query} onOpenApp={onOpenApp} />
        )}
      </div>
      <div className="mobile-fade top" aria-hidden="true" />
      {searching ? (
        <div className="mobile-top mobile-search" role="search">
          <SearchField
            ref={input}
            aria-label="Search"
            placeholder="Search"
            enterKeyHint="search"
            value={surface.query}
            onChange={(query) => onChange({ kind: "search", query })}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              flushSync(() => onChange(ROSTER));
              searchButton.current?.focus();
            }}
          />
          {/* The lock is the way out of the private space, so it stays while the field covers the bar. */}
          {inside && <LeaveButton phone />}
          <button type="button" className="icon-button mobile-icon-button" aria-label="Close search" onClick={() => onChange(ROSTER)}>
            <Icon name="close" size={18} />
          </button>
        </div>
      ) : (
        <div className="mobile-top">
          <AccountMenu />
          <button type="button" ref={searchButton} className="icon-button mobile-icon-button" aria-label="Search" onClick={openSearch}>
            <Icon name="search" size={20} />
          </button>
          <button
            type="button"
            className="icon-button mobile-icon-button"
            aria-label="All pages"
            aria-pressed={surface.kind === "apps"}
            onClick={() => onChange(surface.kind === "apps" ? ROSTER : APPS)}
          >
            <Icon name="app" size={20} />
          </button>
          <PrivateSpaceButton phone />
          <NewChatMenu className="icon-button mobile-icon-button" iconSize={20} />
        </div>
      )}
    </div>
  );
}

function Roster({ rows }: { rows: RosterRow[] }) {
  const now = useNow(rows.some((row) => row.running) ? 1000 : 30_000);
  const [folded, toggleFolded] = useFoldedAgents();
  const agentRows = rows.filter(isAgentRow);
  const pinnedIds = agentRows.filter((row) => row.pinned).map((row) => row.agent.id);
  // One line follows the pinned agents, and one comes before the conversations that agents share.
  const startsGroup = (index: number) => index > 0 && (index === pinnedIds.length || index === agentRows.length);
  const { inside } = useShownAgents();
  const spaceOpen = usePrivateSpaceOpen();
  if (inside && !spaceOpen) return <LockScreen />;
  return (
    <nav className="roster" aria-label={inside ? "Private Skishes" : "Skishes"}>
      {inside && rows.length === 0 && <EmptyPrivateSpace />}
      {rows.map((row, index) => (
        <Fragment key={rowId(row)}>
          {startsGroup(index) && <div className="roster-divider" role="separator" />}
          <RosterItem
            row={row}
            pinnedIds={pinnedIds}
            now={now}
            folded={folded.has(rowId(row))}
            onToggleFolded={() => toggleFolded(rowId(row))}
          />
          {isAgentRow(row) && row.pinnedThreads.length > 0 && !folded.has(rowId(row)) && (
            <div className="roster-threads" role="group" aria-label={`${row.agent.name}'s pinned threads`}>
              {row.pinnedThreads.map((thread) => <RosterThread key={thread.id} thread={thread} now={now} />)}
            </div>
          )}
        </Fragment>
      ))}
    </nav>
  );
}

/** One row on the roster. A long press opens its menu, which pins it and moves it among the pinned agents, or renames, settles, or deletes a conversation that agents share. */
function RosterItem({
  row,
  pinnedIds,
  now,
  folded,
  onToggleFolded,
}: {
  row: RosterRow;
  pinnedIds: string[];
  now: number;
  folded: boolean;
  onToggleFolded: () => void;
}) {
  const { running, latest, dot } = row;
  const timed = running ?? latest;
  const live = useActivityScope(running);
  const [menuOpen, setMenuOpen] = useState(false);
  const longPress = useLongPress(() => setMenuOpen(true));
  const fromRoot = { historyState: { skishesFromRoot: true } };
  const pinnedCount = isAgentRow(row) ? row.pinnedThreads.length : 0;
  return (
    <div className={`roster-item${menuOpen ? " menu-open" : ""}${pinnedCount > 0 ? " has-threads" : ""}`}>
      <button
        type="button"
        className="roster-row"
        onClick={() => (isAgentRow(row) ? openAgent(row.agent.id, { kind: "feed" }, fromRoot) : openGroup(row.thread, fromRoot))}
        {...longPress}
      >
        <span className="roster-avatar">
          {isAgentRow(row) ? <AgentAvatar agent={row.agent} size={46} className="agent-avatar" /> : <GroupMark members={row.members} size={46} />}
          {dot === "waiting" && <span className="roster-badge" aria-hidden="true" />}
        </span>
        <span className="roster-body">
          <span className="roster-line">
            <span className="roster-name">{rowName(row)}</span>
            {timed && (
              <RowTime className="roster-time" thread={timed} working={running !== null}>{activeTimeLabel(timed, now)}</RowTime>
            )}
          </span>
          <span className="roster-line">
            {running ? (
              <span className={`roster-live${live.className ? ` ${live.className}` : ""}`} style={live.style}>
                <span className="mobile-spinner" aria-hidden="true">
                  <Icon name="spinner" size={13} />
                </span>
                <span className="roster-text">{runningLabel(running, isAgentRow(row) ? [] : row.members)}</span>
              </span>
            ) : (
              <span className={`roster-text roster-preview${dot ? " unread" : ""}`}>{row.preview}</span>
            )}
            <StatusDotMark dot={dot} />
          </span>
        </span>
      </button>
      {pinnedCount > 0 && <FoldThreads name={rowName(row)} count={pinnedCount} folded={folded} onToggle={onToggleFolded} />}
      {isAgentRow(row) ? (
        <AgentActions agent={row.agent} pinnedIds={pinnedIds} open={menuOpen} onOpenChange={setMenuOpen} fromRoster />
      ) : (
        <ThreadActions thread={row.thread} open={menuOpen} onOpenChange={setMenuOpen} />
      )}
    </div>
  );
}

/** A pinned thread under its agent's row. A long press opens its menu, which unpins it. */
function RosterThread({ thread, now }: { thread: ThreadSummary; now: number }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const longPress = useLongPress(() => setMenuOpen(true));
  return (
    <div className={`roster-item${menuOpen ? " menu-open" : ""}`}>
      <button
        type="button"
        className="roster-row roster-thread"
        onClick={() => openThread(thread.id, { historyState: { skishesFromRoot: true } })}
        {...longPress}
      >
        <span className="roster-text">{thread.title}</span>
        <ThreadMark thread={thread} size={14} />
        <StatusDotMark dot={threadDot(thread)} />
        <RowTime className="roster-time" thread={thread} working={thread.status === "running"}>{threadTimeLabel(thread, now)}</RowTime>
      </button>
      <ThreadActions thread={thread} open={menuOpen} onOpenChange={setMenuOpen} />
    </div>
  );
}

function AllApps({ onOpenApp }: { onOpenApp: OpenApp }) {
  const { shown: agents } = useShownAgents();
  const appsByAgent = useStore((s) => s.apps);
  const now = useNow(30_000);
  const entries = allAppsList(appsByAgent, agents);
  const loaded = agents.every((agent) => agent.id in appsByAgent);

  return (
    <section className="mobile-apps" aria-labelledby="mobile-apps-title">
      <header className="mobile-page-title">
        <h1 id="mobile-apps-title">Pages</h1>
      </header>
      {entries.length > 0 ? (
        <ul className="app-grid">
          {entries.map(({ app, agent }) => (
            <li className="page-tile" key={`${app.agentId}/${app.slug}`}>
              <PageThumbnail page={app} />
              <button type="button" className="page-tile-open" onClick={() => onOpenApp(app.agentId, app.slug)}>
                <span className="app-tile-meta">
                  <span className="app-tile-name">{app.name}</span>
                  <span className="app-tile-owner">
                    <AgentAvatar agent={agent} size={16} state="idle" />
                    <span>
                      {agent.name} · {formatThreadAge(app.updatedAt, now)}
                    </span>
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        loaded && (
          <EmptyState size="page" icon="app" title="No pages yet">
            Ask a Skish to build one, such as a budget calculator or a task board.
          </EmptyState>
        )
      )}
    </section>
  );
}

function SearchResults({ query, onOpenApp }: { query: string; onOpenApp: OpenApp }) {
  const { agents, shown } = useShownAgents();
  const currentAgentId = useStore((s) => s.view.agentId);
  const pinnedAgents = useStore((s) => s.preferences.pinnedAgents);
  const threads = withoutHidden(useStore((s) => s.threads), agents, shown);
  const rows = sidebarModel(threads, shown, currentAgentId, pinnedAgents).agents;
  const messages = useStore((s) => s.messages);
  const apps = useStore((s) => s.apps);
  const now = useNow(30_000);
  const host = useMessageSearch(query);
  const needle = query.trim();

  if (!needle) {
    return <EmptyState size="inline">Search Skishes, pages, threads, and every message in your conversations.</EmptyState>;
  }

  // The host has searched every message, so the loaded ones matter only until it answers.
  const results = localSearchResults({ query, rows, threads, messages: host.hits ? {} : messages, apps });
  const messageResults = host.hits ? hostMessageResults(withoutHidden(host.hits, agents, shown)) : results.messages;
  const agentsById = new Map<string, AgentSummary>(rows.map((row) => [row.agent.id, row.agent]));
  const empty = results.agents.length + results.threads.length + messageResults.length + results.apps.length === 0;
  if (empty) return host.settled ? <EmptyState size="inline">Nothing matches “{needle}”.</EmptyState> : <Loading>Searching…</Loading>;
  const fromRoot = { historyState: { skishesFromRoot: true } };

  return (
    <div className="mobile-results">
      <ResultSection title="Skishes">
        {results.agents.map((row) => (
          <ResultRow
            key={row.agent.id}
            lead={<AgentAvatar agent={row.agent} size={32} />}
            title={<Highlight parts={matchParts(row.agent.name, needle)} />}
            meta={<Highlight parts={matchParts(row.preview, needle)} />}
            onClick={() => {
              openAgent(row.agent.id, { kind: "feed" }, fromRoot);
            }}
          />
        ))}
      </ResultSection>
      <ResultSection title="Pages">
        {results.apps.map(({ app, agent }) => (
          <ResultRow
            key={`${app.agentId}/${app.slug}`}
            lead={<PageSearchIcon slug={app.slug} />}
            title={<Highlight parts={matchParts(app.name, needle)} />}
            meta={`${agent.name} · ${formatThreadAge(app.updatedAt, now)}`}
            onClick={() => onOpenApp(app.agentId, app.slug)}
          />
        ))}
      </ResultSection>
      <ResultSection title="Threads">
        {results.threads.map((thread) => {
          const agent = agentsById.get(thread.agentId);
          return (
            <ResultRow
              key={thread.id}
              lead={thread.source === "group" ? <GroupMark members={membersOf(thread, [...agentsById.values()])} size={26} /> : agent && <AgentAvatar agent={agent} size={24} />}
              title={<Highlight parts={matchParts(thread.title, needle)} />}
              meta={threadResultLine(thread, agent, now)}
              onClick={() => openThread(thread.id, fromRoot)}
            />
          );
        })}
      </ResultSection>
      <ResultSection title="Messages">
        {messageResults.map((result) => {
          const { agent, meta } = messageResultLine(result, agentsById, now);
          return (
            <ResultRow
              key={result.messageId}
              lead={agent && <AgentAvatar agent={agent} size={24} />}
              title={<Highlight parts={result.snippet} />}
              meta={meta}
              quote
              onClick={() => openMessage(result, fromRoot)}
            />
          );
        })}
      </ResultSection>
    </div>
  );
}

function ResultSection({ title, children }: { title: string; children: ReactNode[] }) {
  if (children.length === 0) return null;
  return (
    <section className="result-section" aria-label={title}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function ResultRow({
  lead,
  title,
  meta,
  quote = false,
  onClick,
}: {
  lead: ReactNode;
  title: ReactNode;
  meta: ReactNode;
  quote?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className={`result-row${quote ? " quote" : ""}`} onClick={onClick}>
      <span className="result-lead">{lead}</span>
      <span className="result-body">
        <span className="result-title">{title}</span>
        <span className="result-meta">{meta}</span>
      </span>
    </button>
  );
}

/** The signed-in person, with a menu for Settings, a ready update, and signing out. */
function AccountMenu() {
  const auth = useAuth();
  const updateStatus = useStore((s) => s.updateStatus);
  const updateInstall = useStore((s) => s.updateInstall);
  const updateReady = updateStatus && !updateStatus.progress && !updateInstall ? updateStatus.available : null;
  const spaceOpen = usePrivateSpaceOpen();
  const [open, setOpen] = useState(false);
  const [lockSettings, setLockSettings] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useDismiss(open, root, () => setOpen(false));
  const name = auth?.person?.name ?? "Skishes";

  const choose = (action: () => void) => () => {
    setOpen(false);
    action();
  };

  return (
    <div className="mobile-account" ref={root}>
      <button
        type="button"
        className="mobile-account-button"
        aria-label={updateReady ? "Account and settings, update ready" : "Account and settings"}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="settings" size={22} />
        {updateReady && <span className="mobile-update-dot" aria-hidden="true" />}
      </button>
      {open && (
        <div className="menu down mobile-account-menu" role="menu" aria-label={name}>
          <button type="button" role="menuitem" className="menu-item mobile-account-you" onClick={choose(() => openYou({ historyState: { skishesFromRoot: true } }))}>
            <span className="person-avatar small" aria-hidden="true">{personInitial(name)}</span>
            <span className="menu-label">
              {name}
              <span className="mobile-account-hint">Your profile</span>
            </span>
          </button>
          {updateReady && (
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={choose(() => openSettings({ section: "updates" }))}
            >
              <span className="sidebar-update-dot" aria-hidden="true" />
              <span className="menu-label">Update ready</span>
              <span className="mobile-account-version">{updateReady.version}</span>
            </button>
          )}
          {spaceOpen && (
            <button type="button" role="menuitem" className="menu-item" onClick={choose(() => setLockSettings(true))}>
              <Icon name="lock" size={16} />
              <span className="menu-label">Lock settings</span>
            </button>
          )}
          <button type="button" role="menuitem" className="menu-item" onClick={choose(() => openSettings())}>
            <Icon name="settings" size={16} />
            <span className="menu-label">Settings</span>
          </button>
          {auth?.authRequired && (
            <button type="button" role="menuitem" className="menu-item" onClick={choose(() => void logoutAccount())}>
              <Icon name="logout" size={16} />
              <span className="menu-label">Sign out</span>
            </button>
          )}
        </div>
      )}
      {lockSettings && <SpaceLockSettings onClose={() => setLockSettings(false)} />}
    </div>
  );
}
