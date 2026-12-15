// Vercel wrapper — logic lives in functions/api/sampler.js (shared with Cloudflare).
import * as route from "../functions/api/sampler.js";
import { adapt } from "../lib/vercel-adapter.js";
export default adapt(route);
