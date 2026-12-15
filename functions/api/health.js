import { json } from "../../lib/http.js";
import { ENCORE_BUILD } from "../../lib/build-id.generated.js";
import { providerFlags, flagsFingerprint } from "../../lib/provider-flags.js";
// no-store by default (lib/http.js): the shim bootstraps its cache
// fingerprint from here, so this must always report current env.
export const onRequestGet = ({ env }) => {
  const providers = providerFlags(env);
  return json({ ok: true, service: "encore", runtime: "cloudflare-pages-functions", build: ENCORE_BUILD,
         providers, flagsFingerprint: flagsFingerprint(providers),
         deezerPreviews: providers.deezer,
         cacheBinding: Boolean(env?.ENCORE_CACHE) });
};
