/**
 * @module geoMedia
 * @description Geo Media layer — geotagged public photos and videos taken near
 * the camera target within a trailing time window.
 *
 * This is the layer people mean when they ask for "social media posts on the
 * globe": pick a place, pick a period, see what was actually shot there. The
 * provider registry (`geoMediaProviders.js`) documents at length WHY the feeds
 * are Flickr, Wikimedia Commons and Mapillary rather than Instagram — the short
 * version is that Instagram's location API was withdrawn in 2018 and nothing
 * public replaced it, so the platforms that cannot be queried are declared
 * `unavailable` and say so in the panel instead of being quietly omitted.
 *
 * WHAT THIS LAYER OWNS
 * --------------------
 *  - A camera-target query: on camera settle, ask the same-origin proxy for
 *    media within a radius derived from altitude.
 *  - A pin per record (point primitive, coloured by provider).
 *  - A thumbnail card for a bounded cohort of the newest records, painted by
 *    the shared world-overlay host, so the globe shows the pictures instead of
 *    just marking that pictures exist.
 *  - Click to inspect, click again to open the original on the provider.
 *
 * WHAT IT DELIBERATELY DOES NOT OWN
 * ---------------------------------
 *  - Credentials. Every request goes to `/api/geo-media/*`; provider keys stay
 *    in the dev server.
 *  - Thumbnail hosts. Images are relayed same-origin by the proxy, because the
 *    overlay compositor draws them into a shared 2D canvas that a cross-origin
 *    image would taint.
 *  - Result semantics. Radius/window/dedupe/sort live in the pure module the
 *    proxy also imports, so client and server cannot disagree about what a
 *    query meant.
 *
 * FRESHNESS HONESTY
 * -----------------
 * "Live" here means "the newest public post the provider will admit to",
 * which is not the same as realtime. Flickr and Commons index on upload, and a
 * photo can be posted days after it was taken. `getStats()` reports the source
 * and the active window so the panel never implies a realtime feed that no
 * consumer platform actually offers.
 */

import * as Cesium from 'cesium';
import { governorRequestRender } from '../renderGovernor.js';
import { registerPickOwner, unregisterPickOwner } from './pickRegistry.js';
import {
  clearOverlaySource,
  setOverlayEntries,
  setOverlaySourceVisible,
} from '../overlays/worldOverlay.js';
import {
  DEFAULT_GEO_MEDIA_PROVIDER_SELECTION,
  DEFAULT_GEO_MEDIA_WINDOW,
  GEO_MEDIA_PROVIDERS,
  GEO_MEDIA_WINDOWS,
  geoMediaAgeLabel,
  geoMediaProvider,
  geoMediaWindowLabel,
  normalizeGeoMediaProviderSelection,
  selectGeoMediaThumbnailCohort,
  summarizeGeoMediaProviders,
} from './geoMediaProviders.js';

export const GEO_MEDIA_OVERLAY_SOURCE_ID = 'geo-media';
export const GEO_MEDIA_SELECTED_OVERLAY_SOURCE_ID = 'geo-media-selected';

// --- Activation / query shaping --------------------------------------------

/**
 * Above this camera altitude the layer stands down. A radial media query at
 * continent scale is meaningless — every provider would clamp it to their own
 * ceiling and return whatever happened to sit near the centroid.
 */
const MAX_ACTIVE_ALTITUDE_M = 150_000;
/** Hysteresis band so a camera hovering at the threshold does not flap. */
const ACTIVATION_ENTER_ALTITUDE_M = MAX_ACTIVE_ALTITUDE_M - 5_000;
const ACTIVATION_EXIT_ALTITUDE_M = MAX_ACTIVE_ALTITUDE_M + 5_000;
/** Debounce for camera-settle re-queries. */
const CAMERA_DEBOUNCE_MS = 600;
/** Manager-driven refresh cadence. */
const REFRESH_INTERVAL_MS = 5 * 60_000;
/**
 * A re-query is skipped while the target has moved less than this. Without it
 * a slow pan would spend one provider round trip per frame-settle for a view
 * that is, for search purposes, the same place.
 */
const REQUERY_MIN_MOVE_KM = 0.4;
/** Records requested per query. */
const QUERY_LIMIT = 150;

// --- Rendering --------------------------------------------------------------

/** How many records get a painted thumbnail card. The rest stay pins. */
const MAX_THUMBNAIL_CARDS = 22;
/** Thumbnail card geometry (CSS px, 4:3 — most stills are landscape). */
const CARD_THUMB_W = 92;
const CARD_THUMB_H = 69;
/** Concurrent thumbnail image loads. Keeps a dense result set off the network. */
const MAX_CONCURRENT_IMAGE_LOADS = 4;
/** Bounded image cache, keyed by record id. */
const IMAGE_CACHE_MAX = 240;
/** Vertical offset (m) so pins sit above terrain rather than inside it. */
const PIN_HEIGHT_OFFSET_M = 3;
const PIN_SIZE_PX = 9;
const PIN_SELECTED_SIZE_PX = 15;
const PIN_OUTLINE = Cesium.Color.BLACK.withAlpha(0.35);
/** Beyond this the cards fade out; pins survive further. */
const CARD_FADE_START_M = 12_000;
const CARD_FADE_END_M = 45_000;

const DEFAULT_OVERLAY_HOST = Object.freeze({
  setEntries: setOverlayEntries,
  setVisible: setOverlaySourceVisible,
  clearSource: clearOverlaySource,
});
let _overlayHost = DEFAULT_OVERLAY_HOST;

/** Swap the overlay host. Test seam only. */
export function setGeoMediaOverlayHost(host) {
  _overlayHost = host || DEFAULT_OVERLAY_HOST;
}

// --- Module state -----------------------------------------------------------

/** @type {Cesium.Viewer|null} */
let _viewer = null;
/** @type {Cesium.PointPrimitiveCollection|null} */
let _pointCollection = null;
/** @type {Cesium.ScreenSpaceEventHandler|null} */
let _clickHandler = null;
let _cameraListenerAttached = false;
let _enabled = false;

/** @type {import('./geoMediaProviders.js').GeoMediaRecord[]} */
let _records = [];
/** @type {Map<string, {record: object, primitive: Cesium.PointPrimitive}>} */
let _renderMap = new Map();
/** @type {Map<string, {frame: HTMLImageElement|null, stamp: number, failed: boolean}>} */
let _imageSlots = new Map();
/** @type {Set<string>} Ids currently loading an image. */
let _imageLoading = new Set();
/** @type {string[]} FIFO of ids waiting for a load slot. */
let _imageQueue = [];

/** @type {string|null} */
let _selectedId = null;
let _lastUpdate = null;
let _lastError = null;
let _loading = false;
/** @type {{lat: number, lon: number, radiusKm: number}|null} */
let _lastQuery = null;
/** @type {Array<{id: string, state: string, error: string|null}>} */
let _providerOutcomes = [];
/** @type {AbortController|null} */
let _abortController = null;
let _requestGeneration = 0;
let _debounceTimer = null;
/** Latched by the altitude hysteresis; distinct from `_enabled` (user intent). */
let _altitudeActive = false;

/** Runtime parameters, mirrored into share links by the layer-state codec. */
let _params = {
  window: DEFAULT_GEO_MEDIA_WINDOW,
  providers: DEFAULT_GEO_MEDIA_PROVIDER_SELECTION,
};

/** @type {Set<Function>} */
const _stateListeners = new Set();

/**
 * Subscribe to layer state changes (selection, results, errors).
 * @param {Function} listener Called with a stats snapshot.
 * @returns {Function} Unsubscribe.
 */
export function onGeoMediaState(listener) {
  if (typeof listener !== 'function') return () => {};
  _stateListeners.add(listener);
  return () => _stateListeners.delete(listener);
}

function emitState() {
  const snapshot = geoMediaLayer.getStats();
  for (const listener of _stateListeners) {
    try {
      listener(snapshot);
    } catch (error) {
      console.warn('[Data:GeoMedia] state listener error:', error);
    }
  }
}

// --- Camera helpers ---------------------------------------------------------

function cameraAltitudeM(viewer) {
  const carto = viewer?.camera?.positionCartographic;
  return carto && Number.isFinite(carto.height) ? carto.height : Infinity;
}

/**
 * The lat/lon the camera is looking at. Prefers the view rectangle's centre,
 * which tracks a tilted camera's actual target rather than the point beneath
 * the lens.
 * @param {Cesium.Viewer} viewer Viewer.
 * @returns {{lat: number, lon: number}|null}
 */
function cameraTargetLatLon(viewer) {
  const rect = viewer?.camera?.computeViewRectangle?.(viewer.scene?.globe?.ellipsoid);
  if (rect) {
    const center = Cesium.Rectangle.center(rect);
    return {
      lat: Cesium.Math.toDegrees(center.latitude),
      lon: Cesium.Math.toDegrees(center.longitude),
    };
  }
  const carto = viewer?.camera?.positionCartographic;
  if (!carto) return null;
  return {
    lat: Cesium.Math.toDegrees(carto.latitude),
    lon: Cesium.Math.toDegrees(carto.longitude),
  };
}

/**
 * Search radius for a camera altitude.
 *
 * Roughly "what is on screen": a 2 km-high camera looks at a neighbourhood, a
 * 60 km-high one at a metro area. Bounded at both ends — below 0.5 km the
 * providers return almost nothing, above 25 km every provider clamps anyway.
 * @param {number} altitudeM Camera altitude in metres.
 * @returns {number} Radius in km.
 */
export function geoMediaRadiusForAltitude(altitudeM) {
  if (!Number.isFinite(altitudeM)) return 5;
  const km = (altitudeM / 1000) * 0.6;
  return Math.min(25, Math.max(0.5, Math.round(km * 100) / 100));
}

/**
 * Whether the layer should be querying at this altitude, given the previous
 * latched state. Pure so the hysteresis band is directly testable.
 * @param {number} altitudeM Camera altitude in metres.
 * @param {boolean} wasActive Previous latched state.
 * @returns {boolean} Next latched state.
 */
export function geoMediaActiveAtAltitude(altitudeM, wasActive) {
  if (!Number.isFinite(altitudeM)) return false;
  if (wasActive) return altitudeM <= ACTIVATION_EXIT_ALTITUDE_M;
  return altitudeM <= ACTIVATION_ENTER_ALTITUDE_M;
}

/**
 * Whether a new target is far enough from the last queried one to be worth a
 * fresh round trip. Also true when there is no previous query, or when the
 * radius changed materially (a zoom, not a pan).
 * @param {{lat:number, lon:number, radiusKm:number}|null} previous Last query.
 * @param {{lat:number, lon:number, radiusKm:number}} next Candidate query.
 * @returns {boolean}
 */
export function geoMediaShouldRequery(previous, next) {
  if (!previous) return true;
  if (Math.abs(previous.radiusKm - next.radiusKm) / Math.max(0.001, previous.radiusKm) > 0.25) {
    return true;
  }
  const toRad = Math.PI / 180;
  const dLat = (next.lat - previous.lat) * toRad;
  const dLon = (next.lon - previous.lon) * toRad;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(previous.lat * toRad) * Math.cos(next.lat * toRad) * Math.sin(dLon / 2) ** 2;
  const km = 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
  return km >= REQUERY_MIN_MOVE_KM;
}

// --- Thumbnail images -------------------------------------------------------

/**
 * Stable per-record image slot. The overlay host holds a LIVE reference to this
 * object, so a frame that lands later appears without rebuilding the entry.
 * @param {string} id Record id.
 * @returns {{frame: HTMLImageElement|null, stamp: number, failed: boolean}}
 */
function imageSlotFor(id) {
  let slot = _imageSlots.get(id);
  if (!slot) {
    slot = { frame: null, stamp: 0, failed: false };
    _imageSlots.set(id, slot);
  }
  return slot;
}

function pruneImageCache(keepIds) {
  if (_imageSlots.size <= IMAGE_CACHE_MAX) return;
  for (const id of [..._imageSlots.keys()]) {
    if (_imageSlots.size <= IMAGE_CACHE_MAX) break;
    if (!keepIds.has(id)) _imageSlots.delete(id);
  }
}

function pumpImageQueue() {
  while (_imageLoading.size < MAX_CONCURRENT_IMAGE_LOADS && _imageQueue.length) {
    const next = _imageQueue.shift();
    const record = _renderMap.get(next)?.record;
    if (!record?.thumbnailUrl) continue;
    const slot = imageSlotFor(next);
    if (slot.frame || slot.failed) continue;
    _imageLoading.add(next);
    const image = new Image();
    // The proxy relays same-origin, so the overlay canvas stays untainted.
    // decoding=async keeps a large still off the main thread until paint.
    image.decoding = 'async';
    image.onload = () => {
      _imageLoading.delete(next);
      const live = _imageSlots.get(next);
      if (live) {
        live.frame = image;
        live.stamp = Date.now();
      }
      governorRequestRender('geo-media-thumbnail');
      pumpImageQueue();
    };
    image.onerror = () => {
      _imageLoading.delete(next);
      // A failed thumbnail is latched so the queue never retries it in a loop.
      // The record keeps its pin; only the card is withheld.
      const live = _imageSlots.get(next);
      if (live) live.failed = true;
      pumpImageQueue();
    };
    image.src = record.thumbnailUrl;
  }
}

/**
 * Queue thumbnail loads for the cards that will actually paint, newest first.
 * @param {object[]} cohort Records selected for a card.
 */
function requestThumbnails(cohort) {
  const queued = new Set(_imageQueue);
  for (const record of cohort) {
    const slot = imageSlotFor(record.id);
    if (slot.frame || slot.failed || _imageLoading.has(record.id) || queued.has(record.id)) continue;
    _imageQueue.push(record.id);
    queued.add(record.id);
  }
  pumpImageQueue();
}

// --- Rendering --------------------------------------------------------------

function providerColor(providerId) {
  const accent = geoMediaProvider(providerId)?.accent || '#ffffff';
  return Cesium.Color.fromCssColorString(accent);
}

function renderPins() {
  if (!_pointCollection) return;
  _pointCollection.removeAll();
  _renderMap = new Map();
  for (const record of _records) {
    const selected = record.id === _selectedId;
    const primitive = _pointCollection.add({
      id: record.id,
      position: Cesium.Cartesian3.fromDegrees(record.lon, record.lat, PIN_HEIGHT_OFFSET_M),
      color: providerColor(record.provider).withAlpha(selected ? 1 : 0.9),
      pixelSize: selected ? PIN_SELECTED_SIZE_PX : PIN_SIZE_PX,
      outlineColor: selected ? Cesium.Color.WHITE : PIN_OUTLINE,
      outlineWidth: selected ? 2 : 1,
      // Videos read as a slightly larger dot so a clip stands out from stills.
      scaleByDistance: new Cesium.NearFarScalar(500, record.kind === 'video' ? 1.35 : 1.15, 60_000, 0.6),
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    });
    _renderMap.set(record.id, { record, primitive });
  }
}

/**
 * Build one thumbnail overlay entry for a record.
 * @param {object} record Canonical record.
 * @param {number} rank Position in the cohort (0 = newest).
 * @param {number} nowMs Reference time.
 * @returns {object} Overlay entry.
 */
export function createGeoMediaOverlayEntry(record, rank, nowMs) {
  const provider = geoMediaProvider(record.provider);
  const age = geoMediaAgeLabel(record, nowMs);
  const selected = record.id === _selectedId;
  return {
    id: record.id,
    position: Cesium.Cartesian3.fromDegrees(record.lon, record.lat, PIN_HEIGHT_OFFSET_M),
    variant: 'thumbnail',
    paintLane: 'thumbnail',
    // The card's one line of text has to carry provenance and age, because
    // that is what separates "a photo of this place" from "a photo taken here
    // last Tuesday". Provider first — attribution is not optional.
    title: `${provider?.short || '??'} ${age}`,
    details: [],
    image: imageSlotFor(record.id),
    requireImage: true,
    accent: provider?.accent || '#ffffff',
    priority: selected ? 1_000_000 : 100_000 - rank,
    selected: false,
    protected: selected,
    active: selected,
    collisionGroup: 'ambient-card',
    zIndex: 50,
    interactive: true,
    accessibilityLabel: `${provider?.label || 'Media'}: ${record.title}, ${age}`,
    activate: () => {
      selectGeoMediaRecord(record.id);
      return true;
    },
    thumbnailWidth: CARD_THUMB_W,
    thumbnailHeight: CARD_THUMB_H,
    thumbnailPadX: 4,
    thumbnailPadTop: 4,
    thumbnailPadBottom: 3,
    thumbnailTitleGap: 2,
    thumbnailTitleHeight: 12,
    thumbnailRuleHeight: selected ? 2 : 1,
    thumbnailRuleColor: provider?.accent || '#ffffff',
    thumbnailRadius: 3,
    maxDistance: CARD_FADE_END_M,
    distanceFadeStartRatio: 0.7,
    altitudeFadeStart: CARD_FADE_START_M,
    altitudeFadeEnd: CARD_FADE_END_M,
    edgeFade: 'keyhole',
    horizonCull: true,
    terrainOcclusion: false,
    gapPx: 16,
    leaderOffsetPx: 10,
    verticalOnly: true,
    stateless: true,
    minAnchorSeparationPx: 96,
    viewportMargin: 4,
    viewportPadding: 60,
    safeTopRatio: 0.18,
    safeTopMaxPx: 150,
  };
}

function renderCards() {
  if (!_enabled) return;
  const nowMs = Date.now();
  const cohort = selectGeoMediaThumbnailCohort(_records, MAX_THUMBNAIL_CARDS);
  requestThumbnails(cohort);
  pruneImageCache(new Set(cohort.map((record) => record.id)));
  _overlayHost.setEntries(
    GEO_MEDIA_OVERLAY_SOURCE_ID,
    cohort.map((record, index) => createGeoMediaOverlayEntry(record, index, nowMs)),
    { cohortLimit: MAX_THUMBNAIL_CARDS, collisionCapacity: MAX_THUMBNAIL_CARDS, moving: false },
  );
}

function renderSelectedCard() {
  const entry = _selectedId ? _renderMap.get(_selectedId) : null;
  if (!entry) {
    _overlayHost.clearSource(GEO_MEDIA_SELECTED_OVERLAY_SOURCE_ID);
    _overlayHost.setVisible(GEO_MEDIA_SELECTED_OVERLAY_SOURCE_ID, false);
    return;
  }
  const { record } = entry;
  const provider = geoMediaProvider(record.provider);
  const details = [
    `${provider?.label || record.provider} · ${record.kind.toUpperCase()}`,
    record.author ? `BY ${record.author}` : 'AUTHOR UNKNOWN',
    record.capturedAtMs
      ? new Date(record.capturedAtMs).toISOString().replace('T', ' ').slice(0, 16) + 'Z'
      : 'TIMESTAMP UNKNOWN',
  ];
  if (record.license) details.push(record.license);
  if (record.pageUrl) details.push('CLICK AGAIN TO OPEN');
  _overlayHost.setEntries(GEO_MEDIA_SELECTED_OVERLAY_SOURCE_ID, [{
    id: record.id,
    position: Cesium.Cartesian3.fromDegrees(record.lon, record.lat, PIN_HEIGHT_OFFSET_M),
    variant: 'selected',
    title: (record.title || 'Untitled').slice(0, 48),
    details,
    accent: provider?.accent || '#ffffff',
    priority: 1_000_000,
    selected: true,
    protected: true,
    collisionGroup: 'selected-card',
    interactive: false,
    horizonCull: true,
    terrainOcclusion: false,
    gapPx: 18,
    verticalOnly: true,
    placement: 'above',
  }], { cohortLimit: 1, collisionCapacity: 0, moving: false });
  _overlayHost.setVisible(GEO_MEDIA_SELECTED_OVERLAY_SOURCE_ID, true);
}

function renderAll() {
  renderPins();
  renderCards();
  renderSelectedCard();
  governorRequestRender('geo-media-render');
}

// --- Selection --------------------------------------------------------------

/**
 * Select a record, or open it when it is already selected.
 *
 * Two-stage on purpose: the first click answers "what is this?" without
 * stealing focus from the globe, and only a deliberate second click leaves the
 * app for the provider's page. A single click that navigated away would make
 * the layer hostile to browse.
 *
 * @param {string} id Record id.
 * @returns {boolean} True when the click was consumed.
 */
export function selectGeoMediaRecord(id) {
  const entry = _renderMap.get(id);
  if (!entry) return false;
  if (_selectedId === id) {
    const { pageUrl } = entry.record;
    if (pageUrl) {
      // noopener/noreferrer: the provider tab must not reach back into the app.
      window.open(pageUrl, '_blank', 'noopener,noreferrer');
    }
    return true;
  }
  _selectedId = id;
  renderAll();
  emitState();
  return true;
}

/** Clear the current selection. */
export function clearGeoMediaSelection() {
  if (!_selectedId) return;
  _selectedId = null;
  renderAll();
  emitState();
}

/**
 * The currently selected record, for the HUD and the voice analyst.
 * @returns {object|null}
 */
export function getSelectedGeoMediaRecord() {
  return _selectedId ? (_renderMap.get(_selectedId)?.record ?? null) : null;
}

// --- Query ------------------------------------------------------------------

function scheduleQuery() {
  if (_debounceTimer) clearTimeout(_debounceTimer);
  _debounceTimer = setTimeout(() => {
    _debounceTimer = null;
    void runQuery();
  }, CAMERA_DEBOUNCE_MS);
}

function onCameraChanged() {
  if (!_enabled) return;
  scheduleQuery();
}

function clearResults() {
  _records = [];
  _renderMap = new Map();
  _selectedId = null;
  if (_pointCollection) _pointCollection.removeAll();
  _overlayHost.clearSource(GEO_MEDIA_OVERLAY_SOURCE_ID);
  _overlayHost.clearSource(GEO_MEDIA_SELECTED_OVERLAY_SOURCE_ID);
  _overlayHost.setVisible(GEO_MEDIA_SELECTED_OVERLAY_SOURCE_ID, false);
}

/**
 * Run one query against the proxy for the camera's current target.
 * @param {{force?: boolean}} [options] Force ignores the movement threshold.
 * @returns {Promise<boolean>} True when a fresh result set was applied.
 */
async function runQuery({ force = false } = {}) {
  if (!_enabled || !_viewer) return false;

  const altitude = cameraAltitudeM(_viewer);
  _altitudeActive = geoMediaActiveAtAltitude(altitude, _altitudeActive);
  if (!_altitudeActive) {
    // Standing down is a state, not an error: the panel says ZOOM IN rather
    // than showing a stale result set from a place the camera has left.
    clearResults();
    _lastQuery = null;
    _lastError = null;
    _loading = false;
    emitState();
    return false;
  }

  const target = cameraTargetLatLon(_viewer);
  if (!target) return false;
  const next = {
    lat: target.lat,
    lon: target.lon,
    radiusKm: geoMediaRadiusForAltitude(altitude),
  };
  if (!force && !geoMediaShouldRequery(_lastQuery, next)) return false;

  const generation = ++_requestGeneration;
  _abortController?.abort();
  _abortController = new AbortController();
  _loading = true;
  emitState();

  const params = new URLSearchParams({
    lat: String(next.lat),
    lon: String(next.lon),
    radiusKm: String(next.radiusKm),
    window: _params.window,
    providers: _params.providers,
    limit: String(QUERY_LIMIT),
  });

  try {
    const response = await fetch(`/api/geo-media/search?${params}`, {
      signal: _abortController.signal,
    });
    if (generation !== _requestGeneration) return false;
    if (!response.ok) {
      _lastError = `Geo media HTTP ${response.status}`;
      _loading = false;
      emitState();
      return false;
    }
    const payload = await response.json();
    if (generation !== _requestGeneration) return false;

    _records = Array.isArray(payload?.records) ? payload.records : [];
    _providerOutcomes = Array.isArray(payload?.providers) ? payload.providers : [];
    _lastQuery = next;
    _lastUpdate = Date.now();
    _loading = false;
    // A selection that fell out of the new result set cannot stay selected —
    // its pin no longer exists to anchor the card.
    if (_selectedId && !_records.some((record) => record.id === _selectedId)) {
      _selectedId = null;
    }
    // Every live provider failing is an error even though the HTTP call
    // succeeded; an empty globe with a green light would be a lie.
    const attempted = _providerOutcomes.filter((outcome) => outcome.state !== 'unavailable');
    _lastError = attempted.length && attempted.every((outcome) => outcome.state === 'error')
      ? 'All providers failed'
      : null;
    renderAll();
    emitState();
    console.log(`[Data:GeoMedia] ${_records.length} records within ${next.radiusKm} km (${_params.window})`);
    return true;
  } catch (error) {
    if (error?.name === 'AbortError') return false;
    if (generation !== _requestGeneration) return false;
    console.warn('[Data:GeoMedia] query failed:', error);
    _lastError = 'Geo media network error';
    _loading = false;
    emitState();
    return false;
  }
}

// --- Layer module -----------------------------------------------------------

/** Geo Media data layer, conforming to the God's Eye View layer interface. */
const geoMediaLayer = {
  id: 'geo-media',
  name: 'Geo Media',
  icon: '📷',
  source: 'Flickr · Commons · Mapillary',
  updateInterval: REFRESH_INTERVAL_MS,

  init(viewer) {
    _viewer = viewer;
    if (!_pointCollection) {
      _pointCollection = viewer.scene.primitives.add(new Cesium.PointPrimitiveCollection());
    }
    _pointCollection.show = false;

    if (!_clickHandler) {
      _clickHandler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
      _clickHandler.setInputAction((click) => {
        if (!_enabled) return;
        const picked = viewer.scene.pick(click.position);
        const id = picked?.id;
        if (typeof id === 'string' && _renderMap.has(id)) {
          selectGeoMediaRecord(id);
          return;
        }
        // A click on empty space or another layer's primitive drops our
        // selection but never touches theirs — pick ownership is per-layer.
        if (_selectedId && !picked) clearGeoMediaSelection();
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    }
    registerPickOwner('geo-media', (pickedId) => _renderMap.has(pickedId));
  },

  enable() {
    _enabled = true;
    if (_pointCollection) _pointCollection.show = true;
    _overlayHost.setVisible(GEO_MEDIA_OVERLAY_SOURCE_ID, true);
    if (_viewer && !_cameraListenerAttached) {
      _viewer.camera.changed.addEventListener(onCameraChanged);
      _viewer.camera.percentageChanged = Math.min(_viewer.camera.percentageChanged || 1, 0.05);
      _cameraListenerAttached = true;
    }
    // Force past the movement threshold: enabling is explicit intent for a
    // result now, even if the camera has not moved since the last query.
    void runQuery({ force: true });
    emitState();
  },

  disable() {
    _enabled = false;
    _requestGeneration += 1;
    _abortController?.abort();
    _abortController = null;
    if (_debounceTimer) clearTimeout(_debounceTimer);
    _debounceTimer = null;
    if (_viewer && _cameraListenerAttached) {
      _viewer.camera.changed.removeEventListener(onCameraChanged);
      _cameraListenerAttached = false;
    }
    if (_pointCollection) _pointCollection.show = false;
    clearResults();
    _overlayHost.setVisible(GEO_MEDIA_OVERLAY_SOURCE_ID, false);
    _loading = false;
    _lastError = null;
    _lastQuery = null;
    emitState();
  },

  /** Manager-driven periodic refresh: re-run the current target's query. */
  async update() {
    if (!_enabled) return false;
    return runQuery({ force: true });
  },

  destroy(viewer) {
    _enabled = false;
    _requestGeneration += 1;
    _abortController?.abort();
    _abortController = null;
    if (_debounceTimer) clearTimeout(_debounceTimer);
    _debounceTimer = null;
    unregisterPickOwner('geo-media');
    if (_clickHandler) {
      _clickHandler.destroy();
      _clickHandler = null;
    }
    if (_viewer && _cameraListenerAttached) {
      _viewer.camera.changed.removeEventListener(onCameraChanged);
      _cameraListenerAttached = false;
    }
    clearResults();
    _overlayHost.setVisible(GEO_MEDIA_OVERLAY_SOURCE_ID, false);
    if (_pointCollection) {
      (viewer || _viewer)?.scene.primitives.remove(_pointCollection);
      _pointCollection = null;
    }
    _imageSlots = new Map();
    _imageLoading = new Set();
    _imageQueue = [];
    _providerOutcomes = [];
    _lastUpdate = null;
    _lastError = null;
    _lastQuery = null;
    _viewer = null;
  },

  /** Runtime parameters mirrored into share links. */
  getParams() {
    return { ..._params };
  },

  /**
   * Apply share-link or chip-driven parameters. A parameter change invalidates
   * the last query (the result set is defined by window and providers as much
   * as by place), so it forces a re-fetch rather than waiting for a pan.
   * @param {{window?: string, providers?: string|string[]}} params Parameters.
   */
  setParams(params) {
    if (!params || typeof params !== 'object') return;
    let changed = false;
    if (typeof params.window === 'string'
      && GEO_MEDIA_WINDOWS.some((entry) => entry.id === params.window)
      && params.window !== _params.window) {
      _params = { ..._params, window: params.window };
      changed = true;
    }
    if (params.providers !== undefined) {
      const normalized = normalizeGeoMediaProviderSelection(params.providers);
      if (normalized && normalized !== _params.providers) {
        _params = { ..._params, providers: normalized };
        changed = true;
      }
    }
    if (!changed) return;
    _lastQuery = null;
    if (_enabled) void runQuery({ force: true });
    emitState();
  },

  /**
   * Row chips: the trailing window, then one chip per selectable provider.
   * Unavailable platforms are surfaced in the legend, not as chips — there is
   * nothing to toggle.
   * @returns {{chips: object[], legend: object[]}}
   */
  getRowControls() {
    const selected = new Set(_params.providers.split(','));
    const summary = summarizeGeoMediaProviders(_records, _providerOutcomes);
    const byId = new Map(summary.map((entry) => [entry.id, entry]));

    const chips = GEO_MEDIA_WINDOWS.map((entry) => ({
      id: `window-${entry.id}`,
      label: entry.label,
      title: `Media from the last ${entry.label}`,
      active: _params.window === entry.id,
      busy: _loading && _params.window === entry.id,
      params: { window: entry.id },
    }));

    for (const provider of GEO_MEDIA_PROVIDERS) {
      const state = byId.get(provider.id);
      if (state?.state === 'unavailable') continue;
      const isOn = selected.has(provider.id);
      const next = isOn
        ? [...selected].filter((id) => id !== provider.id)
        : [...selected, provider.id];
      // Turning off the last provider would leave the layer on but blank, so
      // that chip is disabled rather than silently ignored.
      const wouldEmpty = isOn && selected.size === 1;
      // A bridge over an unofficial API never wears the same chip as a
      // sanctioned feed: it is marked, and its tooltip leads with the risk.
      const unofficial = state?.unofficial === true;
      chips.push({
        id: `provider-${provider.id}`,
        label: unofficial ? `${provider.short}⚠` : provider.short,
        title: state?.state === 'key-missing'
          ? `${provider.label}: set ${provider.keyEnvVar} to enable`
          : unofficial
            ? `UNOFFICIAL — ${provider.blurb}`
            : provider.blurb || provider.label,
        active: isOn,
        state: state?.state === 'error'
          ? 'error'
          : (state?.state === 'key-missing' || unofficial) ? 'warn' : 'idle',
        disabled: wouldEmpty,
        params: wouldEmpty ? null : { providers: next },
      });
    }

    const legend = summary
      .filter((entry) => entry.count > 0 || entry.state === 'unavailable' || entry.state === 'key-missing')
      .map((entry) => ({
        color: entry.accent,
        label: entry.short,
        count: entry.count,
        blurb: entry.reason || entry.error || undefined,
      }));

    return { chips, legend };
  },

  /**
   * Snapshot records for the voice analyst query engine. On-demand only.
   * @param {number} [maxCount=500] Truncation bound.
   * @returns {object[]} JSON-safe records.
   */
  getAnalystRecords(maxCount = 500) {
    if (!_enabled) return [];
    const limit = Number.isFinite(maxCount) ? Math.max(1, Math.floor(maxCount)) : 500;
    return _records.slice(0, limit).map((record) => ({
      id: record.id,
      provider: record.provider,
      kind: record.kind,
      lat: record.lat,
      lon: record.lon,
      timeMs: record.capturedAtMs,
      title: record.title,
      author: record.author,
      url: record.pageUrl,
    }));
  },

  getStats() {
    const providers = summarizeGeoMediaProviders(_records, _providerOutcomes);
    const active = providers.filter((entry) => entry.state === 'ok' || entry.state === 'idle');
    return {
      count: _records.length,
      lastUpdate: _lastUpdate,
      error: _lastError,
      loading: _loading,
      // Stand-down is reported as unavailable rather than as an empty success:
      // "no media here" and "not looking yet" are different answers.
      unavailable: _enabled && !_altitudeActive,
      status: _enabled && !_altitudeActive ? 'ZOOM IN' : null,
      source: active.length
        ? active.map((entry) => entry.short).join(' · ')
        : 'NO PROVIDER',
      window: _params.window,
      windowLabel: geoMediaWindowLabel(_params.window),
      providers,
      selectedId: _selectedId,
    };
  },
};

export default geoMediaLayer;
