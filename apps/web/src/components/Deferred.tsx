import { Component, lazy, Suspense, type ComponentType, type ReactNode } from "react";
import { readStorage, writeStorage } from "../storage.ts";

const RELOADED_KEY = "skishes.reloadedForChunk";

/**
 * A view that the first screen does not need, loaded the first time it opens so that the first
 * load stays small. A page from an older build can ask for a file that an updated host no longer
 * has. Then the page reloads once to get the new build.
 */
export function lazyView<P extends object>(load: () => Promise<ComponentType<P>>) {
  return lazy(async () => {
    try {
      const view = await load();
      writeStorage("sessionStorage", RELOADED_KEY, null);
      return { default: view };
    } catch (error) {
      if (readStorage("sessionStorage", RELOADED_KEY) === null && writeStorage("sessionStorage", RELOADED_KEY, "1")) {
        location.reload();
        return new Promise<never>(() => {});
      }
      throw error;
    }
  });
}

/** Shows a lazy view, nothing while it loads, and a short notice if it cannot load. */
export function Deferred({ children }: { children: ReactNode }) {
  return (
    <LoadFailure>
      <Suspense fallback={null}>{children}</Suspense>
    </LoadFailure>
  );
}

class LoadFailure extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="deferred-error" role="alert">
        This part of Skishes did not load.{" "}
        <button type="button" className="link" onClick={() => location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}
