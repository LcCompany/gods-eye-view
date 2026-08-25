import assert from 'node:assert/strict';
import test from 'node:test';

import umbraSarLayer, {
  UMBRA_OVERLAY_SOURCE_ID,
  UMBRA_SELECTED_OVERLAY_SOURCE_ID,
  createUmbraOverlayEntry,
  setUmbraOverlayHost,
  umbraActiveAtAltitude,
  umbraCollectIdFromPick,
  umbraShouldRequery,
} from './umbraSar.js';

function stubOverlayHost() {
  const calls = { setEntries: [], setVisible: [], clearSource: [] };
  setUmbraOverlayHost({
    setEntries: (sourceId, entries, options) => calls.setEntries.push({ sourceId, entries, options }),
    setVisible: (sourceId, visible) => calls.setVisible.push({ sourceId, visible }),
    clearSource: (sourceId) => calls.clearSource.push(sourceId),
  });
  return calls;
}

test('altitude gate reaches continental scale and latches with hysteresis', () => {
  // Coverage PATTERN is the point, so this layer stays on far higher than a
  // street-level one.
  assert.equal(umbraActiveAtAltitude(3_000_000, false), true);
  assert.equal(umbraActiveAtAltitude(5_800_000, false), true);
  assert.equal(umbraActiveAtAltitude(5_900_000, false), false, 'cold start needs the enter threshold');
  // Already on: survives to the higher exit threshold.
  assert.equal(umbraActiveAtAltitude(6_100_000, true), true);
  assert.equal(umbraActiveAtAltitude(6_300_000, true), false);
  assert.equal(umbraActiveAtAltitude(Infinity, true), false);
  assert.equal(umbraActiveAtAltitude(NaN, false), false);
});

test('re-query threshold scales with the view, not with fixed degrees', () => {
  const wide = { west: -20, south: -20, east: 20, north: 20 };
  assert.equal(umbraShouldRequery(null, wide), true, 'no prior box');
  // A 1-degree nudge is nothing across a 40-degree view.
  assert.equal(umbraShouldRequery(wide, { ...wide, north: 21 }), false);
  // The same 1-degree nudge across a 0.4-degree view is a whole new place.
  const tight = { west: -0.2, south: -0.2, east: 0.2, north: 0.2 };
  assert.equal(umbraShouldRequery(tight, { ...tight, north: 1.2 }), true);
  // A big pan at any scale re-queries.
  assert.equal(umbraShouldRequery(wide, { west: 40, south: 40, east: 80, north: 80 }), true);
});

test('pick ids are namespaced so a bare uuid cannot collide with another layer', () => {
  assert.equal(umbraCollectIdFromPick({ id: 'umbra:abc-123' }), 'abc-123');
  // Cesium hands back the Entity; its own id is the string we assigned.
  assert.equal(umbraCollectIdFromPick({ id: { id: 'umbra:def' } }), 'def');
  assert.equal(umbraCollectIdFromPick({ id: 'bikeshare:1' }), null);
  assert.equal(umbraCollectIdFromPick({ id: 'umbra:' }), null);
  assert.equal(umbraCollectIdFromPick(null), null);
  assert.equal(umbraCollectIdFromPick({}), null);
});

test('ambient label leads with resolution, in the unit that reads', () => {
  const cm = createUmbraOverlayEntry(
    { id: 'a', lat: 1, lon: 2, resolutionM: 0.089, timeMs: 5 },
    '#00ff88',
  );
  assert.equal(cm.title, '9CM');
  assert.equal(cm.variant, 'label');
  assert.equal(cm.accent, '#00ff88');
  assert.equal(cm.priority, 5);

  const metres = createUmbraOverlayEntry(
    { id: 'b', lat: 1, lon: 2, resolutionM: 1.5, timeMs: 0 },
    '#ffaa00',
  );
  assert.equal(metres.title, '1.5M');

  // An unknown resolution says so rather than inventing a number.
  const unknown = createUmbraOverlayEntry(
    { id: 'c', lat: 1, lon: 2, resolutionM: null, timeMs: null },
    '#91a4b4',
  );
  assert.equal(unknown.title, 'SAR');
  assert.equal(unknown.priority, 0);
});

test('layer declares the manager contract', () => {
  assert.equal(umbraSarLayer.id, 'umbra-sar');
  for (const method of [
    'init', 'enable', 'disable', 'update', 'destroy',
    'getStats', 'getRowControls', 'getParams', 'setParams',
  ]) {
    assert.equal(typeof umbraSarLayer[method], 'function', method);
  }
});

test('params default to the full archive and reject junk', () => {
  stubOverlayHost();
  assert.deepEqual(umbraSarLayer.getParams(), { recentOnly: false });

  umbraSarLayer.setParams({ recentOnly: true });
  assert.equal(umbraSarLayer.getParams().recentOnly, true);

  umbraSarLayer.setParams({ recentOnly: 'yes' });
  assert.equal(umbraSarLayer.getParams().recentOnly, true, 'non-boolean ignored');
  umbraSarLayer.setParams(null);
  umbraSarLayer.setParams({});
  assert.equal(umbraSarLayer.getParams().recentOnly, true);

  umbraSarLayer.setParams({ recentOnly: false });
  assert.equal(umbraSarLayer.getParams().recentOnly, false);

  // getParams hands back a copy.
  const params = umbraSarLayer.getParams();
  params.recentOnly = true;
  assert.equal(umbraSarLayer.getParams().recentOnly, false);
});

test('row controls offer the recency toggle and an empty legend when nothing is shown', () => {
  stubOverlayHost();
  const { chips, legend } = umbraSarLayer.getRowControls();
  assert.equal(chips.length, 1);
  assert.equal(chips[0].id, 'umbra-recent');
  assert.deepEqual(chips[0].params, { recentOnly: true });
  assert.deepEqual(legend, [], 'no collects on screen means no bands to count');
});

test('stats report an archive, never a live feed', () => {
  stubOverlayHost();
  const stats = umbraSarLayer.getStats();
  assert.equal(stats.count, 0);
  // The source string must carry the archive caveat: this data lags roughly a
  // year and an empty view is not evidence nothing was imaged.
  assert.match(stats.source, /ARCHIVE/);
  assert.equal(stats.selectedId, null);
  assert.equal(Array.isArray(stats.platforms), true);
  // lastUpdate mirrors OUR index time, not an upstream freshness claim.
  assert.equal(stats.lastUpdate, stats.indexedAt);
});

test('disable tears down both overlay sources and clears transient state', () => {
  const calls = stubOverlayHost();
  umbraSarLayer.disable();
  const cleared = new Set(calls.clearSource);
  assert.ok(cleared.has(UMBRA_OVERLAY_SOURCE_ID));
  assert.ok(cleared.has(UMBRA_SELECTED_OVERLAY_SOURCE_ID));
  assert.ok(calls.setVisible.some(
    (call) => call.sourceId === UMBRA_OVERLAY_SOURCE_ID && call.visible === false,
  ));
  const stats = umbraSarLayer.getStats();
  assert.equal(stats.count, 0);
  assert.equal(stats.error, null);
  // Disabled is not stood-down: the panel must not read ZOOM IN for a layer
  // the user simply switched off.
  assert.equal(stats.unavailable, false);
  assert.equal(stats.status, null);
  setUmbraOverlayHost(null);
});

test('update and analyst records are inert while disabled', async () => {
  stubOverlayHost();
  assert.equal(await umbraSarLayer.update(), false);
  assert.deepEqual(umbraSarLayer.getAnalystRecords(), []);
  setUmbraOverlayHost(null);
});
