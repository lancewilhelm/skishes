import type { AgentSummary } from "@staf/protocol";
import { type CSSProperties, Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { useDismiss, useNow } from "../hooks.ts";
import {
  allAppsList,
  appTileHue,
  type HomeSurface,
  initialMobileSurface,
  matchParts,
  mobileSearchResults,
  readMobileHistoryState,
  rosterAttentionCount,
  type RosterRow,
  rosterRows,
  runningLabel,
} from "../mobile.ts";
import { agentInitial, formatThreadAge, isListedThread, sidebarModel, threadTimeLabel } from "../sidebar.ts";
import {
  loadAllApps,
  logoutAccount,
  openAgent,
  openAgentPanel,
  openRoot,
  openSettings,
  openThread,
  useAuth,
  useStore,
} from "../store.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { Icon, StatusDotMark } from "./Icon.tsx";
import { type AppReturn, MobileAgentSurface } from "./MobileAgent.tsx";

const ROSTER: HomeSurface = { kind: "roster" };
const APPS: HomeSurface = { kind: "apps" };

type OpenApp = (agentId: string, slug: string) => void;

/**
 * Staf on a phone. The roster, All apps, and Search share the root address, and each of an
 * agent's pages has its own, so the browser's back gesture moves between them.
 */
export function MobileApp({ notices, page }: { notices: ReactNode; page: ReactNode }) {
  // The store notifies after every change of address, including the browser's back and forward.
  const path = useStore(() => location.pathname);
  const [home, setHome] = useState<HomeSurface>(ROSTER);
  const threads = useStore((s) => s.threads);
  const agents = useStore((s) => s.agents);
  const currentAgentId = useStore((s) => s.view.agentId);
  const rows = rosterRows(sidebarModel(threads, agents, currentAgentId).agents, threads);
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
      { historyState: { stafFromRoot: true, stafAppOrigin: home.kind === "search" ? "search" : "apps" } },
    );
  };

  if (initialMobileSurface(path).kind === "agent") {
    const origin = historyState.stafAppOrigin;
    const appReturn: AppReturn | null = origin
      ? {
          label: origin === "search" ? "Back to search" : "Back to all apps",
          go: () =>
            returnToHome(
              origin === "search" ? (home.kind === "search" ? home : { kind: "search", query: "" }) : APPS,
              Boolean(historyState.stafFromRoot),
            ),
        }
      : null;
    return (
      <MobileAgentSurface
        notices={notices}
        page={page}
        attention={rosterAttentionCount(rows, currentAgentId)}
        onRoster={() => returnToHome(ROSTER, Boolean(historyState.stafFromRoot))}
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
  const input = useRef<HTMLInputElement>(null);
  const searching = surface.kind === "search";

  useEffect(() => {
    if (surface.kind !== "roster") void loadAllApps();
  }, [surface.kind, agents]);

  const closeSearch = () => {
    input.current?.blur();
    onChange(ROSTER);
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
          <SearchResults query={surface.query} rows={rows} onOpenApp={onOpenApp} />
        )}
      </div>
      <div className="mobile-fade top" aria-hidden="true" />
      <div className="mobile-fade bottom" aria-hidden="true" />
      <div className="mobile-top">
        <AccountMenu />
        <button
          type="button"
          className="icon-button mobile-icon-button"
          aria-label="New agent"
          onClick={() => openAgentPanel({ mode: "create" })}
        >
          <Icon name="plus" size={20} />
        </button>
      </div>
      <div className="mobile-bottom">
        <button
          type="button"
          className="icon-button mobile-icon-button mobile-bar-button"
          aria-label="All apps"
          aria-pressed={surface.kind === "apps"}
          onClick={() => onChange(surface.kind === "apps" ? ROSTER : APPS)}
        >
          <Icon name="app" size={21} />
        </button>
        <div className="mobile-search">
          <label className="mobile-search-field">
            <Icon name="search" size={19} />
            <input
              ref={input}
              type="search"
              aria-label="Search"
              placeholder="Search"
              enterKeyHint="search"
              autoComplete="off"
              value={searching ? surface.query : ""}
              onFocus={() => {
                if (!searching) onChange({ kind: "search", query: "" });
              }}
              onChange={(event) => onChange({ kind: "search", query: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === "Escape") closeSearch();
              }}
            />
          </label>
          {searching && (
            <button type="button" className="icon-button mobile-icon-button" aria-label="Close search" onClick={closeSearch}>
              <Icon name="close" size={16} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Roster({ rows }: { rows: RosterRow[] }) {
  const now = useNow(rows.some((row) => row.running) ? 1000 : 30_000);
  return (
    <nav className="roster" aria-label="Agents">
      {rows.map((row) => (
        <RosterItem key={row.agent.id} row={row} now={now} />
      ))}
    </nav>
  );
}

function RosterItem({ row, now }: { row: RosterRow; now: number }) {
  const { agent, running, latest, dot } = row;
  const timed = running ?? latest;
  return (
    <button
      type="button"
      className="roster-row"
      onClick={() => openAgent(agent.id, { kind: "feed" }, { historyState: { stafFromRoot: true } })}
    >
      <span className="roster-avatar">
        <AgentAvatar agent={agent} size={46} />
        {dot === "waiting" && <span className="roster-badge" aria-hidden="true" />}
      </span>
      <span className="roster-body">
        <span className="roster-line">
          <span className="roster-name">{agent.name}</span>
          {timed && (
            <span className={`roster-time${running ? " working" : ""}`}>{threadTimeLabel(timed, now)}</span>
          )}
        </span>
        <span className="roster-line">
          {running ? (
            <span className="roster-live">
              <span className="mobile-spinner" aria-hidden="true">
                <Icon name="spinner" size={13} />
              </span>
              <span className="roster-text">{runningLabel(running)}</span>
            </span>
          ) : (
            <span className="roster-text roster-preview">{row.preview}</span>
          )}
          <StatusDotMark dot={dot} />
        </span>
      </span>
    </button>
  );
}

function AllApps({ onOpenApp }: { onOpenApp: OpenApp }) {
  const agents = useStore((s) => s.agents);
  const appsByAgent = useStore((s) => s.apps);
  const now = useNow(30_000);
  const entries = allAppsList(appsByAgent, agents);
  const loaded = agents.every((agent) => agent.id in appsByAgent);

  return (
    <section className="mobile-apps" aria-labelledby="mobile-apps-title">
      <header className="mobile-page-title">
        <h1 id="mobile-apps-title">Apps</h1>
        <p>Pages and tools your agents built</p>
      </header>
      {entries.length > 0 ? (
        <ul className="app-grid">
          {entries.map(({ app, agent }) => (
            <li key={`${app.agentId}/${app.slug}`}>
              <button type="button" className="app-tile" onClick={() => onOpenApp(app.agentId, app.slug)}>
                <AppArt slug={app.slug} name={app.name} />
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
          <p className="mobile-empty">
            No apps yet. Ask an agent to build one, such as a budget calculator or a task board, and it
            appears here.
          </p>
        )
      )}
    </section>
  );
}

function AppArt({ slug, name, small = false }: { slug: string; name: string; small?: boolean }) {
  const style = { "--tile-hue": appTileHue(slug) } as CSSProperties;
  return (
    <span className={`app-art${small ? " small" : ""}`} style={style} aria-hidden="true">
      {small ? <Icon name="app" size={13} /> : <span className="app-art-letter">{agentInitial(name)}</span>}
    </span>
  );
}

function SearchResults({ query, rows, onOpenApp }: { query: string; rows: RosterRow[]; onOpenApp: OpenApp }) {
  const threads = useStore((s) => s.threads);
  const messages = useStore((s) => s.messages);
  const apps = useStore((s) => s.apps);
  const now = useNow(30_000);
  const needle = query.trim();

  if (!needle) {
    return (
      <p className="mobile-empty">
        Search agents, threads, and apps, and the messages in conversations that you have opened.
      </p>
    );
  }

  const results = mobileSearchResults({ query, rows, threads, messages, apps });
  const agentsById = new Map<string, AgentSummary>(rows.map((row) => [row.agent.id, row.agent]));
  const empty =
    results.agents.length + results.threads.length + results.messages.length + results.apps.length === 0;
  if (empty) return <p className="mobile-empty">Nothing matches “{needle}”.</p>;

  return (
    <div className="mobile-results">
      <ResultSection title="Agents">
        {results.agents.map((row) => (
          <ResultRow
            key={row.agent.id}
            lead={<AgentAvatar agent={row.agent} size={32} />}
            title={<Highlight text={row.agent.name} query={needle} />}
            meta={<Highlight text={row.preview} query={needle} />}
            onClick={() => openAgent(row.agent.id, { kind: "feed" }, { historyState: { stafFromRoot: true } })}
          />
        ))}
      </ResultSection>
      <ResultSection title="Threads">
        {results.threads.map((thread) => {
          const agent = agentsById.get(thread.agentId);
          const state = thread.settledAt !== null ? "Settled" : threadTimeLabel(thread, now);
          return (
            <ResultRow
              key={thread.id}
              lead={agent && <AgentAvatar agent={agent} size={24} />}
              title={<Highlight text={thread.title} query={needle} />}
              meta={agent ? `${agent.name} · ${state}` : state}
              onClick={() => openThread(thread.id, { historyState: { stafFromRoot: true } })}
            />
          );
        })}
      </ResultSection>
      <ResultSection title="Messages">
        {results.messages.map(({ message, thread, agent, snippet }) => {
          const where = thread && isListedThread(thread) ? thread.title : "Feed";
          const author = message.role === "user" ? "You" : (agent?.name ?? "Agent");
          return (
            <ResultRow
              key={message.id}
              lead={agent && <AgentAvatar agent={agent} size={24} />}
              title={<Highlight text={snippet} query={needle} />}
              meta={`${author} · ${where} · ${formatThreadAge(message.createdAt, now)}`}
              quote
              onClick={thread ? () => openThread(thread.id, { historyState: { stafFromRoot: true } }) : undefined}
            />
          );
        })}
      </ResultSection>
      <ResultSection title="Apps">
        {results.apps.map(({ app, agent }) => (
          <ResultRow
            key={`${app.agentId}/${app.slug}`}
            lead={<AppArt slug={app.slug} name={app.name} small />}
            title={<Highlight text={app.name} query={needle} />}
            meta={`${agent.name} · ${formatThreadAge(app.updatedAt, now)}`}
            onClick={() => onOpenApp(app.agentId, app.slug)}
          />
        ))}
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
  onClick: (() => void) | undefined;
}) {
  return (
    <button type="button" className={`result-row${quote ? " quote" : ""}`} disabled={!onClick} onClick={onClick}>
      <span className="result-lead">{lead}</span>
      <span className="result-body">
        <span className="result-title">{title}</span>
        <span className="result-meta">{meta}</span>
      </span>
    </button>
  );
}

function Highlight({ text, query }: { text: string; query: string }) {
  return (
    <>
      {matchParts(text, query).map((part, index) =>
        part.match ? <mark key={index}>{part.text}</mark> : <Fragment key={index}>{part.text}</Fragment>,
      )}
    </>
  );
}

/** The signed-in person, with a menu for Settings, a ready update, and signing out. */
function AccountMenu() {
  const auth = useAuth();
  const updateStatus = useStore((s) => s.updateStatus);
  const updateInstall = useStore((s) => s.updateInstall);
  const updateReady = updateStatus && !updateStatus.progress && !updateInstall ? updateStatus.available : null;
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useDismiss(open, root, () => setOpen(false));
  const name = auth?.person?.name ?? "Staf";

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
        <span className="account-avatar" aria-hidden="true">
          {agentInitial(name)}
        </span>
        {updateReady && <span className="mobile-update-dot" aria-hidden="true" />}
      </button>
      {open && (
        <div className="menu down mobile-account-menu" role="menu" aria-label={name}>
          <div className="mobile-account-name">{name}</div>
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
    </div>
  );
}
