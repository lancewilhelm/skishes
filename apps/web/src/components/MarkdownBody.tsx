import { type MouseEventHandler, useLayoutEffect, useMemo, useRef } from "react";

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
    <div
      ref={ref}
      className={className ? `prose ${className}` : "prose"}
      onClick={onClick}
      dangerouslySetInnerHTML={content}
    />
  );
}
