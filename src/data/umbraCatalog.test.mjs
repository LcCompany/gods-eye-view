import assert from 'node:assert/strict';
import test from 'node:test';

import {
  UMBRA_BUCKET_URL,
  bboxCenter,
  bboxCrossesAntimeridian,
  bestResolutionM,
  collectIntersectsBox,
  normalizeUmbraItem,
  polygonRing,
  resolutionBand,
  resolveStacHref,
  selectUmbraCollects,
  stacLinks,
  summarizeUmbraIndex,
  umbraTaskUrl,
} from './umbraCatalog.js';

const BASE = 'https://s3.us-west-2.amazonaws.com/umbra-open-data-catalog/stac/2025/catalog.json';

/** A trimmed copy of a real catalogue item (2025-06-22, Umbra-10). */
function stacItem(overrides = {}) {
  return {
    type: 'Feature',
    id: '01e9fe39-3a6e-4458-a5d1-cf92eb21b961',
    bbox: [159.2149934182245, -31.78504450706014, 159.28836844749324, -31.7223483461184],
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [159.2149934182245, -31.7223483461184],
        [159.28836844749324, -31.7223483461184],
        [159.28836844749324, -31.78504450706014],
        [159.2149934182245, -31.78504450706014],
        [159.2149934182245, -31.7223483461184],
      ]],
    },
    properties: {
      datetime: '2025-06-22T23:57:59.600000Z',
      platform: 'Umbra-10',
      constellation: 'umbra',
      license: 'CC-BY-4.0',
      'sar:instrument_mode': 'SPOTLIGHT',
      'sar:product_type': 'GEC',
      'sar:resolution_range': 0.500000007022783,
      'sar:resolution_azimuth': 0.61,
      'sar:polarizations': ['HH'],
      'sat:orbit_state': 'descending',
      'view:incidence_angle': 22.937992631533334,
      'umbra:grazing_angle_degrees': 67.06200736846667,
      'umbra:task_id': '3e56976b-fa2b-4035-bb71-385efde84c4a',
      'umbra:collect_id': '99e75722-4338-484c-a245-1409b6b1b7d1',
      ...overrides.properties,
    },
    ...overrides,
  };
}

test('relative stac hrefs resolve against the document they came from', () => {
  assert.equal(
    resolveStacHref(BASE, './2025-06/catalog.json'),
    'https://s3.us-west-2.amazonaws.com/umbra-open-data-catalog/stac/2025/2025-06/catalog.json',
  );
  assert.equal(resolveStacHref(BASE, 'https://elsewhere.test/a.json'), 'https://elsewhere.test/a.json');
  assert.equal(resolveStacHref(BASE, ''), null);
  assert.equal(resolveStacHref(BASE, null), null);
  // The crawler runs server-side; a non-http scheme is never followed.
  assert.equal(resolveStacHref(BASE, 'file:///etc/passwd'), null);
  assert.equal(resolveStacHref(BASE, 'javascript:alert(1)'), null);
});

test('stac links split children from items and ignore other rels', () => {
  const { children, items } = stacLinks(BASE, {
    links: [
      { rel: 'root', href: './catalog.json' },
      { rel: 'parent', href: '../catalog.json' },
      { rel: 'child', href: './2025-06/catalog.json' },
      { rel: 'item', href: './x/x.json' },
      { rel: 'child', href: 'file:///nope' },
      { rel: 'self', href: './catalog.json' },
    ],
  });
  assert.equal(children.length, 1);
  assert.equal(items.length, 1);
  assert.ok(children[0].endsWith('/2025/2025-06/catalog.json'));
  assert.deepEqual(stacLinks(BASE, {}), { children: [], items: [] });
  assert.deepEqual(stacLinks(BASE, null), { children: [], items: [] });
});

test('polygon ring is flattened and the closing vertex dropped', () => {
  const ring = polygonRing(stacItem().geometry);
  // 5 positions in, closing vertex removed, 4 remain as 8 numbers.
  assert.equal(ring.length, 8);
  assert.equal(ring[0], 159.2149934182245);
  assert.equal(ring[1], -31.7223483461184);
  // First and last must not be the same point any more.
  assert.notEqual(`${ring[0]},${ring[1]}`, `${ring[6]},${ring[7]}`);
});

test('unusable geometry yields an empty ring rather than a broken polygon', () => {
  assert.deepEqual(polygonRing(null), []);
  assert.deepEqual(polygonRing({ type: 'Point', coordinates: [1, 2] }), []);
  assert.deepEqual(polygonRing({ type: 'Polygon', coordinates: [[[1, 2], [3, 4]]] }), []);
  assert.deepEqual(
    polygonRing({ type: 'Polygon', coordinates: [[[1, 2], [3, 'x'], [5, 6], [1, 2]]] }),
    [],
  );
  assert.deepEqual(
    polygonRing({ type: 'Polygon', coordinates: [[[1, 200], [3, 4], [5, 6], [1, 200]]] }),
    [],
    'out-of-range latitude rejects the whole ring',
  );
});

test('bbox centre is the midpoint for an ordinary box', () => {
  const center = bboxCenter([159.2, -31.8, 159.3, -31.7]);
  assert.ok(Math.abs(center.lon - 159.25) < 1e-9);
  assert.ok(Math.abs(center.lat - -31.75) < 1e-9);
});

test('bbox centre walks the seam instead of landing on the far side of the planet', () => {
  // A footprint straddling the dateline is written west > east.
  const center = bboxCenter([179.5, -1, -179.5, 1]);
  assert.equal(bboxCrossesAntimeridian([179.5, -1, -179.5, 1]), true);
  // Naive averaging would give 0 (the Gulf of Guinea); the seam-aware answer
  // is 180, which is where the capture actually is.
  assert.ok(Math.abs(Math.abs(center.lon) - 180) < 1e-9, `got ${center.lon}`);
  assert.equal(center.lat, 0);
  assert.equal(bboxCrossesAntimeridian([1, 2, 3, 4]), false);
});

test('bbox centre rejects malformed and inverted boxes', () => {
  assert.equal(bboxCenter(null), null);
  assert.equal(bboxCenter([1, 2, 3]), null);
  assert.equal(bboxCenter([1, 2, 3, 'x']), null);
  assert.equal(bboxCenter([1, 50, 3, 10]), null, 'south above north');
  assert.equal(bboxCenter([1, -100, 3, 10]), null, 'latitude out of range');
});

test('best resolution takes the smallest reported figure', () => {
  assert.equal(bestResolutionM({
    'sar:resolution_range': 0.5,
    'sar:resolution_azimuth': 0.61,
    'umbra:best_resolution_range_meters': 0.16,
  }), 0.16);
  assert.equal(bestResolutionM({ 'sar:resolution_azimuth': 0.61 }), 0.61);
  assert.equal(bestResolutionM({}), null);
  assert.equal(bestResolutionM({ 'sar:resolution_range': 0 }), null, 'zero is not a resolution');
  assert.equal(bestResolutionM({ 'sar:resolution_range': -1 }), null);
  assert.equal(bestResolutionM(null), null);
});

test('task url points at the verified product prefix and refuses junk ids', () => {
  const url = umbraTaskUrl('3e56976b-fa2b-4035-bb71-385efde84c4a');
  assert.ok(url.startsWith(UMBRA_BUCKET_URL));
  assert.ok(url.includes(encodeURIComponent('sar-data/tasks/3e56976b-fa2b-4035-bb71-385efde84c4a/')));
  assert.equal(umbraTaskUrl(null), null);
  assert.equal(umbraTaskUrl(''), null);
  // Never interpolate arbitrary text into a URL.
  assert.equal(umbraTaskUrl('../../etc/passwd'), null);
  assert.equal(umbraTaskUrl('a b'), null);
});

test('a real catalogue item normalizes into a collect record', () => {
  const collect = normalizeUmbraItem(stacItem(), `${BASE}#item`);
  assert.equal(collect.id, '01e9fe39-3a6e-4458-a5d1-cf92eb21b961');
  assert.equal(collect.platform, 'Umbra-10');
  assert.equal(collect.mode, 'SPOTLIGHT');
  assert.equal(collect.productType, 'GEC');
  assert.equal(collect.orbitState, 'descending');
  assert.deepEqual(collect.polarizations, ['HH']);
  assert.equal(collect.license, 'CC-BY-4.0');
  assert.equal(collect.timeMs, Date.parse('2025-06-22T23:57:59.600Z'));
  assert.ok(Math.abs(collect.resolutionM - 0.5) < 1e-6);
  assert.ok(Math.abs(collect.lat - -31.7537) < 0.01);
  assert.equal(collect.ring.length, 8);
  assert.ok(collect.taskUrl.includes('sar-data%2Ftasks'));
  assert.equal(collect.taskId, '3e56976b-fa2b-4035-bb71-385efde84c4a');
});

test('license is carried from the item, not assumed', () => {
  const relicensed = normalizeUmbraItem(
    stacItem({ properties: { license: 'CC-BY-NC-4.0' } }),
    BASE,
  );
  assert.equal(relicensed.license, 'CC-BY-NC-4.0');
  // Absent, it falls back to the program's stated license rather than null.
  const bare = stacItem();
  delete bare.properties.license;
  assert.equal(normalizeUmbraItem(bare, BASE).license, 'CC-BY-4.0');
});

test('items without usable geometry are dropped, not rendered at 0/0', () => {
  assert.equal(normalizeUmbraItem(null, BASE), null);
  assert.equal(normalizeUmbraItem({ type: 'Catalog', id: 'x' }, BASE), null);
  const noBbox = stacItem();
  delete noBbox.bbox;
  assert.equal(normalizeUmbraItem(noBbox, BASE), null);
  const noGeom = stacItem();
  noGeom.geometry = null;
  assert.equal(normalizeUmbraItem(noGeom, BASE), null);
});

test('a missing timestamp survives as null rather than becoming now', () => {
  const undated = stacItem();
  delete undated.properties.datetime;
  delete undated.properties.start_datetime;
  assert.equal(normalizeUmbraItem(undated, BASE).timeMs, null);
  // start_datetime is accepted as the fallback instant.
  const ranged = stacItem();
  delete ranged.properties.datetime;
  ranged.properties.start_datetime = '2025-01-02T03:04:05Z';
  assert.equal(normalizeUmbraItem(ranged, BASE).timeMs, Date.parse('2025-01-02T03:04:05Z'));
});

function collect(overrides = {}) {
  return {
    id: 'a', bbox: [10, 10, 11, 11], timeMs: 1_000, ring: [], lat: 10.5, lon: 10.5, ...overrides,
  };
}

test('box intersection is rectangle overlap on the footprint', () => {
  const box = { west: 0, south: 0, east: 20, north: 20 };
  assert.equal(collectIntersectsBox(collect(), box), true);
  assert.equal(collectIntersectsBox(collect({ bbox: [30, 30, 31, 31] }), box), false);
  // Touching edges counts as overlap.
  assert.equal(collectIntersectsBox(collect({ bbox: [20, 20, 21, 21] }), box), true);
  assert.equal(collectIntersectsBox({ bbox: null }, box), false);
});

test('a dateline footprint is not treated as wrapping the whole planet', () => {
  const straddler = collect({ bbox: [179, -1, -179, 1] });
  // Near the seam on either side: hit.
  assert.equal(collectIntersectsBox(straddler, { west: 179.5, south: -2, east: 179.9, north: 2 }), true);
  assert.equal(collectIntersectsBox(straddler, { west: -179.9, south: -2, east: -179.5, north: 2 }), true);
  // Halfway round the world: miss. A naive west<=east test would say hit.
  assert.equal(collectIntersectsBox(straddler, { west: -10, south: -2, east: 10, north: 2 }), false);
});

test('a query box across the dateline matches footprints on both sides', () => {
  const box = { west: 179, south: -2, east: -179, north: 2 };
  assert.equal(collectIntersectsBox(collect({ bbox: [179.2, -1, 179.4, 1] }), box), true);
  assert.equal(collectIntersectsBox(collect({ bbox: [-179.4, -1, -179.2, 1] }), box), true);
  assert.equal(collectIntersectsBox(collect({ bbox: [0, -1, 1, 1] }), box), false);
});

test('selection filters by box and time, newest first with a stable tie-break', () => {
  const index = [
    collect({ id: 'old', timeMs: 100 }),
    collect({ id: 'new', timeMs: 300 }),
    collect({ id: 'mid', timeMs: 200 }),
    collect({ id: 'far', timeMs: 400, bbox: [80, 80, 81, 81] }),
    collect({ id: 'undated', timeMs: null }),
  ];
  const box = { west: 0, south: 0, east: 20, north: 20 };

  const all = selectUmbraCollects(index, box);
  assert.deepEqual(all.map((c) => c.id), ['new', 'mid', 'old', 'undated']);

  const recent = selectUmbraCollects(index, { ...box, sinceMs: 200 });
  assert.deepEqual(recent.map((c) => c.id), ['new', 'mid'], 'undated cannot satisfy a time floor');

  assert.equal(selectUmbraCollects(index, { ...box, limit: 2 }).length, 2);
  assert.deepEqual(selectUmbraCollects(null, box), []);

  // Equal timestamps order by id, so repeated polls render the same set.
  const tied = selectUmbraCollects(
    [collect({ id: 'b', timeMs: 5 }), collect({ id: 'a', timeMs: 5 })],
    box,
  );
  assert.deepEqual(tied.map((c) => c.id), ['a', 'b']);
});

test('an absent query box defaults to the whole world', () => {
  const index = [collect({ id: 'x', bbox: [-179, -89, -178, -88] })];
  assert.equal(selectUmbraCollects(index, {}).length, 1);
});

test('index summary reports coverage, platforms, and span', () => {
  const summary = summarizeUmbraIndex([
    collect({ platform: 'Umbra-10', timeMs: 300 }),
    collect({ platform: 'Umbra-05', timeMs: 100 }),
    collect({ platform: 'Umbra-10', timeMs: 200 }),
    collect({ platform: null, timeMs: null }),
  ]);
  assert.equal(summary.count, 4);
  assert.deepEqual(summary.platforms, ['Umbra-05', 'Umbra-10']);
  assert.equal(summary.newestMs, 300);
  assert.equal(summary.oldestMs, 100);
  assert.deepEqual(summarizeUmbraIndex([]), {
    count: 0, platforms: [], newestMs: null, oldestMs: null,
  });
});

test('a not-reported number stays null instead of collapsing to zero', () => {
  // Number(null) === 0 and Number('') === 0, so an unreported angle would
  // otherwise render as a confident 0 degrees — a look along the horizon.
  const bare = stacItem();
  bare.properties['umbra:grazing_angle_degrees'] = null;
  bare.properties['view:incidence_angle'] = '';
  const collectRecord = normalizeUmbraItem(bare, BASE);
  assert.equal(collectRecord.grazingDeg, null);
  assert.equal(collectRecord.incidenceDeg, null);
  // A genuine zero survives.
  const zeroed = stacItem();
  zeroed.properties['umbra:grazing_angle_degrees'] = 0;
  assert.equal(normalizeUmbraItem(zeroed, BASE).grazingDeg, 0);
  // And a null bbox member rejects the item rather than placing it at 0/0.
  const holed = stacItem();
  holed.bbox = [159.2, null, 159.3, -31.7];
  assert.equal(normalizeUmbraItem(holed, BASE), null);
});

test('resolution bands step where interpretation changes', () => {
  assert.equal(resolutionBand(0.16).id, 'fine');
  assert.equal(resolutionBand(0.25).id, 'fine');
  assert.equal(resolutionBand(0.5).id, 'high');
  assert.equal(resolutionBand(1).id, 'medium');
  assert.equal(resolutionBand(3).id, 'coarse');
  assert.equal(resolutionBand(null).id, 'unknown');
  assert.equal(resolutionBand('x').id, 'unknown');
  for (const value of [0.16, 0.5, 1, 3, null]) {
    assert.match(resolutionBand(value).color, /^#[0-9a-f]{6}$/i);
  }
});
