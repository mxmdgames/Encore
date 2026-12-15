// TEMPORARY probe (2026-12-15): which TM/Live Nation hosts answer from Vercel IPs?
export default async function handler(req, res) {
  const targets = [
    "https://www.ticketmaster.com/discover/phoenix?categoryId=KZFzniwnSyZfZ7v7nJ",
    "https://www.ticketmaster.ca/discover/phoenix",
    "https://www.livenation.com/events?city=Phoenix",
    "https://www.livenation.com/venue/az/phoenix",
    "https://app.ticketmaster.com/discovery/v2/events.json?city=Phoenix&size=1",
    "https://www.universe.com/explore?query=Phoenix",
  ];
  const out = {};
  for (const u of targets) {
    try {
      const r = await fetch(u, { headers: { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1", accept: "text/html" }, redirect: "manual" });
      const body = await r.text();
      out[u] = { status: r.status, bytes: body.length, hasJsonLd: body.includes("application/ld+json"), title: (body.match(/<title[^>]*>([^<]{0,80})/) || [])[1] || null };
    } catch (e) { out[u] = { error: String(e).slice(0, 120) }; }
  }
  res.status(200).json(out);
}
