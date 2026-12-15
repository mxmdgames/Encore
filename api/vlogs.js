// Vercel wrapper — logic lives in functions/api/vlogs.js (shared with Cloudflare).
import * as route from "../functions/api/vlogs.js";
import { adapt } from "../lib/vercel-adapter.js";
export default adapt(route);
