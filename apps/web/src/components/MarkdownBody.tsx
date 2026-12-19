import { type MouseEventHandler, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MENTION_AVATAR_ATTR } from "../markdown.ts";
import { useStore } from "../store.ts";
import { followPlace } from "./AgentLink.tsx";
import { MentionMark } from "./MentionMark.tsx";

interface AvatarSlot {
  agentId: string;
  element: Element;
}

const NO_SLOTS: AvatarSlot[] = [];

export function MarkdownBody({
  html,
  className,
  onClick,
}: {
  html: string;
  className?: string;
  onClick?: MouseEventHandler<HTMLDivElement>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const content = useMemo(() => ({ __html: html }), [html]);
  // The avatars are components, so they render into the places that the rendered text leaves.
  const [slots, setSlots] = useState(NO_SLOTS);

  useLayoutEffect(() => {
    const found = [...ref.current!.querySelectorAll(`[${MENTION_AVATAR_ATTR}]`)];
    setSlots(found.length ? found.map((element) => ({ agentId: element.getAttribute(MENTION_AVATAR_ATTR)!, element })) : NO_SLOTS);
  }, [content]);

  useLayoutEffect(() => {
    const scrollers = ref.current?.querySelectorAll(".markdown-table-scroll");
    if (!scrollers?.length) return;

    const update = () => {
      for (const scroller of scrollers) {
        if (scroller.scrollWidth > scroller.clientWidth) {
          scroller.setAttribute("tabindex", "0");
          scroller.setAttribute("role", "region");
          scroller.setAttribute("aria-label", "Scrollable table");
        } else {
          scroller.removeAttribute("tabindex");
          scroller.removeAttribute("role");
          scroller.removeAttribute("aria-label");
        }
      }
    };

    update();
    const observer = new ResizeObserver(update);
    for (const scroller of scrollers) {
      observer.observe(scroller);
      const table = scroller.querySelector("table");
      if (table) observer.observe(table);
    }
    return () => observer.disconnect();
  }, [content]);

  return (
    <>
      <div
        ref={ref}
        className={className ? `prose ${className}` : "prose"}
        onClick={(event) => {
          onClick?.(event);
          followPlace(event);
        }}
        dangerouslySetInnerHTML={content}
      />
      {slots.map(({ agentId, element }, index) => createPortal(<MentionAvatar agentId={agentId} />, element, String(index)))}
    </>
  );
}

function MentionAvatar({ agentId }: { agentId: string }) {
  const agent = useStore((s) => s.agents.find((item) => item.id === agentId));
  return agent ? <MentionMark agent={agent} size={16} /> : null;
}
