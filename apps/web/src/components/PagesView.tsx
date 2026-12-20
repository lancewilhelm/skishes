import { MAX_APP_NAME_LENGTH, type AppSummary } from "@skishes/protocol";
import { useId, useState } from "react";
import { confirmAction } from "../confirm.ts";
import { useNow } from "../hooks.ts";
import { formatThreadAge } from "../sidebar.ts";
import { deleteApp, openAgent, renameApp, useStore } from "../store.ts";
import { Icon } from "./Icon.tsx";
import { PageThumbnail } from "./PageThumbnail.tsx";
import { RenameDialog, RowActionsMenu } from "./RowActions.tsx";
import { formatDayTime } from "../dates.ts";
import { EmptyState } from "./EmptyState.tsx";

export function PagesView() {
  const agentId = useStore((s) => s.view.agentId);
  const name = useStore((s) => s.agents.find((agent) => agent.id === s.view.agentId)?.name ?? "Skishes");
  const pages = useStore((s) => s.apps[agentId]);
  const now = useNow(30_000);

  return (
    <main className="chat">
      <div className="messages">
        <div className="column">
          {pages?.length === 0 && (
            <EmptyState size="page" icon="app" title="No pages yet">
              Ask {name} to build one, such as a budget calculator or a task board.
            </EmptyState>
          )}
          {pages && pages.length > 0 && (
            <ul className="page-grid" aria-label={`${name}'s pages`}>
              {pages.map((page) => <PageTile key={page.slug} page={page} now={now} />)}
            </ul>
          )}
        </div>
      </div>
    </main>
  );
}

function PageTile({ page, now }: { page: AppSummary; now: number }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);

  const remove = async () => {
    const ok = await confirmAction({
      title: `Delete "${page.name}"?`,
      body: "This removes the page from Skishes and deletes its saved records and version history. Skishes keeps the source file and chat.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (ok) await deleteApp(page.agentId, page.slug);
  };

  return (
    <li className="page-tile">
      <PageThumbnail page={page} />
      <button
        type="button"
        className="page-tile-open page-tile-managed"
        aria-labelledby={`${id}-name`}
        aria-describedby={`${id}-details`}
        onClick={() => openAgent(page.agentId, { kind: "app", slug: page.slug })}
      >
        <span className="page-tile-name" id={`${id}-name`} title={page.name}>{page.name}</span>
        <span className="page-tile-details" id={`${id}-details`}>
          Version {page.version} ·{" "}
          <time dateTime={new Date(page.updatedAt).toISOString()} title={`Changed ${formatDayTime(page.updatedAt, { now, inSentence: true })}`}>
            {formatThreadAge(page.updatedAt, now)}
          </time>
        </span>
      </button>
      <RowActionsMenu name={page.name} open={open} onOpenChange={setOpen}>
        <button type="button" className="menu-item" role="menuitem" onClick={() => setRenaming(true)}>
          <Icon name="edit" size={15} />
          <span className="menu-label">Rename</span>
        </button>
        <button type="button" className="menu-item danger" role="menuitem" onClick={() => void remove()}>
          <Icon name="trash" size={15} />
          <span className="menu-label">Delete</span>
        </button>
      </RowActionsMenu>
      {renaming && (
        <RenameDialog
          kind="page"
          name={page.name}
          maxLength={MAX_APP_NAME_LENGTH}
          onRename={(name) => renameApp(page.agentId, page.slug, name)}
          onClose={() => setRenaming(false)}
        />
      )}
    </li>
  );
}
