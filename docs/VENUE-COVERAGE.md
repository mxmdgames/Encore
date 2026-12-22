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
