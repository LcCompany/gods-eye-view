/**
 * @module airQuality
 * @description Air Quality layer — live readings from the Dutch national
 * air-quality network (Luchtmeetnet, operated by RIVM).
 *
 * One of the few genuinely open, keyless, near-real-time environmental sensor
 * networks with per-station coordinates. Around 100 stations report hourly;
 * the layer draws each as a dot coloured against the WHO 2021 guideline for
 * the selected pollutant, and names the station's siting on selection.
 *
 * SITING IS PART OF THE READING
 * -----------------------------
 * A Traffic station sits metres from a kerb and reads high by design; a
 * Regional one is deliberately far from sources. Two dots the same colour can
 * mean quite different things, so the siting travels with every observation
 * and is shown whenever a station is selected. Without it the map invites the
 * conclusion that one town's air is worse than another's when the real
 * difference is where the instrument was bolted down.
 *
 * A MISSING STATION IS NOT CLEAN AIR
 * ----------------------------------
 * Stations with no reading in the window are omitted entirely rather than
 * drawn in grey. An offline instrument has not measured anything, and a
 * neutral dot on a map reads as a measurement to almost everyone.
 *
 * COVERAGE IS NATIONAL, AND THE PANEL SAYS SO
 * -------------------------------------------
 * This network covers the Netherlands only. The layer is altitude-gated like
 * the other regional layers, and its source string names the network so an
 * empty globe over Spain reads as "not covered here" rather than "no
 * pollution here".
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
  AIR_POLLUTANTS,
  DEFAULT_AIR_POLLUTANT,
  airPollutant,
  normalizeAirPollutant,
  summarizeAirObservations,
} from './airQualityCatalog.js';

export const AIR_OVERLAY_SOURCE_ID = 'air-quality';
export const AIR_SELECTED_OVERLAY_SOURCE_ID = 'air-quality-selected';

/** The network is national, so the layer stands down above country scale. */
const MAX_ACTIVE_ALTITUDE_M = 2_500_000;
const ACTIVATION_ENTER_ALTITUDE_M = MAX_ACTIVE_ALTITUDE_M - 100_000;
const ACTIVATION_EXIT_ALTITUDE_M = MAX_ACTIVE_ALTITUDE_M + 100_000;
/** Instruments report hourly, so polling faster only burns requests. */
const REFRESH_INTERVAL_MS = 10 * 60_000;
/** A reading older than this is history, not current air. */
const STALE_READING_MS = 3 * 3600_000;

const POINT_SIZE_PX = 11;
const POINT_SELECTED_SIZE_PX = 17;
const POINT_HEIGHT_OFFSET_M = 2;
/** Ambient labels only for the worst readings; all stations keep a dot. */
const MAX_LABELS = 12;

const DEFAULT_OVERLAY_HOST = Object.freeze({
  setEntries: setOverlayEntries,
  setVisible: setOverlaySourceVisible,
  clearSource: clearOverlaySource,
});
let _overlayHost = DEFAULT_OVERLAY_HOST;

/** Swap the overlay host. Test seam only. */
export function setAirOverlayHost(host) {
  _overlayHost = host || DEFAULT_OVERLAY_HOST;
}

// --- Module state -----------------------------------------------------------

/** @type {Cesium.Viewer|null} */
let _viewer = null;
/** @type {Cesium.PointPrimitiveCollection|null} */
let _pointCollection = null;
/** @type {Cesium.ScreenSpaceEventHandler|null} */
let _clickHandler = null;
let _enabled = false;
let _altitudeActive = false;

/** @type {object[]} */
let _observations = [];
/** @type {Map<string, {record: object, primitive: object}>} */
let _renderMap = new Map();
/** @type {string|null} */
let _selectedId = null;

let _loading = false;
let _lastError = null;
let _lastUpdate = null;
let _building = false;
let _requestGeneration = 0;
/** @type {AbortController|null} */
let _abortController = null;

let _params = { pollutant: DEFAULT_AIR_POLLUTANT };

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
export function airActiveAtAltitude(altitudeM, wasActive) {
  if (!Number.isFinite(altitudeM)) return false;
  if (wasActive) return altitudeM <= ACTIVATION_EXIT_ALTITUDE_M;
  return altitudeM <= ACTIVATION_ENTER_ALTITUDE_M;
}

/**
 * Resolve a `scene.pick()` result to a station id.
 * @param {object|null} picked Result of scene.pick().
 * @returns {string|null}
 */
export function airStationIdFromPick(picked) {
  const raw = picked?.id ?? picked?.primitive?.id;
  const id = typeof raw === 'string' ? raw : null;
  if (!id || !id.startsWith('air:')) return null;
  return id.slice('air:'.length) || null;
}

/**
 * Compact age label for a reading.
 * @param {number} timeMs Measurement instant.
 * @param {number} nowMs Reference time.
 * @returns {string}
 */
export function airAgeLabel(timeMs, nowMs) {
  if (!Number.isFinite(timeMs)) return '—';
  const minutes = Math.max(0, Math.floor((nowMs - timeMs) / 60_000));
  if (minutes < 90) return `${minutes}M`;
  return `${Math.floor(minutes / 60)}H`;
}

// --- Rendering --------------------------------------------------------------

function renderPoints() {
  if (!_pointCollection) return;
  _pointCollection.removeAll();
  _renderMap = new Map();
  for (const observation of _observations) {
    const selected = observation.id === _selectedId;
    const color = Cesium.Color.fromCssColorString(observation.color);
    const primitive = _pointCollection.add({
      id: `air:${observation.id}`,
      position: Cesium.Cartesian3.fromDegrees(
        observation.lon,
        observation.lat,
        POINT_HEIGHT_OFFSET_M,
      ),
      color: color.withAlpha(selected ? 1 : 0.92),
      pixelSize: selected ? POINT_SELECTED_SIZE_PX : POINT_SIZE_PX,
      outlineColor: selected ? Cesium.Color.WHITE : Cesium.Color.BLACK.withAlpha(0.35),
      outlineWidth: selected ? 2 : 1,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    });
    _renderMap.set(observation.id, { record: observation, primitive });
  }
}

function renderLabels() {
  if (!_enabled) return;
  const nowMs = Date.now();
  const unit = 'µg/m³';
  // Observations arrive worst-first, so the top slice is the readings that
  // actually warrant a number on the globe.
  const entries = _observations.slice(0, MAX_LABELS).map((observation) => ({
    id: observation.id,
    position: Cesium.Cartesian3.fromDegrees(
      observation.lon,
      observation.lat,
      POINT_HEIGHT_OFFSET_M,
    ),
    variant: 'label',
    title: `${Math.round(observation.value)} ${unit}`,
    accent: observation.color,
    priority: Math.round((observation.ratio ?? 0) * 1000),
    collisionGroup: 'ambient-label',
    paintLane: 'ambient-label',
    interactive: false,
    edgeFade: 'keyhole',
    horizonCull: true,
    terrainOcclusion: false,
    gapPx: 13,
    verticalOnly: true,
    placement: 'above',
  }));
  _overlayHost.setEntries(AIR_OVERLAY_SOURCE_ID, entries, {
    cohortLimit: MAX_LABELS,
    collisionCapacity: MAX_LABELS,
    moving: false,
  });
}

function renderSelectedCard() {
  const entry = _selectedId ? _renderMap.get(_selectedId) : null;
  if (!entry) {
    _overlayHost.clearSource(AIR_SELECTED_OVERLAY_SOURCE_ID);
    _overlayHost.setVisible(AIR_SELECTED_OVERLAY_SOURCE_ID, false);
    return;
  }
  const { record } = entry;
  const pollutant = airPollutant(record.pollutant);
  const nowMs = Date.now();
  const details = [
    `${pollutant?.label || record.pollutant} ${record.value.toFixed(1)} µg/m³`,
    // Siting is not decoration: it changes what the number means.
    `SITING ${String(record.kind || 'UNKNOWN').toUpperCase()}`,
    record.municipality ? record.municipality.toUpperCase() : 'MUNICIPALITY UNKNOWN',
    `MEASURED ${airAgeLabel(record.timeMs, nowMs)} AGO`,
  ];
  if (pollutant) {
    const pct = Math.round((record.ratio ?? 0) * 100);
    details.push(`${pct}% OF WHO GUIDELINE`);
  }

  _overlayHost.setEntries(AIR_SELECTED_OVERLAY_SOURCE_ID, [{
    id: record.id,
    position: Cesium.Cartesian3.fromDegrees(record.lon, record.lat, POINT_HEIGHT_OFFSET_M),
    variant: 'selected',
    title: `${record.label} · ${record.bandLabel}`.slice(0, 56),
    details,
    accent: record.color,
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
  _overlayHost.setVisible(AIR_SELECTED_OVERLAY_SOURCE_ID, true);
}

function renderAll() {
  renderPoints();
  renderLabels();
  renderSelectedCard();
  governorRequestRender('air-quality-render');
}

/**
 * Select a station, or clear it when it is already selected.
 * There is nothing external to open, so the second click deselects rather than
 * navigating anywhere.
 * @param {string} id Station id.
 * @returns {boolean} True when the click was consumed.
 */
export function selectAirStation(id) {
  if (!_renderMap.has(id)) return false;
  _selectedId = _selectedId === id ? null : id;
  renderAll();
  return true;
}

/** Clear the current selection. */
export function clearAirSelection() {
  if (!_selectedId) return;
  _selectedId = null;
  renderAll();
}

function clearResults() {
  _observations = [];
  _renderMap = new Map();
  _selectedId = null;
  if (_pointCollection) _pointCollection.removeAll();
  _overlayHost.clearSource(AIR_OVERLAY_SOURCE_ID);
  _overlayHost.clearSource(AIR_SELECTED_OVERLAY_SOURCE_ID);
  _overlayHost.setVisible(AIR_SELECTED_OVERLAY_SOURCE_ID, false);
}

async function runQuery() {
  if (!_enabled || !_viewer) return false;
  _altitudeActive = airActiveAtAltitude(cameraAltitudeM(_viewer), _altitudeActive);
  if (!_altitudeActive) {
    clearResults();
    _loading = false;
    return false;
  }

  const generation = ++_requestGeneration;
  _abortController?.abort();
  _abortController = new AbortController();
  _loading = true;

  try {
    const response = await fetch(
      `/api/air-quality/observations?pollutant=${encodeURIComponent(_params.pollutant)}`,
      { signal: _abortController.signal },
    );
    if (generation !== _requestGeneration) return false;
    if (!response.ok) {
      _lastError = `Air quality HTTP ${response.status}`;
      _loading = false;
      return false;
    }
    const payload = await response.json();
    if (generation !== _requestGeneration) return false;

    const nowMs = Date.now();
    // Drop readings older than the window even if the server still had them:
    // an instrument that stopped reporting must not keep painting yesterday's
    // air as current.
    _observations = (Array.isArray(payload?.observations) ? payload.observations : [])
      .filter((item) => Number.isFinite(item?.timeMs) && (nowMs - item.timeMs) <= STALE_READING_MS);
    _building = payload?.building === true;
    _lastError = payload?.error || null;
    _lastUpdate = nowMs;
    _loading = false;
    if (_selectedId && !_observations.some((item) => item.id === _selectedId)) {
      _selectedId = null;
    }
    renderAll();
    return true;
  } catch (error) {
    if (error?.name === 'AbortError') return false;
    if (generation !== _requestGeneration) return false;
    console.warn('[Data:AirQuality] query failed:', error);
    _lastError = 'Air quality network error';
    _loading = false;
    return false;
  }
}

// --- Layer module -----------------------------------------------------------

/** Air Quality layer, conforming to the God's Eye View layer interface. */
const airQualityLayer = {
  id: 'air-quality',
  name: 'Air Quality',
  icon: '🌫️',
  source: 'Luchtmeetnet (RIVM) · NL',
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
        const stationId = airStationIdFromPick(picked);
        if (stationId && _renderMap.has(stationId)) {
          selectAirStation(stationId);
          return;
        }
        if (_selectedId && !picked) clearAirSelection();
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    }
    registerPickOwner('air-quality', (pickedId) => (
      typeof pickedId === 'string' && pickedId.startsWith('air:')
        && _renderMap.has(pickedId.slice('air:'.length))
    ));
  },

  enable() {
    _enabled = true;
    if (_pointCollection) _pointCollection.show = true;
    _overlayHost.setVisible(AIR_OVERLAY_SOURCE_ID, true);
    void runQuery();
  },

  disable() {
    _enabled = false;
    _requestGeneration += 1;
    _abortController?.abort();
    _abortController = null;
    if (_pointCollection) _pointCollection.show = false;
    clearResults();
    _overlayHost.setVisible(AIR_OVERLAY_SOURCE_ID, false);
    _loading = false;
    _lastError = null;
  },

  async update() {
    if (!_enabled) return false;
    return runQuery();
  },

  destroy(viewer) {
    _enabled = false;
    _requestGeneration += 1;
    _abortController?.abort();
    _abortController = null;
    unregisterPickOwner('air-quality');
    if (_clickHandler) {
      _clickHandler.destroy();
      _clickHandler = null;
    }
    clearResults();
    _overlayHost.setVisible(AIR_OVERLAY_SOURCE_ID, false);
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
    const pollutant = normalizeAirPollutant(params.pollutant);
    if (!pollutant || pollutant === _params.pollutant) return;
    _params = { ..._params, pollutant };
    if (_enabled) void runQuery();
  },

  /**
   * Row controls: one chip per pollutant, plus a band legend counting what is
   * on screen right now.
   * @returns {{chips: object[], legend: object[]}}
   */
  getRowControls() {
    const chips = AIR_POLLUTANTS.map((pollutant) => ({
      id: `air-${pollutant.id}`,
      label: pollutant.label,
      title: pollutant.blurb,
      active: _params.pollutant === pollutant.id,
      busy: _loading && _params.pollutant === pollutant.id,
      params: { pollutant: pollutant.id },
    }));
    const summary = summarizeAirObservations(_observations);
    return {
      chips,
      legend: summary.bands.map((band) => ({
        color: band.color,
        label: band.label,
        count: band.count,
      })),
    };
  },

  /**
   * Snapshot for the voice analyst. Siting is included deliberately: without
   * it a spoken "worst air" answer would compare a kerbside instrument to a
   * rural one as though they measured the same thing.
   * @param {number} [maxCount=200] Truncation bound.
   * @returns {object[]}
   */
  getAnalystRecords(maxCount = 200) {
    if (!_enabled) return [];
    const limit = Number.isFinite(maxCount) ? Math.max(1, Math.floor(maxCount)) : 200;
    return _observations.slice(0, limit).map((item) => ({
      id: item.id,
      station: item.label,
      municipality: item.municipality,
      siting: item.kind,
      pollutant: item.pollutant,
      valueUgM3: item.value,
      band: item.band,
      guidelineRatio: item.ratio,
      lat: item.lat,
      lon: item.lon,
      timeMs: item.timeMs,
    }));
  },

  getStats() {
    const summary = summarizeAirObservations(_observations);
    const pollutant = airPollutant(_params.pollutant);
    return {
      count: _observations.length,
      lastUpdate: _lastUpdate,
      error: _lastError,
      loading: _loading || _building,
      unavailable: _enabled && !_altitudeActive,
      status: _building
        ? 'CATALOGUING'
        : (_enabled && !_altitudeActive ? 'ZOOM IN' : null),
      // Naming the network keeps an empty globe over Spain readable as "not
      // covered" rather than "no pollution".
      source: `Luchtmeetnet (RIVM) · NL · ${pollutant?.label || _params.pollutant}`,
      pollutant: _params.pollutant,
      guidelineUgM3: pollutant?.guideline ?? null,
      newestMs: summary.newestMs,
      worst: summary.worst
        ? { station: summary.worst.label, value: summary.worst.value, band: summary.worst.band }
        : null,
      selectedId: _selectedId,
    };
  },
};

export default airQualityLayer;
