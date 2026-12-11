import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./components/App.tsx";
import { AvatarGallery } from "./components/AvatarGallery.tsx";
import { openThread } from "./store.ts";
import { applyFont, applyPalette, applyTheme } from "./theme.ts";

applyTheme();
applyPalette();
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
const gallery = location.pathname === "/avatars";

createRoot(document.getElementById("root")!).render(
  <StrictMode>{gallery ? <AvatarGallery /> : <App />}</StrictMode>,
);
