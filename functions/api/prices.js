import { json, requireParams } from "../../lib/http.js";
// Vivid Seats adapter NOT wired (no verified sanctioned endpoint; scraping
// unverified). Honest degraded contract instead of 501: price stays null =
// "Price not listed", never $0/invented/other-city. Shim drops it.
export function onRequestGet({ request }) {
  const { params, response } = requireParams(request, {
    artist: {}, city: { required: false }, date: { required: false, max: 10 },
    state: { required: false, max: 2 },
  });
  if (response) return response;
  return json(
    { price: null, url: null, prices: [], coverage: "unconfigured",
      warnings: ["vividseats_unconfigured"], query: params },
    { cache: "public, max-age=60, s-maxage=300" });
}
