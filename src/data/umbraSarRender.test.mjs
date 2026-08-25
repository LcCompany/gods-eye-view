/**
 * Integration proof for the Umbra SAR layer's render path.
 *
 * The full app cannot boot in CI — it hard-requires GOOGLE_MAPS_API_KEY before
 * a viewer exists — so a browser test can never cover this. What CAN be proven
 * headlessly is everything between "the proxy answered" and "Cesium holds the
 * right geometry": the query the layer builds from the camera, the entities it
 * creates, their namespaced ids, their per-resolution colouring, the overlay
 * entries it publishes, and that disable/destroy actually let go.
 *
 * Cesium's entity and geometry types work fine under Node; only
 * ScreenSpaceEventHandler needs a DOM, which the shims below supply.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import * as Cesium from 'cesium';

// --- Minimal DOM + network shims, installed before the layer is imported ----

const listeners = { add() {}, remove() {} };
globalThis.document ??= {
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, addEventListener() {}, removeEventListener() {} }),
  documentElement: { addEventListener() {}, removeEventListener() {} },
};
const opened = [];
globalThis.window ??= {
  open: (...args) => { opened.push(args); return null; },
  addEventListener() {},
  removeEventListener() {},
};

const umbraSar = await import('./umbraSar.js');
const umbraSarLayer = umbraSar.default;

/** A canvas stand-in that satisfies ScreenSpaceEventHandler's DOM appetite. */
function fakeCanvas() {
  return {
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    style: {},
    clientWidth: 1400,
    clientHeight: 900,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1400, height: 900 }),
    ownerDocument: globalThis.document,
  };
}

/**
 * A viewer stub exposing only what the layer actually touches: camera
 * altitude, the view rectangle, a change event, a scene canvas, and a
 * dataSources collection.
 */
function fakeViewer({ height = 60_000, rect = [4.0, 51.6, 4.6, 52.1] } = {}) {
  const dataSources = [];
  return {
    _dataSources: dataSources,
    camera: {
      percentageChanged: 1,
      positionCartographic: { height },
      changed: { addEventListener: listeners.add, removeEventListener: listeners.remove },
      computeViewRectangle: () => Cesium.Rectangle.fromDegrees(...rect),
    },
    scene: { canvas: fakeCanvas(), globe: { ellipsoid: Cesium.Ellipsoid.WGS84 } },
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

/** One collect in the shape the proxy actually returns (Rotterdam-ish). */
function collect(overrides = {}) {
  return {
    id: 'aaaa-1111',
    taskId: '3e56976b-fa2b-4035-bb71-385efde84c4a',
    collectId: 'bbbb-2222',
    timeMs: Date.UTC(2025, 7, 3, 5, 25),
    bbox: [4.27, 51.87, 4.31, 51.90],
    ring: [4.27, 51.87, 4.31, 51.87, 4.31, 51.90, 4.27, 51.90],
    lat: 51.885,
    lon: 4.29,
    platform: 'Umbra-10',
    mode: 'SPOTLIGHT',
    productType: 'GEC',
    resolutionM: 0.15,
    grazingDeg: 62.5,
    incidenceDeg: 27.5,
    orbitState: 'descending',
    polarizations: ['HH'],
    license: 'CC-BY-4.0',
    itemUrl: 'https://s3.test/item.json',
    taskUrl: 'https://umbra-open-data-catalog.s3.test/?prefix=tasks',
    ...overrides,
  };
}

/** Install a fetch stub, returning the recorded request URLs. */
function stubFetch(payload) {
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    return {
      ok: true,
      status: 200,
      json: async () => payload,
    };
  };
  return urls;
}

function overlayRecorder() {
  const calls = { setEntries: [], setVisible: [], clearSource: [] };
  umbraSar.setUmbraOverlayHost({
    setEntries: (sourceId, entries, options) => calls.setEntries.push({ sourceId, entries, options }),
    setVisible: (sourceId, visible) => calls.setVisible.push({ sourceId, visible }),
    clearSource: (sourceId) => calls.clearSource.push(sourceId),
  });
  return calls;
}

/** Reset the singleton between tests so ordering cannot leak state. */
function freshLayer(viewerOptions) {
  try {
    umbraSarLayer.destroy();
  } catch { /* not initialised yet */ }
  const viewer = fakeViewer(viewerOptions);
  umbraSarLayer.init(viewer);
  return viewer;
}

test('the camera view box drives the query and is padded outward', async () => {
  overlayRecorder();
  const viewer = freshLayer({ rect: [4.0, 51.6, 4.6, 52.1] });
  const urls = stubFetch({ building: false, indexedAt: 1, total: 1558, collects: [] });

  umbraSarLayer.enable();
  await umbraSarLayer.update();

  const query = new URL(urls.at(-1), 'http://localhost');
  assert.equal(query.pathname, '/api/umbra-sar/collects');
  const west = Number(query.searchParams.get('west'));
  const east = Number(query.searchParams.get('east'));
  const north = Number(query.searchParams.get('north'));
  // Padded beyond the raw rectangle, so a footprint whose centre is just
  // off-screen still arrives.
  assert.ok(west < 4.0, `west ${west} should be padded below 4.0`);
  assert.ok(east > 4.6, `east ${east} should be padded above 4.6`);
  assert.ok(north > 52.1);
  // Not requested by default: the whole archive is in scope.
  assert.equal(query.searchParams.get('sinceMs'), null);
  umbraSarLayer.disable();
});

test('the RECENT chip adds a time floor to the query', async () => {
  overlayRecorder();
  freshLayer();
  const urls = stubFetch({ building: false, indexedAt: 1, total: 0, collects: [] });
  umbraSarLayer.enable();

  umbraSarLayer.setParams({ recentOnly: true });
  await umbraSarLayer.update();
  const withFloor = new URL(urls.at(-1), 'http://localhost');
  const since = Number(withFloor.searchParams.get('sinceMs'));
  assert.ok(Number.isFinite(since) && since > 0, 'a floor is sent');
  assert.ok(since < Date.now(), 'the floor is in the past');

  umbraSarLayer.setParams({ recentOnly: false });
  await umbraSarLayer.update();
  assert.equal(new URL(urls.at(-1), 'http://localhost').searchParams.get('sinceMs'), null);
  umbraSarLayer.disable();
});

test('collects become real Cesium polygons with namespaced ids', async () => {
  overlayRecorder();
  const viewer = freshLayer();
  stubFetch({
    building: false,
    indexedAt: 1,
    total: 1558,
    collects: [collect(), collect({ id: 'cccc-3333', resolutionM: 1.4, lon: 4.35 })],
  });

  umbraSarLayer.enable();
  await umbraSarLayer.update();

  const source = viewer._dataSources.find((ds) => ds.name === 'Umbra SAR coverage');
  assert.ok(source, 'the layer added its data source to the viewer');
  const entities = source.entities.values;
  assert.equal(entities.length, 2);
  for (const entity of entities) {
    assert.ok(String(entity.id).startsWith('umbra:'), entity.id);
    assert.ok(entity.polygon, 'each collect is drawn as a polygon');
    const hierarchy = entity.polygon.hierarchy.getValue();
    // 4 ring vertices in, 4 Cartesian3 positions out.
    assert.equal(hierarchy.positions.length, 4);
  }
  assert.equal(umbraSarLayer.getStats().count, 2);
  umbraSarLayer.disable();
});

test('footprints are coloured by resolution band, not uniformly', async () => {
  overlayRecorder();
  const viewer = freshLayer();
  stubFetch({
    building: false,
    indexedAt: 1,
    total: 2,
    collects: [
      collect({ id: 'fine', resolutionM: 0.12 }),
      collect({ id: 'coarse', resolutionM: 3 }),
    ],
  });
  umbraSarLayer.enable();
  await umbraSarLayer.update();

  const source = viewer._dataSources.find((ds) => ds.name === 'Umbra SAR coverage');
  const colorOf = (suffix) => source.entities.getById(`umbra:${suffix}`)
    .polygon.outlineColor.getValue().toCssHexString().slice(0, 7);
  assert.notEqual(colorOf('fine'), colorOf('coarse'), 'bands must be visually distinct');
  // The legend counts what is actually on screen.
  const { legend } = umbraSarLayer.getRowControls();
  assert.equal(legend.length, 2);
  assert.deepEqual(legend.map((entry) => entry.count), [1, 1]);
  umbraSarLayer.disable();
});

test('ambient labels are published to the overlay host, capped and accented', async () => {
  const calls = overlayRecorder();
  freshLayer();
  const many = Array.from({ length: 40 }, (_, i) => collect({
    id: `c${i}`, lon: 4.2 + i * 0.001, timeMs: 1000 + i,
  }));
  stubFetch({ building: false, indexedAt: 1, total: 40, collects: many });

  umbraSarLayer.enable();
  await umbraSarLayer.update();

  const published = calls.setEntries.filter((call) => call.sourceId === 'umbra-sar').at(-1);
  assert.ok(published, 'the layer published ambient labels');
  assert.ok(published.entries.length <= 24, `labels capped, got ${published.entries.length}`);
  assert.equal(published.entries[0].variant, 'label');
  assert.match(published.entries[0].accent, /^#[0-9a-f]{6}$/i);
  umbraSarLayer.disable();
});

test('selection draws a card, and a second click opens the products', async () => {
  const calls = overlayRecorder();
  freshLayer();
  stubFetch({ building: false, indexedAt: 1, total: 1, collects: [collect()] });
  umbraSarLayer.enable();
  await umbraSarLayer.update();

  opened.length = 0;
  assert.equal(umbraSar.selectUmbraCollect('aaaa-1111'), true);
  assert.equal(umbraSarLayer.getStats().selectedId, 'aaaa-1111');
  assert.equal(opened.length, 0, 'the first click inspects, it does not navigate away');

  const card = calls.setEntries.filter((c) => c.sourceId === 'umbra-sar-selected').at(-1);
  assert.equal(card.entries.length, 1);
  assert.match(card.entries[0].title, /SPOTLIGHT/);
  // The card carries provenance an analyst needs, not just a name.
  const details = card.entries[0].details.join(' | ');
  assert.match(details, /Umbra-10/);
  assert.match(details, /RES 15 CM/);
  assert.match(details, /GRAZE 62\.5/);
  assert.match(details, /CC-BY-4\.0/);

  // Second click on the same footprint leaves for the products.
  assert.equal(umbraSar.selectUmbraCollect('aaaa-1111'), true);
  assert.equal(opened.length, 1);
  assert.equal(opened[0][0], 'https://umbra-open-data-catalog.s3.test/?prefix=tasks');
  assert.match(String(opened[0][2]), /noopener/);

  // An unknown id is never consumed.
  assert.equal(umbraSar.selectUmbraCollect('nope'), false);
  umbraSarLayer.disable();
});

test('a selection that falls out of the new result set does not linger', async () => {
  overlayRecorder();
  freshLayer();
  stubFetch({ building: false, indexedAt: 1, total: 1, collects: [collect()] });
  umbraSarLayer.enable();
  await umbraSarLayer.update();
  umbraSar.selectUmbraCollect('aaaa-1111');
  assert.equal(umbraSarLayer.getStats().selectedId, 'aaaa-1111');

  // Camera moves; the previously selected footprint is no longer returned.
  stubFetch({ building: false, indexedAt: 1, total: 1, collects: [collect({ id: 'other' })] });
  await umbraSarLayer.update();
  assert.equal(umbraSarLayer.getStats().selectedId, null);
  umbraSarLayer.disable();
});

test('standing down above the altitude ceiling clears rather than showing stale coverage', async () => {
  overlayRecorder();
  const viewer = freshLayer();
  stubFetch({ building: false, indexedAt: 1, total: 1, collects: [collect()] });
  umbraSarLayer.enable();
  await umbraSarLayer.update();
  assert.equal(umbraSarLayer.getStats().count, 1);

  // Pull the camera out past the ceiling.
  viewer.camera.positionCartographic.height = 20_000_000;
  await umbraSarLayer.update();
  const stats = umbraSarLayer.getStats();
  assert.equal(stats.count, 0);
  assert.equal(stats.unavailable, true);
  assert.equal(stats.status, 'ZOOM IN');
  const source = viewer._dataSources.find((ds) => ds.name === 'Umbra SAR coverage');
  assert.equal(source.entities.values.length, 0, 'stale footprints are removed');
  umbraSarLayer.disable();
});

test('a still-building index reports INDEXING instead of an empty archive', async () => {
  overlayRecorder();
  freshLayer();
  stubFetch({ building: true, indexedAt: null, total: 0, collects: [] });
  umbraSarLayer.enable();
  await umbraSarLayer.update();
  const stats = umbraSarLayer.getStats();
  assert.equal(stats.status, 'INDEXING');
  assert.equal(stats.loading, true);
  assert.equal(stats.count, 0);
  umbraSarLayer.disable();
});

test('an upstream failure surfaces as an error and keeps the layer intact', async () => {
  overlayRecorder();
  freshLayer();
  globalThis.fetch = async () => ({ ok: false, status: 502, json: async () => ({}) });
  umbraSarLayer.enable();
  assert.equal(await umbraSarLayer.update(), false);
  assert.match(umbraSarLayer.getStats().error, /502/);

  globalThis.fetch = async () => { throw new Error('offline'); };
  assert.equal(await umbraSarLayer.update(), false);
  assert.match(umbraSarLayer.getStats().error, /network/i);
  umbraSarLayer.disable();
});

test('destroy removes the data source from the viewer', async () => {
  overlayRecorder();
  const viewer = freshLayer();
  stubFetch({ building: false, indexedAt: 1, total: 1, collects: [collect()] });
  umbraSarLayer.enable();
  await umbraSarLayer.update();
  assert.equal(viewer._dataSources.length, 1);

  umbraSarLayer.destroy(viewer);
  assert.equal(viewer._dataSources.length, 0, 'the layer let go of its data source');
  assert.equal(umbraSarLayer.getStats().count, 0);
  umbraSar.setUmbraOverlayHost(null);
});
