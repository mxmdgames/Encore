// Vercel health — mirrors functions/api/health.js field-for-field, with an
// honest runtime label (the Cloudflare handler hardcodes its own) and
// cacheBinding always false (no KV binding exists on Vercel; the adapter
// strips ENCORE_CACHE from env).
import { json } from "../lib/http.js";
import { ENCORE_BUILD } from "../lib/build-id.generated.js";
import { providerFlags, flagsFingerprint } from "../lib/provider-flags.js";
import { adapt } from "../lib/vercel-adapter.js";
export default adapt({
  onRequestGet: ({ env }) => {
    const providers = providerFlags(env);
    return json({ ok: true, service: "encore", runtime: "vercel-functions", build: ENCORE_BUILD,
           providers, flagsFingerprint: flagsFingerprint(providers),
           deezerPreviews: providers.deezer,
           cacheBinding: Boolean(env?.ENCORE_CACHE) });
  },
});
