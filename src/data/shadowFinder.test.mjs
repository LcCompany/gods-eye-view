/**
 * Behaviour proof for the Shadow Finder layer, including the render path.
 *
 * Cesium's entity types work under Node, so this drives the real layer against
 * a stubbed viewer and asserts the geometry it actually produces — not just the
 * numbers `solarGeometry.js` returns (those have their own tests).
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import * as Cesium from 'cesium';

import shadowFinderLayer, {
  SHADOW_OVERLAY_SOURCE_ID,
  getShadowLocus,
  setShadowClock,
  setShadowOverlayHost,
  setShadowRatio,
  setShadowTime,
} from './shadowFinder.js';
import { solarElevationAt } from './solarGeometry.js';

const FIXED_NOW = Date.UTC(2026, 7, 25, 12, 0, 0);

function fakeViewer() {
  const dataSources = [];
  return {
    _dataSources: dataSources,
    dataSources: {
      add: (ds) => { dataSources.push(ds); return ds; },
      remove: (ds) => {
        const index = dataSources.indexOf(ds);
        if (index >= 0) dataSources.splice(index, 1);
        return index >= 0;
      },
    },
  };
}

function overlayRecorder() {
  const calls = { setEntries: [], setVisible: [], clearSource: [] };
  setShadowOverlayHost({
    setEntries: (sourceId, entries, options) => calls.setEntries.push({ sourceId, entries, options }),
    setVisible: (sourceId, visible) => calls.setVisible.push({ sourceId, visible }),
    clearSource: (sourceId) => calls.clearSource.push(sourceId),
  });
  return calls;
}

/** Reset the singleton and pin the clock so nothing races real time. */
function freshLayer() {
  try {
    shadowFinderLayer.destroy();
  } catch { /* not initialised yet */ }
  setShadowClock(() => FIXED_NOW);
  shadowFinderLayer.setParams({ ratioX100: 100, followNow: true, atSeconds: null });
  const viewer = fakeViewer();
  shadowFinderLayer.init(viewer);
  return viewer;
}

test('layer declares the manager contract and needs no upstream', () => {
  assert.equal(shadowFinderLayer.id, 'shadow-finder');
  for (const method of [
    'init', 'enable', 'disable', 'update', 'destroy',
    'getStats', 'getRowControls', 'getParams', 'setParams',
  ]) {
    assert.equal(typeof shadowFinderLayer[method], 'function', method);
  }
  // The one layer that works with no key, no network, and no configuration.
  assert.match(shadowFinderLayer.source, /computed/i);
});

test('enabling solves the ring and draws it as closed geodesic geometry', () => {
  overlayRecorder();
  const viewer = freshLayer();
  shadowFinderLayer.enable();

  const source = viewer._dataSources.find((ds) => ds.name === 'Shadow finder');
  assert.ok(source, 'the layer added its data source');
  const locus = source.entities.getById('shadow-finder:locus');
  assert.ok(locus?.polyline, 'the locus is drawn as a polyline, not a filled shape');

  const positions = locus.polyline.positions.getValue();
  // 360 solved vertices plus the explicit closing vertex.
  assert.equal(positions.length, 361);
  const first = Cesium.Cartographic.fromCartesian(positions[0]);
  const last = Cesium.Cartographic.fromCartesian(positions[positions.length - 1]);
  assert.ok(Math.abs(first.latitude - last.latitude) < 1e-9, 'ring closes');
  assert.ok(Math.abs(first.longitude - last.longitude) < 1e-9, 'ring closes');
  // Straight chords between vertices would cut through the planet.
  assert.equal(locus.polyline.arcType.getValue(), Cesium.ArcType.GEODESIC);

  // The subsolar point is marked, because the ring is meaningless without it.
  assert.ok(source.entities.getById('shadow-finder:subsolar')?.point);
  shadowFinderLayer.disable();
});

test('the drawn ring really is the set of matching observer positions', () => {
  overlayRecorder();
  const viewer = freshLayer();
  setShadowRatio(2.5);
  setShadowTime(FIXED_NOW);
  shadowFinderLayer.enable();

  const source = viewer._dataSources.find((ds) => ds.name === 'Shadow finder');
  const positions = source.entities.getById('shadow-finder:locus').polyline.positions.getValue();
  const expected = getShadowLocus().elevationDeg;
  // Sample the geometry Cesium actually holds and verify each sampled vertex
  // against an independent forward solar calculation.
  for (let i = 0; i < positions.length; i += 37) {
    const carto = Cesium.Cartographic.fromCartesian(positions[i]);
    const elevation = solarElevationAt(
      Cesium.Math.toDegrees(carto.latitude),
      Cesium.Math.toDegrees(carto.longitude),
      FIXED_NOW,
    );
    assert.ok(Math.abs(elevation - expected) < 1e-6, `vertex ${i}: ${elevation} vs ${expected}`);
  }
  shadowFinderLayer.disable();
});

test('a bigger ratio means a lower sun and a wider ring', () => {
  overlayRecorder();
  freshLayer();
  shadowFinderLayer.enable();

  setShadowRatio(0.5);
  const high = { ...getShadowLocus() };
  setShadowRatio(5);
  const low = getShadowLocus();

  assert.ok(high.elevationDeg > low.elevationDeg, 'short shadow = high sun');
  assert.ok(low.radiusKm > high.radiusKm, 'low sun = wider locus');
  // Sanity: a shadow 5x the height is a sun barely above the horizon.
  assert.ok(low.elevationDeg < 12, `${low.elevationDeg}`);
  shadowFinderLayer.disable();
});

test('pinning an instant stops the ring following the clock', () => {
  overlayRecorder();
  freshLayer();
  shadowFinderLayer.enable();

  const live = { ...getShadowLocus().center };
  assert.equal(shadowFinderLayer.getParams().followNow, true);

  // Pin to six hours earlier: the subsolar point must move 90 degrees east.
  setShadowTime(FIXED_NOW - 6 * 3600_000);
  const pinned = getShadowLocus().center;
  assert.equal(shadowFinderLayer.getParams().followNow, false);
  const delta = ((pinned.lon - live.lon + 540) % 360) - 180;
  assert.ok(Math.abs(delta - 90) < 1, `expected ~90 degrees east, got ${delta}`);

  // Advancing the clock no longer moves a pinned ring.
  setShadowClock(() => FIXED_NOW + 3 * 3600_000);
  shadowFinderLayer.update();
  assert.ok(Math.abs(getShadowLocus().center.lon - pinned.lon) < 1e-9);

  // Returning to live picks the clock back up.
  setShadowTime(null);
  assert.equal(shadowFinderLayer.getParams().followNow, true);
  const delta2 = ((getShadowLocus().center.lon - live.lon + 540) % 360) - 180;
  assert.ok(Math.abs(delta2 + 45) < 1, `3h later should be 45 degrees west, got ${delta2}`);
  shadowFinderLayer.disable();
});

test('ratios outside the usable band are refused, not drawn', () => {
  overlayRecorder();
  freshLayer();
  shadowFinderLayer.enable();
  const before = shadowFinderLayer.getParams().ratioX100;

  assert.equal(setShadowRatio(0), false);
  assert.equal(setShadowRatio(-4), false);
  assert.equal(setShadowRatio(null), false);
  assert.equal(setShadowRatio('abc'), false);
  assert.equal(shadowFinderLayer.getParams().ratioX100, before, 'state is untouched');
  assert.equal(setShadowTime('soon'), false);

  // Extreme but real ratios clamp into range rather than being rejected.
  assert.equal(setShadowRatio(500), true);
  assert.ok(getShadowLocus(), 'a clamped ratio still solves');
  shadowFinderLayer.disable();
});

test('parameters round-trip and ignore junk', () => {
  overlayRecorder();
  freshLayer();
  assert.deepEqual(shadowFinderLayer.getParams(), {
    ratioX100: 100, followNow: true, atSeconds: null,
  });

  shadowFinderLayer.setParams({ ratioX100: 245 });
  assert.equal(shadowFinderLayer.getParams().ratioX100, 245);
  shadowFinderLayer.setParams({ ratioX100: 0 });
  assert.equal(shadowFinderLayer.getParams().ratioX100, 245, 'zero is not a ratio');
  shadowFinderLayer.setParams({ followNow: 'yes' });
  assert.equal(shadowFinderLayer.getParams().followNow, true, 'non-boolean ignored');
  shadowFinderLayer.setParams(null);
  shadowFinderLayer.setParams('nope');
  assert.equal(shadowFinderLayer.getParams().ratioX100, 245);

  // getParams hands back a copy.
  const params = shadowFinderLayer.getParams();
  params.ratioX100 = 1;
  assert.equal(shadowFinderLayer.getParams().ratioX100, 245);
});

test('row controls offer ratio presets and a live/pinned toggle', () => {
  overlayRecorder();
  freshLayer();
  shadowFinderLayer.enable();

  const { chips, legend } = shadowFinderLayer.getRowControls();
  const ratios = chips.filter((chip) => chip.id.startsWith('shadow-ratio-'));
  assert.deepEqual(ratios.map((chip) => chip.label), ['0.5×', '1×', '1.5×', '2×', '3×', '5×']);
  assert.equal(ratios.filter((chip) => chip.active).length, 1, 'exactly one preset is current');

  const follow = chips.find((chip) => chip.id === 'shadow-follow');
  assert.equal(follow.label, 'LIVE');
  assert.equal(follow.params.followNow, false, 'clicking it pins the current instant');
  assert.ok(Number.isFinite(follow.params.atSeconds));

  // The legend states the solar elevation, which is what the ring encodes.
  assert.equal(legend.length, 1);
  assert.match(legend[0].label, /SUN \d+\.\d°/);
  shadowFinderLayer.disable();
});

test('stats describe one locus, never a list of finds', () => {
  overlayRecorder();
  freshLayer();
  shadowFinderLayer.enable();
  const stats = shadowFinderLayer.getStats();
  // Reporting the vertex count would read as "360 results" and invite the ring
  // being mistaken for a set of locations.
  assert.equal(stats.count, 1);
  assert.equal(stats.error, null);
  assert.match(stats.source, /LIVE/);
  assert.ok(stats.solarElevationDeg > 0 && stats.solarElevationDeg < 90);
  assert.ok(stats.radiusKm > 0);
  assert.ok(Number.isFinite(stats.subsolar.lat));

  shadowFinderLayer.setParams({ followNow: false, atSeconds: Math.round(FIXED_NOW / 1000) });
  assert.match(shadowFinderLayer.getStats().source, /PINNED/);
  shadowFinderLayer.disable();
});

test('the analyst record says out loud what the ring cannot tell you', () => {
  overlayRecorder();
  freshLayer();
  assert.deepEqual(shadowFinderLayer.getAnalystRecords(), [], 'nothing while disabled');
  shadowFinderLayer.enable();
  const [record] = shadowFinderLayer.getAnalystRecords();
  assert.ok(Number.isFinite(record.solarElevationDeg));
  assert.ok(Number.isFinite(record.subsolarLat));
  // A shadow ratio fixes elevation but not direction — the record must carry
  // that caveat, or a voice answer could present a locus as a location.
  assert.match(record.note, /not direction/i);
  shadowFinderLayer.disable();
});

test('disable and destroy let go of everything', () => {
  const calls = overlayRecorder();
  const viewer = freshLayer();
  shadowFinderLayer.enable();
  assert.equal(viewer._dataSources.length, 1);

  shadowFinderLayer.disable();
  assert.ok(calls.clearSource.includes(SHADOW_OVERLAY_SOURCE_ID));
  assert.equal(shadowFinderLayer.getStats().count, 0);
  assert.equal(getShadowLocus(), null);
  const source = viewer._dataSources[0];
  assert.equal(source.entities.values.length, 0, 'geometry is removed, not just hidden');

  shadowFinderLayer.destroy(viewer);
  assert.equal(viewer._dataSources.length, 0);
  setShadowOverlayHost(null);
  setShadowClock(null);
});
