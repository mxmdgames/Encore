// Vercel wrapper — logic lives in functions/api/source/[name].js (shared
// with Cloudflare). Vercel puts the segment in req.query.name; fall back to
// the pathname so the wrapper also works under a plain Node test harness.
import * as route from "../../functions/api/source/[name].js";
import { adapt } from "../../lib/vercel-adapter.js";
export default adapt(route, {
  params: (req, url) => ({
    name: req.query?.name ?? decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() ?? ""),
  }),
});
