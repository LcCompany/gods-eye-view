/**
 * @module umbraSar
 * @description Umbra SAR coverage layer — the footprints of real
 * synthetic-aperture radar collections, drawn where the satellites actually
 * pointed.
 *
 * This is the layer that makes the app's premise literal. Everywhere else the
 * globe shows things that broadcast their own position: aircraft, ships,
 * satellites. This shows the opposite direction — where a commercial
 * spy-grade radar satellite chose to *look*, at what resolution, from what
 * angle, and when. Umbra Lab publishes part of that archive under the AWS Open
 * Data program at CC BY 4.0.
 *
 * IT IS AN ARCHIVE, NOT A FEED
 * ----------------------------
 * This must not read as live. Measured against the catalogue on 2026-08-25,
 * the newest collect is 2025-08-13 and the oldest is 2024-02-08: the open-data
 * release lags the constellation's actual tasking by about a year, and has not
 * grown recently. `getStats()` therefore reports the archive's span and never
 * a "last update" that would imply a fresh feed, and the panel source reads
 * ARCHIVE. An empty view means "nothing in the open archive here", never
 * "nothing was imaged here" — Umbra images vastly more than it publishes.
 *
 * NO IMAGERY, BY MEASUREMENT
 * --------------------------
 * The footprints are clickable through to the data, but no picture is drawn.
 * The products are COG GeoTIFF, NITF, and CPHD at 289 MB to 47 GB per collect,
 * there is no thumbnail asset anywhere in the catalogue, and every asset href
 * sampled was empty with keys that do not match the bucket's real filenames.
 * See `umbraCatalog.js` for the numbers. A footprint plus honest metadata beats
 * a broken image affordance.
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
  UMBRA_BROWSE_URL,
  resolutionBand,
  summarizeUmbraIndex,
} from './umbraCatalog.js';

export const UMBRA_OVERLAY_SOURCE_ID = 'umbra-sar';
export const UMBRA_SELECTED_OVERLAY_SOURCE_ID = 'umbra-sar-selected';

/**
 * Highest camera altitude at which footprints are drawn.
 *
 * Far more permissive than a street-level layer: coverage PATTERN is the
 * interesting thing here — which ports, which borders, which mines get
 * revisited — and that only reads from continental altitude. Above this the
 * footprints are sub-pixel anyway.
 */
const MAX_ACTIVE_ALTITUDE_M = 6_000_000;
const ACTIVATION_ENTER_ALTITUDE_M = MAX_ACTIVE_ALTITUDE_M - 200_000;
const ACTIVATION_EXIT_ALTITUDE_M = MAX_ACTIVE_ALTITUDE_M + 200_000;
/** Debounce for camera-settle re-queries. */
const CAMERA_DEBOUNCE_MS = 500;
/**
 * Manager refresh cadence. The upstream is an append-only archive behind a
 * 12 h server-side index, so polling often would be pure waste.
 */
const REFRESH_INTERVAL_MS = 30 * 60_000;
/** Footprints rendered at once. Beyond this the globe is unreadable anyway. */
const MAX_RENDERED = 400;
/** Ambient labels are far scarcer than footprints — only the newest get one. */
const MAX_LABELS = 24;

/** Footprint fill is faint; the outline carries the shape. */
const FILL_ALPHA = 0.14;
const SELECTED_FILL_ALPHA = 0.35;
const OUTLINE_ALPHA = 0.85;

const DEFAULT_OVERLAY_HOST = Object.freeze({
  setEntries: setOverlayEntries,
  setVisible: setOverlaySourceVisible,
  clearSource: clearOverlaySource,
});
let _overlayHost = DEFAULT_OVERLAY_HOST;

/** Swap the overlay host. Test seam only. */
export function setUmbraOverlayHost(host) {
  _overlayHost = host || DEFAULT_OVERLAY_HOST;
}

// --- Module state -----------------------------------------------------------

/** @type {Cesium.Viewer|null} */
let _viewer = null;
/** @type {Cesium.CustomDataSource|null} */
let _dataSource = null;
/** @type {Cesium.ScreenSpaceEventHandler|null} */
let _clickHandler = null;
let _cameraListenerAttached = false;
let _enabled = false;
let _altitudeActive = false;

/** @type {object[]} */
let _collects = [];
/** @type {Map<string, object>} */
let _byId = new Map();
/** @type {string|null} */
let _selectedId = null;

let _loading = false;
let _lastError = null;
let _indexedAt = null;
let _building = false;
let _total = 0;
let _requestGeneration = 0;
let _debounceTimer = null;
/** @type {AbortController|null} */
let _abortController = null;
/** @type {{west:number, south:number, east:number, north:number}|null} */
let _lastBox = null;

/** Runtime parameters, mirrored into share links. */
let _params = { recentOnly: false };

/**
 * Trailing span used by the RECENT chip.
 *
 * Deliberately generous (180 days) because the archive itself is a year
 * behind: a 30-day window against a feed whose newest item is a year old
 * would always be empty, which would read as a broken filter rather than an
 * honest one.
 */
const RECENT_SPAN_MS = 180 * 24 * 3600_000;

// --- Camera helpers ---------------------------------------------------------

function cameraAltitudeM(viewer) {
  const carto = viewer?.camera?.positionCartographic;
  return carto && Number.isFinite(carto.height) ? carto.height : Infinity;
}

/**
 * Whether the layer should draw at this altitude, given its latched state.
 * @param {number} altitudeM Camera altitude in metres.
 * @param {boolean} wasActive Previous latched state.
 * @returns {boolean}
 */
export function umbraActiveAtAltitude(altitudeM, wasActive) {
  if (!Number.isFinite(altitudeM)) return false;
  if (wasActive) return altitudeM <= ACTIVATION_EXIT_ALTITUDE_M;
  return altitudeM <= ACTIVATION_ENTER_ALTITUDE_M;
}

/**
 * The camera's view rectangle as a degree box, padded outward.
 *
 * Padded because a footprint whose centre is just off-screen can still have
 * its edge in view, and because a small pan should not immediately need a new
 * query. Returns null when Cesium cannot compute a rectangle (a horizon-facing
 * camera), which the caller treats as "do not query" rather than "query the
 * whole world".
 * @param {Cesium.Viewer} viewer Viewer.
 * @param {number} [padRatio=0.25] Fraction of span added on each side.
 * @returns {{west:number, south:number, east:number, north:number}|null}
 */
export function cameraViewBox(viewer, padRatio = 0.25) {
  const rect = viewer?.camera?.computeViewRectangle?.(viewer.scene?.globe?.ellipsoid);
  if (!rect) return null;
  const west = Cesium.Math.toDegrees(rect.west);
  const east = Cesium.Math.toDegrees(rect.east);
  const south = Cesium.Math.toDegrees(rect.south);
  const north = Cesium.Math.toDegrees(rect.north);
  if (![west, east, south, north].every(Number.isFinite)) return null;
  const latPad = Math.max(0.01, (north - south) * padRatio);
  // A rectangle crossing the antimeridian has west > east; its true span walks
  // across the seam, so pad against that span rather than the negative
  // difference (which would produce a pad of zero and clip edge footprints).
  const lonSpan = west <= east ? east - west : (east + 360) - west;
  const lonPad = Math.max(0.01, lonSpan * padRatio);
  const wrap = (value) => {
    let v = value;
    while (v > 180) v -= 360;
    while (v < -180) v += 360;
    return v;
  };
  return {
    west: wrap(west - lonPad),
    east: wrap(east + lonPad),
    south: Math.max(-90, south - latPad),
    north: Math.min(90, north + latPad),
  };
}

/**
 * Whether a new view box differs enough from the last query to be worth
 * re-asking. Compares each edge against the box's own span, so the threshold
 * scales with zoom instead of being a fixed number of degrees.
 * @param {object|null} previous Last queried box.
 * @param {object} next Candidate box.
 * @returns {boolean}
 */
export function umbraShouldRequery(previous, next) {
  if (!previous) return true;
  const latSpan = Math.max(0.001, next.north - next.south);
  const lonSpan = Math.max(0.001, Math.abs(next.east - next.west));
  const moved = Math.abs(previous.north - next.north) / latSpan
    + Math.abs(previous.south - next.south) / latSpan
    + Math.abs(previous.east - next.east) / lonSpan
    + Math.abs(previous.west - next.west) / lonSpan;
  return moved > 0.2;
}

// --- Rendering --------------------------------------------------------------

/**
 * Build the ambient label for one collect: resolution first, because that is
 * what separates a vehicle-legible capture from a structure-legible one.
 * @param {object} collect Canonical collect.
 * @param {string} accent Band colour.
 * @returns {object} Overlay entry.
 */
export function createUmbraOverlayEntry(collect, accent) {
  const resolution = Number.isFinite(collect.resolutionM)
    ? (collect.resolutionM < 1
      ? `${Math.round(collect.resolutionM * 100)}CM`
      : `${collect.resolutionM.toFixed(1)}M`)
    : 'SAR';
  return {
    id: collect.id,
    position: Cesium.Cartesian3.fromDegrees(collect.lon, collect.lat),
    variant: 'label',
    title: resolution,
    accent,
    priority: Math.round(collect.timeMs ?? 0),
    collisionGroup: 'ambient-label',
    paintLane: 'ambient-label',
    interactive: false,
    edgeFade: 'keyhole',
    horizonCull: true,
    terrainOcclusion: false,
    gapPx: 12,
    verticalOnly: true,
    placement: 'above',
  };
}

function renderFootprints() {
  if (!_dataSource) return;
  _dataSource.entities.removeAll();
  _byId = new Map();

  const labels = [];
  for (const collect of _collects) {
    const band = resolutionBand(collect.resolutionM);
    const color = Cesium.Color.fromCssColorString(band.color);
    const selected = collect.id === _selectedId;
    _dataSource.entities.add({
      id: `umbra:${collect.id}`,
      polygon: {
        hierarchy: new Cesium.PolygonHierarchy(
          Cesium.Cartesian3.fromDegreesArray(collect.ring),
        ),
        material: new Cesium.ColorMaterialProperty(
          color.withAlpha(selected ? SELECTED_FILL_ALPHA : FILL_ALPHA),
        ),
        outline: true,
        outlineColor: selected ? Cesium.Color.WHITE : color.withAlpha(OUTLINE_ALPHA),
        outlineWidth: selected ? 3 : 1,
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
      },
    });
    _byId.set(collect.id, collect);
    if (labels.length < MAX_LABELS) labels.push(createUmbraOverlayEntry(collect, band.color));
  }

  if (_enabled) {
    _overlayHost.setEntries(UMBRA_OVERLAY_SOURCE_ID, labels, {
      cohortLimit: MAX_LABELS,
      collisionCapacity: MAX_LABELS,
      moving: false,
    });
  }
}

function renderSelectedCard() {
  const collect = _selectedId ? _byId.get(_selectedId) : null;
  if (!collect) {
    _overlayHost.clearSource(UMBRA_SELECTED_OVERLAY_SOURCE_ID);
    _overlayHost.setVisible(UMBRA_SELECTED_OVERLAY_SOURCE_ID, false);
    return;
  }
  const band = resolutionBand(collect.resolutionM);
  const details = [
    collect.platform || 'UMBRA',
    collect.timeMs
      ? `${new Date(collect.timeMs).toISOString().replace('T', ' ').slice(0, 16)}Z`
      : 'TIME UNKNOWN',
    Number.isFinite(collect.resolutionM)
      ? `RES ${collect.resolutionM < 1 ? `${Math.round(collect.resolutionM * 100)} CM` : `${collect.resolutionM.toFixed(2)} M`}`
      : 'RES UNKNOWN',
  ];
  if (Number.isFinite(collect.grazingDeg)) {
    details.push(`GRAZE ${collect.grazingDeg.toFixed(1)}°`);
  }
  if (collect.orbitState) details.push(collect.orbitState.toUpperCase());
  if (collect.polarizations.length) details.push(`POL ${collect.polarizations.join('/')}`);
  details.push(collect.license);

  _overlayHost.setEntries(UMBRA_SELECTED_OVERLAY_SOURCE_ID, [{
    id: collect.id,
    position: Cesium.Cartesian3.fromDegrees(collect.lon, collect.lat),
    variant: 'selected',
    title: `${collect.mode || 'SAR'} · ${band.label}`,
    details,
    accent: band.color,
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
  _overlayHost.setVisible(UMBRA_SELECTED_OVERLAY_SOURCE_ID, true);
}

function renderAll() {
  renderFootprints();
  renderSelectedCard();
  governorRequestRender('umbra-sar-render');
}

// --- Selection --------------------------------------------------------------

/**
 * Resolve a `scene.pick()` result to this layer's collect id.
 *
 * Entity picks surface the Cesium Entity, whose `id` is the namespaced string
 * this layer assigned. Namespacing is what keeps a bare STAC UUID from
 * colliding with another layer's id space.
 * @param {object|null} picked Result of scene.pick().
 * @returns {string|null} Collect id, or null when the pick is not ours.
 */
export function umbraCollectIdFromPick(picked) {
  const raw = picked?.id;
  const id = typeof raw === 'string' ? raw : (typeof raw?.id === 'string' ? raw.id : null);
  if (!id || !id.startsWith('umbra:')) return null;
  return id.slice('umbra:'.length) || null;
}

/**
 * Select a footprint, or open its products when it is already selected.
 * Two-stage for the same reason Geo Media is: the first click answers "what is
 * this", and only a second deliberate one leaves the app.
 * @param {string} id Collect id.
 * @returns {boolean} True when the click was consumed.
 */
export function selectUmbraCollect(id) {
  const collect = _byId.get(id);
  if (!collect) return false;
  if (_selectedId === id) {
    const target = collect.taskUrl || UMBRA_BROWSE_URL;
    window.open(target, '_blank', 'noopener,noreferrer');
    return true;
  }
  _selectedId = id;
  renderAll();
  return true;
}

/** Clear the current selection. */
export function clearUmbraSelection() {
  if (!_selectedId) return;
  _selectedId = null;
  renderAll();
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
  _collects = [];
  _byId = new Map();
  _selectedId = null;
  if (_dataSource) _dataSource.entities.removeAll();
  _overlayHost.clearSource(UMBRA_OVERLAY_SOURCE_ID);
  _overlayHost.clearSource(UMBRA_SELECTED_OVERLAY_SOURCE_ID);
  _overlayHost.setVisible(UMBRA_SELECTED_OVERLAY_SOURCE_ID, false);
}

async function runQuery({ force = false } = {}) {
  if (!_enabled || !_viewer) return false;

  const altitude = cameraAltitudeM(_viewer);
  _altitudeActive = umbraActiveAtAltitude(altitude, _altitudeActive);
  if (!_altitudeActive) {
    clearResults();
    _lastBox = null;
    _loading = false;
    return false;
  }

  const box = cameraViewBox(_viewer);
  if (!box) return false;
  if (!force && !umbraShouldRequery(_lastBox, box)) return false;

  const generation = ++_requestGeneration;
  _abortController?.abort();
  _abortController = new AbortController();
  _loading = true;

  const params = new URLSearchParams({
    west: String(box.west),
    south: String(box.south),
    east: String(box.east),
    north: String(box.north),
    limit: String(MAX_RENDERED),
  });
  if (_params.recentOnly) {
    params.set('sinceMs', String(Date.now() - RECENT_SPAN_MS));
  }

  try {
    const response = await fetch(`/api/umbra-sar/collects?${params}`, {
      signal: _abortController.signal,
    });
    if (generation !== _requestGeneration) return false;
    if (!response.ok) {
      _lastError = `Umbra HTTP ${response.status}`;
      _loading = false;
      return false;
    }
    const payload = await response.json();
    if (generation !== _requestGeneration) return false;

    _collects = Array.isArray(payload?.collects) ? payload.collects : [];
    _building = payload?.building === true;
    _indexedAt = Number.isFinite(payload?.indexedAt) ? payload.indexedAt : null;
    _total = Number.isFinite(payload?.total) ? payload.total : 0;
    _lastError = payload?.error || null;
    _lastBox = box;
    _loading = false;
    if (_selectedId && !_collects.some((collect) => collect.id === _selectedId)) {
      _selectedId = null;
    }
    renderAll();
    // While the server is still crawling, come back for the finished index
    // instead of leaving an empty globe until the next manager tick.
    if (_building) scheduleQuery();
    return true;
  } catch (error) {
    if (error?.name === 'AbortError') return false;
    if (generation !== _requestGeneration) return false;
    console.warn('[Data:UmbraSAR] query failed:', error);
    _lastError = 'Umbra network error';
    _loading = false;
    return false;
  }
}

// --- Layer module -----------------------------------------------------------

/** Umbra SAR coverage layer, conforming to the God's Eye View layer interface. */
const umbraSarLayer = {
  id: 'umbra-sar',
  name: 'SAR Coverage',
  icon: '📡',
  source: 'Umbra Open Data',
  updateInterval: REFRESH_INTERVAL_MS,

  init(viewer) {
    _viewer = viewer;
    if (!_dataSource) {
      _dataSource = new Cesium.CustomDataSource('Umbra SAR coverage');
      viewer.dataSources.add(_dataSource);
    }
    _dataSource.show = false;

    if (!_clickHandler) {
      _clickHandler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
      _clickHandler.setInputAction((click) => {
        if (!_enabled) return;
        const picked = viewer.scene.pick(click.position);
        const collectId = umbraCollectIdFromPick(picked);
        if (collectId && _byId.has(collectId)) {
          selectUmbraCollect(collectId);
          return;
        }
        // Empty space clears our selection; another layer's primitive does not
        // — pick ownership is per-layer.
        if (_selectedId && !picked) clearUmbraSelection();
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    }
    registerPickOwner('umbra-sar', (pickedId) => (
      typeof pickedId === 'string' && pickedId.startsWith('umbra:')
        && _byId.has(pickedId.slice('umbra:'.length))
    ));
  },

  enable() {
    _enabled = true;
    if (_dataSource) _dataSource.show = true;
    _overlayHost.setVisible(UMBRA_OVERLAY_SOURCE_ID, true);
    if (_viewer && !_cameraListenerAttached) {
      _viewer.camera.changed.addEventListener(onCameraChanged);
      _viewer.camera.percentageChanged = Math.min(_viewer.camera.percentageChanged || 1, 0.05);
      _cameraListenerAttached = true;
    }
    void runQuery({ force: true });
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
    if (_dataSource) _dataSource.show = false;
    clearResults();
    _overlayHost.setVisible(UMBRA_OVERLAY_SOURCE_ID, false);
    _loading = false;
    _lastError = null;
    _lastBox = null;
  },

  async update() {
    if (!_enabled) return false;
    return runQuery({ force: true });
  },

  destroy(viewer) {
    _enabled = false;
    unregisterPickOwner('umbra-sar');
    if (_clickHandler) {
      _clickHandler.destroy();
      _clickHandler = null;
    }
    _requestGeneration += 1;
    _abortController?.abort();
    _abortController = null;
    if (_debounceTimer) clearTimeout(_debounceTimer);
    _debounceTimer = null;
    if (_viewer && _cameraListenerAttached) {
      _viewer.camera.changed.removeEventListener(onCameraChanged);
      _cameraListenerAttached = false;
    }
    clearResults();
    _overlayHost.setVisible(UMBRA_OVERLAY_SOURCE_ID, false);
    if (_dataSource) {
      (viewer || _viewer)?.dataSources.remove(_dataSource, true);
      _dataSource = null;
    }
    _indexedAt = null;
    _total = 0;
    _lastError = null;
    _viewer = null;
  },

  getParams() {
    return { ..._params };
  },

  setParams(params) {
    if (!params || typeof params !== 'object') return;
    if (typeof params.recentOnly !== 'boolean' || params.recentOnly === _params.recentOnly) return;
    _params = { ..._params, recentOnly: params.recentOnly };
    _lastBox = null;
    if (_enabled) void runQuery({ force: true });
  },

  /**
   * Row controls: a recency toggle plus a resolution legend counting what is
   * actually on screen.
   * @returns {{chips: object[], legend: object[]}}
   */
  getRowControls() {
    const counts = new Map();
    for (const collect of _collects) {
      const band = resolutionBand(collect.resolutionM);
      const entry = counts.get(band.id) || { ...band, count: 0 };
      entry.count += 1;
      counts.set(band.id, entry);
    }
    const chips = [{
      id: 'umbra-recent',
      label: 'RECENT',
      title: 'Only collections from the last 180 days of the archive',
      active: _params.recentOnly,
      busy: _loading,
      params: { recentOnly: !_params.recentOnly },
    }];
    const order = ['fine', 'high', 'medium', 'coarse', 'unknown'];
    const legend = order
      .map((id) => counts.get(id))
      .filter(Boolean)
      .map((entry) => ({ color: entry.color, label: entry.label, count: entry.count }));
    return { chips, legend };
  },

  /**
   * Snapshot for the voice analyst. On-demand only.
   * @param {number} [maxCount=500] Truncation bound.
   * @returns {object[]} JSON-safe records.
   */
  getAnalystRecords(maxCount = 500) {
    if (!_enabled) return [];
    const limit = Number.isFinite(maxCount) ? Math.max(1, Math.floor(maxCount)) : 500;
    return _collects.slice(0, limit).map((collect) => ({
      id: collect.id,
      platform: collect.platform,
      lat: collect.lat,
      lon: collect.lon,
      timeMs: collect.timeMs,
      resolutionM: collect.resolutionM,
      mode: collect.mode,
      orbitState: collect.orbitState,
      url: collect.taskUrl,
    }));
  },

  getStats() {
    const summary = summarizeUmbraIndex(_collects);
    return {
      count: _collects.length,
      // Deliberately NOT a freshness signal. The upstream is an archive that
      // lags roughly a year, so reporting an "update" time would imply a live
      // feed. What changed is our INDEX, which is what indexedAt means.
      lastUpdate: _indexedAt,
      error: _lastError,
      loading: _loading || _building,
      unavailable: _enabled && !_altitudeActive,
      status: _building
        ? 'INDEXING'
        : (_enabled && !_altitudeActive ? 'ZOOM IN' : null),
      source: 'Umbra Open Data · ARCHIVE',
      indexedAt: _indexedAt,
      archived: _total,
      platforms: summary.platforms,
      newestMs: summary.newestMs,
      oldestMs: summary.oldestMs,
      selectedId: _selectedId,
    };
  },
};

export default umbraSarLayer;
