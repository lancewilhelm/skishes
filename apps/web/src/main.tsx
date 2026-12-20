import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./components/App.tsx";
import { openThread } from "./store.ts";
import { applyAccentCursor, applyFont, applyPalette, applyTheme } from "./theme.ts";

applyTheme();
applyPalette();
applyAccentCursor();
applyFont();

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

// The avatar gallery needs no sign-in and shows no household data, so it renders on its own.
// It loads only on its own address, so that the app's first load leaves it out.
const gallery = location.pathname === "/avatars";
const AvatarGallery = lazy(() => import("./components/AvatarGallery.tsx").then((module) => ({ default: module.AvatarGallery })));

createRoot(document.getElementById("root")!).render(
  <StrictMode>{gallery ? <Suspense fallback={null}><AvatarGallery /></Suspense> : <App />}</StrictMode>,
);
