// Vercel wrapper — logic lives in functions/api/geocode.js (shared with Cloudflare).
import * as route from "../functions/api/geocode.js";
import { adapt } from "../lib/vercel-adapter.js";
export default adapt(route);
