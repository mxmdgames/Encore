// JSON 404 for /api/* misses, reached via the vercel.json rewrite (real
// api/ functions win filesystem routing first, so only misses land here).
// Mirrors functions/api/[[catchall]].js; the missed pathname is not echoed
// because the rewrite does not carry it — status + error shape match.
import { apiError } from "../lib/http.js";
import { adapt } from "../lib/vercel-adapter.js";
export default adapt({
  onRequest: () => apiError(404, "not_found", "No such API route"),
});
