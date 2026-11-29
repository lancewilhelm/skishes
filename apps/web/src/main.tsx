import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./components/App.tsx";
import { openThread } from "./store.ts";
import { applyHeroFont, applyTheme } from "./theme.ts";

applyTheme();
applyHeroFont();

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
      // Service workers require HTTPS or localhost; skip silently otherwise.
    });
  });
  navigator.serviceWorker.addEventListener("message", (event) => {
    const data = event.data as { type?: string; threadId?: string } | null;
    if (data?.type === "open-thread" && typeof data.threadId === "string" && data.threadId) {
      openThread(data.threadId);
    }
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
