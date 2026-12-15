// Vercel wrapper — logic lives in functions/api/photos.js (shared with Cloudflare).
import * as route from "../functions/api/photos.js";
import { adapt } from "../lib/vercel-adapter.js";
export default adapt(route);
