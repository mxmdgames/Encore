import { apiError, json } from "../../lib/http.js";
// OPTIONAL KV sync only. Primary Saved Shows store is client localStorage;
// app must work with ENCORE_CACHE binding absent. Never persist preview URLs.
export function onRequestGet({ env }) {
  if (!env?.ENCORE_CACHE) return apiError(501, "not_implemented", "Saved sync disabled (no ENCORE_CACHE binding); use localStorage");
  return json({ saved: [], note: "KV read not wired yet" });
}
export const onRequestPut = () => apiError(501, "not_implemented", "Saved sync write not wired yet");
