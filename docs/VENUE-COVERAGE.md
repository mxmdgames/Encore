# Venue coverage ledger

Registry is data only (`lib/venue-registry-data.js`): name, coords,
calendar URL, feed type. Events are fetched, parsed, and cached at
runtime per browse/checker; new shows appear without a deploy.
Only venues in the requested metro are fetched, bounded concurrency,
robots checked, per-venue kill switch `ENCORE_VENUE_CAL_<SLUG>=off`.

Batch 1 (2026-12-21): 50 venues registered, 39 live feeds verified
fetching future events, 11 honest no-feed. Cities with live feeds:
Phoenix, Tucson, Louisville, Indianapolis, Chicago, Milwaukee,
Cudahy, Minneapolis, Los Angeles, San Diego, Atlanta, Charlotte,
Hamtramck/Detroit, Cleveland, Washington DC, Houston, Austin,
Seattle, Portland, Philadelphia, Kingston NY, Saratoga Springs.

Discovery loop continues: research cluster -> probe feed/robots ->
integrate data row -> live verify count -> next cluster. Candidate
seeds for 100+ additional metros (secondary, college, regional)
collected 2026-12-21; verification pending per cluster. Search
provider rate-limited during swarm; direct feed probing is the
verification route. No Facebook/Instagram/HappeningNext scraping.

Batch 3 (2026-12-21): 146 candidate venues probed direct-domain
(6 parallel clusters: West, Mountain/Southwest, Midwest, South/Texas,
Northeast, Mid-Atlantic/SE). 15 verified structured feeds integrated,
all re-verified through the runtime parser fetching future events:
Songbyrd + DC9 (Washington DC), Ottobar + Metro Baltimore (Baltimore),
The Broadberry (Richmond), Cat's Cradle (Carrboro), Lincoln Theatre
(Raleigh), Grey Eagle + Orange Peel (Asheville), Rubber Gloves
(Denton), Saturn + Avondale Brewing (Birmingham), Proud Larry's
(Oxford MS), Volcanic Theatre Pub (Bend), Uptown Theater (Providence).
Registry now 72 venues, 61 live feeds, 11 no-feed. New metros:
Baltimore, Richmond, Asheville, Birmingham, Oxford, Bend, Providence.
Parkway Theater Minneapolis probed live but skipped: film-heavy
calendar would pollute concert listings. Remaining ~130 probed rooms
had no structured feed, bot-block, or robots-disallowed calendar;
they are outreach/submit candidates, not scraped. Mountain cluster
(Denver/SLC/Boise/Tucson/Albuquerque/Boulder, 17 re-probed) yielded
zero structured feeds.
