/**
 * @module fishingWatchCatalog
 * @description Pure logic for the Vessel Events layer — Global Fishing Watch's
 * AIS-derived record of what ships actually DID, not just where they were.
 *
 * WHY THIS COMPLEMENTS THE EXISTING AIS LAYER
 * -------------------------------------------
 * The Live Vessels layer shows ships broadcasting their position right now.
 * This one shows the *behaviour* GFW infers from that same broadcast history:
 * where a vessel fished, met another vessel at sea, loitered, called at a port
 * — and, most interestingly, where it went DARK. An AIS gap is the one event
 * here defined by the ABSENCE of signal, which makes it the closest thing in
 * this app to a negative-space observation.
 *
 * LICENSE: NON-COMMERCIAL. THIS IS NOT A DETAIL.
 * ---------------------------------------------
 * GFW's APIs are CC BY-NC 4.0 and the terms are explicit that commercial use,
 * works for hire, and internal use supporting a commercial product all fall
 * outside them. This app is MIT-licensed CODE, which does not extend to this
 * DATA — the same trap DATA_SOURCES.md already flags for the TeleGeography
 * cables. The layer is off by default and its panel names the restriction, so
 * enabling it is a deliberate act rather than something a user inherits.
 *
 * A GAP IS AN INFERENCE, NOT A CONFESSION
 * ---------------------------------------
 * "AIS off" has innocent explanations — equipment failure, satellite coverage
 * holes, legitimate signal suppression in piracy zones — as well as guilty
 * ones. GFW publishes gaps as *events worth looking at*, not as findings, and
 * this layer carries that framing through to the card rather than colouring
 * gaps as violations.
 *
 * VERIFICATION STATUS
 * -------------------
 * Unlike the other layers in this app, this module's request shape could NOT be
 * exercised against the live API during development: the endpoint requires a
 * token that must be requested from GFW, and `GET /v3/events` without one
 * returns `401 {"error":"invalid token"}` (confirmed 2026-08-26). Everything
 * here follows the published v3 contract, and the normalizer is written to
 * DISTRUST that contract — see `normalizeVesselEvent`, which validates
 * coordinates rather than trusting them, because GFW's own documented response
 * example carries `"lat": "125.2089"`, a latitude that cannot exist.
 *
 * @typedef {object} VesselEvent
 * @property {string} id Event id.
 * @property {string} type Event type: fishing | encounter | loitering |
 *   port_visit | gap.
 * @property {number} lat Latitude, degrees.
 * @property {number} lon Longitude, degrees.
 * @property {number|null} startMs Event start, epoch ms.
 * @property {number|null} endMs Event end, epoch ms.
 * @property {number|null} durationMs End minus start, when both are known.
 * @property {string|null} vesselName Vessel name as broadcast.
 * @property {string|null} vesselFlag ISO3 flag state.
 * @property {string|null} vesselType Vessel class.
 * @property {string|null} ssvid Maritime identifier (MMSI).
 */

/** Events API v3 gateway. Confirmed reachable; 401s without a token. */
export const GFW_EVENTS_URL = 'https://gateway.api.globalfishingwatch.org/v3/events';

/**
 * Event types, their datasets, and how they read on the globe.
 *
 * Dataset identifiers are the published v3 strings. `:latest` pins to the
 * current release of each dataset rather than a frozen version, which is what
 * GFW's own clients use.
 */
export const VESSEL_EVENT_TYPES = Object.freeze([
  Object.freeze({
    id: 'gap',
    label: 'DARK',
    name: 'AIS gap',
    dataset: 'public-global-gaps-events:latest',
    color: '#ff4444',
    blurb: 'Vessel stopped broadcasting AIS. An event worth looking at, not a finding.',
  }),
  Object.freeze({
    id: 'encounter',
    label: 'MEET',
    name: 'Encounter',
    dataset: 'public-global-encounters-events:latest',
    color: '#ffaa00',
    blurb: 'Two vessels close and slow together at sea — possible transshipment.',
  }),
  Object.freeze({
    id: 'loitering',
    label: 'LOITER',
    name: 'Loitering',
    dataset: 'public-global-loitering-events:latest',
    color: '#ffe066',
    blurb: 'A carrier lingering at sea without an obvious reason.',
  }),
  Object.freeze({
    id: 'fishing',
    label: 'FISH',
    name: 'Apparent fishing',
    dataset: 'public-global-fishing-events:latest',
    color: '#4dc3ff',
    blurb: 'Movement patterns GFW classifies as apparent fishing activity.',
  }),
  Object.freeze({
    id: 'port_visit',
    label: 'PORT',
    name: 'Port visit',
    dataset: 'public-global-port-visits-events:latest',
    color: '#00ff88',
    blurb: 'Vessel called at a port.',
  }),
]);

export const VESSEL_EVENT_TYPE_IDS = Object.freeze(VESSEL_EVENT_TYPES.map((t) => t.id));
/** Dark vessels are the reason to open this layer, so they lead. */
export const DEFAULT_VESSEL_EVENT_TYPES = Object.freeze(['gap', 'encounter']);
const TYPE_BY_ID = new Map(VESSEL_EVENT_TYPES.map((t) => [t.id, t]));
const TYPE_BY_DATASET = new Map(VESSEL_EVENT_TYPES.map((t) => [t.dataset, t]));

/** Trailing windows offered by the layer. */
export const VESSEL_EVENT_WINDOWS = Object.freeze([
  Object.freeze({ id: '7d', label: '7D', days: 7 }),
  Object.freeze({ id: '30d', label: '30D', days: 30 }),
  Object.freeze({ id: '90d', label: '90D', days: 90 }),
  Object.freeze({ id: '1y', label: '1Y', days: 365 }),
]);
export const VESSEL_EVENT_WINDOW_IDS = Object.freeze(VESSEL_EVENT_WINDOWS.map((w) => w.id));
export const DEFAULT_VESSEL_EVENT_WINDOW = '30d';
const WINDOW_BY_ID = new Map(VESSEL_EVENT_WINDOWS.map((w) => [w.id, w]));

/** Per-request result ceiling. GFW paginates; one page is plenty for a globe. */
export const MAX_VESSEL_EVENTS = 300;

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
 * Look up an event type descriptor.
 * @param {string} id Type id.
 * @returns {object|null}
 */
export function vesselEventType(id) {
  return TYPE_BY_ID.get(String(id || '').toLowerCase()) || null;
}

/**
 * Days in a trailing window.
 * @param {string} windowId Window id.
 * @returns {number|null}
 */
export function vesselEventWindowDays(windowId) {
  return WINDOW_BY_ID.get(String(windowId || ''))?.days ?? null;
}

/**
 * Canonicalize a set of requested event types into registry order.
 *
 * An empty selection is rejected: "no event types" and "layer off" are the
 * same picture, and the layer already has a toggle for that.
 * @param {string|string[]} value Requested types.
 * @returns {string|null} Comma-joined canonical selection, or null.
 */
export function normalizeVesselEventTypes(value) {
  const requested = Array.isArray(value)
    ? value.map((v) => String(v).toLowerCase())
    : String(value ?? '').split(',').map((part) => part.trim().toLowerCase());
  const selected = VESSEL_EVENT_TYPE_IDS.filter((id) => requested.includes(id));
  return selected.length ? selected.join(',') : null;
}

/** One-character share-link codes. Durable: add, never reassign. */
export const VESSEL_EVENT_TYPE_CODES = Object.freeze({
  gap: 'g',
  encounter: 'e',
  loitering: 'l',
  fishing: 'f',
  port_visit: 'p',
});
const CODE_TO_TYPE = Object.freeze(Object.fromEntries(
  Object.entries(VESSEL_EVENT_TYPE_CODES).map(([id, code]) => [code, id]),
));

/**
 * Encode a canonical type selection as a compact code string.
 * @param {string} value Canonical selection.
 * @returns {string}
 */
export function encodeVesselEventTypes(value) {
  return String(value ?? '')
    .split(',')
    .map((id) => VESSEL_EVENT_TYPE_CODES[id.trim()])
    .filter(Boolean)
    .join('');
}

/**
 * Decode a code string back to a canonical selection.
 * An unknown or repeated code invalidates the whole token — a silently
 * shortened selection is a different view than the one shared.
 * @param {string} code Code string.
 * @returns {string|null}
 */
export function decodeVesselEventTypes(code) {
  const raw = String(code ?? '').trim();
  if (!raw || raw.length > VESSEL_EVENT_TYPE_IDS.length) return null;
  const ids = [];
  for (const character of raw) {
    const id = CODE_TO_TYPE[character];
    if (!id || ids.includes(id)) return null;
    ids.push(id);
  }
  return normalizeVesselEventTypes(ids);
}

// --- Request building -------------------------------------------------------

/**
 * Build the POST body for an events query.
 *
 * POST rather than GET is REQUIRED here: GFW's GET form filters only by
 * pre-registered region ids (EEZs, MPAs), and a globe layer needs an arbitrary
 * camera-shaped polygon, which only the POST body's `geometry` accepts.
 *
 * @param {object} query
 * @param {string[]} query.types Selected event type ids.
 * @param {{west:number, south:number, east:number, north:number}} query.box View box.
 * @returns {object|null} JSON body, or null when the query is unusable.
 */
export function buildEventsBody({ types, box } = {}) {
  const selected = (Array.isArray(types) ? types : [])
    .map((id) => vesselEventType(id))
    .filter(Boolean);
  if (!selected.length) return null;
  const west = finite(box?.west);
  const south = finite(box?.south);
  const east = finite(box?.east);
  const north = finite(box?.north);
  if ([west, south, east, north].some((v) => v === null)) return null;
  if (south >= north) return null;

  return {
    datasets: selected.map((type) => type.dataset),
    // A closed GeoJSON ring: five positions, last repeating the first. GeoJSON
    // requires the closure explicitly, unlike Cesium's polygon hierarchy.
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [west, south],
        [east, south],
        [east, north],
        [west, north],
        [west, south],
      ]],
    },
  };
}

/**
 * Build the query string that accompanies the POST.
 *
 * Pagination goes in the query even for POST — that is the one combination
 * GFW's own documented POST example demonstrates (`?offset=0&limit=1` beside a
 * JSON body carrying `datasets`). The date filter uses the hyphenated names the
 * GET form documents, for the same reason: those are the parameter spellings
 * the published contract actually shows.
 *
 * @param {object} query
 * @param {string} query.windowId Trailing window id.
 * @param {number} query.nowMs Reference time.
 * @param {number} [query.limit] Result ceiling.
 * @returns {URLSearchParams|null}
 */
export function buildEventsQuery({ windowId, nowMs, limit = MAX_VESSEL_EVENTS } = {}) {
  const days = vesselEventWindowDays(windowId);
  const now = finite(nowMs);
  if (days === null || now === null) return null;
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  const params = new URLSearchParams();
  params.set('offset', '0');
  params.set('limit', String(Math.max(1, Math.min(MAX_VESSEL_EVENTS, Math.floor(finite(limit) ?? MAX_VESSEL_EVENTS)))));
  params.set('start-date', day(now - days * 86400_000));
  params.set('end-date', day(now));
  return params;
}

// --- Response normalization -------------------------------------------------

/**
 * Map a GFW event `type` or dataset back to one of ours.
 * GFW spells port visits with a hyphen in some places and an underscore in
 * others, so both are accepted rather than silently dropping the type.
 * @param {object} raw Event row.
 * @returns {string|null} Our type id.
 */
export function resolveEventType(raw) {
  const declared = String(raw?.type ?? '').trim().toLowerCase().replace(/-/g, '_');
  if (TYPE_BY_ID.has(declared)) return declared;
  if (declared === 'portvisit' || declared === 'port_visit') return 'port_visit';
  if (declared === 'gaps' || declared === 'ais_gap' || declared === 'ais_off') return 'gap';
  const dataset = text(raw?.dataset);
  if (dataset && TYPE_BY_DATASET.has(dataset)) return TYPE_BY_DATASET.get(dataset).id;
  return null;
}

/**
 * Map one GFW event to a canonical record.
 *
 * DELIBERATELY DISTRUSTFUL. Coordinates arrive as STRINGS and GFW's own
 * published response example contains `"lat": "125.2089"` — a latitude that
 * cannot exist — so every coordinate is parsed and range-checked rather than
 * passed through. A row that fails is dropped, because a vessel event drawn at
 * an impossible position is worse than one not drawn at all.
 *
 * @param {object} raw Event row from the API.
 * @returns {VesselEvent|null}
 */
export function normalizeVesselEvent(raw) {
  const id = text(raw?.id);
  const type = resolveEventType(raw);
  if (!id || !type) return null;

  const lat = finite(raw?.position?.lat);
  const lon = finite(raw?.position?.lon);
  if (lat === null || lon === null) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;

  const startMs = Date.parse(String(raw?.start ?? ''));
  const endMs = Date.parse(String(raw?.end ?? ''));
  const start = Number.isFinite(startMs) ? startMs : null;
  const end = Number.isFinite(endMs) ? endMs : null;

  const vessel = raw?.vessel || {};
  return {
    id,
    type,
    lat,
    lon,
    startMs: start,
    endMs: end,
    // Only a real span; a negative one means the fields disagree and is not
    // reported as a duration at all.
    durationMs: start !== null && end !== null && end >= start ? end - start : null,
    vesselName: text(vessel.name),
    vesselFlag: text(vessel.flag),
    vesselType: text(vessel.type),
    ssvid: text(vessel.ssvid),
  };
}

/**
 * Extract the event rows from a v3 response envelope.
 * @param {object} payload Parsed body.
 * @returns {object[]}
 */
export function extractEventRows(payload) {
  return Array.isArray(payload?.entries) ? payload.entries : [];
}

/**
 * Deduplicate by id, keeping the first occurrence.
 *
 * Needed rather than optional: GFW documents that an ENCOUNTER appears twice,
 * once per vessel involved, so a naive render would stack two markers on one
 * spot and double every encounter count.
 * @param {VesselEvent[]} events Candidate events.
 * @returns {VesselEvent[]}
 */
export function dedupeVesselEvents(events) {
  const seen = new Set();
  const out = [];
  for (const event of Array.isArray(events) ? events : []) {
    if (!event || seen.has(event.id)) continue;
    seen.add(event.id);
    out.push(event);
  }
  return out;
}

/**
 * Newest first, with id as a stable tie-break so repeated polls do not
 * reshuffle the rendered set.
 * @param {VesselEvent[]} events Candidate events.
 * @returns {VesselEvent[]} A new sorted array.
 */
export function sortVesselEvents(events) {
  if (!Array.isArray(events)) return [];
  return [...events].sort((a, b) => (b.startMs ?? -Infinity) - (a.startMs ?? -Infinity)
    || String(a.id).localeCompare(String(b.id)));
}

/**
 * Compact duration label ("4H", "3D"), or an em dash when unknown.
 * @param {number|null} durationMs Span in ms.
 * @returns {string}
 */
export function vesselEventDurationLabel(durationMs) {
  const span = finite(durationMs);
  if (span === null || span < 0) return '—';
  const minutes = Math.floor(span / 60_000);
  if (minutes < 90) return `${minutes}M`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}H`;
  return `${Math.floor(hours / 24)}D`;
}

/**
 * Summarize events for the panel legend.
 * @param {VesselEvent[]} events Rendered events.
 * @returns {{count:number, types:Array<object>, newestMs:number|null}}
 */
export function summarizeVesselEvents(events) {
  const list = Array.isArray(events) ? events : [];
  const counts = new Map();
  let newestMs = null;
  for (const event of list) {
    counts.set(event.type, (counts.get(event.type) || 0) + 1);
    if (event.startMs !== null && (newestMs === null || event.startMs > newestMs)) {
      newestMs = event.startMs;
    }
  }
  return {
    count: list.length,
    types: VESSEL_EVENT_TYPES
      .filter((type) => counts.get(type.id))
      .map((type) => ({
        id: type.id,
        label: type.label,
        color: type.color,
        count: counts.get(type.id),
      })),
    newestMs,
  };
}
