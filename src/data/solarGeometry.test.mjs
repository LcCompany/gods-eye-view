import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MAX_SHADOW_RATIO,
  MIN_SHADOW_RATIO,
  angularDistanceForElevation,
  elevationFromShadow,
  equationOfTime,
  greatCircleRing,
  julianCenturies,
  normalizeShadowRatio,
  solarDeclination,
  solarElevationAt,
  solveShadowLocus,
  subsolarPoint,
} from './solarGeometry.js';

const ms = (iso) => Date.parse(iso);

test('julian centuries anchor on J2000', () => {
  // J2000.0 is 2000-01-01T12:00:00Z by definition.
  assert.ok(Math.abs(julianCenturies(ms('2000-01-01T12:00:00Z'))) < 1e-9);
  // One Julian century later.
  assert.ok(Math.abs(julianCenturies(ms('2100-01-01T12:00:00Z')) - 1) < 1e-3);
});

test('solar declination reaches the obliquity at the solstices and zero at equinoxes', () => {
  const decl = (iso) => solarDeclination(julianCenturies(ms(iso)));
  // Earth's axial tilt is 23.44 degrees; the solstice sun sits exactly there.
  assert.ok(Math.abs(decl('2024-06-20T20:51:00Z') - 23.44) < 0.02);
  assert.ok(Math.abs(decl('2024-12-21T09:20:00Z') + 23.44) < 0.02);
  assert.ok(Math.abs(decl('2024-03-20T03:06:00Z')) < 0.02);
  assert.ok(Math.abs(decl('2024-09-22T12:44:00Z')) < 0.02);
  // Never outside the tilt.
  for (const iso of ['2024-01-15T00:00:00Z', '2024-04-15T00:00:00Z', '2024-08-15T00:00:00Z']) {
    assert.ok(Math.abs(decl(iso)) <= 23.45, iso);
  }
});

test('equation of time matches its known annual extremes', () => {
  const eot = (iso) => equationOfTime(julianCenturies(ms(iso)));
  // The sundial runs ~14.2 min slow in mid-February and ~16.4 min fast in
  // early November. Getting this wrong would displace the locus centre by
  // hundreds of kilometres.
  assert.ok(Math.abs(eot('2024-02-11T12:00:00Z') + 14.2) < 0.3, eot('2024-02-11T12:00:00Z'));
  assert.ok(Math.abs(eot('2024-11-03T12:00:00Z') - 16.4) < 0.3, eot('2024-11-03T12:00:00Z'));
  // And it crosses zero four times a year.
  assert.ok(Math.abs(eot('2024-04-15T12:00:00Z')) < 1.5);
});

test('the subsolar point tracks solar noon around the globe', () => {
  // At 12:00 UTC on an equation-of-time-zero date the sun is near Greenwich.
  const greenwich = subsolarPoint(ms('2024-03-20T12:07:00Z'));
  assert.ok(Math.abs(greenwich.lon) < 0.5, `got ${greenwich.lon}`);

  // Twelve hours later it is near the antimeridian.
  const antimeridian = subsolarPoint(ms('2024-03-20T00:07:00Z'));
  assert.ok(Math.abs(Math.abs(antimeridian.lon) - 180) < 1, `got ${antimeridian.lon}`);

  // Each hour moves it 15 degrees west.
  const noon = subsolarPoint(ms('2024-06-01T12:00:00Z'));
  const later = subsolarPoint(ms('2024-06-01T15:00:00Z'));
  const delta = ((noon.lon - later.lon + 540) % 360) - 180;
  assert.ok(Math.abs(delta - 45) < 0.5, `3h should move 45 degrees, got ${delta}`);

  // Longitude always stays in range.
  for (let hour = 0; hour < 24; hour += 1) {
    const point = subsolarPoint(ms(`2024-06-01T${String(hour).padStart(2, '0')}:00:00Z`));
    assert.ok(point.lon >= -180 && point.lon <= 180, `hour ${hour}: ${point.lon}`);
  }
  assert.equal(subsolarPoint(NaN), null);
  assert.equal(subsolarPoint('x'), null);
});

test('shadow ratio converts to solar elevation', () => {
  // Shadow equal to height means the sun is at 45 degrees.
  assert.ok(Math.abs(elevationFromShadow(1, 1) - 45) < 1e-9);
  // A short shadow means a high sun.
  assert.ok(elevationFromShadow(1, 0.5) > 60);
  // A long shadow means a low sun.
  assert.ok(elevationFromShadow(1, 5) < 12);
  // Units cancel, so only the ratio matters.
  assert.ok(Math.abs(elevationFromShadow(2, 2) - elevationFromShadow(37, 37)) < 1e-9);

  // A zero or negative measurement is a bad reading, not a small shadow.
  assert.equal(elevationFromShadow(1, 0), null);
  assert.equal(elevationFromShadow(0, 1), null);
  assert.equal(elevationFromShadow(1, -3), null);
  assert.equal(elevationFromShadow('x', 1), null);
});

test('angular distance is the complement of elevation', () => {
  assert.equal(angularDistanceForElevation(45), 45);
  assert.equal(angularDistanceForElevation(10), 80);
  // The subsolar point and the terminator are both degenerate for this method.
  assert.equal(angularDistanceForElevation(90), null);
  assert.equal(angularDistanceForElevation(0), null);
  assert.equal(angularDistanceForElevation(-5), null);
  assert.equal(angularDistanceForElevation(NaN), null);
});

test('a great-circle ring closes, stays in range, and holds its radius', () => {
  const center = { lat: 20, lon: 30 };
  const ring = greatCircleRing(center, 40, 120);
  assert.equal(ring.length, 240);
  for (let i = 0; i < ring.length; i += 2) {
    const lon = ring[i];
    const lat = ring[i + 1];
    assert.ok(lon >= -180 && lon <= 180, `lon ${lon}`);
    assert.ok(lat >= -90 && lat <= 90, `lat ${lat}`);
    // Every vertex is the stated angular distance from the centre.
    const elevation = 90 - 40;
    const measured = 90 - haversineDeg(center.lat, center.lon, lat, lon);
    assert.ok(Math.abs(measured - elevation) < 1e-6, `vertex ${i / 2}: ${measured}`);
  }
});

test('a ring that encloses a pole still produces valid coordinates', () => {
  // Centre near the pole with a radius that sweeps across it — the case a
  // naive lat/lon box gets wrong.
  const ring = greatCircleRing({ lat: 85, lon: 0 }, 20, 90);
  assert.equal(ring.length, 180);
  const lats = [];
  for (let i = 1; i < ring.length; i += 2) lats.push(ring[i]);
  assert.ok(Math.max(...lats) <= 90);
  assert.ok(Math.min(...lats) >= -90);
  // Longitudes must span the full circle, since the ring wraps the pole.
  const lons = [];
  for (let i = 0; i < ring.length; i += 2) lons.push(ring[i]);
  assert.ok(Math.max(...lons) - Math.min(...lons) > 180);
});

test('degenerate rings are refused rather than drawn', () => {
  assert.deepEqual(greatCircleRing({ lat: 0, lon: 0 }, 0), []);
  assert.deepEqual(greatCircleRing({ lat: 0, lon: 0 }, 180), []);
  assert.deepEqual(greatCircleRing({ lat: 0, lon: 0 }, -10), []);
  assert.deepEqual(greatCircleRing(null, 30), []);
  assert.deepEqual(greatCircleRing({ lat: 'x', lon: 0 }, 30), []);
});

test('solar elevation at a place agrees with the subsolar construction', () => {
  const timeMs = ms('2024-06-21T12:00:00Z');
  const center = subsolarPoint(timeMs);
  // At the subsolar point the sun is overhead.
  assert.ok(Math.abs(solarElevationAt(center.lat, center.lon, timeMs) - 90) < 1e-6);
  // A quarter turn away it is on the horizon.
  const ring = greatCircleRing(center, 90, 8);
  assert.ok(Math.abs(solarElevationAt(ring[1], ring[0], timeMs)) < 1e-6);
  assert.equal(solarElevationAt(NaN, 0, timeMs), null);
});

test('shadow ratios normalize, clamp, and reject non-measurements', () => {
  assert.equal(normalizeShadowRatio(1.7), 1.7);
  assert.equal(normalizeShadowRatio('2.456'), 2.46);
  assert.equal(normalizeShadowRatio(1000), MAX_SHADOW_RATIO);
  assert.equal(normalizeShadowRatio(0.0001), MIN_SHADOW_RATIO);
  assert.equal(normalizeShadowRatio(0), null);
  assert.equal(normalizeShadowRatio(-2), null);
  // Number(null) is 0 and Number('') is 0 — neither is a measurement.
  assert.equal(normalizeShadowRatio(null), null);
  assert.equal(normalizeShadowRatio(''), null);
  assert.equal(normalizeShadowRatio(true), null);
  assert.equal(normalizeShadowRatio('abc'), null);
});

test('solving an observation yields the circle of possible locations', () => {
  const timeMs = ms('2024-06-21T12:00:00Z');
  const locus = solveShadowLocus({ ratio: 1, timeMs });
  // Shadow equal to height puts the sun at 45 degrees, so the circle sits
  // 45 degrees from the subsolar point.
  assert.ok(Math.abs(locus.elevationDeg - 45) < 1e-9);
  assert.ok(Math.abs(locus.radiusDeg - 45) < 1e-9);
  assert.ok(Math.abs(locus.radiusKm - 5003) < 5, `${locus.radiusKm}`);
  assert.equal(locus.ratio, 1);
  assert.ok(locus.ring.length >= 16);
});

test('every point on the solved circle reproduces the observed shadow', () => {
  // The strongest check available: walk the answer back through an independent
  // forward calculation and confirm it predicts the measurement.
  for (const [iso, ratio] of [
    ['2024-06-21T12:00:00Z', 1],
    ['2024-12-21T09:20:00Z', 2.5],
    ['2025-03-11T07:45:00Z', 0.6],
    ['2026-08-25T16:30:00Z', 4],
  ]) {
    const timeMs = ms(iso);
    const locus = solveShadowLocus({ ratio, timeMs, steps: 36 });
    assert.ok(locus, `${iso} @ ${ratio}`);
    for (let i = 0; i < locus.ring.length; i += 2) {
      const elevation = solarElevationAt(locus.ring[i + 1], locus.ring[i], timeMs);
      assert.ok(
        Math.abs(elevation - locus.elevationDeg) < 1e-6,
        `${iso} @ ${ratio}: vertex elevation ${elevation} vs ${locus.elevationDeg}`,
      );
      // And the shadow that elevation casts is the one we measured.
      const impliedRatio = 1 / Math.tan(elevation * Math.PI / 180);
      assert.ok(
        Math.abs(impliedRatio - locus.ratio) < 1e-6,
        `${iso}: implied ratio ${impliedRatio} vs ${locus.ratio}`,
      );
    }
  }
});

test('unusable observations solve to null rather than a misleading circle', () => {
  const timeMs = ms('2024-06-21T12:00:00Z');
  assert.equal(solveShadowLocus({ ratio: 0, timeMs }), null);
  assert.equal(solveShadowLocus({ ratio: -1, timeMs }), null);
  assert.equal(solveShadowLocus({ ratio: null, timeMs }), null);
  assert.equal(solveShadowLocus({ ratio: 1, timeMs: NaN }), null);
  assert.equal(solveShadowLocus({}), null);
  assert.equal(solveShadowLocus(), null);
});

/** Great-circle separation in degrees, for independent verification. */
function haversineDeg(lat1, lon1, lat2, lon2) {
  const d = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * d / 2) ** 2
    + Math.cos(lat1 * d) * Math.cos(lat2 * d) * Math.sin((lon2 - lon1) * d / 2) ** 2;
  return 2 * Math.asin(Math.min(1, Math.sqrt(a))) * 180 / Math.PI;
}
