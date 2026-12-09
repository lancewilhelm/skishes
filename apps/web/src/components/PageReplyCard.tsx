import { type ReactNode, useEffect } from "react";
import { loadPagesForLink, openAgent, useStore } from "../store.ts";
import { pathForView } from "../view.ts";
import { Icon } from "./Icon.tsx";
import { PageThumbnail } from "./PageThumbnail.tsx";

export function PageReplyCard({ agentId, slug, fallback }: { agentId: string; slug: string; fallback: ReactNode }) {
  const agent = useStore((s) => s.agents.find((item) => item.id === agentId));
  const page = useStore((s) => s.apps[agentId]?.find((item) => item.slug === slug));

  useEffect(() => {
    if (agent) loadPagesForLink(agent.id);
  }, [agent]);

  if (!agent || !page) return fallback;
  const view = { agentId, page: { kind: "app", slug } } as const;
  return (
    <div className="page-reply">
      <PageThumbnail page={page} />
      <a
        className="page-reply-link"
        href={pathForView(view)}
        onClick={(event) => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          openAgent(agentId, view.page);
        }}
      >
        <span className="page-reply-text">
          <strong>{page.name}</strong>
          <span>{agent.name} · Page</span>
        </span>
        <Icon name="chevron" size={16} />
      </a>
    </div>
  );
}
