# Data Sources & Attribution

God's Eye View's **code** is [MIT](LICENSE)-licensed. **The MIT grant covers the source code only — it does NOT extend to third-party data or visual assets.** Every third-party source keeps its own license and terms. This file documents the live and bundled data sources; bundled 3D-model provenance is recorded in [`public/models/README.md`](public/models/README.md).

How to read this:

- **The non-permissive datasets are carved out, not omitted.** Some bundled data (e.g. TeleGeography, CC BY-NC-SA) isn't MIT-compatible. Rather than hide it, we **bundle it with a clear license carve-out** so the app works out of the box — but it stays under the provider's terms.
- **If your use doesn't fit a dataset's license, remove that dataset.** Most importantly: TeleGeography is **NonCommercial** — commercial users must delete it (or license it from TeleGeography). It's one self-contained folder.
- **Attribution is shown in-app** and listed here. Keep it intact. The required Google/Cesium credit renders on the on-globe credit line (bottom-left, `#cesium-credits`), and every per-layer credit below is registered into the expandable **"Data attribution"** lightbox on that line (`src/data/dataCredits.js` → `viewer.creditDisplay.addStaticCredit`). Both stay visible in clean-view and recording modes.
- **Bundled model attribution lives beside the model files.** [`public/models/README.md`](public/models/README.md) records each shipped model's creator, source, license, and modification status.
- **README media provenance lives beside the media.** [`docs/media/README.md`](docs/media/README.md) records the creator and likeness permissions for the 17 capture GIFs, plus the public source, publication permission, and reuse boundary for the two README PNGs. Third-party content visible within this media remains subject to its provider or owner's terms.

---

## Live sources (fetched at runtime — not stored in this repo)

| Source | Used for | License / terms | Attribution |
|--------|----------|-----------------|-------------|
| **Google Map Tiles API** (Photorealistic 3D Tiles) + Places/Geocoding | The 3D globe, voice scene context, and on-demand nearby installation search | Google Maps Platform ToS (proprietary, your own key + billing) | "Google" / "Google Maps" logo — **shown in-app**, required |
| **OpenSky Network** | Primary worldwide live-flight snapshot | Non-commercial research/education license | Schäfer et al., *"Bringing Up OpenSky"*, IPSN 2014 + opensky-network.org |
| **adsb.lol point API** | Bounded live-flight fallback when OpenSky has no usable snapshot | ODbL 1.0 | adsb.lol contributors; `api.adsb.lol/v2/lat/{lat}/lon/{lon}/dist/{radius}` |
| **adsb.lol** | Military flights + aircraft traces | ODbL 1.0 | "adsb.lol" (ODbL) |
| **AISStream.io** | Live vessels (AIS) | Free, beta, no formal ToS; AIS is a public broadcast | "AISStream.io" (courtesy) |
| **CelesTrak** | Satellite TLEs (SGP4) | US-government-origin data, no license; citation requested | "CelesTrak (celestrak.org), Dr. T.S. Kelso" |
| **The Space Devs — Launch Library 2 v2.3** | Recent launch, payload, stage, and recovery metadata for Space Missions (30d) | [The Space Devs terms of use](https://github.com/TheSpaceDevs/Tutorials/blob/main/faqs/faq_TSD.md#terms-of-use): data may be used and shared in any form; avoid forwarding it without added value; attribution is encouraged (not mandatory). [Official API limits](https://ll.thespacedevs.com/docs/): 15 unauthenticated calls/hour; optional token | "Launch Library 2 — The Space Devs" (courtesy attribution) |
| **USGS** | Earthquakes | U.S. public domain | "Data courtesy of the U.S. Geological Survey" |
| **OpenStreetMap (Overpass API)** | Road geometry for traffic | ODbL 1.0 | "© OpenStreetMap contributors" |
| **TomTom Traffic API** (flow vector tiles) | Live congestion coloring for the traffic layer (optional, BYOK) | [TomTom for Developers terms](https://developer.tomtom.com) (proprietary, your own key; quotas depend on the current account plan) | "Traffic flow data © TomTom" — registered when live mode activates |
| **OpenStreetMap (Overpass API)** | Viewport-bounded mapped installation context for Global Context | ODbL 1.0 | "© OpenStreetMap contributors" (incomplete mapped context) |
| **OpenStreetMap (Nominatim)** | Reverse-geocoded place label in the cockpit Local Info page | ODbL 1.0 + Nominatim usage policy | "© OpenStreetMap contributors" |
| **Open-Meteo** | Current weather in the cockpit Local Info page and cockpit-local dynamic atmospheric effects | [CC BY 4.0 data licence and adjacent-link attribution requirement](https://open-meteo.com/en/licence) | Linked "Weather data by Open-Meteo.com" beside the displayed local data |
| **Google News RSS** | Primary locality-matched headlines in the cockpit Regional News page | [Google News Terms of Service](https://www.google.com/intl/en_us/terms_google_news.html) restrict use to personal, noncommercial use; linked articles remain third-party publisher content and retain publisher terms | "Google News RSS" plus each article's linked publisher/domain |
| **GDELT Project DOC 2.0** | Fail-soft fallback for location-matched cockpit headlines | [GDELT Terms of Use](https://www.gdeltproject.org/about.html#termsofuse): unrestricted academic/commercial/governmental dataset use, with citation and link required; linked articles retain publisher terms | "GDELT Project" plus each article's linked publisher/domain |
| **City of Austin Open Data** | CCTV camera catalog + frames | City of Austin Open Data Terms of Use | "City of Austin, TX — data.austintexas.gov" |
| **Caltrans (cwwp2.dot.ca.gov)** | CCTV camera catalogs + frames, California districts | Public Caltrans traffic camera data | "Caltrans — cwwp2.dot.ca.gov" (courtesy) |
| **TfL Open Data (JamCams)** | CCTV camera catalog + frames, London | [TfL Open Data terms](https://tfl.gov.uk/info-for/open-data-users/) — attribution REQUIRED | "Powered by TfL Open Data. Contains OS data © Crown copyright and database rights" |
| **GBFS (Lyft / BCycle)** | Bikeshare availability | Per-feed (attribution-only) | Credit the operator (e.g. Austin BCycle) + its `license_url` |
| **Global Fishing Watch** (Events API v3) | Vessel Events: apparent fishing, encounters, loitering, port visits, and AIS gaps | **CC BY-NC 4.0 — non-commercial only.** GFW's terms additionally exclude works for hire and internal use supporting a commercial product. Free token, BYOK | "Global Fishing Watch (CC BY-NC 4.0)" |
| **Luchtmeetnet** (RIVM + regional partners) | Air Quality: hourly NO₂/PM2.5/PM10/O₃ concentrations from ~100 Dutch monitoring stations | Open government data, keyless, no registration. Band thresholds referenced to the WHO 2021 Global Air Quality Guidelines | "Luchtmeetnet — RIVM and regional monitoring partners"; WHO 2021 AQG cited as the band reference |
| **Umbra Lab — Open Data Program** (via AWS Open Data) | SAR Coverage: footprints, timing, resolution and look geometry of published synthetic-aperture-radar collections | **CC BY 4.0** — asserted per STAC item, not just in program copy. Commercial use permitted with attribution | "Umbra Lab Inc — Open Data Program (CC BY 4.0)" |
| **Flickr API** | Geo Media: geotagged public photos and videos, searchable by place + taken-date | [Flickr API Terms of Use](https://www.flickr.com/services/api/tos/) (non-commercial by default; your own key). Each item stays under the license its uploader chose | Link back to the photo page on Flickr; per-item license shown on selection |
| **Wikimedia Commons** (`geosearch`) | Geo Media: openly licensed geotagged media | Per-file (CC BY-SA, CC0, public domain). Keyless API, subject to the [Wikimedia API etiquette](https://www.mediawiki.org/wiki/API:Etiquette) | "Wikimedia Commons" + the per-file license and uploader shown on selection |
| **Mapillary** (Graph API) | Geo Media: street-level imagery by bbox + captured-at window | Imagery is CC BY-SA 4.0; API use under [Mapillary's terms](https://www.mapillary.com/terms) (your own token) | "Mapillary (CC BY-SA 4.0)" |
| **Radio Browser** | Geolocated internet-radio station directory and station-level tags | Public-domain directory data under PDDL 1.0; individual broadcaster stream terms apply | "Radio Browser" plus a link to the selected broadcaster |
| **Re:Earth Terrain** (Mapterhorn) | Terrain (keyless globe stacks — OSM etc. — + `/api/terrain/heights` ellipsoidal-height lookups) | Terrain mesh: CC BY 4.0; geoid: EGM2008 (NGA, public domain) | "Terrain (keyless globe stacks): Re:Earth Terrain / Mapterhorn (CC BY 4.0) / EGM2008 (NGA)" |

### Notes on the live sources

- **Google Maps Platform.** You supply your own API key and are bound by [Google's ToS](https://cloud.google.com/maps-platform/terms). Google Maps Content (tiles, geocodes, places) **may not be cached, stored, rehosted, or committed** — this app only ever uses it live, which is the compliant pattern. The "Google" attribution is displayed on the globe and must stay visible. Restrict your key (see [SECURITY.md](SECURITY.md)).
- **OpenSky Network.** Its license is **non-commercial**, and operational use of the REST API in a live product can require a prior written agreement with OpenSky — even for non-profit/government use. If you deploy this commercially, contact OpenSky for your own terms. The flights layer is a toggle and runs anonymously by default.
- **adsb.lol flight fallback.** When OpenSky is unavailable and no last-good OpenSky response exists, the server requests a cached, capped 250 nm adsb.lol point snapshot around the current camera subpoint. This is regional observed context, not worldwide completeness; provenance is exposed in the Flights stats/context row. Military ICAOs remain reconciled through the existing dedicated military registry rather than duplicated.
- **Launch Library 2.** `/api/launches` makes a server-side rolling-30-day query against the supported v2.3 detailed launch endpoint, caches successful responses for 15 minutes in memory and on disk, and serves the last successful response during a throttle or transient outage. Anonymous access is limited to 15 calls/hour; deployments can provide `LL2_API_TOKEN` for authenticated access. The Space Devs' published terms permit using and sharing the API data in any form, ask users not to forward it without adding value, disclaim complete accuracy, and encourage—but do not require—attribution. This app keeps a courtesy credit. Payload and stage/recovery records are shown only when supplied. Failed launches expose their source status and never receive fallback orbit geometry or a live/estimated marker. LL2 supplies launch context and event timing, not continuous ascent telemetry or live orbital state.
- **TfL JamCams.** The camera list comes from the keyless `api.tfl.gov.uk` endpoint (an optional `TFL_APP_KEY` raises its rate limit); frames come from TfL's public S3 bucket. The "Powered by TfL Open Data" attribution is required by TfL's terms and is registered in the Data attribution popover.
- **Radio Browser.** `/api/radio/stations` discovers official API mirrors, makes bounded and coalesced healthy/geolocated HTTPS-station queries, caches the normalized public-domain directory for 45 minutes, and may serve the last good catalog for up to seven days during an outage. Refreshes must meet minimum accepted-query and station coverage before replacing a warm catalog; schema-valid responses whose rows all fail the product's health policy do not count as successful queries. A usable partial cold catalog is explicitly `DEGRADED`, and malformed or empty successful payloads are rejected atomically. Every directory and click-count request rejects redirects, validates all resolved addresses as globally routable (including reserved/documentation IPv4 and special/non-global IPv6 exclusions), and pins the TLS connection to a validated address. Only MP3/AAC non-HLS directory rows with public HTTPS stream targets are returned; favicons are intentionally omitted. Pressing play connects one browser audio element directly to the selected broadcaster and calls the directory's click counter through known-ID-only `POST /api/radio/click/:uuid`. GEV never proxies, caches, records, bundles, or redistributes audio. Radio Browser supplies station-level tags, not dependable current-song or upcoming-program metadata, so Radio filtering never claims either. Direct playback exposes the listener's IP address to the broadcaster, whose own stream terms apply.
- **TomTom Traffic.** Optional and BYOK: without `TOMTOM_API_KEY` the traffic layer runs its built-in simulation and no TomTom data (or attribution) appears. With a key, flow vector tiles are fetched through the server-side `/api/tomtom` proxy (120 s cache + a configurable daily tile-budget governor, default 40,000 requests) and the "Traffic flow data © TomTom" credit is registered in the Data attribution popover the moment live mode activates. Set that governor within the current allowance for your TomTom account; the application default is a safety limit, not a promise of free quota. TomTom data is served live and cached only transiently (≤120 s TTL under `.gev-cache/`, gitignored) — it is not bundled or redistributed. One 23 KB point-in-time tile snapshot is committed as a decode-test fixture (`src/data/fixtures/`, © TomTom, never served to the app).
- **Re:Earth Terrain.** Keyless (no API key). Used two ways: (1) `src/mapStackController.js` swaps in a `Cesium.CesiumTerrainProvider` pointed at Re:Earth's `cesium-mesh/ellipsoid` quantized-mesh endpoint for globe stacks without a Cesium ion token (e.g. OSM), replacing a flat `EllipsoidTerrainProvider`; falls back to the flat provider if the endpoint can't be reached. (2) The server-side `/api/terrain/heights` proxy (disk-cached, serve-stale) resolves per-point ellipsoidal ground height for entity placement. Both are best-effort with a keyless-safe fallback (bundled EGM96 geoid math) if Re:Earth is unreachable.
- **Global Context installation context.** `/api/military-installations` queries only an allow-listed subset of OSM `military=*` and `landuse=military` features inside a maximum 10° non-dateline viewport. It caches and may serve stale mapped context, but it is neither a global installation database nor evidence of capability, activity, or absence. User-requested Google Places results remain separately sourced candidates unless their returned types explicitly establish military classification; generic offices, museums, and similarly ambiguous matches are excluded from military proximity counts.
- **Cockpit regional briefing.** `/api/regional-brief` rounds aircraft coordinates into 0.1° cache cells, caches results for five minutes, and serializes Nominatim calls at no more than one request per second. Google News RSS is queried with the resolved locality/region first; GDELT is used only when that RSS query fails or is empty. Google's published Google News terms restrict that source to personal, noncommercial use, so commercial deployments must disable/replace it or obtain separate permission; GDELT permits commercial dataset use with citation. The Data attribution popover identifies the active headline sources; article links retain publisher attribution. Headlines are location-query matches, not verified incidents, risk rankings, or evidence that a location is safe. Empty, partial, stale, and unavailable source states remain distinct. Open-Meteo supplies current conditions independently of the news source. `WX OFF` disables cockpit weather rendering only; the Local Info briefing still fetches its source-backed weather values and displays the required linked Open-Meteo credit.
- **Shadow Finder (computed, no source).** The only layer with no upstream at all. It solves a shadow observation — the ratio of shadow length to object height, plus a UTC instant — into the circle of locations where the sun would cast that shadow. The maths is NOAA's General Solar Position Calculations (accurate to well under 0.1° for dates near J2000), and it runs entirely in the browser: no key, no network, nothing to rate-limit, cache, or attribute.

  **The answer is a locus, not a location, and the layer never pretends otherwise.** A shadow ratio fixes the sun's ELEVATION but says nothing about its direction, so the observation is underdetermined by exactly one degree of freedom and the honest rendering is the whole circle. Narrowing it takes a second constraint the image may supply — the shadow's compass bearing, terrain, a landmark, or a second shadow at another time. The layer therefore draws a ring and marks the subsolar point, never a pin, and the record it exposes to the voice analyst carries that caveat explicitly so a spoken answer cannot present a locus as a location. Atmospheric refraction is deliberately not modelled: it matters near the horizon, exactly where long shadows make the ratio unreliable anyway, and applying it to a hand measurement would imply precision that is not there. Method popularized by [Bellingcat's ShadowFinder](https://github.com/bellingcat/ShadowFinder).

- **⚠️ Global Fishing Watch is NON-COMMERCIAL.** Like the bundled TeleGeography cables, this is a source whose licence the repository's MIT *code* licence does not cover. GFW's APIs are CC BY-NC 4.0 and their published terms exclude commercial use, works for hire, and internal use supporting a commercial product. The layer is off by default, requires `GFW_API_TOKEN`, and its panel source names the restriction so enabling it is deliberate rather than inherited.

  `/api/vessel-events/events` POSTs to GFW's v3 Events API. **POST rather than GET is required**: the GET form filters only by pre-registered region ids (EEZs, MPAs), and a globe layer needs an arbitrary camera-shaped polygon, which only the POST body's `geometry` accepts. Results are cached fifteen minutes per quantized query; errors are never cached, so a transient failure is retried rather than pinned. The token stays server-side and upstream error bodies are never echoed, because they can quote the Authorization header — only the status is surfaced, which is enough to distinguish bad token (401) from scope (403), contract mismatch (422) and quota (429).

  **Deduplication is required, not an optimization:** GFW documents that an ENCOUNTER is returned once per vessel involved, so a naive render stacks two markers on one position and double-counts every encounter.

  **A gap is an inference, not an accusation.** AIS going quiet has innocent explanations — equipment failure, satellite coverage holes, deliberate suppression in piracy waters — alongside guilty ones. GFW publishes gaps as events worth examining, and both the selection card and the voice-analyst record carry that caveat in words so a spoken answer cannot present a gap as evidence of wrongdoing.

  **Verification status.** Unlike every other live source here, this request shape could not be exercised against authenticated data during development: GFW issues tokens on request, and `GET /v3/events` without one returns `401 {"error":"invalid token"}`. What WAS verified end-to-end (2026-08-26): the proxy's POST reaches `gateway.api.globalfishingwatch.org/v3/events` with its geometry body and is processed as far as authentication, returning a clean `upstream HTTP 401` with no credential leakage. What remains unverified is whether GFW accepts the `geometry` body shape and the `start-date`/`end-date` parameter spellings once authenticated — auth is checked before body validation, so the 401 says nothing either way. The normalizer is therefore written to DISTRUST the contract: coordinates arrive as strings and are range-checked rather than passed through, because GFW's own published response example carries `"lat": "125.2089"`, a latitude that cannot exist.

- **Air quality (Netherlands).** `/api/air-quality/observations` serves the Dutch national network. The upstream separates what a station IS from what it MEASURED, and the two have completely different refresh economics, so they are cached separately: the STATION CATALOGUE costs ~130 requests to build (5 list pages, then one detail call per station because the list carries no coordinates) and changes maybe twice a year, so it is built in the background and cached on disk for a week; MEASUREMENTS cost ONE request for the whole network per pollutant (measured: 266 rows covering 87 stations for a 3-hour NO₂ window) and are cached five minutes. The measurements endpoint 302-redirects to another host, which is followed rather than treated as a failure.

  **Bands are referenced, not invented.** Colouring is expressed as multiples of the pollutant's WHO 2021 Global Air Quality Guideline short-term value (NO₂ 25, PM2.5 15, PM10 45, O₃ 100 µg/m³): ≤50% good, ≤100% fair, ≤200% poor, above that bad. These are HEALTH guidelines, not legal limits — EU limit values are considerably laxer — so exceeding one is coloured as a concern, not as a violation. The reference is stated in the panel and here so a reader can disagree with the scale rather than reverse-engineer it.

  **Siting is part of the reading.** A `Traffic` station sits metres from a kerb and reads high by design; a `Regional` one is deliberately sited away from sources. Two dots of the same colour can mean quite different things, so siting travels with every observation, is shown on selection, and is included in the record the voice analyst sees — otherwise a spoken "worst air" answer would compare a kerbside instrument to a rural one as though they measured the same thing.

  **A missing station is not clean air.** Stations with no reading in the window are omitted entirely rather than drawn neutral, and readings older than three hours are dropped client-side: an offline instrument has not measured anything, and a grey dot on a map reads as a measurement to almost everyone. Coverage is the Netherlands only, and the panel source names the network so an empty globe elsewhere reads as "not covered" rather than "no pollution".

- **Umbra SAR coverage.** `/api/umbra-sar/collects` serves footprints from Umbra's open SAR archive on AWS. This is a **static STAC catalogue on S3, not a STAC API** — a tree of `catalog.json` files with no bbox or datetime query — so the proxy walks it once (measured 2026-08-25: root → year → month → day → item, 242 catalogue files, 1558 items, ~10 s) and filters the resulting index in memory. The index is cached in memory and on disk for 12 h, and a stale index is always preferred over an empty one. Because a full walk costs ~1800 requests, the build runs in the BACKGROUND: the endpoint answers immediately with whatever it has plus `building: true`, and the layer reports `INDEXING` rather than presenting an empty archive as a settled answer.

  **It is an archive, not a feed, and the layer says so.** The newest published collect is 2025-08-13 and the oldest 2024-02-08 — the open-data release lags actual tasking by roughly a year. The panel source therefore reads `ARCHIVE` and the layer's `lastUpdate` reports when *our index* was built, never an upstream freshness claim. An empty view means "nothing in the open archive here", never "nothing was imaged here": Umbra images vastly more than it publishes, and absence of a footprint is not evidence of absence of collection.

  **No imagery is displayed, by measurement rather than by choice.** Products are COG GeoTIFF, NITF and CPHD at 289 MB to 47 GB per collect; there is no thumbnail or preview asset anywhere in the catalogue; and every `assets[].href` sampled was empty (217 of 217) with asset keys that do not match the bucket's real filenames (the item advertises `..._MM.tif` where the bucket holds `..._GEC.tif`). Reconstructing per-file URLs from asset keys returns 404s, so the layer does not synthesize them. What it links instead was verified to resolve: the STAC item, and the task prefix (`umbra:task_id` → `sar-data/tasks/{id}/`) which lists the real products under their real names.

- **Geo Media (geotagged photos and video).** `/api/geo-media/search` fans out to Flickr, Wikimedia Commons, and Mapillary for media within a camera-derived radius and a trailing time window (24 h / 7 d / 30 d / 1 y / all), then merges, radius-filters, window-filters, dedupes, and sorts newest-first. Results are cached five minutes per quantized query. Commons needs a continuation walk rather than one large request: `geosearch` has no date parameter, and MediaWiki streams `coordinates` and `imageinfo` across `continue` pages rather than completing both per page — so rows are merged by `pageid` before normalization and the walk stops as soon as enough in-window records exist. (Measured at the Eiffel Tower on 2026-08-25: reading each page in isolation kept 10 of 160 fetched rows and dated the newest to 2017; merging kept 40 and dated the newest to 2025.) Provider credentials (`FLICKR_API_KEY`, `MAPILLARY_ACCESS_TOKEN`) stay server-side; Commons needs none. Thumbnails are relayed same-origin through `/api/geo-media/thumb`, which will only fetch a URL this proxy itself published — that capability check is the layer's SSRF boundary, and it exists because the overlay compositor draws thumbnails into a shared canvas that a cross-origin image would taint.

  **Instagram, TikTok, X, and Snapchat are not ordinary feeds here, and wiring one up is not a matter of finding the right endpoint.** Instagram's `/locations/{id}/media/recent` was withdrawn in 2018; today's Graph API returns media only for accounts you own or manage, and Hashtag Search carries no coordinates. TikTok's Research API is gated to approved academic institutions and exposes no geo query. X removed geo search from its public API. Snap Map public stories are partner-only. All four are declared in the provider registry with `state: 'unavailable'` and a reason string so the panel says *why* they are absent, and **the application itself never scrapes any of them**.

  Two ways to get Meta data anyway, in order of preference:

  1. **Meta Content Library** — Meta's own sanctioned research access to public Instagram, Facebook, and Threads content (100+ fields, near-real-time, including business/creator accounts and widely-known personal accounts). Gated to approved academic and non-profit researchers through [ICPSR/SOMAR](https://www.icpsr.umich.edu/sites/somar/meta-content-library); since January 2026 the virtual data enclave carries a per-team monthly fee, while the Secure Research Environment remains free compute. No ToS problem and no ban risk. Wire it in through `GEV_GEO_MEDIA_CUSTOM_URL`.
  2. **A self-hosted Instagram bridge** — `GEV_INSTAGRAM_BRIDGE_URL` points the layer at a process the operator runs, wrapping Instagram's *unofficial* mobile API (the endpoints the app itself calls). A reference implementation ships as `tools/instagram-geo-bridge.py`, built on [instagrapi](https://github.com/subzeroid/instagrapi): `location_search(lat, lng)` for nearby location IDs, then `location_medias_recent(pk)`. **This violates Meta's Terms of Service and the account it authenticates with can be permanently banned** — the same warning [Bellingcat's instagram-location-search](https://github.com/bellingcat/instagram-location-search) carries. It is off unless an operator sets that variable, the layer marks the provider `UNOFFICIAL` in the panel, and the bridge throttles hard (6 s between upstream calls, 400/day, 1 h proximity cache, persisted session) because the layer's camera-driven re-query cadence pointed straight at Instagram is what gets accounts banned.

  Bridge output is treated as **untrusted input** regardless of which of the two it is: every field is re-validated by `createBridgeRecordNormalizer`, and a media or page URL that is not plain HTTPS is dropped rather than handed to `new Image()` or `window.open()`.

  What the layer shows is *public media that carries coordinates*, which is not the same as a realtime social feed: Flickr and Commons index on upload, so an item can appear days after it was taken, and coverage is uneven — dense around landmarks and Mapillary-driven streets, sparse elsewhere. A quiet result is an absence of geotagged public uploads, never evidence that nothing happened at that place. Each item keeps its provider, timestamp, uploader, and license visible, and links back to the original rather than rehosting it. Nothing is cached to disk or redistributed.

- **Dynamic weather presentation.** While cockpit mode is active, `/api/weather-effects` requests current Open-Meteo observations for the aircraft/camera location, rounds coordinates into 0.1° cache cells, caches results for five minutes, and may retain a stale observation for up to 30 minutes during a transient outage. WMO condition code selects the visual family; observed cloud cover, precipitation, visibility, wind speed, and wind direction bound its strength and motion. Missing or expired weather renders no synthetic atmospheric effect, and normal globe view never renders the weather overlay.

---

## Bundled snapshots (committed under `src/data/local_data/`)

Static datasets shipped in the repo for an out-of-the-box experience. **None are MIT** — each keeps its own license (see the carve-out in [LICENSE](LICENSE)). Each folder also has its own provenance README.

| Dataset | Folder | License | Commercial use? | Attribution |
|---------|--------|---------|-----------------|-------------|
| **Datacenters** (~4.3K) | `datacenters/` | **ODbL 1.0** (OpenStreetMap extract) | ✅ (attribution + share-alike on data) | "© OpenStreetMap contributors" |
| **Dams** (704) | `dams/` | **ODbL 1.0** (OpenInfraMap / OSM extract) | ✅ (attribution + share-alike on data) | "© OpenStreetMap contributors" (+ Open Infrastructure Map) |
| **TeleGeography Submarine Cable Map** (712 cables + 1,917 landing points) | `telegeography_submarine_cables/` | **CC BY-NC-SA 3.0** | ❌ **NonCommercial — remove for commercial use** | "© TeleGeography — submarinecablemap.com" |
| **Natural Earth physical regions** (1,046 land + 292 marine named polygons) | `natural_earth/` | **Public domain** | ✅ (no restrictions) | "Made with Natural Earth" (courtesy credit — not legally required) |
| **DataSF Analysis Neighborhoods** (41 SF neighborhood polygons) | `neighborhoods/` | **PDDL 1.0** (public domain) | ✅ (no restrictions) | "City & County of San Francisco — DataSF" (courtesy — not legally required) |

### ⚠️ TeleGeography is bundled but NonCommercial

The submarine-cable GeoJSON is **CC BY-NC-SA 3.0** (Attribution-**NonCommercial**-**ShareAlike**). It is bundled so the cables layer works out of the box, but it is **not covered by this project's MIT license**. CC BY-NC-SA permits redistribution with attribution and share-alike — which is exactly how it ships here — but the **NonCommercial** clause means:

> If you use God's Eye View commercially, delete `src/data/local_data/telegeography_submarine_cables/` (or obtain a commercial license from TeleGeography). It is one self-contained folder; the rest of the app runs without it.

The richer structured dataset is licensed separately/commercially by TeleGeography.

### ODbL share-alike (datacenters, dams)

The OSM-derived datasets are under the **Open Database License**. ODbL's share-alike applies to the **data / derived database, not this MIT-licensed code** — the two coexist (exactly how Open Infrastructure Map ships: MIT software + ODbL data). If you publicly distribute a *modified* version of these databases, you must offer it under ODbL. Keep the "© OpenStreetMap contributors" notice (link: https://www.openstreetmap.org/copyright).

The bundled public-release copies omit contact-oriented tags and any note value
that contains an email or phone identifier. Those fields are not used by the
application. This privacy transform does not change feature geometry, identity,
name, operator, capacity, or river metadata, and the resulting derived databases
remain under ODbL 1.0.

### NASA FIRMS acknowledgement

> We acknowledge the use of data and/or imagery from NASA's Fire Information for Resource Management System (FIRMS) (https://earthdata.nasa.gov/firms), part of NASA's Earth Observing System Data and Information System (EOSDIS).

FIRMS active fires are **fetched live at runtime** (CC0 / U.S. public domain data): the
`/api/firms` server-side proxy merges the three VIIRS NRT sources (NOAA-20, NOAA-21,
Suomi-NPP) clamped to the trailing 24 h, cached 30 min to respect the shared MAP_KEY
transaction quota. Requires a free `FIRMS_MAP_KEY`
(https://firms.modaps.eosdis.nasa.gov/api/map_key/); the layer is empty without it.
The former bundled 2026-05-25 snapshot was removed 2026-07-16.

### Natural Earth physical regions (`natural_earth/`)

Curated from the **Natural Earth 10m physical vectors** (https://www.naturalearthdata.com/ —
fetched from the canonical `nvkelso/natural-earth-vector` GitHub repo, commit
`ca96624a56bd078437bca8184e78163e5039ad19`, 2026-07-28): `ne_10m_geography_regions_polys`
(mountain ranges, deserts, plateaus, peninsulas, islands, …) → `regions.json` and
`ne_10m_geography_marine_polys` (seas, gulfs, straits, bays) → `marine.json`. They back the
voice-annotation resolver's named-natural-region lookup (`src/data/naturalEarthRegions.js`),
so "outline the Alps" draws the real range polygon offline.

Curation (provenance in each file's `meta` header): named features only, outer rings only,
Douglas-Peucker simplified at ~0.01° with coordinates rounded to 3 decimals, sub-20 km²
MultiPolygon crumbs and zero-area sliver artifacts dropped (7.3 MB source → 2.5 MB pack).

Natural Earth is **public domain** (no permission needed, no attribution legally required —
https://www.naturalearthdata.com/about/terms-of-use/). We credit anyway: "Made with Natural
Earth". Registration in the in-app `dataCredits.js` attribution list ships with the resolver
wiring (see below).

### DataSF Analysis Neighborhoods (`neighborhoods/`)

`neighborhoods/san-francisco.json` bundles the City & County of San Francisco's official
**"Analysis Neighborhoods"** dataset (41 neighborhood polygons; DataSF dataset `j2bu-swwd`,
catalog map view
[`p5b7-5n3h`](https://data.sfgov.org/Geographic-Locations-and-Boundaries/Analysis-Neighborhoods-Map/p5b7-5n3h)).
It backs the voice-annotation resolver's offline neighborhood-boundary lookup
(`src/data/neighborhoodPolygons.js`), so "outline Chinatown" draws the city's real
boundary polygon with no network dependency.

The dataset is licensed **PDDL 1.0** (Open Data Commons Public Domain Dedication and
License — public domain; the DataSF metadata declares `licenseId: "PDDL"`). No attribution
is legally required; we note the source here and in the folder's `SOURCE.md`, which records
the retrieval date (2026-07-30), exact download URL, license evidence, and the
deterministic transform (`scripts/build-sf-neighborhoods.mjs`: `nhood` → `name`, ~2 m
Douglas-Peucker simplification, 6-decimal rounding).

---

## In-app attribution

The required Google Maps / Cesium credit renders on the on-globe credit line (`#cesium-credits`, bottom-left) and must stay visible — including in clean-view and recording modes (the whole line, logo + "Google Maps" + the "Data attribution" link, stays on screen; only the GEV panels/HUD fade). The layer-specific credits (adsb.lol, TeleGeography, OSM datacenters/dams/roads, NASA FIRMS, CelesTrak, USGS, City of Austin, GBFS, Radio Browser, OpenSky, AISStream) are registered into the expandable **"Data attribution"** popover on that credit line via `viewer.creditDisplay.addStaticCredit(new Cesium.Credit(html, /* showOnScreen */ false))` — see `src/data/dataCredits.js`. When you add a new data source, add its license and attribution to this file **and** append an entry to `DATA_CREDITS` in `src/data/dataCredits.js` so it surfaces in the app.
