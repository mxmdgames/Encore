// Vercel wrapper — logic lives in functions/api/lineup.js (shared with Cloudflare).
import * as route from "../functions/api/lineup.js";
import { adapt } from "../lib/vercel-adapter.js";
export default adapt(route);
