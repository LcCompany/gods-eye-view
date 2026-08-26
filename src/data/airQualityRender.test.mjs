/**
 * Behaviour proof for the Air Quality layer, including its render path.
 * Drives the real layer against a stubbed viewer, the way `umbraSarRender`
 * does — the full app cannot boot headlessly without a Google Maps key.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import * as Cesium from 'cesium';

globalThis.document ??= {
  addEventListener() {}, removeEventListener() {},
  createElement: () => ({ style: {}, addEventListener() {}, removeEventListener() {} }),
  documentElement: { addEventListener() {}, removeEventListener() {} },
};

const air = await import('./airQuality.js');
const airQualityLayer = air.default;

function fakeViewer({ height = 300_000 } = {}) {
  const primitives = [];
  return {
    _primitives: primitives,
    camera: { positionCartographic: { height } },
    scene: {
      // No canvas: the layer must tolerate a viewer that cannot host a
      // ScreenSpaceEventHandler rather than throwing during init.
      canvas: null,
      pick: () => null,
      primitives: {
        add: (p) => { primitives.push(p); return p; },
        remove: (p) => {
          const i = primitives.indexOf(p);
          if (i >= 0) primitives.splice(i, 1);
          return i >= 0;
        },
      },
    },
  };
}

function overlayRecorder() {
  const calls = { setEntries: [], setVisible: [], clearSource: [] };
  air.setAirOverlayHost({
    setEntries: (sourceId, entries, options) => calls.setEntries.push({ sourceId, entries, options }),
    setVisible: (sourceId, visible) => calls.setVisible.push({ sourceId, visible }),
    clearSource: (sourceId) => calls.clearSource.push(sourceId),
  });
  return calls;
}

function observation(overrides = {}) {
  return {
    id: 'NL10741',
    lat: 51.841372,
    lon: 5.857777,
    label: 'Nijmegen-Graafseweg',
    municipality: 'Nijmegen',
    kind: 'Traffic',
    components: ['NO2'],
    pollutant: 'NO2',
    value: 22.8,
    timeMs: Date.now() - 30 * 60_000,
    band: 'fair',
    bandLabel: 'FAIR',
    color: '#ffe066',
    ratio: 0.912,
    ...overrides,
  };
}

function stubFetch(payload) {
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    return { ok: true, status: 200, json: async () => payload };
  };
  return urls;
}

function freshLayer(viewerOptions) {
  try {
    airQualityLayer.destroy();
  } catch { /* not initialised */ }
  airQualityLayer.setParams({ pollutant: 'NO2' });
  const viewer = fakeViewer(viewerOptions);
  airQualityLayer.init(viewer);
  return viewer;
}

test('layer declares the manager contract and names its coverage', () => {
  assert.equal(airQualityLayer.id, 'air-quality');
  for (const method of [
    'init', 'enable', 'disable', 'update', 'destroy',
    'getStats', 'getRowControls', 'getParams', 'setParams',
  ]) {
    assert.equal(typeof airQualityLayer[method], 'function', method);
  }
  // A national network must say so, or an empty globe elsewhere reads as
  // "no pollution" instead of "not covered".
  assert.match(airQualityLayer.source, /NL/);
});

test('observations become coloured points with namespaced ids', async () => {
  overlayRecorder();
  const viewer = freshLayer();
  stubFetch({
    pollutant: 'NO2',
    building: false,
    observations: [
      observation(),
      observation({ id: 'NL2', lon: 4.9, value: 70, band: 'bad', color: '#ff4444', ratio: 2.8 }),
    ],
  });

  airQualityLayer.enable();
  await airQualityLayer.update();

  const collection = viewer._primitives[0];
  assert.ok(collection, 'the layer added a point collection');
  assert.equal(collection.length, 2);
  assert.ok(String(collection.get(0).id).startsWith('air:'));
  // Distinct bands must be visually distinct.
  assert.notEqual(
    collection.get(0).color.toCssHexString(),
    collection.get(1).color.toCssHexString(),
  );
  assert.equal(airQualityLayer.getStats().count, 2);
  airQualityLayer.disable();
});

test('a stale reading is dropped rather than painted as current air', async () => {
  overlayRecorder();
  freshLayer();
  stubFetch({
    pollutant: 'NO2',
    building: false,
    observations: [
      observation({ id: 'fresh' }),
      // Older than the layer's window: the instrument stopped reporting.
      observation({ id: 'stale', timeMs: Date.now() - 10 * 3600_000 }),
      observation({ id: 'undated', timeMs: null }),
    ],
  });
  airQualityLayer.enable();
  await airQualityLayer.update();
  const records = airQualityLayer.getAnalystRecords();
  assert.deepEqual(records.map((r) => r.id), ['fresh']);
  airQualityLayer.disable();
});

test('switching pollutant re-queries with the new formula', async () => {
  overlayRecorder();
  freshLayer();
  const urls = stubFetch({ pollutant: 'PM25', building: false, observations: [] });
  airQualityLayer.enable();

  airQualityLayer.setParams({ pollutant: 'PM25' });
  await airQualityLayer.update();
  assert.match(urls.at(-1), /pollutant=PM25/);
  assert.equal(airQualityLayer.getParams().pollutant, 'PM25');

  // Junk is ignored rather than blanking the layer.
  airQualityLayer.setParams({ pollutant: 'SO2' });
  assert.equal(airQualityLayer.getParams().pollutant, 'PM25');
  airQualityLayer.setParams(null);
  assert.equal(airQualityLayer.getParams().pollutant, 'PM25');
  airQualityLayer.setParams({ pollutant: 'NO2' });
  airQualityLayer.disable();
});

test('selection card carries siting, because siting changes the meaning', async () => {
  const calls = overlayRecorder();
  freshLayer();
  stubFetch({ pollutant: 'NO2', building: false, observations: [observation()] });
  airQualityLayer.enable();
  await airQualityLayer.update();

  assert.equal(air.selectAirStation('NL10741'), true);
  const card = calls.setEntries.filter((c) => c.sourceId === 'air-quality-selected').at(-1);
  const details = card.entries[0].details.join(' | ');
  assert.match(details, /SITING TRAFFIC/, 'a kerbside instrument reads high by design');
  assert.match(details, /NIJMEGEN/);
  assert.match(details, /WHO GUIDELINE/);
  assert.match(card.entries[0].title, /FAIR/);

  // Clicking the selected station again clears it — there is nothing to open.
  assert.equal(air.selectAirStation('NL10741'), true);
  assert.equal(airQualityLayer.getStats().selectedId, null);
  assert.equal(air.selectAirStation('nope'), false);
  airQualityLayer.disable();
});

test('pick ids are namespaced and age labels degrade honestly', () => {
  assert.equal(air.airStationIdFromPick({ id: 'air:NL1' }), 'NL1');
  assert.equal(air.airStationIdFromPick({ primitive: { id: 'air:NL2' } }), 'NL2');
  assert.equal(air.airStationIdFromPick({ id: 'bikeshare:1' }), null);
  assert.equal(air.airStationIdFromPick(null), null);

  const now = Date.now();
  assert.equal(air.airAgeLabel(now - 5 * 60_000, now), '5M');
  assert.equal(air.airAgeLabel(now - 4 * 3600_000, now), '4H');
  assert.equal(air.airAgeLabel(null, now), '—');
});

test('altitude gate is national in scale and latches with hysteresis', () => {
  assert.equal(air.airActiveAtAltitude(500_000, false), true);
  assert.equal(air.airActiveAtAltitude(2_450_000, false), false);
  assert.equal(air.airActiveAtAltitude(2_550_000, true), true);
  assert.equal(air.airActiveAtAltitude(2_700_000, true), false);
  assert.equal(air.airActiveAtAltitude(Infinity, false), false);
});

test('standing down clears rather than leaving stale dots', async () => {
  overlayRecorder();
  const viewer = freshLayer();
  stubFetch({ pollutant: 'NO2', building: false, observations: [observation()] });
  airQualityLayer.enable();
  await airQualityLayer.update();
  assert.equal(airQualityLayer.getStats().count, 1);

  viewer.camera.positionCartographic.height = 9_000_000;
  await airQualityLayer.update();
  const stats = airQualityLayer.getStats();
  assert.equal(stats.count, 0);
  assert.equal(stats.unavailable, true);
  assert.equal(stats.status, 'ZOOM IN');
  assert.equal(viewer._primitives[0].length, 0);
  airQualityLayer.disable();
});

test('a still-building catalogue reports CATALOGUING, not an empty network', async () => {
  overlayRecorder();
  freshLayer();
  stubFetch({ pollutant: 'NO2', building: true, observations: [] });
  airQualityLayer.enable();
  await airQualityLayer.update();
  const stats = airQualityLayer.getStats();
  assert.equal(stats.status, 'CATALOGUING');
  assert.equal(stats.loading, true);
  airQualityLayer.disable();
});

test('row controls offer every pollutant and a live band legend', async () => {
  overlayRecorder();
  freshLayer();
  stubFetch({
    pollutant: 'NO2',
    building: false,
    observations: [
      observation({ id: 'a', band: 'good', color: '#00ff88', ratio: 0.2 }),
      observation({ id: 'b', band: 'good', color: '#00ff88', ratio: 0.3 }),
      observation({ id: 'c', band: 'bad', color: '#ff4444', ratio: 3 }),
    ],
  });
  airQualityLayer.enable();
  await airQualityLayer.update();

  const { chips, legend } = airQualityLayer.getRowControls();
  assert.deepEqual(chips.map((c) => c.label), ['NO₂', 'PM2.5', 'PM10', 'O₃']);
  assert.equal(chips.filter((c) => c.active).length, 1);
  assert.deepEqual(legend.map((l) => [l.label, l.count]), [['GOOD', 2], ['BAD', 1]]);
  airQualityLayer.disable();
});

test('upstream failures surface without tearing the layer down', async () => {
  overlayRecorder();
  freshLayer();
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
  airQualityLayer.enable();
  assert.equal(await airQualityLayer.update(), false);
  assert.match(airQualityLayer.getStats().error, /503/);

  globalThis.fetch = async () => { throw new Error('offline'); };
  assert.equal(await airQualityLayer.update(), false);
  assert.match(airQualityLayer.getStats().error, /network/i);
  airQualityLayer.disable();
});

test('destroy releases the point collection', async () => {
  overlayRecorder();
  const viewer = freshLayer();
  stubFetch({ pollutant: 'NO2', building: false, observations: [observation()] });
  airQualityLayer.enable();
  await airQualityLayer.update();
  assert.equal(viewer._primitives.length, 1);

  airQualityLayer.destroy(viewer);
  assert.equal(viewer._primitives.length, 0);
  assert.equal(airQualityLayer.getStats().count, 0);
  assert.deepEqual(airQualityLayer.getAnalystRecords(), []);
  air.setAirOverlayHost(null);
});
