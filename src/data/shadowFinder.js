/**
 * @module shadowFinder
 * @description Shadow Finder — turn a shadow in a photograph into the set of
 * places on Earth it could have been taken.
 *
 * Every other layer here answers "what is at this place". This one runs the
 * other way: you supply a measurement and the globe shows you where it fits.
 * Measure a vertical object and its shadow in an image, note the UTC time, and
 * the locus of matching locations is a circle around the point where the sun
 * was overhead. `solarGeometry.js` carries the derivation and the arithmetic.
 *
 * WHY A CIRCLE AND NOT A PIN
 * --------------------------
 * A shadow ratio fixes the sun's ELEVATION but says nothing about its
 * direction, so the observation is underdetermined by exactly one degree of
 * freedom. The honest rendering of that is the whole circle. Narrowing it needs
 * a second constraint the image may supply — the shadow's compass bearing,
 * terrain, a landmark, or a second shadow at a different time. Drawing a single
 * marker would be a confident answer to a question the data cannot settle, so
 * the layer never does.
 *
 * LIVE BY DEFAULT
 * ---------------
 * With no timestamp given the layer follows the current instant, so the ring
 * sweeps westward across the globe as the Earth turns — which is also the
 * clearest possible explanation of what the ring means. Pin a specific UTC
 * instant to work an actual verification problem.
 *
 * NO NETWORK, NO KEY, NO UPSTREAM
 * -------------------------------
 * This layer computes everything locally. It cannot be rate-limited, cannot go
 * stale, and cannot be taken away, which makes it the one layer in the app that
 * works with no configuration whatsoever.
 */

import * as Cesium from 'cesium';
import { governorRequestRender } from '../renderGovernor.js';
import {
  clearOverlaySource,
  setOverlayEntries,
  setOverlaySourceVisible,
} from '../overlays/worldOverlay.js';
import {
  MAX_SHADOW_RATIO,
  MIN_SHADOW_RATIO,
  SHADOW_RATIO_PRESETS,
  normalizeShadowRatio,
  solveShadowLocus,
} from './solarGeometry.js';

export const SHADOW_OVERLAY_SOURCE_ID = 'shadow-finder';

/** Ring vertices. Dense enough that the circle reads as a curve at any zoom. */
const RING_STEPS = 360;
/** How often the ring re-solves while following the current instant. */
const FOLLOW_INTERVAL_MS = 60_000;
/** Manager-driven refresh; the layer's own timer does the live sweep. */
const REFRESH_INTERVAL_MS = 5 * 60_000;

const RING_COLOR = '#ffe066';
const SUN_COLOR = '#ffaa00';

const DEFAULT_OVERLAY_HOST = Object.freeze({
  setEntries: setOverlayEntries,
  setVisible: setOverlaySourceVisible,
  clearSource: clearOverlaySource,
});
let _overlayHost = DEFAULT_OVERLAY_HOST;

/** Swap the overlay host. Test seam only. */
export function setShadowOverlayHost(host) {
  _overlayHost = host || DEFAULT_OVERLAY_HOST;
}

/** Clock seam, so tests can pin "now" instead of racing it. */
let _now = () => Date.now();
export function setShadowClock(fn) {
  _now = typeof fn === 'function' ? fn : () => Date.now();
}

// --- Module state -----------------------------------------------------------

/** @type {Cesium.Viewer|null} */
let _viewer = null;
/** @type {Cesium.CustomDataSource|null} */
let _dataSource = null;
let _enabled = false;
let _followTimer = null;

/** @type {object|null} Last solved locus. */
let _locus = null;
let _lastError = null;
let _lastUpdate = null;

/**
 * Runtime parameters, in the exact shape the share-link codec stores.
 * `ratioX100` keeps the ratio an integer for a compact, exact URL token —
 * a float would round-trip through decimal text and drift.
 */
let _params = {
  ratioX100: 100,
  followNow: true,
  atSeconds: null,
};

/** Current shadow ratio as a real number. */
function currentRatio() {
  return normalizeShadowRatio(_params.ratioX100 / 100) ?? 1;
}

/** The instant being solved for. */
function currentTimeMs() {
  if (_params.followNow || !Number.isFinite(_params.atSeconds)) return _now();
  return _params.atSeconds * 1000;
}

// --- Rendering --------------------------------------------------------------

function renderLocus() {
  if (!_dataSource) return;
  _dataSource.entities.removeAll();
  if (!_locus) {
    _overlayHost.clearSource(SHADOW_OVERLAY_SOURCE_ID);
    return;
  }

  // Close the ring explicitly: the solver emits an open vertex list, and a
  // polyline does not close itself the way a polygon does.
  const positions = Cesium.Cartesian3.fromDegreesArray([
    ..._locus.ring,
    _locus.ring[0],
    _locus.ring[1],
  ]);
  _dataSource.entities.add({
    id: 'shadow-finder:locus',
    polyline: {
      positions,
      width: 2,
      // GEODESIC so each segment follows the great circle rather than cutting
      // a straight chord through the globe between vertices.
      arcType: Cesium.ArcType.GEODESIC,
      clampToGround: true,
      material: Cesium.Color.fromCssColorString(RING_COLOR).withAlpha(0.9),
    },
  });

  _dataSource.entities.add({
    id: 'shadow-finder:subsolar',
    position: Cesium.Cartesian3.fromDegrees(_locus.center.lon, _locus.center.lat),
    point: {
      pixelSize: 10,
      color: Cesium.Color.fromCssColorString(SUN_COLOR),
      outlineColor: Cesium.Color.BLACK.withAlpha(0.4),
      outlineWidth: 1,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    },
  });

  if (_enabled) {
    _overlayHost.setEntries(SHADOW_OVERLAY_SOURCE_ID, [{
      id: 'shadow-finder:subsolar-label',
      position: Cesium.Cartesian3.fromDegrees(_locus.center.lon, _locus.center.lat),
      variant: 'label',
      title: 'SUN OVERHEAD',
      accent: SUN_COLOR,
      priority: 1_000_000,
      collisionGroup: 'ambient-label',
      paintLane: 'ambient-label',
      interactive: false,
      edgeFade: 'keyhole',
      horizonCull: true,
      terrainOcclusion: false,
      gapPx: 14,
      verticalOnly: true,
      placement: 'above',
    }], { cohortLimit: 1, collisionCapacity: 1, moving: true });
  }
  governorRequestRender('shadow-finder-render');
}

/** Re-solve the locus from the current parameters and redraw. */
function solveAndRender() {
  if (!_enabled) return false;
  const timeMs = currentTimeMs();
  const locus = solveShadowLocus({ ratio: currentRatio(), timeMs, steps: RING_STEPS });
  if (!locus) {
    // A ratio outside the usable band cannot describe a real shadow. Clear
    // rather than leaving the previous ring on screen next to new numbers.
    _locus = null;
    _lastError = 'Shadow ratio out of range';
    renderLocus();
    return false;
  }
  _locus = { ...locus, timeMs };
  _lastError = null;
  _lastUpdate = Date.now();
  renderLocus();
  return true;
}

function startFollowTimer() {
  stopFollowTimer();
  if (!_params.followNow) return;
  _followTimer = setInterval(() => {
    if (_enabled && _params.followNow) solveAndRender();
  }, FOLLOW_INTERVAL_MS);
}

function stopFollowTimer() {
  if (_followTimer) clearInterval(_followTimer);
  _followTimer = null;
}

// --- Public control ---------------------------------------------------------

/**
 * Set the measured shadow ratio (shadow length per unit object height).
 * @param {number} ratio Measured ratio.
 * @returns {boolean} True when the ratio was accepted.
 */
export function setShadowRatio(ratio) {
  const normalized = normalizeShadowRatio(ratio);
  if (normalized === null) return false;
  shadowFinderLayer.setParams({ ratioX100: Math.round(normalized * 100) });
  return true;
}

/**
 * Pin the observation to a specific UTC instant, or follow the current one.
 * @param {number|null} timeMs Epoch milliseconds, or null to follow now.
 * @returns {boolean} True when accepted.
 */
export function setShadowTime(timeMs) {
  if (timeMs === null) {
    shadowFinderLayer.setParams({ followNow: true });
    return true;
  }
  if (!Number.isFinite(timeMs)) return false;
  shadowFinderLayer.setParams({
    followNow: false,
    atSeconds: Math.round(timeMs / 1000),
  });
  return true;
}

/**
 * The currently solved locus, for the HUD and the voice analyst.
 * @returns {object|null}
 */
export function getShadowLocus() {
  return _locus;
}

// --- Layer module -----------------------------------------------------------

/** Shadow Finder layer, conforming to the God's Eye View layer interface. */
const shadowFinderLayer = {
  id: 'shadow-finder',
  name: 'Shadow Finder',
  icon: '🌒',
  source: 'Solar geometry (computed)',
  updateInterval: REFRESH_INTERVAL_MS,

  init(viewer) {
    _viewer = viewer;
    if (!_dataSource) {
      _dataSource = new Cesium.CustomDataSource('Shadow finder');
      viewer.dataSources.add(_dataSource);
    }
    _dataSource.show = false;
  },

  enable() {
    _enabled = true;
    if (_dataSource) _dataSource.show = true;
    _overlayHost.setVisible(SHADOW_OVERLAY_SOURCE_ID, true);
    solveAndRender();
    startFollowTimer();
  },

  disable() {
    _enabled = false;
    stopFollowTimer();
    if (_dataSource) {
      _dataSource.show = false;
      _dataSource.entities.removeAll();
    }
    _locus = null;
    _lastError = null;
    _overlayHost.clearSource(SHADOW_OVERLAY_SOURCE_ID);
    _overlayHost.setVisible(SHADOW_OVERLAY_SOURCE_ID, false);
  },

  async update() {
    if (!_enabled) return false;
    return solveAndRender();
  },

  destroy(viewer) {
    _enabled = false;
    stopFollowTimer();
    _locus = null;
    _lastError = null;
    _lastUpdate = null;
    _overlayHost.clearSource(SHADOW_OVERLAY_SOURCE_ID);
    _overlayHost.setVisible(SHADOW_OVERLAY_SOURCE_ID, false);
    if (_dataSource) {
      (viewer || _viewer)?.dataSources.remove(_dataSource, true);
      _dataSource = null;
    }
    _viewer = null;
  },

  getParams() {
    return { ..._params };
  },

  /**
   * Apply share-link or chip parameters.
   * @param {{ratioX100?: number, followNow?: boolean, atSeconds?: number|null}} params
   */
  setParams(params) {
    if (!params || typeof params !== 'object') return;
    let changed = false;

    if (params.ratioX100 !== undefined) {
      const ratio = normalizeShadowRatio(Number(params.ratioX100) / 100);
      const next = ratio === null ? null : Math.round(ratio * 100);
      if (next !== null && next !== _params.ratioX100) {
        _params = { ..._params, ratioX100: next };
        changed = true;
      }
    }
    if (typeof params.followNow === 'boolean' && params.followNow !== _params.followNow) {
      _params = { ..._params, followNow: params.followNow };
      changed = true;
    }
    if (params.atSeconds !== undefined) {
      const seconds = params.atSeconds === null ? null : Number(params.atSeconds);
      const next = seconds === null || !Number.isFinite(seconds) ? null : Math.round(seconds);
      if (next !== _params.atSeconds) {
        _params = { ..._params, atSeconds: next };
        changed = true;
      }
    }
    if (!changed) return;
    if (_enabled) {
      solveAndRender();
      startFollowTimer();
    }
  },

  /**
   * Row controls: ratio presets plus a live/pinned toggle.
   * @returns {{chips: object[], legend: object[]}}
   */
  getRowControls() {
    const ratio = currentRatio();
    const chips = SHADOW_RATIO_PRESETS.map((preset) => ({
      id: `shadow-ratio-${preset}`,
      label: `${preset}×`,
      title: `Shadow ${preset}× the object's height`,
      active: Math.abs(ratio - preset) < 0.005,
      params: { ratioX100: Math.round(preset * 100) },
    }));
    chips.push({
      id: 'shadow-follow',
      label: _params.followNow ? 'LIVE' : 'PINNED',
      title: _params.followNow
        ? 'Following the current instant — the ring sweeps west as Earth turns'
        : 'Pinned to a fixed UTC instant',
      active: _params.followNow,
      params: { followNow: !_params.followNow, atSeconds: Math.round(_now() / 1000) },
    });

    const legend = _locus
      ? [{
        color: RING_COLOR,
        label: `SUN ${_locus.elevationDeg.toFixed(1)}°`,
        count: Math.round(_locus.radiusKm),
      }]
      : [];
    return { chips, legend };
  },

  /**
   * Snapshot for the voice analyst: the observation and what it implies.
   * @returns {object[]} One record describing the current locus, or none.
   */
  getAnalystRecords() {
    if (!_enabled || !_locus) return [];
    return [{
      id: 'shadow-locus',
      ratio: _locus.ratio,
      solarElevationDeg: _locus.elevationDeg,
      subsolarLat: _locus.center.lat,
      subsolarLon: _locus.center.lon,
      radiusKm: _locus.radiusKm,
      timeMs: _locus.timeMs,
      note: 'Locus of possible observer positions; a shadow ratio fixes elevation, not direction.',
    }];
  },

  getStats() {
    return {
      // The ring is one answer, not a set of finds. Reporting the vertex count
      // would read as "1 result" and invite it being mistaken for a location.
      count: _locus ? 1 : 0,
      lastUpdate: _lastUpdate,
      error: _lastError,
      loading: false,
      source: _params.followNow ? 'Solar geometry · LIVE' : 'Solar geometry · PINNED',
      ratio: currentRatio(),
      solarElevationDeg: _locus?.elevationDeg ?? null,
      radiusKm: _locus?.radiusKm ?? null,
      subsolar: _locus?.center ?? null,
      observedAtMs: _locus?.timeMs ?? null,
      minRatio: MIN_SHADOW_RATIO,
      maxRatio: MAX_SHADOW_RATIO,
    };
  },
};

export default shadowFinderLayer;
