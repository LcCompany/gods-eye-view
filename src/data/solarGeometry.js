/**
 * @module solarGeometry
 * @description Solar position and shadow-based geolocation — the maths behind
 * the Shadow Finder layer.
 *
 * THE IDEA, WHICH IS SIMPLER THAN IT SOUNDS
 * -----------------------------------------
 * A photograph with a vertical object and its shadow encodes a measurement:
 * the ratio of shadow length to object height fixes the sun's ELEVATION angle,
 * because `tan(elevation) = height / shadow`. It says nothing about direction,
 * so on its own it does not give you a place.
 *
 * But add a timestamp and it does — almost. At any instant the sun is directly
 * overhead exactly one point on Earth (the subsolar point), and solar elevation
 * falls off with angular distance from it: a point `d` degrees away sees the sun
 * at `90 - d` degrees elevation. So every location with the observed elevation
 * lies on a CIRCLE of constant angular distance around the subsolar point.
 *
 * That circle is the answer, and it is exact rather than a fit: the shadow ratio
 * gives the circle's radius, the timestamp gives its centre. This is the method
 * Bellingcat's ShadowFinder popularized for verifying imagery, and it needs no
 * API, no key, and no external data — only an ephemeris, which is arithmetic.
 *
 * WHAT IT CANNOT TELL YOU
 * -----------------------
 * The circle is a locus, not a location. Narrowing it takes a second constraint
 * the photo may supply — the shadow's compass BEARING, terrain, or a second
 * shadow at another time. A circle drawn on a globe is an honest answer to an
 * underdetermined question; a single pin would not be.
 *
 * ACCURACY
 * --------
 * The solar position below follows NOAA's General Solar Position Calculations,
 * accurate to well under 0.1° for dates within a few centuries of J2000 — far
 * finer than the error in measuring a shadow off a photograph, which is what
 * actually bounds this technique in practice. Atmospheric refraction is NOT
 * applied: it matters near the horizon, exactly where long shadows make the
 * ratio measurement unreliable anyway, and applying a standard refraction model
 * to an already-noisy hand measurement would imply a precision that is not
 * there.
 */

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

/** Julian date of the J2000.0 epoch. */
const J2000 = 2451545.0;
/** Milliseconds per Julian century. */
const MS_PER_CENTURY = 36525 * 86400_000;

/**
 * Julian centuries since J2000.0 for an epoch-millisecond instant.
 * @param {number} timeMs Epoch milliseconds (UTC).
 * @returns {number} Julian centuries.
 */
export function julianCenturies(timeMs) {
  // 2440587.5 is the Julian date of the Unix epoch.
  return (timeMs / 86400_000 + 2440587.5 - J2000) / 36525;
}

/**
 * Geometric mean longitude of the sun, degrees, normalized to [0, 360).
 * @param {number} t Julian centuries since J2000.
 * @returns {number}
 */
export function sunMeanLongitude(t) {
  const value = 280.46646 + t * (36000.76983 + t * 0.0003032);
  return ((value % 360) + 360) % 360;
}

/**
 * Geometric mean anomaly of the sun, degrees.
 * @param {number} t Julian centuries since J2000.
 * @returns {number}
 */
export function sunMeanAnomaly(t) {
  return 357.52911 + t * (35999.05029 - 0.0001537 * t);
}

/**
 * Eccentricity of Earth's orbit (dimensionless).
 * @param {number} t Julian centuries since J2000.
 * @returns {number}
 */
export function earthOrbitEccentricity(t) {
  return 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
}

/**
 * Obliquity of the ecliptic corrected for nutation, degrees.
 * @param {number} t Julian centuries since J2000.
 * @returns {number}
 */
export function obliquityCorrected(t) {
  const seconds = 21.448 - t * (46.815 + t * (0.00059 - t * 0.001813));
  const mean = 23 + (26 + seconds / 60) / 60;
  const omega = 125.04 - 1934.136 * t;
  return mean + 0.00256 * Math.cos(omega * DEG);
}

/**
 * Apparent longitude of the sun, degrees.
 * @param {number} t Julian centuries since J2000.
 * @returns {number}
 */
export function sunApparentLongitude(t) {
  const m = sunMeanAnomaly(t) * DEG;
  const equationOfCenter = Math.sin(m) * (1.914602 - t * (0.004817 + 0.000014 * t))
    + Math.sin(2 * m) * (0.019993 - 0.000101 * t)
    + Math.sin(3 * m) * 0.000289;
  const trueLongitude = sunMeanLongitude(t) + equationOfCenter;
  const omega = 125.04 - 1934.136 * t;
  return trueLongitude - 0.00569 - 0.00478 * Math.sin(omega * DEG);
}

/**
 * Solar declination, degrees. This is the subsolar point's latitude.
 * @param {number} t Julian centuries since J2000.
 * @returns {number} Declination in [-23.44, 23.44] degrees, roughly.
 */
export function solarDeclination(t) {
  const lambda = sunApparentLongitude(t) * DEG;
  const epsilon = obliquityCorrected(t) * DEG;
  return Math.asin(Math.sin(epsilon) * Math.sin(lambda)) * RAD;
}

/**
 * Equation of time in minutes — the gap between apparent and mean solar time.
 *
 * This is what makes the subsolar longitude wander up to ~16 minutes (4° of
 * longitude) away from the naive `-15° × (UTC hour - 12)`. Skipping it would put
 * the circle's centre out by hundreds of kilometres at some times of year.
 * @param {number} t Julian centuries since J2000.
 * @returns {number} Minutes.
 */
export function equationOfTime(t) {
  const epsilon = obliquityCorrected(t) * DEG;
  const l0 = sunMeanLongitude(t) * DEG;
  const m = sunMeanAnomaly(t) * DEG;
  const e = earthOrbitEccentricity(t);
  const y = Math.tan(epsilon / 2) ** 2;
  const value = y * Math.sin(2 * l0)
    - 2 * e * Math.sin(m)
    + 4 * e * y * Math.sin(m) * Math.cos(2 * l0)
    - 0.5 * y * y * Math.sin(4 * l0)
    - 1.25 * e * e * Math.sin(2 * m);
  return 4 * value * RAD;
}

/**
 * The point on Earth where the sun is directly overhead at a given instant.
 * @param {number} timeMs Epoch milliseconds (UTC).
 * @returns {{lat: number, lon: number}|null} Degrees, or null for a bad input.
 */
export function subsolarPoint(timeMs) {
  if (!Number.isFinite(timeMs)) return null;
  const t = julianCenturies(timeMs);
  const lat = solarDeclination(t);
  // UTC hours since midnight, from the instant itself rather than a Date object.
  const utcHours = (((timeMs % 86400_000) + 86400_000) % 86400_000) / 3600_000;
  // Solar noon sits where apparent solar time is 12:00. Longitude is measured
  // east-positive, so a UTC hour past noon puts the subsolar point west.
  let lon = -15 * (utcHours - 12 + equationOfTime(t) / 60);
  lon = ((((lon + 180) % 360) + 360) % 360) - 180;
  return { lat, lon };
}

/**
 * Solar elevation angle implied by a shadow measurement.
 *
 * `tan(elevation) = height / shadow`. A shadow longer than the object means a
 * low sun; a shadow shorter than the object means a high one.
 * @param {number} objectHeight Height of the vertical object, any unit.
 * @param {number} shadowLength Shadow length, the SAME unit.
 * @returns {number|null} Elevation in degrees (0, 90), or null when the inputs
 *   cannot describe a real shadow.
 */
export function elevationFromShadow(objectHeight, shadowLength) {
  const height = Number(objectHeight);
  const shadow = Number(shadowLength);
  if (!Number.isFinite(height) || !Number.isFinite(shadow)) return null;
  // A zero or negative measurement is not a small shadow, it is a bad reading.
  // A zero-length shadow would also mean the sun is exactly overhead, which the
  // ratio cannot distinguish from a mis-measurement.
  if (height <= 0 || shadow <= 0) return null;
  return Math.atan(height / shadow) * RAD;
}

/**
 * Angular distance from the subsolar point for a given solar elevation.
 * Elevation 90° is the subsolar point itself; elevation 0° is the terminator.
 * @param {number} elevationDeg Solar elevation in degrees.
 * @returns {number|null} Great-circle angular distance in degrees.
 */
export function angularDistanceForElevation(elevationDeg) {
  const elevation = Number(elevationDeg);
  if (!Number.isFinite(elevation)) return null;
  if (elevation <= 0 || elevation >= 90) return null;
  return 90 - elevation;
}

/**
 * Walk a great-circle circle of fixed angular radius around a centre.
 *
 * Standard destination-point formula: from the centre, step `radiusDeg` along
 * every bearing. The result closes on itself and is correct at any latitude,
 * including circles that enclose a pole (where a naive lat/lon box would fail).
 *
 * @param {{lat: number, lon: number}} center Circle centre in degrees.
 * @param {number} radiusDeg Angular radius in degrees.
 * @param {number} [steps=180] Vertices to emit.
 * @returns {number[]} Flat [lon, lat, lon, lat, ...], empty when unusable.
 */
export function greatCircleRing(center, radiusDeg, steps = 180) {
  const lat = Number(center?.lat);
  const lon = Number(center?.lon);
  const radius = Number(radiusDeg);
  const count = Math.max(8, Math.floor(Number(steps) || 0));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(radius)) return [];
  if (radius <= 0 || radius >= 180) return [];

  const lat1 = lat * DEG;
  const lon1 = lon * DEG;
  const d = radius * DEG;
  const sinLat1 = Math.sin(lat1);
  const cosLat1 = Math.cos(lat1);
  const sinD = Math.sin(d);
  const cosD = Math.cos(d);

  const ring = [];
  for (let i = 0; i < count; i += 1) {
    const bearing = (i / count) * 2 * Math.PI;
    const sinLat2 = sinLat1 * cosD + cosLat1 * sinD * Math.cos(bearing);
    const lat2 = Math.asin(Math.min(1, Math.max(-1, sinLat2)));
    const lon2 = lon1 + Math.atan2(
      Math.sin(bearing) * sinD * cosLat1,
      cosD - sinLat1 * sinLat2,
    );
    let lonDeg = lon2 * RAD;
    lonDeg = ((((lonDeg + 180) % 360) + 360) % 360) - 180;
    ring.push(lonDeg, lat2 * RAD);
  }
  return ring;
}

/**
 * Solar elevation seen from a specific place at a specific instant.
 * Used to verify a candidate point against the shadow measurement.
 * @param {number} lat Latitude, degrees.
 * @param {number} lon Longitude, degrees.
 * @param {number} timeMs Epoch milliseconds (UTC).
 * @returns {number|null} Elevation in degrees (negative below the horizon).
 */
export function solarElevationAt(lat, lon, timeMs) {
  const center = subsolarPoint(timeMs);
  if (!center || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const phi1 = center.lat * DEG;
  const phi2 = lat * DEG;
  const dLon = (lon - center.lon) * DEG;
  const cosDistance = Math.sin(phi1) * Math.sin(phi2)
    + Math.cos(phi1) * Math.cos(phi2) * Math.cos(dLon);
  const distance = Math.acos(Math.min(1, Math.max(-1, cosDistance))) * RAD;
  return 90 - distance;
}

/** Shadow ratios the layer offers as presets, shadow-length per unit height. */
export const SHADOW_RATIO_PRESETS = Object.freeze([0.5, 1, 1.5, 2, 3, 5]);
/** Bounds on a usable ratio. Outside these the circle degenerates. */
export const MIN_SHADOW_RATIO = 0.05;
export const MAX_SHADOW_RATIO = 30;

/**
 * Clamp and round a shadow ratio to the layer's supported range.
 * @param {*} value Candidate ratio (shadow length per unit object height).
 * @returns {number|null} Ratio to two decimals, or null when unusable.
 */
export function normalizeShadowRatio(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'boolean') return null;
  const ratio = Number(value);
  if (!Number.isFinite(ratio) || ratio <= 0) return null;
  const clamped = Math.min(MAX_SHADOW_RATIO, Math.max(MIN_SHADOW_RATIO, ratio));
  return Math.round(clamped * 100) / 100;
}

/**
 * Solve a shadow observation into the circle of possible locations.
 *
 * @param {object} observation
 * @param {number} observation.ratio Shadow length per unit object height.
 * @param {number} observation.timeMs Observation instant, epoch ms UTC.
 * @param {number} [observation.steps=180] Ring resolution.
 * @returns {{center: {lat:number, lon:number}, elevationDeg: number,
 *   radiusDeg: number, radiusKm: number, ring: number[], ratio: number}|null}
 *   Null when the observation cannot describe a real shadow.
 */
export function solveShadowLocus({ ratio, timeMs, steps = 180 } = {}) {
  const normalizedRatio = normalizeShadowRatio(ratio);
  if (normalizedRatio === null || !Number.isFinite(timeMs)) return null;
  // Ratio is shadow per unit height, so height = 1 and shadow = ratio.
  const elevationDeg = elevationFromShadow(1, normalizedRatio);
  const radiusDeg = angularDistanceForElevation(elevationDeg);
  const center = subsolarPoint(timeMs);
  if (elevationDeg === null || radiusDeg === null || !center) return null;
  const ring = greatCircleRing(center, radiusDeg, steps);
  if (!ring.length) return null;
  return {
    center,
    elevationDeg,
    radiusDeg,
    // Mean Earth radius; the locus is a spherical construction throughout.
    radiusKm: radiusDeg * DEG * 6371,
    ring,
    ratio: normalizedRatio,
  };
}
