/**
 * @module umbraCatalog
 * @description Pure catalog logic for the Umbra SAR coverage layer — where
 * commercial spy-grade synthetic-aperture radar has actually been pointed.
 *
 * WHAT THIS LAYER SHOWS, AND WHAT IT DOES NOT
 * -------------------------------------------
 * Umbra Lab publishes part of its SAR archive under the AWS Open Data program
 * at CC BY 4.0 — the license is asserted per item, not just in marketing copy.
 * Each item is one *collect*: a satellite slewed, painted a patch of ground
 * with radar, and recorded it. The footprint polygon, the timestamp, the
 * platform, the resolution, and the geometry of the look are all in the
 * metadata.
 *
 * The IMAGES themselves are not shown, and that is a deliberate limit rather
 * than an omission. Two measured reasons (2026-08-25, against the live
 * catalogue):
 *
 *   1. The products are COG GeoTIFF, NITF, and CPHD — none of which a browser
 *      can display — and they run 289 MB to 47 GB per collect. There is no
 *      thumbnail or preview asset anywhere in the catalogue.
 *   2. Every `assets[].href` in every item sampled was EMPTY (217 of 217), and
 *      the asset KEYS do not match what is actually in the bucket: the STAC
 *      item advertises `..._MM.tif` where the bucket holds `..._GEC.tif` and
 *      `..._CSI.tif`. Reconstructing a download URL from an asset key produces
 *      404s.
 *
 * So this module deliberately does NOT synthesize per-file URLs. It links to
 * the two things that were verified to resolve: the STAC item itself, and the
 * task prefix in the bucket (`umbra:task_id` → `sar-data/tasks/{id}/`, which
 * lists the real products with their real names). Guessing file URLs would put
 * dead links behind a "download" affordance, which is worse than an honest
 * pointer at the folder.
 *
 * WHY A CRAWLER AND NOT A SEARCH QUERY
 * ------------------------------------
 * This is a STATIC STAC catalogue on S3 — a tree of `catalog.json` files, not
 * a STAC API. There is no bbox or datetime query to make: the only way to know
 * what exists is to walk it. Measured shape: root → year → month → day → item,
 * 242 catalogue files, 1558 items, ~13 s to walk with modest concurrency. That
 * is small enough to index once, cache, and then filter locally — which is what
 * the proxy does.
 *
 * @typedef {object} UmbraCollect
 * @property {string} id STAC item id (a UUID).
 * @property {string|null} taskId Umbra task id — the key to the product folder.
 * @property {string|null} collectId Umbra collect id.
 * @property {number|null} timeMs Capture instant, epoch ms.
 * @property {number[]} bbox [west, south, east, north] in degrees.
 * @property {number[]} ring Flat [lon, lat, lon, lat, ...] footprint ring.
 * @property {number} lat Footprint centre latitude.
 * @property {number} lon Footprint centre longitude.
 * @property {string|null} platform e.g. "Umbra-10".
 * @property {string|null} mode e.g. "SPOTLIGHT".
 * @property {string|null} productType e.g. "GEC".
 * @property {number|null} resolutionM Best of range/azimuth resolution, metres.
 * @property {number|null} grazingDeg Grazing angle.
 * @property {number|null} incidenceDeg Incidence angle.
 * @property {string|null} orbitState "ascending" | "descending".
 * @property {string[]} polarizations e.g. ["HH"].
 * @property {string} license SPDX id asserted by the item.
 * @property {string} itemUrl Absolute URL of the STAC item.
 * @property {string|null} taskUrl Bucket listing for this task's products.
 */

/** Root of the static STAC catalogue. */
export const UMBRA_STAC_ROOT
  = 'https://s3.us-west-2.amazonaws.com/umbra-open-data-catalog/stac/catalog.json';

/** Bucket host, used to build task-folder listing links. */
export const UMBRA_BUCKET_URL
  = 'https://umbra-open-data-catalog.s3.us-west-2.amazonaws.com';

/** Human-facing catalogue browser, for the attribution and card links. */
export const UMBRA_BROWSE_URL = 'https://open-data.umbra.space/browse/';

/**
 * Depth ceiling for the crawl. The measured tree is 4 levels
 * (root/year/month/day), so this is a runaway guard, not a tuning knob: a
 * cyclic or unexpectedly deep catalogue must terminate rather than walk
 * forever.
 */
export const UMBRA_MAX_CRAWL_DEPTH = 6;

/** Runaway guard on catalogue files fetched in one crawl (measured: 242). */
export const UMBRA_MAX_CATALOG_FETCHES = 2000;

/** Runaway guard on items indexed in one crawl (measured: 1558). */
export const UMBRA_MAX_ITEMS = 20_000;

/**
 * Coerce to a finite number, or null.
 *
 * `null` and `''` are rejected EXPLICITLY, because `Number(null)` and
 * `Number('')` are both `0` — so a plain `Number.isFinite` guard silently
 * turns "not reported" into a real measurement. Here that would date an
 * undated collect to 1970 and give a missing grazing angle a confident 0°
 * (a look along the horizon), which is worse than admitting the gap.
 * @param {*} value Candidate.
 * @returns {number|null}
 */
function finite(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'boolean') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function text(value) {
  const trimmed = String(value ?? '').trim();
  return trimmed || null;
}

/**
 * Resolve a STAC `href` against the document it appeared in.
 * Relative hrefs (`./2025/catalog.json`) are the norm in a static catalogue.
 * @param {string} baseUrl URL of the document holding the link.
 * @param {string} href Link target.
 * @returns {string|null} Absolute URL, or null when unusable.
 */
export function resolveStacHref(baseUrl, href) {
  const raw = text(href);
  if (!raw) return null;
  try {
    const url = new URL(raw, baseUrl);
    // Only ever follow http(s). A static catalogue has no business handing us
    // another scheme, and the crawler runs server-side.
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Extract the child-catalogue and item links from one STAC document.
 * @param {string} baseUrl URL the document came from.
 * @param {object} doc Parsed STAC catalog/collection.
 * @returns {{children: string[], items: string[]}} Absolute URLs.
 */
export function stacLinks(baseUrl, doc) {
  const children = [];
  const items = [];
  for (const link of Array.isArray(doc?.links) ? doc.links : []) {
    const rel = String(link?.rel || '');
    if (rel !== 'child' && rel !== 'item') continue;
    const resolved = resolveStacHref(baseUrl, link?.href);
    if (!resolved) continue;
    (rel === 'child' ? children : items).push(resolved);
  }
  return { children, items };
}

/**
 * Flatten a GeoJSON Polygon's outer ring to [lon, lat, lon, lat, ...].
 *
 * The closing vertex is dropped: Cesium's polygon hierarchy closes the ring
 * itself, and feeding it a duplicated first point produces a degenerate edge.
 * @param {object} geometry GeoJSON geometry.
 * @returns {number[]} Flat ring, empty when the geometry is unusable.
 */
export function polygonRing(geometry) {
  if (geometry?.type !== 'Polygon') return [];
  const ring = Array.isArray(geometry.coordinates) ? geometry.coordinates[0] : null;
  if (!Array.isArray(ring) || ring.length < 4) return [];
  const out = [];
  for (const position of ring) {
    const lon = finite(position?.[0]);
    const lat = finite(position?.[1]);
    if (lon === null || lat === null || lat < -90 || lat > 90) return [];
    out.push(lon, lat);
  }
  // Drop the repeated closing vertex when present.
  const n = out.length;
  if (n >= 4 && out[0] === out[n - 2] && out[1] === out[n - 1]) out.length = n - 2;
  return out.length >= 6 ? out : [];
}

/**
 * Centre of a STAC bbox, correct across the antimeridian.
 *
 * A bbox that straddles ±180 is written with west > east (e.g. [179, .., -179]).
 * Averaging those endpoints naively puts the centre on the opposite side of the
 * planet, which would drop the footprint's label and pick-anchor in the wrong
 * ocean.
 * @param {number[]} bbox [west, south, east, north].
 * @returns {{lat: number, lon: number}|null}
 */
export function bboxCenter(bbox) {
  if (!Array.isArray(bbox) || bbox.length < 4) return null;
  const [west, south, east, north] = bbox.map(finite);
  if ([west, south, east, north].some((v) => v === null)) return null;
  if (south < -90 || north > 90 || south > north) return null;
  const lat = (south + north) / 2;
  if (west <= east) return { lat, lon: (west + east) / 2 };
  // Straddles the antimeridian: walk east from `west` across the seam.
  const span = (east + 360) - west;
  let lon = west + span / 2;
  if (lon > 180) lon -= 360;
  return { lat, lon };
}

/**
 * True when a bbox crosses the antimeridian.
 * @param {number[]} bbox [west, south, east, north].
 * @returns {boolean}
 */
export function bboxCrossesAntimeridian(bbox) {
  if (!Array.isArray(bbox) || bbox.length < 4) return false;
  const west = finite(bbox[0]);
  const east = finite(bbox[2]);
  return west !== null && east !== null && west > east;
}

/**
 * Best (smallest) ground resolution reported for a collect, in metres.
 * Umbra reports range and azimuth separately, plus a `umbra:best_*` pair; the
 * smallest finite value across them is what an analyst means by "resolution".
 * @param {object} properties STAC item properties.
 * @returns {number|null} Metres, or null when nothing usable was reported.
 */
export function bestResolutionM(properties) {
  const candidates = [
    properties?.['umbra:best_resolution_range_meters'],
    properties?.['umbra:best_resolution_azimuth_meters'],
    properties?.['sar:resolution_range'],
    properties?.['sar:resolution_azimuth'],
  ].map(finite).filter((value) => value !== null && value > 0);
  return candidates.length ? Math.min(...candidates) : null;
}

/**
 * Bucket listing URL for a task's real products.
 *
 * Verified mapping: `umbra:task_id` → `sar-data/tasks/{task_id}/`. This is the
 * only product pointer that was confirmed to resolve — see the module header
 * for why per-asset URLs are not synthesized.
 * @param {string|null} taskId Umbra task id.
 * @returns {string|null} Listing URL, or null without a task id.
 */
export function umbraTaskUrl(taskId) {
  const id = text(taskId);
  if (!id) return null;
  // A task id is a UUID in every item observed; refuse anything else rather
  // than interpolating arbitrary text into a URL.
  if (!/^[0-9a-f-]{8,64}$/i.test(id)) return null;
  return `${UMBRA_BUCKET_URL}/?list-type=2&prefix=${encodeURIComponent(`sar-data/tasks/${id}/`)}`;
}

/**
 * Map one STAC item to the layer's canonical collect record.
 * @param {object} item Parsed STAC Feature.
 * @param {string} itemUrl Absolute URL the item was fetched from.
 * @returns {UmbraCollect|null} Record, or null when it carries no usable geometry.
 */
export function normalizeUmbraItem(item, itemUrl) {
  const id = text(item?.id);
  if (!id || item?.type !== 'Feature') return null;
  const bbox = Array.isArray(item?.bbox) ? item.bbox.map(finite) : null;
  const center = bboxCenter(bbox);
  if (!center) return null;
  const ring = polygonRing(item?.geometry);
  if (!ring.length) return null;

  const properties = item?.properties || {};
  const stamp = Date.parse(String(properties.datetime || properties.start_datetime || ''));
  const taskId = text(properties['umbra:task_id']);

  return {
    id,
    taskId,
    collectId: text(properties['umbra:collect_id']),
    timeMs: Number.isFinite(stamp) ? stamp : null,
    bbox: [bbox[0], bbox[1], bbox[2], bbox[3]],
    ring,
    lat: center.lat,
    lon: center.lon,
    platform: text(properties.platform),
    mode: text(properties['sar:instrument_mode']),
    productType: text(properties['sar:product_type']),
    resolutionM: bestResolutionM(properties),
    grazingDeg: finite(properties['umbra:grazing_angle_degrees']),
    incidenceDeg: finite(properties['view:incidence_angle']),
    orbitState: text(properties['sat:orbit_state']),
    polarizations: Array.isArray(properties['sar:polarizations'])
      ? properties['sar:polarizations'].map(String)
      : [],
    // Asserted per item; every item sampled says CC-BY-4.0. Carried through
    // rather than hardcoded so a future relicense shows up instead of being
    // masked by our own assumption.
    license: text(properties.license) || 'CC-BY-4.0',
    itemUrl: String(itemUrl),
    taskUrl: umbraTaskUrl(taskId),
  };
}

/**
 * Whether a collect's footprint intersects a query box.
 *
 * Rectangle overlap on the footprint's own bbox, which is the right test for
 * "is any of this capture in view". A footprint crossing the antimeridian is
 * split into its two real spans first, so a collect near the dateline is not
 * treated as if it wrapped the whole planet.
 * @param {UmbraCollect} collect Candidate.
 * @param {{west:number, south:number, east:number, north:number}} box Query box.
 * @returns {boolean}
 */
export function collectIntersectsBox(collect, box) {
  const bbox = collect?.bbox;
  if (!Array.isArray(bbox) || bbox.length < 4) return false;
  const [west, south, east, north] = bbox;
  if (north < box.south || south > box.north) return false;

  const spans = bboxCrossesAntimeridian(bbox)
    ? [[west, 180], [-180, east]]
    : [[west, east]];
  const querySpans = box.west <= box.east
    ? [[box.west, box.east]]
    : [[box.west, 180], [-180, box.east]];
  for (const [a0, a1] of spans) {
    for (const [b0, b1] of querySpans) {
      if (a1 >= b0 && a0 <= b1) return true;
    }
  }
  return false;
}

/**
 * Filter an index to a query box and optional time floor, newest first.
 * @param {UmbraCollect[]} collects Index.
 * @param {object} query {west, south, east, north, sinceMs, limit}.
 * @returns {UmbraCollect[]} Matching collects.
 */
export function selectUmbraCollects(collects, query) {
  if (!Array.isArray(collects)) return [];
  const sinceMs = finite(query?.sinceMs);
  const limit = Math.max(1, Math.floor(finite(query?.limit) ?? 500));
  const box = {
    west: finite(query?.west) ?? -180,
    south: finite(query?.south) ?? -90,
    east: finite(query?.east) ?? 180,
    north: finite(query?.north) ?? 90,
  };
  const matched = collects.filter((collect) => {
    if (sinceMs !== null && (collect.timeMs === null || collect.timeMs < sinceMs)) return false;
    return collectIntersectsBox(collect, box);
  });
  // Newest first, with id as a stable tie-break so equal timestamps cannot
  // reorder between polls and make the rendered set flicker.
  matched.sort((a, b) => (b.timeMs ?? -Infinity) - (a.timeMs ?? -Infinity)
    || String(a.id).localeCompare(String(b.id)));
  return matched.slice(0, limit);
}

/**
 * Summarize an index for the panel: how much, how fresh, which platforms.
 * @param {UmbraCollect[]} collects Index.
 * @returns {{count:number, platforms:string[], newestMs:number|null, oldestMs:number|null}}
 */
export function summarizeUmbraIndex(collects) {
  const list = Array.isArray(collects) ? collects : [];
  const platforms = new Set();
  let newestMs = null;
  let oldestMs = null;
  for (const collect of list) {
    if (collect.platform) platforms.add(collect.platform);
    if (collect.timeMs === null) continue;
    if (newestMs === null || collect.timeMs > newestMs) newestMs = collect.timeMs;
    if (oldestMs === null || collect.timeMs < oldestMs) oldestMs = collect.timeMs;
  }
  return {
    count: list.length,
    platforms: [...platforms].sort(),
    newestMs,
    oldestMs,
  };
}

/**
 * Colour band for a resolution, so the globe reads at a glance.
 * Umbra's open data spans 16 cm to 1 m; the bands mark the steps that matter
 * to an interpreter (sub-25 cm reads vehicles; past a metre reads structures).
 * @param {number|null} resolutionM Metres.
 * @returns {{id: string, label: string, color: string}}
 */
export function resolutionBand(resolutionM) {
  const value = finite(resolutionM);
  if (value === null) return { id: 'unknown', label: 'UNKNOWN', color: '#91a4b4' };
  if (value <= 0.25) return { id: 'fine', label: '≤25 CM', color: '#00ff88' };
  if (value <= 0.5) return { id: 'high', label: '≤50 CM', color: '#ffe066' };
  if (value <= 1) return { id: 'medium', label: '≤1 M', color: '#ffaa00' };
  return { id: 'coarse', label: '>1 M', color: '#ff4444' };
}
