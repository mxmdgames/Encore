// Vercel wrapper — logic lives in functions/api/prices.js (shared with Cloudflare).
import * as route from "../functions/api/prices.js";
import { adapt } from "../lib/vercel-adapter.js";
export default adapt(route);
