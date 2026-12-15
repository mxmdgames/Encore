import { apiError } from "../../lib/http.js";
// API misses are JSON 404, never the SPA HTML shell. Specific routes win over this.
export const onRequest = ({ request }) =>
  apiError(404, "not_found", `No such API route: ${new URL(request.url).pathname}`);
