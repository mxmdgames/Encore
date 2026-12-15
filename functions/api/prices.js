import { json, requireParams } from "../../lib/http.js";
import { vividPrice } from "../../lib/vivid.js";
// Vivid Seats lowest-price lookup (artifact enrichPrices parity, keyless).
// Unknown stays price:null = "Price not listed", never invented.
export async function onRequestGet({ request }) {
  const { params, response } = requireParams(request, {
    artist: {}, city: { required: false }, date: { required: false, max: 10 },
    state: { required: false, max: 2 }, venue: { required: false, max: 200 },
  });
  if (response) return response;
  const body = await vividPrice({
    artist: params.artist, date: params.date ?? null,
    city: params.city ?? null, state: params.state ?? null,
    venue: params.venue ?? "",
  });
  return json(
    { ...body, prices: body.price != null ? [{ price: body.price, url: body.url }] : [], query: params },
    { cache: body.coverage === "ok"
      ? "public, max-age=60, s-maxage=3600, stale-while-revalidate=600"
      : "public, max-age=60, s-maxage=300" });
}
