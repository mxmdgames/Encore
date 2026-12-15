// Hosting API client — same surface App.tsx used in the artifact
// (`api.<action>(args)` + `ApiResponse<typeof api, "<action>">`), backed by
// the plain-fetch shim (encore-api-shim.js: per-source/per-artist fan-out to
// Cloudflare Pages Functions, Saved Shows in localStorage) instead of the
// artifact's createActionClient RPC. No server code or types are imported.
export { api, ApiError, sourceDisclosureLines } from "./encore-api-shim.js";

export type ApiResponse<T, K extends keyof T> = T[K] extends (
  ...args: never[]
) => Promise<infer R>
  ? R
  : never;
export type ApiRequest<T, K extends keyof T> = T[K] extends (
  arg: infer A,
) => unknown
  ? A
  : never;
