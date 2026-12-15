// Hosted entry: own QueryClient + #root (artifact used spaceQueryClient and
// the hatch-space-root wrapper; neither exists on the public web).
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ENCORE_BUILD } from "./build-id.generated";
import "./theme.css";

// Build-ID surfacing (zz-buildid-surfaces-1624 §2-§4): window + exactly one
// meta (build-time injected into index.html; create-or-update here keeps the
// DOM oracle correct even if the shell was served without the transform) +
// one console line. Set once, synchronously, before render; never mutated.
window.__ENCORE_BUILD__ = ENCORE_BUILD;
{
  let meta = document.querySelector<HTMLMetaElement>('meta[name="encore-build"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "encore-build";
    document.head.appendChild(meta);
  }
  meta.content = ENCORE_BUILD;
}
console.info(`Encore build ${ENCORE_BUILD}`);

const queryClient = new QueryClient();
const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("missing #root element");

createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);

// PWA: shell/assets caching only; /api is network-only in sw.js so
// listings are never served stale. iOS Safari: installable via
// Add to Home Screen; no push/background sync (platform limit).
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}
