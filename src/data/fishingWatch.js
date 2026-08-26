/**
 * @module fishingWatch
 * @description Vessel Events layer — what ships DID, from Global Fishing
 * Watch's AIS-derived event analysis.
 *
 * The Live Vessels layer already shows ships broadcasting their position. This
 * shows the behaviour GFW infers from that same broadcast history: fishing,
 * encounters at sea, loitering, port calls — and AIS gaps, the one event here
 * defined by the ABSENCE of signal. A dark vessel is the most interesting thing
 * on this layer and it leads the default selection for that reason.
 *
 * A GAP IS AN INFERENCE, NOT AN ACCUSATION
 * ----------------------------------------
 * AIS going quiet has innocent explanations — equipment failure, satellite
 * coverage holes, deliberate suppression in piracy waters — alongside the
 * guilty ones. GFW publishes gaps as events worth looking at, and the card here
 * says so rather than colouring a gap as a violation. The layer's job is to
 * show where to look, not to conclude.
 *
 * NON-COMMERCIAL DATA
 * -------------------
 * GFW's APIs are CC BY-NC 4.0. The repository's MIT code license does not cover
 * this data, so the panel names the restriction: it is not something a user
 * should discover after building something on top of it.
 *
 * KEY REQUIRED, AND SAID OUT LOUD
 * -------------------------------
 * Without `GFW_API_TOKEN` the layer reports KEY REQUIRED instead of drawing an
 * empty ocean. "No events here" and "we never asked" look identical on a map,
 * and only one of them is true.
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
  DEFAULT_VESSEL_EVENT_TYPES,
  DEFAULT_VESSEL_EVENT_WINDOW,
  VESSEL_EVENT_TYPES,
  VESSEL_EVENT_WINDOWS,
  normalizeVesselEventTypes,
  summarizeVesselEvents,
  vesselEventDurationLabel,
  vesselEventType,
} from './fishingWatchCatalog.js';

export const VESSEL_EVENTS_OVERLAY_SOURCE_ID = 'vessel-events';
export const VESSEL_EVENTS_SELECTED_OVERLAY_SOURCE_ID = 'vessel-events-selected';

/** Ocean-scale patterns need altitude; this is a basin-wide layer. */
const MAX_ACTIVE_ALTITUDE_M = 8_000_000;
const ACTIVATION_ENTER_ALTITUDE_M = MAX_ACTIVE_ALTITUDE_M - 250_000;
const ACTIVATION_EXIT_ALTITUDE_M = MAX_ACTIVE_ALTITUDE_M + 250_000;
const CAMERA_DEBOUNCE_MS = 700;
/** Events are historical analysis products, not a ticker. */
const REFRESH_INTERVAL_MS = 15 * 60_000;
const MAX_RENDERED = 300;
const MAX_LABELS = 14;

const POINT_SIZE_PX = 8;
const POINT_SELECTED_SIZE_PX = 15;

const DEFAULT_OVERLAY_HOST = Object.freeze({
  setEntries: setOverlayEntries,
  setVisible: setOverlaySourceVisible,
  clearSource: clearOverlaySource,
});
let _overlayHost = DEFAULT_OVERLAY_HOST;

/** Swap the overlay host. Test seam only. */
export function setVesselEventsOverlayHost(host) {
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
let _altitudeActive = false;

/** @type {object[]} */
let _events = [];
/** @type {Map<string, object>} */
let _byId = new Map();
/** @type {string|null} */
let _selectedId = null;

let _loading = false;
let _lastError = null;
let _lastUpdate = null;
let _hasKey = true;
let _upstreamTotal = null;
let _requestGeneration = 0;
let _debounceTimer = null;
/** @type {AbortController|null} */
let _abortController = null;
/** @type {object|null} */
let _lastBox = null;

let _params = {
  types: DEFAULT_VESSEL_EVENT_TYPES.join(','),
  window: DEFAULT_VESSEL_EVENT_WINDOW,
};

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
export function vesselEventsActiveAtAltitude(altitudeM, wasActive) {
  if (!Number.isFinite(altitudeM)) return false;
  if (wasActive) return altitudeM <= ACTIVATION_EXIT_ALTITUDE_M;
  return altitudeM <= ACTIVATION_ENTER_ALTITUDE_M;
}

/**
 * The camera's view rectangle as a degree box.
 *
 * Returns null when Cesium cannot compute one, which the caller treats as "do
 * not query" — asking GFW for the whole planet would be both useless and rude.
 * A box crossing the antimeridian is CLAMPED to the eastern span rather than
 * sent inverted: GeoJSON has no wrap convention, and an inverted ring would ask
 * for the complement of what the user is looking at.
 * @param {Cesium.Viewer} viewer Viewer.
 * @returns {{west:number, south:number, east:number, north:number}|null}
 */
export function vesselEventsViewBox(viewer) {
  const rect = viewer?.camera?.computeViewRectangle?.(viewer.scene?.globe?.ellipsoid);
  if (!rect) return null;
  let west = Cesium.Math.toDegrees(rect.west);
  let east = Cesium.Math.toDegrees(rect.east);
  const south = Cesium.Math.toDegrees(rect.south);
  const north = Cesium.Math.toDegrees(rect.north);
  if (![west, east, south, north].every(Number.isFinite)) return null;
  if (south >= north) return null;
  if (west > east) {
    // Straddling the seam: take the eastern span up to the antimeridian.
    east = 180;
  }
  return {
    west: Math.max(-180, west),
    east: Math.min(180, east),
    south: Math.max(-90, south),
    north: Math.min(90, north),
  };
}

/**
 * Whether a new box differs enough from the last query to be worth re-asking.
 * @param {object|null} previous Last queried box.
 * @param {object} next Candidate box.
 * @returns {boolean}
 */
export function vesselEventsShouldRequery(previous, next) {
  if (!previous) return true;
  const latSpan = Math.max(0.001, next.north - next.south);
  const lonSpan = Math.max(0.001, Math.abs(next.east - next.west));
  const moved = Math.abs(previous.north - next.north) / latSpan
    + Math.abs(previous.south - next.south) / latSpan
    + Math.abs(previous.east - next.east) / lonSpan
    + Math.abs(previous.west - next.west) / lonSpan;
  return moved > 0.25;
}

// --- Rendering --------------------------------------------------------------

function renderPoints() {
  if (!_pointCollection) return;
  _pointCollection.removeAll();
  _byId = new Map();
  for (const event of _events) {
    const type = vesselEventType(event.type);
    const selected = event.id === _selectedId;
    const color = Cesium.Color.fromCssColorString(type?.color || '#ffffff');
    _pointCollection.add({
      id: `vevent:${event.id}`,
      position: Cesium.Cartesian3.fromDegrees(event.lon, event.lat),
      color: color.withAlpha(selected ? 1 : 0.9),
      pixelSize: selected ? POINT_SELECTED_SIZE_PX : POINT_SIZE_PX,
      outlineColor: selected ? Cesium.Color.WHITE : Cesium.Color.BLACK.withAlpha(0.35),
      outlineWidth: selected ? 2 : 1,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    });
    _byId.set(event.id, event);
  }
}

function renderLabels() {
  if (!_enabled) return;
  const entries = _events.slice(0, MAX_LABELS).map((event) => {
    const type = vesselEventType(event.type);
    return {
      id: event.id,
      position: Cesium.Cartesian3.fromDegrees(event.lon, event.lat),
      variant: 'label',
      title: type?.label || 'EVENT',
      accent: type?.color || '#ffffff',
      priority: Math.round(event.startMs ?? 0),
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
  });
  _overlayHost.setEntries(VESSEL_EVENTS_OVERLAY_SOURCE_ID, entries, {
    cohortLimit: MAX_LABELS,
    collisionCapacity: MAX_LABELS,
    moving: false,
  });
}

function renderSelectedCard() {
  const event = _selectedId ? _byId.get(_selectedId) : null;
  if (!event) {
    _overlayHost.clearSource(VESSEL_EVENTS_SELECTED_OVERLAY_SOURCE_ID);
    _overlayHost.setVisible(VESSEL_EVENTS_SELECTED_OVERLAY_SOURCE_ID, false);
    return;
  }
  const type = vesselEventType(event.type);
  const details = [
    event.vesselName || 'VESSEL UNNAMED',
    [event.vesselFlag, event.vesselType].filter(Boolean).join(' · ').toUpperCase() || 'IDENTITY UNKNOWN',
    event.ssvid ? `MMSI ${event.ssvid}` : 'MMSI UNKNOWN',
    event.startMs
      ? `${new Date(event.startMs).toISOString().replace('T', ' ').slice(0, 16)}Z`
      : 'START UNKNOWN',
    `DURATION ${vesselEventDurationLabel(event.durationMs)}`,
  ];
  // The caveat rides on the card, not just in the docs: a gap is a place to
  // look, not a finding.
  if (event.type === 'gap') details.push('AIS OFF — CAUSE UNKNOWN');
  details.push('GFW · CC BY-NC');

  _overlayHost.setEntries(VESSEL_EVENTS_SELECTED_OVERLAY_SOURCE_ID, [{
    id: event.id,
    position: Cesium.Cartesian3.fromDegrees(event.lon, event.lat),
    variant: 'selected',
    title: type?.name || 'Vessel event',
    details,
    accent: type?.color || '#ffffff',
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
  _overlayHost.setVisible(VESSEL_EVENTS_SELECTED_OVERLAY_SOURCE_ID, true);
}

function renderAll() {
  renderPoints();
  renderLabels();
  renderSelectedCard();
  governorRequestRender('vessel-events-render');
}

/**
 * Resolve a `scene.pick()` result to an event id.
 * @param {object|null} picked Result of scene.pick().
 * @returns {string|null}
 */
export function vesselEventIdFromPick(picked) {
  const raw = picked?.id ?? picked?.primitive?.id;
  const id = typeof raw === 'string' ? raw : null;
  if (!id || !id.startsWith('vevent:')) return null;
  return id.slice('vevent:'.length) || null;
}

/**
 * Select an event, or clear it when already selected.
 * @param {string} id Event id.
 * @returns {boolean} True when consumed.
 */
export function selectVesselEvent(id) {
  if (!_byId.has(id)) return false;
  _selectedId = _selectedId === id ? null : id;
  renderAll();
  return true;
}

/** Clear the current selection. */
export function clearVesselEventSelection() {
  if (!_selectedId) return;
  _selectedId = null;
  renderAll();
}

// --- Query ------------------------------------------------------------------

function clearResults() {
  _events = [];
  _byId = new Map();
  _selectedId = null;
  if (_pointCollection) _pointCollection.removeAll();
  _overlayHost.clearSource(VESSEL_EVENTS_OVERLAY_SOURCE_ID);
  _overlayHost.clearSource(VESSEL_EVENTS_SELECTED_OVERLAY_SOURCE_ID);
  _overlayHost.setVisible(VESSEL_EVENTS_SELECTED_OVERLAY_SOURCE_ID, false);
}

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

async function runQuery({ force = false } = {}) {
  if (!_enabled || !_viewer) return false;
  _altitudeActive = vesselEventsActiveAtAltitude(cameraAltitudeM(_viewer), _altitudeActive);
  if (!_altitudeActive) {
    clearResults();
    _lastBox = null;
    _loading = false;
    return false;
  }
  const box = vesselEventsViewBox(_viewer);
  if (!box) return false;
  if (!force && !vesselEventsShouldRequery(_lastBox, box)) return false;

  const generation = ++_requestGeneration;
  _abortController?.abort();
  _abortController = new AbortController();
  _loading = true;

  const params = new URLSearchParams({
    types: _params.types,
    window: _params.window,
    west: String(box.west),
    south: String(box.south),
    east: String(box.east),
    north: String(box.north),
    limit: String(MAX_RENDERED),
  });

  try {
    const response = await fetch(`/api/vessel-events/events?${params}`, {
      signal: _abortController.signal,
    });
    if (generation !== _requestGeneration) return false;
    if (!response.ok) {
      _lastError = `Vessel events HTTP ${response.status}`;
      _loading = false;
      return false;
    }
    const payload = await response.json();
    if (generation !== _requestGeneration) return false;

    _hasKey = payload?.hasKey !== false;
    _events = Array.isArray(payload?.events) ? payload.events : [];
    _upstreamTotal = Number.isFinite(payload?.upstreamTotal) ? payload.upstreamTotal : null;
    _lastError = payload?.error || null;
    _lastBox = box;
    _lastUpdate = Date.now();
    _loading = false;
    if (_selectedId && !_events.some((event) => event.id === _selectedId)) _selectedId = null;
    renderAll();
    return true;
  } catch (error) {
    if (error?.name === 'AbortError') return false;
    if (generation !== _requestGeneration) return false;
    console.warn('[Data:VesselEvents] query failed:', error);
    _lastError = 'Vessel events network error';
    _loading = false;
    return false;
  }
}

// --- Layer module -----------------------------------------------------------

/** Vessel Events layer, conforming to the God's Eye View layer interface. */
const fishingWatchLayer = {
  id: 'vessel-events',
  name: 'Vessel Events',
  icon: '🛟',
  source: 'Global Fishing Watch · CC BY-NC',
  updateInterval: REFRESH_INTERVAL_MS,

  init(viewer) {
    _viewer = viewer;
    if (!_pointCollection) {
      _pointCollection = viewer.scene.primitives.add(new Cesium.PointPrimitiveCollection());
    }
    _pointCollection.show = false;

    if (!_clickHandler && viewer.scene?.canvas) {
      _clickHandler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
      _clickHandler.setInputAction((click) => {
        if (!_enabled) return;
        const picked = viewer.scene.pick(click.position);
        const eventId = vesselEventIdFromPick(picked);
        if (eventId && _byId.has(eventId)) {
          selectVesselEvent(eventId);
          return;
        }
        if (_selectedId && !picked) clearVesselEventSelection();
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    }
    registerPickOwner('vessel-events', (pickedId) => (
      typeof pickedId === 'string' && pickedId.startsWith('vevent:')
        && _byId.has(pickedId.slice('vevent:'.length))
    ));
  },

  enable() {
    _enabled = true;
    if (_pointCollection) _pointCollection.show = true;
    _overlayHost.setVisible(VESSEL_EVENTS_OVERLAY_SOURCE_ID, true);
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
    if (_pointCollection) _pointCollection.show = false;
    clearResults();
    _overlayHost.setVisible(VESSEL_EVENTS_OVERLAY_SOURCE_ID, false);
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
    _requestGeneration += 1;
    _abortController?.abort();
    _abortController = null;
    if (_debounceTimer) clearTimeout(_debounceTimer);
    _debounceTimer = null;
    unregisterPickOwner('vessel-events');
    if (_clickHandler) {
      _clickHandler.destroy();
      _clickHandler = null;
    }
    if (_viewer && _cameraListenerAttached) {
      _viewer.camera.changed.removeEventListener(onCameraChanged);
      _cameraListenerAttached = false;
    }
    clearResults();
    _overlayHost.setVisible(VESSEL_EVENTS_OVERLAY_SOURCE_ID, false);
    if (_pointCollection) {
      (viewer || _viewer)?.scene.primitives.remove(_pointCollection);
      _pointCollection = null;
    }
    _lastUpdate = null;
    _lastError = null;
    _viewer = null;
  },

  getParams() {
    return { ..._params };
  },

  setParams(params) {
    if (!params || typeof params !== 'object') return;
    let changed = false;
    if (params.types !== undefined) {
      const normalized = normalizeVesselEventTypes(params.types);
      if (normalized && normalized !== _params.types) {
        _params = { ..._params, types: normalized };
        changed = true;
      }
    }
    if (typeof params.window === 'string'
      && VESSEL_EVENT_WINDOWS.some((w) => w.id === params.window)
      && params.window !== _params.window) {
      _params = { ..._params, window: params.window };
      changed = true;
    }
    if (!changed) return;
    _lastBox = null;
    if (_enabled) void runQuery({ force: true });
  },

  /**
   * Row controls: window chips, then one chip per event type, then a legend
   * counting what is actually on screen.
   * @returns {{chips: object[], legend: object[]}}
   */
  getRowControls() {
    const selected = new Set(_params.types.split(','));
    const chips = VESSEL_EVENT_WINDOWS.map((entry) => ({
      id: `vevent-window-${entry.id}`,
      label: entry.label,
      title: `Events from the last ${entry.label}`,
      active: _params.window === entry.id,
      busy: _loading && _params.window === entry.id,
      params: { window: entry.id },
    }));

    for (const type of VESSEL_EVENT_TYPES) {
      const isOn = selected.has(type.id);
      const wouldEmpty = isOn && selected.size === 1;
      chips.push({
        id: `vevent-type-${type.id}`,
        label: type.label,
        title: type.blurb,
        active: isOn,
        disabled: wouldEmpty,
        params: wouldEmpty ? null : {
          types: isOn
            ? [...selected].filter((id) => id !== type.id)
            : [...selected, type.id],
        },
      });
    }

    const summary = summarizeVesselEvents(_events);
    return {
      chips,
      legend: summary.types.map((entry) => ({
        color: entry.color,
        label: entry.label,
        count: entry.count,
      })),
    };
  },

  /**
   * Snapshot for the voice analyst.
   * @param {number} [maxCount=300] Truncation bound.
   * @returns {object[]}
   */
  getAnalystRecords(maxCount = 300) {
    if (!_enabled) return [];
    const limit = Number.isFinite(maxCount) ? Math.max(1, Math.floor(maxCount)) : 300;
    return _events.slice(0, limit).map((event) => ({
      id: event.id,
      kind: event.type,
      lat: event.lat,
      lon: event.lon,
      timeMs: event.startMs,
      durationMs: event.durationMs,
      vessel: event.vesselName,
      flag: event.vesselFlag,
      mmsi: event.ssvid,
      note: event.type === 'gap'
        ? 'AIS gap: the vessel stopped broadcasting. Cause unknown — not evidence of wrongdoing.'
        : null,
    }));
  },

  getStats() {
    const summary = summarizeVesselEvents(_events);
    return {
      count: _events.length,
      lastUpdate: _lastUpdate,
      error: _lastError,
      loading: _loading,
      // Missing key and stood-down both mean "not asking", and neither may be
      // reported as an empty ocean.
      unavailable: !_hasKey || (_enabled && !_altitudeActive),
      status: !_hasKey
        ? 'KEY REQUIRED'
        : (_enabled && !_altitudeActive ? 'ZOOM IN' : null),
      source: 'Global Fishing Watch · CC BY-NC · NON-COMMERCIAL',
      hasKey: _hasKey,
      window: _params.window,
      types: _params.types,
      // GFW counts encounters once per vessel, so its total exceeds the number
      // of markers drawn. Reported separately rather than passed off as ours.
      upstreamTotal: _upstreamTotal,
      newestMs: summary.newestMs,
      selectedId: _selectedId,
    };
  },
};

export default fishingWatchLayer;
