// Vercel wrapper — logic lives in functions/api/saved.js (shared with Cloudflare).
import * as route from "../functions/api/saved.js";
import { adapt } from "../lib/vercel-adapter.js";
export default adapt(route);
