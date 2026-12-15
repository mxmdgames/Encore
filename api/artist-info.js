// Vercel wrapper — logic lives in functions/api/artist-info.js (shared with Cloudflare).
import * as route from "../functions/api/artist-info.js";
import { adapt } from "../lib/vercel-adapter.js";
export default adapt(route);
