import type { AppSummary } from "@skishes/protocol";
import { useLayoutEffect, useRef } from "react";
import { api } from "../store.ts";

const VIEWPORT_WIDTH = 720;

/** A scaled view of the saved markup, with no script or access to records. */
export function PageThumbnail({ page }: { page: AppSummary }) {
  const frame = useRef<HTMLIFrameElement>(null);
  useLayoutEffect(() => {
    const thumbnail = frame.current?.parentElement;
    if (!thumbnail) return;
    const resize = () => thumbnail.style.setProperty("--preview-scale", String(thumbnail.clientWidth / VIEWPORT_WIDTH));
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(thumbnail);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="page-thumbnail" aria-hidden="true" inert>
      <iframe
        ref={frame}
        title={`Preview of ${page.name}`}
        width={VIEWPORT_WIDTH}
        height={450}
        tabIndex={-1}
        loading="lazy"
        sandbox=""
        src={`${api.appUrl(page.agentId, page.slug, page.version)}?preview=1`}
      />
    </div>
  );
}
