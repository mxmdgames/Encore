// Vivid Seats lowest-price lookup — ported from the artifact's
// enrichPrices (keyless: search page __NEXT_DATA__ productions).
// Exact performer equality only; unknown stays null, never invented.
import { fetchSameHost } from "./safe-fetch.js";
import { normName } from "./itunes.js";

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const stripThe = (s) => normName(s).replace(/^the /, "");
const str = (v) => (typeof v === "string" && v ? v : null);

function extractNextData(text) {
  const marker = 'id="__NEXT_DATA__"';
  const i = text.indexOf(marker);
  if (i < 0) return null;
  const start = text.indexOf(">", i) + 1;
  const end = text.indexOf("</script>", start);
  if (start <= 0 || end < 0) return null;
  try { return JSON.parse(text.slice(start, end)); } catch { return null; }
}

export async function vividProductions(artist, { fetchImpl = fetch } = {}) {
  const { res } = await fetchSameHost(
    fetchImpl,
    `https://www.vividseats.com/search?searchTerm=${encodeURIComponent(artist)}`,
    { headers: { "user-agent": UA, accept: "text/html" },
      signal: AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined },
  );
  if (!res.ok) return [];
  const text = await res.text();
  const pp = extractNextData(text)?.props?.pageProps;
  const items =
    pp?.initialProductionListData?.items ??
    pp?.initialAllProductionListData?.items ?? [];
  const out = [];
  for (const rec of items) {
    if (!rec || typeof rec !== "object") continue;
    const name = str(rec.name) ?? "";
    const venue = rec.venue && typeof rec.venue === "object" ? rec.venue : {};
    const performers = Array.isArray(rec.performers) ? rec.performers : [];
    const performer = str(performers[0]?.name) ?? name;
    if (/\bparking\b/i.test(name) || /\bparking\b/i.test(performer)) continue;
    if (rec.hidden === true || rec.dateTbd === true) continue;
    const localDate = str(rec.localDate);
    if (!localDate) continue;
    const minPrice = typeof rec.minPrice === "number" ? rec.minPrice : null;
    const minAip = typeof rec.minAipPrice === "number" ? rec.minAipPrice : null;
    const price =
      rec.showAip === true && minAip !== null && (minPrice === null || minAip >= minPrice)
        ? minAip : minPrice;
    if (price === null || price <= 0) continue;
    const webPath = str(rec.webPath);
    out.push({
      name, performer, date: localDate.slice(0, 10),
      city: str(venue.city), state: str(venue.state),
      venueName: str(venue.name) ?? "", price: Math.ceil(price),
      url: webPath
        ? `https://www.vividseats.com${webPath.startsWith("/") ? "" : "/"}${webPath}`
        : `https://www.vividseats.com/search?searchTerm=${encodeURIComponent(artist)}`,
    });
  }
  return out;
}

export function matchVivid(productions, { artist, date, city, state, venue }) {
  for (const prod of productions) {
    if (date && prod.date !== date) continue;
    if (city && prod.city && normName(prod.city) !== normName(city)) continue;
    if (state && prod.state && prod.state !== state) continue;
    if (stripThe(prod.performer) !== stripThe(artist)) continue;
    if (/\b(pass|package|parking|camping|shuttle|vip upgrade|add[- ]?on)\b/i.test(prod.name)) continue;
    if (prod.price > 1000) {
      const vt = new Set(normName(venue ?? "").split(" ").filter((t) => t.length > 2));
      if (!normName(prod.venueName).split(" ").some((t) => vt.has(t))) continue;
    }
    return { price: prod.price, url: prod.url };
  }
  return null;
}

export async function vividPrice({ artist, date = null, city = null, state = null, venue = "" }, opts = {}) {
  try {
    const productions = await vividProductions(artist, opts);
    const hit = matchVivid(productions, { artist, date, city, state, venue });
    return hit
      ? { price: hit.price, url: hit.url, coverage: "ok", warnings: [] }
      : { price: null, url: null, coverage: "empty", warnings: [] };
  } catch {
    return { price: null, url: null, coverage: "down", warnings: ["vividseats_unavailable"] };
  }
}
