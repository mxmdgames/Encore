// Vercel wrapper — logic lives in functions/api/geocode/reverse.js (shared with Cloudflare).
import * as route from "../../functions/api/geocode/reverse.js";
import { adapt } from "../../lib/vercel-adapter.js";
export default adapt(route);
