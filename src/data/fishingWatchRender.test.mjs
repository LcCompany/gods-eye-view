/**
 * Behaviour proof for the Vessel Events layer, including its render path.
 *
 * This layer carries more weight than the others because its upstream could
 * NOT be exercised during development — GFW requires a token. So the tests
 * cover the two things that matter most when a contract is unverified: that a
 * missing key is reported rather than drawn as an empty ocean, and that an
 * upstream shape we did not expect surfaces as an error instead of silence.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import * as Cesium from 'cesium';

globalThis.document ??= {
  addEventListener() {}, removeEventListener() {},
  createElement: () => ({ style: {}, addEventListener() {}, removeEventListener() {} }),
  documentElement: { addEventListener() {}, removeEventListener() {} },
};

const gfw = await import('./fishingWatch.js');
const fishingWatchLayer = gfw.default;

const noopListeners = { addEventListener() {}, removeEventListener() {} };

function fakeViewer({ height = 1_000_000, rect = [-10, 40, 5, 55] } = {}) {
  const primitives = [];
  return {
    _primitives: primitives,
    camera: {
      percentageChanged: 1,
      positionCartographic: { height },
      changed: noopListeners,
      computeViewRectangle: () => Cesium.Rectangle.fromDegrees(...rect),
    },
    scene: {
      canvas: null,
      pick: () => null,
      globe: { ellipsoid: Cesium.Ellipsoid.WGS84 },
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
  gfw.setVesselEventsOverlayHost({
    setEntries: (sourceId, entries, options) => calls.setEntries.push({ sourceId, entries, options }),
    setVisible: (sourceId, visible) => calls.setVisible.push({ sourceId, visible }),
    clearSource: (sourceId) => calls.clearSource.push(sourceId),
  });
  return calls;
}

function event(overrides = {}) {
  return {
    id: 'gap-1',
    type: 'gap',
    lat: 43.5,
    lon: -3.2,
    startMs: Date.UTC(2026, 7, 2, 23, 50),
    endMs: Date.UTC(2026, 7, 4, 2, 20),
    durationMs: 95_400_000,
    vesselName: 'Don tito',
    vesselFlag: 'ESP',
    vesselType: 'CARRIER',
    ssvid: '123456789',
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
    fishingWatchLayer.destroy();
  } catch { /* not initialised */ }
  fishingWatchLayer.setParams({ types: 'gap,encounter', window: '30d' });
  const viewer = fakeViewer(viewerOptions);
  fishingWatchLayer.init(viewer);
  return viewer;
}

test('layer declares the manager contract and names the licence', () => {
  assert.equal(fishingWatchLayer.id, 'vessel-events');
  for (const method of [
    'init', 'enable', 'disable', 'update', 'destroy',
    'getStats', 'getRowControls', 'getParams', 'setParams',
  ]) {
    assert.equal(typeof fishingWatchLayer[method], 'function', method);
  }
  // Non-commercial is not something a user should discover after building on it.
  assert.match(fishingWatchLayer.source, /CC BY-NC/);
});

test('a missing key reports KEY REQUIRED rather than an empty ocean', async () => {
  overlayRecorder();
  freshLayer();
  stubFetch({ hasKey: false, error: null, count: 0, events: [] });
  fishingWatchLayer.enable();
  await fishingWatchLayer.update();

  const stats = fishingWatchLayer.getStats();
  assert.equal(stats.hasKey, false);
  assert.equal(stats.status, 'KEY REQUIRED');
  // "No events here" and "we never asked" must not look the same.
  assert.equal(stats.unavailable, true);
  assert.equal(stats.count, 0);
  assert.equal(stats.error, null, 'no key is a state, not a failure');
  fishingWatchLayer.disable();
});

test('the query carries the view box, window and selected types', async () => {
  overlayRecorder();
  freshLayer({ rect: [-10, 40, 5, 55] });
  const urls = stubFetch({ hasKey: true, events: [] });
  fishingWatchLayer.enable();
  await fishingWatchLayer.update();

  const query = new URL(urls.at(-1), 'http://localhost');
  assert.equal(query.pathname, '/api/vessel-events/events');
  assert.equal(query.searchParams.get('types'), 'gap,encounter');
  assert.equal(query.searchParams.get('window'), '30d');
  assert.ok(Math.abs(Number(query.searchParams.get('west')) + 10) < 0.01);
  assert.ok(Math.abs(Number(query.searchParams.get('north')) - 55) < 0.01);
  fishingWatchLayer.disable();
});

test('a view box across the dateline is clamped, never sent inverted', () => {
  // GeoJSON has no wrap convention: an inverted ring would ask GFW for the
  // complement of what the user is looking at.
  const straddling = fakeViewer({ rect: [170, -10, -170, 10] });
  const box = gfw.vesselEventsViewBox(straddling);
  assert.ok(box.west <= box.east, `${box.west} .. ${box.east}`);
  assert.equal(box.east, 180);

  const ordinary = gfw.vesselEventsViewBox(fakeViewer({ rect: [-10, 40, 5, 55] }));
  assert.ok(Math.abs(ordinary.west + 10) < 0.01);
  assert.equal(gfw.vesselEventsViewBox({}), null);
});

test('events become coloured points with namespaced ids', async () => {
  overlayRecorder();
  const viewer = freshLayer();
  stubFetch({
    hasKey: true,
    upstreamTotal: 9,
    events: [event(), event({ id: 'enc-1', type: 'encounter', lon: -4 })],
  });
  fishingWatchLayer.enable();
  await fishingWatchLayer.update();

  const collection = viewer._primitives[0];
  assert.equal(collection.length, 2);
  assert.ok(String(collection.get(0).id).startsWith('vevent:'));
  assert.notEqual(
    collection.get(0).color.toCssHexString(),
    collection.get(1).color.toCssHexString(),
    'event types must be visually distinct',
  );
  const stats = fishingWatchLayer.getStats();
  assert.equal(stats.count, 2);
  // GFW counts encounters once per vessel, so its total is reported separately
  // rather than passed off as the number of markers drawn.
  assert.equal(stats.upstreamTotal, 9);
  fishingWatchLayer.disable();
});

test('a gap card says the cause is unknown', async () => {
  const calls = overlayRecorder();
  freshLayer();
  stubFetch({ hasKey: true, events: [event()] });
  fishingWatchLayer.enable();
  await fishingWatchLayer.update();

  assert.equal(gfw.selectVesselEvent('gap-1'), true);
  const card = calls.setEntries.filter((c) => c.sourceId === 'vessel-events-selected').at(-1);
  const details = card.entries[0].details.join(' | ');
  assert.match(details, /Don tito/);
  assert.match(details, /MMSI 123456789/);
  assert.match(details, /DURATION 26H/);
  // The caveat rides on the card, not just in the docs.
  assert.match(details, /AIS OFF — CAUSE UNKNOWN/);
  assert.match(details, /CC BY-NC/);

  // A non-gap event carries no such caveat.
  stubFetch({ hasKey: true, events: [event({ id: 'f1', type: 'fishing' })] });
  await fishingWatchLayer.update();
  gfw.selectVesselEvent('f1');
  const fishing = calls.setEntries.filter((c) => c.sourceId === 'vessel-events-selected').at(-1);
  assert.ok(!fishing.entries[0].details.join(' | ').includes('CAUSE UNKNOWN'));
  fishingWatchLayer.disable();
});

test('clicking a selected event clears it, and unknown ids are not consumed', async () => {
  overlayRecorder();
  freshLayer();
  stubFetch({ hasKey: true, events: [event()] });
  fishingWatchLayer.enable();
  await fishingWatchLayer.update();

  gfw.selectVesselEvent('gap-1');
  assert.equal(fishingWatchLayer.getStats().selectedId, 'gap-1');
  gfw.selectVesselEvent('gap-1');
  assert.equal(fishingWatchLayer.getStats().selectedId, null);
  assert.equal(gfw.selectVesselEvent('nope'), false);

  assert.equal(gfw.vesselEventIdFromPick({ id: 'vevent:x' }), 'x');
  assert.equal(gfw.vesselEventIdFromPick({ id: 'air:x' }), null);
  assert.equal(gfw.vesselEventIdFromPick(null), null);
  fishingWatchLayer.disable();
});

test('the last event type cannot be toggled off into a blank layer', async () => {
  overlayRecorder();
  freshLayer();
  stubFetch({ hasKey: true, events: [] });
  fishingWatchLayer.enable();

  fishingWatchLayer.setParams({ types: 'gap' });
  const gap = fishingWatchLayer.getRowControls().chips.find((c) => c.id === 'vevent-type-gap');
  assert.equal(gap.active, true);
  assert.equal(gap.disabled, true);
  assert.equal(gap.params, null, 'a disabled chip carries no params to apply');

  fishingWatchLayer.setParams({ types: 'gap,fishing' });
  const both = fishingWatchLayer.getRowControls().chips.find((c) => c.id === 'vevent-type-gap');
  assert.equal(both.disabled, false);
  assert.deepEqual(both.params, { types: ['fishing'] });

  // Junk never blanks the selection.
  fishingWatchLayer.setParams({ types: ['nonesuch'] });
  assert.equal(fishingWatchLayer.getParams().types, 'gap,fishing');
  fishingWatchLayer.setParams({ window: 'never' });
  assert.equal(fishingWatchLayer.getParams().window, '30d');
  fishingWatchLayer.disable();
});

test('row controls offer windows, types, and a live legend', async () => {
  overlayRecorder();
  freshLayer();
  stubFetch({
    hasKey: true,
    events: [event(), event({ id: 'g2' }), event({ id: 'f1', type: 'fishing' })],
  });
  fishingWatchLayer.enable();
  await fishingWatchLayer.update();

  const { chips, legend } = fishingWatchLayer.getRowControls();
  const windows = chips.filter((c) => c.id.startsWith('vevent-window-'));
  assert.deepEqual(windows.map((c) => c.label), ['7D', '30D', '90D', '1Y']);
  assert.equal(windows.filter((c) => c.active).length, 1);
  assert.equal(chips.filter((c) => c.id.startsWith('vevent-type-')).length, 5);
  assert.deepEqual(legend.map((l) => [l.label, l.count]), [['DARK', 2], ['FISH', 1]]);
  fishingWatchLayer.disable();
});

test('an upstream error surfaces instead of reading as a quiet ocean', async () => {
  overlayRecorder();
  freshLayer();
  // The proxy reports a contract or auth failure in-band; the layer must show
  // it rather than treating an empty list as a settled answer.
  stubFetch({ hasKey: true, error: 'upstream HTTP 422', count: 0, events: [] });
  fishingWatchLayer.enable();
  await fishingWatchLayer.update();
  assert.match(fishingWatchLayer.getStats().error, /422/);
  assert.equal(fishingWatchLayer.getStats().count, 0);

  globalThis.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
  assert.equal(await fishingWatchLayer.update(), false);
  assert.match(fishingWatchLayer.getStats().error, /500/);

  globalThis.fetch = async () => { throw new Error('offline'); };
  assert.equal(await fishingWatchLayer.update(), false);
  assert.match(fishingWatchLayer.getStats().error, /network/i);
  fishingWatchLayer.disable();
});

test('standing down above the ceiling clears rather than stranding markers', async () => {
  overlayRecorder();
  const viewer = freshLayer();
  stubFetch({ hasKey: true, events: [event()] });
  fishingWatchLayer.enable();
  await fishingWatchLayer.update();
  assert.equal(fishingWatchLayer.getStats().count, 1);

  viewer.camera.positionCartographic.height = 30_000_000;
  await fishingWatchLayer.update();
  const stats = fishingWatchLayer.getStats();
  assert.equal(stats.count, 0);
  assert.equal(stats.status, 'ZOOM IN');
  assert.equal(viewer._primitives[0].length, 0);

  assert.equal(gfw.vesselEventsActiveAtAltitude(7_000_000, false), true);
  assert.equal(gfw.vesselEventsActiveAtAltitude(8_100_000, true), true, 'hysteresis');
  assert.equal(gfw.vesselEventsActiveAtAltitude(8_400_000, true), false);
  fishingWatchLayer.disable();
});

test('analyst records carry the gap caveat in words', async () => {
  overlayRecorder();
  freshLayer();
  stubFetch({ hasKey: true, events: [event(), event({ id: 'f1', type: 'fishing' })] });
  fishingWatchLayer.enable();
  await fishingWatchLayer.update();

  const records = fishingWatchLayer.getAnalystRecords();
  const gap = records.find((r) => r.kind === 'gap');
  // Without this a spoken answer could present an AIS gap as wrongdoing.
  assert.match(gap.note, /not evidence of wrongdoing/i);
  assert.equal(records.find((r) => r.kind === 'fishing').note, null);
  fishingWatchLayer.disable();
  assert.deepEqual(fishingWatchLayer.getAnalystRecords(), []);
});

test('destroy releases the point collection', async () => {
  overlayRecorder();
  const viewer = freshLayer();
  stubFetch({ hasKey: true, events: [event()] });
  fishingWatchLayer.enable();
  await fishingWatchLayer.update();
  assert.equal(viewer._primitives.length, 1);

  fishingWatchLayer.destroy(viewer);
  assert.equal(viewer._primitives.length, 0);
  assert.equal(fishingWatchLayer.getStats().count, 0);
  gfw.setVesselEventsOverlayHost(null);
});
