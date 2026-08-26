/**
 * @module geoMediaProviders
 * @description Provider registry and pure normalization for the Geo Media
 * layer — geotagged public photos and videos near a point, within a trailing
 * time window.
 *
 * WHY THIS MODULE HAS NO CESIUM AND NO NETWORK CALLS
 * --------------------------------------------------
 * It is imported by BOTH the browser layer (`geoMedia.js`) and the dev-server
 * proxy (`geoMediaProxy` in vite.config.js). One shared module means the
 * client and the key-brokering server cannot disagree about what a query means
 * or what a normalized record looks like. Everything here is a pure function
 * over plain values so both sides — and the unit tests — run the same code.
 *
 * WHAT "SOCIAL MEDIA" CAN AND CANNOT MEAN HERE
 * --------------------------------------------
 * The honest state of the public web, and the reason this layer names three
 * providers rather than the ones people ask for first:
 *
 *   Instagram  — NO. The `/locations/{id}/media/recent` endpoint that made
 *                location browsing possible was withdrawn in 2018. Today's
 *                Instagram Graph API returns media for accounts YOU own or
 *                manage; Hashtag Search is business-account-only and carries
 *                no coordinates. There is no public, ToS-compliant way to ask
 *                "what was posted at this place". Scraping is a ToS violation
 *                and is deliberately not implemented.
 *   TikTok     — NO. The Research API is gated to approved academic
 *                institutions and exposes no geo query.
 *   X/Twitter  — NO. Geo search was removed from the public API surface.
 *   Snapchat   — NO. Snap Map public stories are a partner-only integration.
 *
 * So the layer is built on the feeds that DO answer the question the user is
 * actually asking — "show me photos and videos taken at this place recently":
 *
 *   Flickr     — LIVE. `flickr.photos.search` takes lat/lon/radius plus
 *                min/max taken-date, returns photos AND videos. Free key.
 *   Wikimedia  — LIVE, keyless. Commons `geosearch` over the File namespace.
 *     Commons    Openly licensed, heavily used for landmarks and events.
 *   Mapillary  — LIVE. Street-level imagery, bbox + captured-at window. Free
 *                token. This is the one that reliably has ground-level
 *                coverage of ordinary streets.
 *
 * Unavailable providers are NOT hidden from the registry. They ship with
 * `state: 'unavailable'` and a reason string so the panel can say WHY
 * Instagram is absent, matching the project rule that a layer keeps its
 * source and freshness state visible instead of failing silently.
 *
 * BRING-YOUR-OWN ADAPTER
 * ----------------------
 * `custom` is a declared provider that stays `unavailable` until the operator
 * points `GEV_GEO_MEDIA_CUSTOM_URL` at an endpoint returning
 * `{ records: GeoMediaRecord[] }` in the canonical shape below. That is the
 * supported path for anyone who DOES hold authorized access to a walled feed
 * (their own Instagram Business account media, a newsroom archive, a licensed
 * aggregator) without this repository shipping the violation itself.
 *
 * @typedef {object} GeoMediaRecord
 * @property {string} id Stable `provider:nativeId` identity.
 * @property {string} provider Provider id (`flickr`, `wikimedia`, ...).
 * @property {'photo'|'video'} kind Media kind.
 * @property {number} lat Latitude in degrees.
 * @property {number} lon Longitude in degrees.
 * @property {number|null} capturedAtMs Capture (or upload) epoch ms, null when
 *   the provider reports no usable timestamp.
 * @property {string} title Human title, possibly empty.
 * @property {string|null} author Attributed uploader/creator.
 * @property {string|null} thumbnailUrl Small still image for the globe card.
 * @property {string|null} pageUrl Canonical page on the provider.
 * @property {string|null} license Short license label where the provider
 *   publishes one.
 */

/**
 * Trailing time windows offered by the layer, newest-first in the UI.
 * `id` is the durable token used in share links and the proxy query.
 * A null `ms` means "no lower bound" (everything the provider will return).
 */
export const GEO_MEDIA_WINDOWS = Object.freeze([
  Object.freeze({ id: '24h', label: '24H', ms: 24 * 3600_000 }),
  Object.freeze({ id: '7d', label: '7D', ms: 7 * 24 * 3600_000 }),
  Object.freeze({ id: '30d', label: '30D', ms: 30 * 24 * 3600_000 }),
  Object.freeze({ id: '1y', label: '1Y', ms: 365 * 24 * 3600_000 }),
  Object.freeze({ id: 'all', label: 'ALL', ms: null }),
]);

export const GEO_MEDIA_WINDOW_IDS = Object.freeze(GEO_MEDIA_WINDOWS.map((w) => w.id));
export const DEFAULT_GEO_MEDIA_WINDOW = '30d';

const WINDOW_BY_ID = new Map(GEO_MEDIA_WINDOWS.map((w) => [w.id, w]));

/**
 * Provider registry. `state: 'live'` providers are queried; `'unavailable'`
 * providers exist so the UI can explain their absence rather than pretend the
 * platform was never asked for.
 *
 * `keyEnvVar` names a SERVER-SIDE variable. No provider credential is ever
 * exposed to the browser — the layer always talks to the same-origin proxy.
 */
export const GEO_MEDIA_PROVIDERS = Object.freeze([
  Object.freeze({
    id: 'flickr',
    label: 'Flickr',
    short: 'FLK',
    state: 'live',
    keyEnvVar: 'FLICKR_API_KEY',
    keyRequired: true,
    accent: '#ff4d8d',
    /** Flickr caps a radial search at 32 km. */
    maxRadiusKm: 32,
    blurb: 'Geotagged public photos and videos, searchable by taken-date.',
  }),
  Object.freeze({
    id: 'wikimedia',
    label: 'Wikimedia Commons',
    short: 'WMC',
    state: 'live',
    keyEnvVar: null,
    keyRequired: false,
    accent: '#4dc3ff',
    /** Commons `geosearch` caps `ggsradius` at 10 km. */
    maxRadiusKm: 10,
    blurb: 'Openly licensed geotagged media. No key required.',
  }),
  Object.freeze({
    id: 'mapillary',
    label: 'Mapillary',
    short: 'MPY',
    state: 'live',
    keyEnvVar: 'MAPILLARY_ACCESS_TOKEN',
    keyRequired: true,
    accent: '#00ff88',
    maxRadiusKm: 25,
    blurb: 'Street-level imagery with a captured-at window.',
  }),
  Object.freeze({
    id: 'custom',
    label: 'Custom feed',
    short: 'CST',
    state: 'unavailable',
    keyEnvVar: 'GEV_GEO_MEDIA_CUSTOM_URL',
    keyRequired: true,
    accent: '#ffaa00',
    maxRadiusKm: 50,
    reason: 'Set GEV_GEO_MEDIA_CUSTOM_URL to an endpoint returning canonical records.',
    blurb: 'Operator-supplied adapter for a feed you are authorized to read.',
  }),
  Object.freeze({
    id: 'instagram',
    label: 'Instagram',
    short: 'IG',
    // Unavailable IN THIS APP by default. There is no endpoint this repo can
    // call: Meta withdrew the location API in 2018, and the Graph API returns
    // only media you own. It becomes queryable when the OPERATOR stands up
    // their own bridge and points GEV_INSTAGRAM_BRIDGE_URL at it — see
    // `tools/instagram-geo-bridge.py` and the warnings that come with it.
    state: 'unavailable',
    keyEnvVar: 'GEV_INSTAGRAM_BRIDGE_URL',
    keyRequired: true,
    accent: '#c13584',
    maxRadiusKm: 10,
    unofficial: true,
    reason: 'No public location API since 2018. Needs a self-hosted bridge (GEV_INSTAGRAM_BRIDGE_URL).',
    blurb: 'Operator-hosted bridge over Instagram\'s unofficial mobile API. Violates Meta\'s ToS and risks the account it authenticates with.',
  }),
  Object.freeze({
    id: 'tiktok',
    label: 'TikTok',
    short: 'TT',
    state: 'unavailable',
    keyEnvVar: null,
    keyRequired: false,
    accent: '#69c9d0',
    reason: 'Research API is academic-only and exposes no geo query.',
    blurb: 'No public geo search exists.',
  }),
  Object.freeze({
    id: 'x',
    label: 'X / Twitter',
    short: 'X',
    state: 'unavailable',
    keyEnvVar: null,
    keyRequired: false,
    accent: '#9aa7b2',
    reason: 'Geo search was removed from the public API surface.',
    blurb: 'No public geo search exists.',
  }),
]);

export const GEO_MEDIA_PROVIDER_IDS = Object.freeze(GEO_MEDIA_PROVIDERS.map((p) => p.id));
const PROVIDER_BY_ID = new Map(GEO_MEDIA_PROVIDERS.map((p) => [p.id, p]));

/** Providers the layer will actually query when their credential is present. */
export const LIVE_GEO_MEDIA_PROVIDER_IDS = Object.freeze(
  GEO_MEDIA_PROVIDERS.filter((p) => p.state === 'live').map((p) => p.id),
);

/**
 * Look up one provider descriptor.
 * @param {string} id Provider id.
 * @returns {object|null} Frozen descriptor, or null when unknown.
 */
export function geoMediaProvider(id) {
  return PROVIDER_BY_ID.get(String(id || '')) || null;
}

/**
 * One-character share-link codes for the selectable providers. These are
 * DURABLE: a code already written into a link must keep meaning the same
 * provider, so entries are added, never reassigned.
 */
export const GEO_MEDIA_PROVIDER_CODES = Object.freeze({
  flickr: 'f',
  wikimedia: 'w',
  mapillary: 'm',
  custom: 'c',
  instagram: 'i',
});
const CODE_TO_PROVIDER = Object.freeze(Object.fromEntries(
  Object.entries(GEO_MEDIA_PROVIDER_CODES).map(([id, code]) => [code, id]),
));

/** Providers a user may select. Walled platforms are declared but never selectable. */
export const SELECTABLE_GEO_MEDIA_PROVIDER_IDS = Object.freeze(
  Object.keys(GEO_MEDIA_PROVIDER_CODES),
);

/** Canonical default selection: every live provider. */
export const DEFAULT_GEO_MEDIA_PROVIDER_SELECTION = LIVE_GEO_MEDIA_PROVIDER_IDS.join(',');

/**
 * Canonicalize a provider selection to a comma-joined string in registry order.
 *
 * An EMPTY selection is rejected (null) rather than preserved: "no providers"
 * and "layer off" are the same picture, and the layer already has a toggle for
 * that. Returning null lets the codec fall back to the default instead of
 * persisting a state that renders nothing but still polls.
 *
 * @param {string|string[]} value Selection as a list or comma string.
 * @returns {string|null} Canonical selection, or null when nothing valid remains.
 */
export function normalizeGeoMediaProviderSelection(value) {
  const requested = Array.isArray(value)
    ? value.map(String)
    : String(value ?? '').split(',').map((part) => part.trim());
  const selected = SELECTABLE_GEO_MEDIA_PROVIDER_IDS.filter((id) => requested.includes(id));
  return selected.length ? selected.join(',') : null;
}

/**
 * Encode a canonical selection as its compact share-link code string.
 * @param {string} value Canonical selection.
 * @returns {string} Concatenated one-character codes, in registry order.
 */
export function encodeGeoMediaProviderSelection(value) {
  return String(value ?? '')
    .split(',')
    .map((id) => GEO_MEDIA_PROVIDER_CODES[id.trim()])
    .filter(Boolean)
    .join('');
}

/**
 * Decode a share-link code string back to a canonical selection.
 * An unknown code invalidates the WHOLE token rather than being skipped: a
 * silently shortened selection is a different view than the one shared.
 * @param {string} code Concatenated one-character codes.
 * @returns {string|null} Canonical selection, or null when malformed.
 */
export function decodeGeoMediaProviderSelection(code) {
  const text = String(code ?? '').trim();
  if (!text || text.length > SELECTABLE_GEO_MEDIA_PROVIDER_IDS.length) return null;
  const ids = [];
  for (const character of text) {
    const id = CODE_TO_PROVIDER[character];
    if (!id || ids.includes(id)) return null;
    ids.push(id);
  }
  return normalizeGeoMediaProviderSelection(ids);
}

/**
 * Resolve a trailing window id to its span in milliseconds.
 * @param {string} windowId One of GEO_MEDIA_WINDOW_IDS.
 * @returns {number|null} Span in ms, or null for the unbounded `all` window.
 */
export function geoMediaWindowMs(windowId) {
  return WINDOW_BY_ID.get(String(windowId || ''))?.ms ?? null;
}

/**
 * Human label for a window id, for chips and card text.
 * @param {string} windowId One of GEO_MEDIA_WINDOW_IDS.
 * @returns {string} Short uppercase label, or '' when unknown.
 */
export function geoMediaWindowLabel(windowId) {
  return WINDOW_BY_ID.get(String(windowId || ''))?.label ?? '';
}

// --- Query bounds -----------------------------------------------------------

/** Smallest accepted search radius. Below this the providers return nothing useful. */
export const GEO_MEDIA_MIN_RADIUS_KM = 0.25;
/**
 * Largest radius the layer will ask for. Individual providers clamp further
 * down to their own ceiling (Commons at 10 km, Flickr at 32 km) — this is the
 * outer bound on what a camera altitude may request at all.
 */
export const GEO_MEDIA_MAX_RADIUS_KM = 50;
/** Per-provider result ceiling. Keeps one noisy city block from flooding the globe. */
export const GEO_MEDIA_MAX_LIMIT = 250;
export const GEO_MEDIA_DEFAULT_LIMIT = 120;

/**
 * Coerce to a finite number, or null.
 *
 * `null` and `''` are rejected EXPLICITLY: `Number(null)` and `Number('')` are
 * both `0`, so a bare `Number.isFinite` guard turns "not reported" into a real
 * value. That matters most for `capturedAtMs` — a bridge that sends an explicit
 * `null` for an unknown timestamp (as the reference bridge does) would
 * otherwise have every such item dated to 1970 and sorted as ancient, instead
 * of being correctly treated as unknown-age and excluded from bounded windows.
 * @param {*} value Candidate.
 * @returns {number|null}
 */
function finite(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'boolean') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * Canonicalize an externally supplied query — a URL query string on the proxy
 * side, a camera-derived object on the client side — into the exact shape both
 * sides agree on. Out-of-range numbers are CLAMPED (a too-large radius is a
 * reasonable ask made too eagerly); structurally invalid coordinates are
 * REJECTED, because a query with no place is not a smaller query.
 *
 * @param {object} candidate Raw query values.
 * @returns {{lat:number, lon:number, radiusKm:number, windowId:string,
 *   providers:string[], limit:number}|null} Normalized query, or null when the
 *   coordinates are unusable.
 */
export function normalizeGeoMediaQuery(candidate) {
  const input = candidate && typeof candidate === 'object' ? candidate : {};
  const lat = finite(input.lat);
  const lon = finite(input.lon);
  if (lat === null || lon === null) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;

  const radiusRaw = finite(input.radiusKm);
  const radiusKm = radiusRaw === null
    ? 5
    : clamp(radiusRaw, GEO_MEDIA_MIN_RADIUS_KM, GEO_MEDIA_MAX_RADIUS_KM);

  const windowId = WINDOW_BY_ID.has(String(input.windowId))
    ? String(input.windowId)
    : DEFAULT_GEO_MEDIA_WINDOW;

  const requested = Array.isArray(input.providers)
    ? input.providers.map(String)
    : (typeof input.providers === 'string' && input.providers
      ? input.providers.split(',').map((part) => part.trim())
      : null);
  // Registry order, not caller order, owns provider ordering so a cache key
  // built from this query is stable however the caller spelled the list.
  const providers = requested === null
    ? [...LIVE_GEO_MEDIA_PROVIDER_IDS]
    : GEO_MEDIA_PROVIDER_IDS.filter((id) => requested.includes(id));

  const limitRaw = finite(input.limit);
  const limit = limitRaw === null
    ? GEO_MEDIA_DEFAULT_LIMIT
    : Math.floor(clamp(limitRaw, 1, GEO_MEDIA_MAX_LIMIT));

  return {
    lat: Math.round(lat * 1e5) / 1e5,
    lon: Math.round(lon * 1e5) / 1e5,
    radiusKm: Math.round(radiusKm * 100) / 100,
    windowId,
    providers,
    limit,
  };
}

/**
 * Stable cache key for a normalized query, quantized so small camera drifts
 * reuse one upstream fetch instead of spending a provider call per pixel.
 * @param {object} query Normalized query from normalizeGeoMediaQuery.
 * @param {number} [decimals=3] Coordinate quantization (3 ≈ 110 m).
 * @returns {string} Cache key.
 */
export function geoMediaCacheKey(query, decimals = 3) {
  const q = (value) => value.toFixed(decimals);
  return [
    q(query.lat),
    q(query.lon),
    query.radiusKm.toFixed(2),
    query.windowId,
    query.providers.join('+'),
    String(query.limit),
  ].join('|');
}

/**
 * Axis-aligned bounding box enclosing a radial query, for the providers that
 * take a bbox rather than a centre and radius (Mapillary).
 *
 * Longitude degrees shrink with latitude, so the lon half-span is divided by
 * cos(lat). Near the poles that divisor collapses toward zero, which would
 * produce a box wider than the world — it is floored so the box saturates at
 * the full lon range instead of inverting.
 *
 * @param {number} lat Centre latitude.
 * @param {number} lon Centre longitude.
 * @param {number} radiusKm Radius in kilometres.
 * @returns {{minLon:number, minLat:number, maxLon:number, maxLat:number}}
 */
export function geoMediaBoundingBox(lat, lon, radiusKm) {
  const latSpan = radiusKm / 111.32;
  const cos = Math.max(0.01, Math.cos((lat * Math.PI) / 180));
  const lonSpan = Math.min(180, radiusKm / (111.32 * cos));
  return {
    minLon: clamp(lon - lonSpan, -180, 180),
    minLat: clamp(lat - latSpan, -90, 90),
    maxLon: clamp(lon + lonSpan, -180, 180),
    maxLat: clamp(lat + latSpan, -90, 90),
  };
}

/**
 * Great-circle distance in kilometres. Used to drop provider rows that fall
 * outside the requested radius after a bbox-shaped upstream query.
 * @param {number} lat1 First latitude.
 * @param {number} lon1 First longitude.
 * @param {number} lat2 Second latitude.
 * @param {number} lon2 Second longitude.
 * @returns {number} Distance in km.
 */
export function geoMediaDistanceKm(lat1, lon1, lat2, lon2) {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
}

// --- Upstream request builders ---------------------------------------------

/**
 * Window bounds as epoch ms. `all` yields a null lower bound.
 * @param {string} windowId Window id.
 * @param {number} nowMs Reference time.
 * @returns {{startMs:number|null, endMs:number}}
 */
export function geoMediaWindowBounds(windowId, nowMs) {
  const span = geoMediaWindowMs(windowId);
  return { startMs: span === null ? null : nowMs - span, endMs: nowMs };
}

function unixSeconds(ms) {
  return Math.floor(ms / 1000);
}

/**
 * Build the Flickr `photos.search` URL for a normalized query.
 *
 * `has_geo=1` plus an explicit lat/lon/radius is what makes this a PLACE
 * query rather than a text one. `sort=date-taken-desc` puts the newest media
 * first so the per-provider limit truncates the tail, not the head.
 *
 * @param {object} query Normalized query.
 * @param {string} apiKey Flickr API key (server-side only).
 * @param {number} nowMs Reference time.
 * @returns {string} Absolute upstream URL.
 */
export function buildFlickrRequestUrl(query, apiKey, nowMs) {
  const { startMs, endMs } = geoMediaWindowBounds(query.windowId, nowMs);
  const url = new URL('https://api.flickr.com/services/rest/');
  url.searchParams.set('method', 'flickr.photos.search');
  url.searchParams.set('api_key', apiKey);
  url.searchParams.set('format', 'json');
  url.searchParams.set('nojsoncallback', '1');
  url.searchParams.set('has_geo', '1');
  url.searchParams.set('lat', String(query.lat));
  url.searchParams.set('lon', String(query.lon));
  url.searchParams.set('radius', String(Math.min(query.radiusKm, 32)));
  url.searchParams.set('radius_units', 'km');
  url.searchParams.set('media', 'all');
  url.searchParams.set('sort', 'date-taken-desc');
  url.searchParams.set('content_type', '1');
  url.searchParams.set('per_page', String(Math.min(query.limit, 250)));
  url.searchParams.set('extras', 'geo,url_s,url_m,date_taken,date_upload,owner_name,media,license');
  if (startMs !== null) url.searchParams.set('min_taken_date', String(unixSeconds(startMs)));
  url.searchParams.set('max_taken_date', String(unixSeconds(endMs)));
  return url.toString();
}

/**
 * How many pages one Commons request may carry `imageinfo` for.
 *
 * This is NOT the geosearch ceiling (that is 500) — it is the MediaWiki limit
 * on `prop=imageinfo` when `iiurlwidth` is requested, because each entry makes
 * the thumbnailer do work. Asking the GENERATOR for more than this does not
 * fail; it silently returns pages with `coordinates` and NO `imageinfo`, which
 * this module then has to drop for want of a URL and a timestamp. Measured
 * against Commons on 2026-08-25 at the Eiffel Tower: `ggslimit=500` returned
 * 500 pages of which 499 had no imageinfo and 1 survived normalization.
 *
 * So the generator is pinned here and extra candidates are fetched by
 * FOLLOWING `continue`, not by asking for a bigger page.
 */
export const WIKIMEDIA_IMAGEINFO_BATCH_LIMIT = 50;

/**
 * How many pages to walk when the trailing window is bounded.
 *
 * Two separate reasons the walk exists, both measured against Commons:
 *
 *  1. `geosearch` takes NO date parameter — unlike Flickr and Mapillary it
 *     returns the files NEAREST the point, oldest uploads included, and the
 *     window cut happens locally afterwards. At a landmark with decades of
 *     uploads the nearest 50 files can contain nothing from the last 30 days.
 *  2. MediaWiki delivers `coordinates` and `imageinfo` ACROSS continuations,
 *     not per page. The first response at the Eiffel Tower carried imageinfo
 *     for all 40 rows but coordinates for only 10, with
 *     `continue: {cocontinue: …}` promising the rest. A client that reads each
 *     page in isolation therefore discards three quarters of what it fetched
 *     (see mergeWikimediaPages).
 *
 * So the budget covers property completion AND generator advance. Unbounded
 * queries only need as many pages as they will keep.
 */
export const WIKIMEDIA_MAX_BOUNDED_PAGES = 8;

/**
 * Merge Commons page objects from several continuation responses by `pageid`.
 *
 * REQUIRED, not an optimization. MediaWiki's continuation protocol streams
 * each requested property independently: one response can carry a page's
 * `imageinfo` while a later one carries its `coordinates`. Normalizing each
 * response on its own drops every row whose halves did not arrive together —
 * which is most of them. Merging first is what the API asks clients to do.
 *
 * Earlier values win on conflict; later pages only FILL IN what is missing, so
 * a re-merge as the walk grows is stable.
 *
 * @param {object[][]} pageBatches Row arrays, in the order they were fetched.
 * @returns {object[]} One merged row per page id.
 */
export function mergeWikimediaPages(pageBatches) {
  const byId = new Map();
  for (const batch of Array.isArray(pageBatches) ? pageBatches : []) {
    for (const row of Array.isArray(batch) ? batch : []) {
      const pageid = Number(row?.pageid);
      if (!Number.isFinite(pageid)) continue;
      const existing = byId.get(pageid);
      if (!existing) {
        byId.set(pageid, { ...row });
        continue;
      }
      if (!existing.coordinates && row.coordinates) existing.coordinates = row.coordinates;
      if (!existing.imageinfo && row.imageinfo) existing.imageinfo = row.imageinfo;
      if (!existing.title && row.title) existing.title = row.title;
    }
  }
  return [...byId.values()];
}

/**
 * Build one Wikimedia Commons geosearch request URL. Keyless.
 *
 * `ggsnamespace=6` restricts the generator to the File namespace, and
 * `iiurlwidth` asks the thumbnailer for a globe-sized still rather than the
 * multi-megabyte original.
 *
 * @param {object} query Normalized query.
 * @param {object|null} [continuation] Continuation parameters from a previous
 *   response (see wikimediaContinuation), or null for the first page.
 * @returns {string} Absolute upstream URL.
 */
export function buildWikimediaRequestUrl(query, continuation = null) {
  const url = new URL('https://commons.wikimedia.org/w/api.php');
  url.searchParams.set('action', 'query');
  url.searchParams.set('format', 'json');
  url.searchParams.set('formatversion', '2');
  url.searchParams.set('generator', 'geosearch');
  url.searchParams.set('ggscoord', `${query.lat}|${query.lon}`);
  url.searchParams.set('ggsradius', String(Math.round(Math.min(query.radiusKm, 10) * 1000)));
  url.searchParams.set('ggslimit', String(Math.min(query.limit, WIKIMEDIA_IMAGEINFO_BATCH_LIMIT)));
  url.searchParams.set('ggsnamespace', '6');
  url.searchParams.set('prop', 'coordinates|imageinfo');
  url.searchParams.set('iiprop', 'url|timestamp|user|mediatype|extmetadata');
  url.searchParams.set('iiurlwidth', '320');
  url.searchParams.set('iiextmetadatafilter', 'LicenseShortName|DateTimeOriginal|ObjectName');
  if (continuation && typeof continuation === 'object') {
    // MediaWiki's `continue` blob is opaque — echo its keys verbatim rather
    // than reconstructing an offset, which is what the API asks clients to do.
    for (const [key, value] of Object.entries(continuation)) {
      if (typeof value === 'string' || typeof value === 'number') {
        url.searchParams.set(key, String(value));
      }
    }
  }
  return url.toString();
}

/**
 * Extract the continuation parameters from a Commons response, or null when
 * the result set is exhausted.
 * @param {object} json Parsed Commons response.
 * @returns {object|null} Opaque continuation parameters.
 */
export function wikimediaContinuation(json) {
  const cont = json?.continue;
  if (!cont || typeof cont !== 'object') return null;
  const entries = Object.entries(cont).filter(([, value]) => (
    typeof value === 'string' || typeof value === 'number'
  ));
  return entries.length ? Object.fromEntries(entries) : null;
}

/**
 * Floor on the page walk, applied even to an unbounded query.
 *
 * Property completion is not optional: measured at the Eiffel Tower, page 1 of
 * an `all`-window query carried 40 rows but coordinates for only 10 of them,
 * and stopping there discarded three quarters of what had already been
 * fetched. Walking four pages recovered all 40 (and moved the newest usable
 * item from 2017 to 2025). This floor is what makes "one page is enough"
 * false in the general case.
 */
export const WIKIMEDIA_MIN_PAGES = 4;

/**
 * How many Commons pages are worth walking for this query.
 *
 * The walk still stops early the moment enough in-window records exist, so the
 * budget is a ceiling rather than a cost.
 * @param {object} query Normalized query.
 * @returns {number} Page budget.
 */
export function wikimediaPageBudget(query) {
  if (geoMediaWindowMs(query.windowId) !== null) return WIKIMEDIA_MAX_BOUNDED_PAGES;
  return Math.min(
    WIKIMEDIA_MAX_BOUNDED_PAGES,
    Math.max(WIKIMEDIA_MIN_PAGES, Math.ceil(query.limit / WIKIMEDIA_IMAGEINFO_BATCH_LIMIT)),
  );
}

/**
 * Build the Mapillary Graph API URL for a normalized query.
 * Mapillary is bbox-shaped, so callers must re-filter by radius afterwards
 * (see filterGeoMediaByRadius).
 * @param {object} query Normalized query.
 * @param {string} accessToken Mapillary token (server-side only).
 * @param {number} nowMs Reference time.
 * @returns {string} Absolute upstream URL.
 */
export function buildMapillaryRequestUrl(query, accessToken, nowMs) {
  const box = geoMediaBoundingBox(query.lat, query.lon, Math.min(query.radiusKm, 25));
  const { startMs, endMs } = geoMediaWindowBounds(query.windowId, nowMs);
  const url = new URL('https://graph.mapillary.com/images');
  url.searchParams.set('access_token', accessToken);
  url.searchParams.set('bbox', [box.minLon, box.minLat, box.maxLon, box.maxLat].join(','));
  url.searchParams.set('limit', String(Math.min(query.limit, 200)));
  url.searchParams.set('fields', 'id,thumb_256_url,thumb_1024_url,captured_at,geometry,compass_angle');
  if (startMs !== null) url.searchParams.set('start_captured_at', new Date(startMs).toISOString());
  url.searchParams.set('end_captured_at', new Date(endMs).toISOString());
  return url.toString();
}

// --- Response normalization -------------------------------------------------

function text(value) {
  const trimmed = String(value ?? '').trim();
  return trimmed || null;
}

/**
 * Flickr reports `datetaken` as a naive local-ish `YYYY-MM-DD HH:MM:SS` with
 * no zone, and `dateupload` as a unix second string. The upload stamp is the
 * only unambiguous instant of the two, so it wins when present; the taken
 * string is parsed as UTC only as a fallback. A record whose stamp cannot be
 * resolved keeps `capturedAtMs: null` rather than inventing `Date.now()` —
 * a media item with an unknown age must not sort as if it were brand new.
 * @param {object} raw One Flickr photo row.
 * @returns {number|null} Epoch ms, or null.
 */
export function flickrTimestampMs(raw) {
  const upload = Number(raw?.dateupload);
  if (Number.isFinite(upload) && upload > 0) return upload * 1000;
  const taken = text(raw?.datetaken);
  if (!taken) return null;
  const parsed = Date.parse(`${taken.replace(' ', 'T')}Z`);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Map one Flickr search row to a canonical record.
 * @param {object} raw Flickr photo row.
 * @returns {GeoMediaRecord|null} Record, or null when it carries no usable geo.
 */
export function normalizeFlickrRecord(raw) {
  const id = text(raw?.id);
  const lat = finite(raw?.latitude);
  const lon = finite(raw?.longitude);
  if (!id || lat === null || lon === null) return null;
  // Flickr returns 0/0 for rows whose geo was stripped after indexing.
  if (lat === 0 && lon === 0) return null;
  const owner = text(raw?.owner);
  return {
    id: `flickr:${id}`,
    provider: 'flickr',
    kind: raw?.media === 'video' ? 'video' : 'photo',
    lat,
    lon,
    capturedAtMs: flickrTimestampMs(raw),
    title: text(raw?.title) || 'Untitled',
    author: text(raw?.ownername) || owner,
    thumbnailUrl: text(raw?.url_s) || text(raw?.url_m),
    pageUrl: owner ? `https://www.flickr.com/photos/${owner}/${id}` : null,
    license: null,
  };
}

/**
 * Map one Wikimedia Commons page to a canonical record.
 * @param {object} page Commons page object (formatversion 2).
 * @returns {GeoMediaRecord|null} Record, or null when it carries no usable geo.
 */
export function normalizeWikimediaRecord(page) {
  const pageid = finite(page?.pageid);
  const info = Array.isArray(page?.imageinfo) ? page.imageinfo[0] : null;
  const coord = Array.isArray(page?.coordinates) ? page.coordinates[0] : null;
  const lat = finite(coord?.lat);
  const lon = finite(coord?.lon);
  if (pageid === null || !info || lat === null || lon === null) return null;
  const timestamp = Date.parse(String(info.timestamp || ''));
  const mediatype = String(info.mediatype || '').toUpperCase();
  return {
    id: `wikimedia:${pageid}`,
    provider: 'wikimedia',
    kind: mediatype === 'VIDEO' ? 'video' : 'photo',
    lat,
    lon,
    capturedAtMs: Number.isFinite(timestamp) ? timestamp : null,
    // Commons titles arrive as "File:Foo bar.jpg"; the namespace prefix is
    // noise on a globe card.
    title: (text(page?.title) || 'Untitled').replace(/^File:/i, ''),
    author: text(info.user),
    thumbnailUrl: text(info.thumburl),
    pageUrl: text(info.descriptionurl),
    license: text(info.extmetadata?.LicenseShortName?.value),
  };
}

/**
 * Map one Mapillary image to a canonical record.
 * @param {object} raw Mapillary Graph API image object.
 * @returns {GeoMediaRecord|null} Record, or null when it carries no usable geo.
 */
export function normalizeMapillaryRecord(raw) {
  const id = text(raw?.id);
  const coords = raw?.geometry?.coordinates;
  const lon = Array.isArray(coords) ? finite(coords[0]) : null;
  const lat = Array.isArray(coords) ? finite(coords[1]) : null;
  if (!id || lat === null || lon === null) return null;
  const captured = finite(raw?.captured_at);
  return {
    id: `mapillary:${id}`,
    provider: 'mapillary',
    kind: 'photo',
    lat,
    lon,
    capturedAtMs: captured,
    title: 'Street-level image',
    author: null,
    thumbnailUrl: text(raw?.thumb_256_url) || text(raw?.thumb_1024_url),
    pageUrl: `https://www.mapillary.com/app/?pKey=${encodeURIComponent(id)}&focus=photo`,
    license: 'CC BY-SA 4.0',
  };
}

/**
 * Build a normalizer for records supplied by an OPERATOR-HOSTED BRIDGE.
 *
 * A bridge is a process this repo does not control, written by whoever stood it
 * up, often wrapping an unofficial API that returns whatever it returns. So
 * every field is re-checked here rather than trusted: a malformed row is
 * dropped instead of being rendered at 0/0, and a media URL that is not plain
 * HTTPS is discarded rather than handed to `new Image()` or `window.open()`.
 * `javascript:` and `data:` in particular must never survive this function —
 * `pageUrl` is passed to window.open on the second click.
 *
 * @param {string} providerId Provider the bridge speaks for.
 * @returns {(raw: object) => GeoMediaRecord|null} Row normalizer.
 */
export function createBridgeRecordNormalizer(providerId) {
  const provider = String(providerId);
  return function normalizeBridgeRecord(raw) {
    const nativeId = text(raw?.id);
    const lat = finite(raw?.lat);
    const lon = finite(raw?.lon);
    if (!nativeId || lat === null || lon === null) return null;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
    const httpsOnly = (value) => {
      const url = text(value);
      if (!url) return null;
      return /^https:\/\//i.test(url) ? url : null;
    };
    return {
      id: `${provider}:${nativeId}`,
      provider,
      kind: raw?.kind === 'video' ? 'video' : 'photo',
      lat,
      lon,
      capturedAtMs: finite(raw?.capturedAtMs),
      title: text(raw?.title) || 'Untitled',
      author: text(raw?.author),
      thumbnailUrl: httpsOnly(raw?.thumbnailUrl),
      pageUrl: httpsOnly(raw?.pageUrl),
      license: text(raw?.license),
    };
  };
}

/** Canonicalize one record from the generic operator-supplied feed. */
export const normalizeCustomRecord = createBridgeRecordNormalizer('custom');

/** Canonicalize one record from a self-hosted Instagram bridge. */
export const normalizeInstagramRecord = createBridgeRecordNormalizer('instagram');

/** Provider id → row normalizer, for the proxy's fan-out loop. */
export const GEO_MEDIA_NORMALIZERS = Object.freeze({
  flickr: normalizeFlickrRecord,
  wikimedia: normalizeWikimediaRecord,
  mapillary: normalizeMapillaryRecord,
  custom: normalizeCustomRecord,
  instagram: normalizeInstagramRecord,
});

/**
 * Pull the provider's array of rows out of its envelope. Each upstream nests
 * its results differently; keeping the shapes in one place means the proxy's
 * fan-out stays uniform.
 * @param {string} providerId Provider id.
 * @param {object} json Parsed upstream body.
 * @returns {object[]} Raw rows (empty when the envelope is unrecognized).
 */
export function extractGeoMediaRows(providerId, json) {
  if (!json || typeof json !== 'object') return [];
  switch (providerId) {
    case 'flickr':
      return Array.isArray(json?.photos?.photo) ? json.photos.photo : [];
    case 'wikimedia':
      return Array.isArray(json?.query?.pages) ? json.query.pages : [];
    case 'mapillary':
      return Array.isArray(json?.data) ? json.data : [];
    // Both bridges speak the same canonical envelope, by contract.
    case 'custom':
    case 'instagram':
      return Array.isArray(json?.records) ? json.records : [];
    default:
      return [];
  }
}

// --- Result shaping ---------------------------------------------------------

/**
 * Drop records outside the requested radius. Providers queried by bounding box
 * return the box's corners too, which would otherwise paint media from a
 * neighbouring district as if it were at the target.
 * @param {GeoMediaRecord[]} records Candidate records.
 * @param {object} query Normalized query.
 * @returns {GeoMediaRecord[]} Records within `query.radiusKm`.
 */
export function filterGeoMediaByRadius(records, query) {
  if (!Array.isArray(records)) return [];
  return records.filter((record) => (
    geoMediaDistanceKm(query.lat, query.lon, record.lat, record.lon) <= query.radiusKm
  ));
}

/**
 * Drop records outside the requested time window.
 *
 * A record with an UNKNOWN timestamp is KEPT on the unbounded `all` window and
 * DROPPED on every bounded one. Keeping it would answer "what was posted in
 * the last 24 hours" with media of unknown age — the one thing the time
 * selector exists to rule out.
 *
 * @param {GeoMediaRecord[]} records Candidate records.
 * @param {string} windowId Window id.
 * @param {number} nowMs Reference time.
 * @returns {GeoMediaRecord[]} Records inside the window.
 */
export function filterGeoMediaByWindow(records, windowId, nowMs) {
  if (!Array.isArray(records)) return [];
  const { startMs } = geoMediaWindowBounds(windowId, nowMs);
  if (startMs === null) return [...records];
  return records.filter((record) => (
    record.capturedAtMs !== null && record.capturedAtMs >= startMs
  ));
}

/**
 * Remove duplicate identities, keeping the first occurrence. Providers can
 * repeat a row across pages, and a custom feed may mirror a public one.
 * @param {GeoMediaRecord[]} records Candidate records.
 * @returns {GeoMediaRecord[]} Deduplicated records in input order.
 */
export function dedupeGeoMediaRecords(records) {
  if (!Array.isArray(records)) return [];
  const seen = new Set();
  const out = [];
  for (const record of records) {
    if (!record || seen.has(record.id)) continue;
    seen.add(record.id);
    out.push(record);
  }
  return out;
}

/**
 * Newest first, with a stable id tie-break so equal timestamps never reorder
 * between polls (which would make the thumbnail cohort flicker). Records with
 * an unknown timestamp sort last.
 * @param {GeoMediaRecord[]} records Candidate records.
 * @returns {GeoMediaRecord[]} A new sorted array.
 */
export function sortGeoMediaRecords(records) {
  if (!Array.isArray(records)) return [];
  return [...records].sort((a, b) => {
    const at = a.capturedAtMs ?? -Infinity;
    const bt = b.capturedAtMs ?? -Infinity;
    if (at !== bt) return bt - at;
    return String(a.id).localeCompare(String(b.id));
  });
}

/**
 * Choose which records get a painted thumbnail card rather than a bare pin.
 *
 * Selection is round-robin ACROSS providers over the newest-first list, so one
 * dense Mapillary sequence cannot take every card slot and hide the two Flickr
 * photos someone actually came to see.
 *
 * @param {GeoMediaRecord[]} sorted Records already in sortGeoMediaRecords order.
 * @param {number} limit Maximum cards.
 * @returns {GeoMediaRecord[]} Selected records, newest-first within the pick.
 */
export function selectGeoMediaThumbnailCohort(sorted, limit) {
  const cap = Math.max(0, Math.floor(Number(limit) || 0));
  if (!Array.isArray(sorted) || cap === 0) return [];
  const queues = new Map();
  for (const record of sorted) {
    if (!record?.thumbnailUrl) continue;
    if (!queues.has(record.provider)) queues.set(record.provider, []);
    queues.get(record.provider).push(record);
  }
  const picked = [];
  const lanes = [...queues.values()];
  let index = 0;
  while (picked.length < cap) {
    let drew = false;
    for (const lane of lanes) {
      if (index >= lane.length) continue;
      picked.push(lane[index]);
      drew = true;
      if (picked.length >= cap) break;
    }
    if (!drew) break;
    index += 1;
  }
  return sortGeoMediaRecords(picked);
}

/**
 * Compact relative age for card text ("4M", "2H", "6D"). Returns '—' when the
 * record carries no timestamp, so an unknown age never renders as "0M".
 * @param {GeoMediaRecord} record Canonical record.
 * @param {number} nowMs Reference time.
 * @returns {string} Age label.
 */
export function geoMediaAgeLabel(record, nowMs) {
  const stamp = record?.capturedAtMs;
  if (!Number.isFinite(stamp)) return '—';
  const deltaMs = Math.max(0, nowMs - stamp);
  const minutes = Math.floor(deltaMs / 60_000);
  if (minutes < 60) return `${minutes}M`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}H`;
  const days = Math.floor(hours / 24);
  if (days < 365) return `${days}D`;
  return `${Math.floor(days / 365)}Y`;
}

/**
 * Summarize per-provider outcomes for the toggle-panel legend and stats.
 * @param {GeoMediaRecord[]} records Final record set.
 * @param {Array<{id:string, state:string, error?:string|null}>} outcomes
 *   Per-provider results reported by the proxy.
 * @returns {Array<{id:string, label:string, short:string, accent:string,
 *   state:string, count:number, error:string|null, reason:string|null}>}
 */
export function summarizeGeoMediaProviders(records, outcomes) {
  const counts = new Map();
  for (const record of Array.isArray(records) ? records : []) {
    counts.set(record.provider, (counts.get(record.provider) || 0) + 1);
  }
  const byId = new Map(
    (Array.isArray(outcomes) ? outcomes : []).map((entry) => [String(entry?.id), entry]),
  );
  return GEO_MEDIA_PROVIDERS.map((provider) => {
    const outcome = byId.get(provider.id) || null;
    // A reported outcome always wins: the proxy knows whether a keyed provider
    // actually had its key this run. Absent one, a live provider is merely
    // `idle` (never queried) — only the registry's own verdict says
    // `unavailable`.
    const reportedState = typeof outcome?.state === 'string' && outcome.state
      ? outcome.state
      : null;
    return {
      id: provider.id,
      label: provider.label,
      short: provider.short,
      accent: provider.accent,
      state: reportedState || (provider.state === 'live' ? 'idle' : 'unavailable'),
      count: counts.get(provider.id) || 0,
      error: outcome?.error ?? null,
      reason: provider.reason ?? null,
      // Carried into the UI so a bridge over an unofficial API can never be
      // presented as an ordinary sanctioned feed.
      unofficial: provider.unofficial === true,
    };
  });
}
