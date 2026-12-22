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

Batch 4 (2026-12-21 evening): 149 candidate venues probed direct-domain
in 4 parallel clusters (Southeast/South, Midwest/Plains, West/Mountain,
Northeast), robots checked, no social scraping. 35 verified structured
feeds integrated and re-verified through the runtime parser (35/35,
future events): Hi Tone (Memphis), Flicker (Athens GA), Charleston Pour
House + Royal American (Charleston), Jack Rabbits (Jacksonville),
Barrelhouse Ballroom (Chattanooga), Lilypad + Club Passim (Cambridge/
Boston), Monkey House (Winooski/Burlington), One Longfellow Square
(Portland ME), AS220 + Fete + The Met (Providence/Pawtucket), Bowstring
Brewyard (Wilmington NC), 5 Points (Roanoke), Canal Club + Ember +
Gallery5 (Richmond), Big Dipper (Spokane), Harlow's (Sacramento), Swan
Dive (Las Vegas), Larimer Lounge + Lost Lake + Globe Hall + HQ (Denver,
first Denver feeds; /events/ jsonld-detail was the unlock), Catalyst
(Santa Cruz), Northside Tavern (Cincinnati), Thunderbird (Pittsburgh),
Waiting Room (Omaha), Intersection + Elevation + Stache (Grand Rapids,
shared feed, locationContains per room), Cain's Ballroom (Tulsa), Four
Quarter Bar (North Little Rock), Kirby's Beer Store (Wichita).
Registry now 107 venues, 96 live feeds, 11 no-feed. 18 new metros:
memphis, athens, charleston, jacksonville, chattanooga, burlington,
portlandme, wilmingtonnc, roanoke, spokane, sacramento, santacruz,
cincinnati, omaha, grandrapids, tulsa, littlerock, wichita.
Zero-feed cities this batch (TicketWeb/AXS/Dice/Eventbrite embeds, Wix/
SPA, or 403 walls): Nashville, Orlando, Tampa, Miami, Knoxville,
Lexington, Savannah, Columbia SC, Columbus, Kansas City, Madison,
Des Moines, Boise, Missoula, San Antonio, El Paso, Flagstaff, Santa Fe,
Albuquerque, Salt Lake City, NYC, New Haven, Harrisburg, Charlottesville.
Those rooms are outreach/submit candidates, not scraped. A future
RHP/TicketWeb or Webflow-JS parser type would unlock Exit/In, Music
Farm, The Senate, Minglewood, Will's Pub, recordBar/miniBar, Vanguard.

Auto-discovery (2026-12-22): registry totals above are the curated
lane. Runtime-discovered venues live in Upstash
(`encore:venue-discovery:*`), never in this ledger by hand; the
admin `venueCoverage.discovery` block is their ledger (candidates,
accepted/rejected with reasons, last run). Discovery audit entries
mirror the batch fields above: date, city, venue, seed site, feed
type/URL, future-event count, identity basis, verdict reason.
See docs/WORKFLOWS.md "Venue auto-discovery" for flag, canary, and
rollback. First audit run: pending the next daily checker after
deploy (audit is the unset default; nothing publishes until
`ENCORE_VENUE_DISCOVERY=on`).
