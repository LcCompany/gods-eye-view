import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_VESSEL_EVENT_TYPES,
  DEFAULT_VESSEL_EVENT_WINDOW,
  GFW_EVENTS_URL,
  MAX_VESSEL_EVENTS,
  VESSEL_EVENT_TYPES,
  VESSEL_EVENT_TYPE_IDS,
  VESSEL_EVENT_WINDOW_IDS,
  buildEventsBody,
  buildEventsQuery,
  decodeVesselEventTypes,
  dedupeVesselEvents,
  encodeVesselEventTypes,
  extractEventRows,
  normalizeVesselEvent,
  normalizeVesselEventTypes,
  resolveEventType,
  sortVesselEvents,
  summarizeVesselEvents,
  vesselEventDurationLabel,
  vesselEventType,
  vesselEventWindowDays,
} from './fishingWatchCatalog.js';

const NOW = Date.UTC(2026, 7, 26, 12, 0, 0);
const BOX = { west: -10, south: 40, east: 5, north: 55 };

/** A row in the shape GFW's v3 response documents. */
function eventRow(overrides = {}) {
  return {
    id: 'a6e00481737d3e2c9903e1f565c51143',
    type: 'loitering',
    // Coordinates arrive as STRINGS in the documented response.
    position: { lat: '43.5', lon: '-3.2' },
    start: '2026-08-02T23:50:00.000Z',
    end: '2026-08-04T02:20:00.000Z',
    vessel: {
      flag: 'ESP', id: 'v1', name: 'Don tito', ssvid: '123456789', type: 'CARRIER',
    },
    ...overrides,
  };
}

test('event registry is unique, dark-first by default, and fully described', () => {
  assert.deepEqual(VESSEL_EVENT_TYPE_IDS, ['gap', 'encounter', 'loitering', 'fishing', 'port_visit']);
  for (const type of VESSEL_EVENT_TYPES) {
    assert.match(type.dataset, /^public-global-.+:latest$/, type.id);
    assert.match(type.color, /^#[0-9a-f]{6}$/i, type.id);
    assert.ok(type.blurb.length > 0, type.id);
  }
  // A dark vessel is the reason to open this layer.
  assert.equal(DEFAULT_VESSEL_EVENT_TYPES[0], 'gap');
  assert.equal(vesselEventType('GAP').id, 'gap');
  assert.equal(vesselEventType('nope'), null);
  assert.equal(GFW_EVENTS_URL, 'https://gateway.api.globalfishingwatch.org/v3/events');
});

test('windows resolve to day counts', () => {
  assert.deepEqual(VESSEL_EVENT_WINDOW_IDS, ['7d', '30d', '90d', '1y']);
  assert.equal(vesselEventWindowDays('30d'), 30);
  assert.equal(vesselEventWindowDays('1y'), 365);
  assert.equal(vesselEventWindowDays('nope'), null);
  assert.ok(VESSEL_EVENT_WINDOW_IDS.includes(DEFAULT_VESSEL_EVENT_WINDOW));
});

test('type selections canonicalize to registry order and refuse empty', () => {
  assert.equal(normalizeVesselEventTypes(['fishing', 'gap']), 'gap,fishing');
  assert.equal(normalizeVesselEventTypes('LOITERING, gap'), 'gap,loitering');
  // "No types" and "layer off" are the same picture; the codec refuses it.
  assert.equal(normalizeVesselEventTypes([]), null);
  assert.equal(normalizeVesselEventTypes('nonesuch'), null);
  assert.equal(normalizeVesselEventTypes(null), null);
});

test('type selections survive a share-link round trip', () => {
  for (const selection of ['gap', 'gap,encounter', 'gap,encounter,loitering,fishing,port_visit']) {
    assert.equal(decodeVesselEventTypes(encodeVesselEventTypes(selection)), selection, selection);
  }
  assert.equal(encodeVesselEventTypes('gap,fishing'), 'gf');
  // A malformed token rejects wholesale rather than being silently shortened.
  assert.equal(decodeVesselEventTypes('gz'), null);
  assert.equal(decodeVesselEventTypes('gg'), null);
  assert.equal(decodeVesselEventTypes(''), null);
  assert.equal(decodeVesselEventTypes('gelfpx'), null);
});

test('the POST body carries the datasets and a closed GeoJSON ring', () => {
  const body = buildEventsBody({ types: ['gap', 'fishing'], box: BOX });
  assert.deepEqual(body.datasets, [
    'public-global-gaps-events:latest',
    'public-global-fishing-events:latest',
  ]);
  assert.equal(body.geometry.type, 'Polygon');
  const ring = body.geometry.coordinates[0];
  // GeoJSON requires the ring be closed explicitly.
  assert.equal(ring.length, 5);
  assert.deepEqual(ring[0], ring[4]);
  // Positions are [lon, lat], the GeoJSON order — not lat/lon.
  assert.deepEqual(ring[0], [-10, 40]);
  assert.deepEqual(ring[2], [5, 55]);
});

test('an unusable query builds no request at all', () => {
  assert.equal(buildEventsBody({ types: [], box: BOX }), null);
  assert.equal(buildEventsBody({ types: ['nonesuch'], box: BOX }), null);
  assert.equal(buildEventsBody({ types: ['gap'], box: null }), null);
  assert.equal(buildEventsBody({ types: ['gap'], box: { ...BOX, west: null } }), null);
  // An inverted box would ask for the complement of what is on screen.
  assert.equal(buildEventsBody({ types: ['gap'], box: { ...BOX, south: 60 } }), null);
  assert.equal(buildEventsBody(), null);
});

test('pagination and the date filter travel in the query string', () => {
  const params = buildEventsQuery({ windowId: '30d', nowMs: NOW });
  assert.equal(params.get('offset'), '0');
  assert.equal(params.get('end-date'), '2026-08-26');
  assert.equal(params.get('start-date'), '2026-07-27');
  assert.equal(Number(params.get('limit')), MAX_VESSEL_EVENTS);

  assert.equal(Number(buildEventsQuery({ windowId: '7d', nowMs: NOW, limit: 10 }).get('limit')), 10);
  assert.equal(
    Number(buildEventsQuery({ windowId: '7d', nowMs: NOW, limit: 99_999 }).get('limit')),
    MAX_VESSEL_EVENTS,
    'capped',
  );
  assert.equal(buildEventsQuery({ windowId: 'nope', nowMs: NOW }), null);
  assert.equal(buildEventsQuery({ windowId: '7d', nowMs: NaN }), null);
});

test('event types resolve across GFW spelling variants', () => {
  assert.equal(resolveEventType({ type: 'LOITERING' }), 'loitering');
  assert.equal(resolveEventType({ type: 'port-visit' }), 'port_visit');
  // GFW documents its enums as uppercase and spells port visits inconsistently
  // across surfaces, so every case-and-separator variant is accepted rather
  // than silently dropping the type.
  assert.equal(resolveEventType({ type: 'portVisit' }), 'port_visit');
  assert.equal(resolveEventType({ type: 'PORT_VISIT' }), 'port_visit');
  assert.equal(resolveEventType({ type: 'ais_off' }), 'gap');
  assert.equal(resolveEventType({ type: 'gaps' }), 'gap');
  // Falling back to the dataset keeps a row usable when `type` is absent.
  assert.equal(
    resolveEventType({ dataset: 'public-global-encounters-events:latest' }),
    'encounter',
  );
  assert.equal(resolveEventType({ type: 'unknown-thing' }), null);
  assert.equal(resolveEventType(null), null);
});

test('a documented row normalizes, with string coordinates parsed', () => {
  const event = normalizeVesselEvent(eventRow());
  assert.equal(event.id, 'a6e00481737d3e2c9903e1f565c51143');
  assert.equal(event.type, 'loitering');
  assert.equal(event.lat, 43.5);
  assert.equal(event.lon, -3.2);
  assert.equal(event.vesselName, 'Don tito');
  assert.equal(event.vesselFlag, 'ESP');
  assert.equal(event.ssvid, '123456789');
  assert.equal(event.startMs, Date.parse('2026-08-02T23:50:00Z'));
  assert.equal(event.durationMs, Date.parse('2026-08-04T02:20:00Z') - event.startMs);
});

test('impossible coordinates are refused, because the vendor example has one', () => {
  // GFW's own published response example carries "lat": "125.2089" — a latitude
  // that cannot exist. Trusting the contract here would put markers in orbit.
  assert.equal(normalizeVesselEvent(eventRow({ position: { lat: '125.2089', lon: '12.14587' } })), null);
  assert.equal(normalizeVesselEvent(eventRow({ position: { lat: '43', lon: '400' } })), null);
  assert.equal(normalizeVesselEvent(eventRow({ position: { lat: null, lon: '3' } })), null);
  assert.equal(normalizeVesselEvent(eventRow({ position: {} })), null);
  assert.equal(normalizeVesselEvent(eventRow({ position: null })), null);
  // Boundaries are legal.
  assert.ok(normalizeVesselEvent(eventRow({ position: { lat: '90', lon: '180' } })));
  assert.ok(normalizeVesselEvent(eventRow({ position: { lat: '-90', lon: '-180' } })));
});

test('structurally unusable rows are dropped rather than half-rendered', () => {
  assert.equal(normalizeVesselEvent(null), null);
  assert.equal(normalizeVesselEvent(eventRow({ id: '' })), null);
  assert.equal(normalizeVesselEvent(eventRow({ type: 'nonsense', dataset: undefined })), null);
});

test('a missing or inverted timespan yields no duration rather than a wrong one', () => {
  const noEnd = normalizeVesselEvent(eventRow({ end: null }));
  assert.equal(noEnd.endMs, null);
  assert.equal(noEnd.durationMs, null);

  const inverted = normalizeVesselEvent(eventRow({
    start: '2026-08-04T00:00:00Z', end: '2026-08-02T00:00:00Z',
  }));
  assert.equal(inverted.durationMs, null, 'the fields disagree; report nothing');

  const undated = normalizeVesselEvent(eventRow({ start: 'nope', end: 'nope' }));
  assert.equal(undated.startMs, null);
  assert.equal(undated.durationMs, null);
});

test('an unnamed vessel is null, not an empty string', () => {
  const anonymous = normalizeVesselEvent(eventRow({ vessel: { name: '  ', flag: '' } }));
  assert.equal(anonymous.vesselName, null);
  assert.equal(anonymous.vesselFlag, null);
  const missing = normalizeVesselEvent(eventRow({ vessel: undefined }));
  assert.equal(missing.vesselName, null);
  assert.equal(missing.ssvid, null);
});

test('rows are read from the v3 entries envelope', () => {
  assert.deepEqual(extractEventRows({ entries: [1, 2] }), [1, 2]);
  assert.deepEqual(extractEventRows({ entries: null }), []);
  assert.deepEqual(extractEventRows({}), []);
  assert.deepEqual(extractEventRows(null), []);
});

test('dedupe is required because GFW returns an encounter once per vessel', () => {
  const events = [
    { id: 'enc1', type: 'encounter', startMs: 100 },
    { id: 'enc1', type: 'encounter', startMs: 100 },
    { id: 'gap1', type: 'gap', startMs: 200 },
    null,
  ];
  const deduped = dedupeVesselEvents(events);
  // Without this, every encounter stacks two markers on one spot and counts twice.
  assert.deepEqual(deduped.map((e) => e.id), ['enc1', 'gap1']);
  assert.deepEqual(dedupeVesselEvents(null), []);
});

test('sorting is newest first with a stable tie-break', () => {
  const sorted = sortVesselEvents([
    { id: 'b', startMs: 100 },
    { id: 'c', startMs: 300 },
    { id: 'a', startMs: 300 },
    { id: 'z', startMs: null },
  ]);
  assert.deepEqual(sorted.map((e) => e.id), ['a', 'c', 'b', 'z']);
  assert.deepEqual(sortVesselEvents(null), []);
});

test('duration labels degrade honestly', () => {
  assert.equal(vesselEventDurationLabel(45 * 60_000), '45M');
  assert.equal(vesselEventDurationLabel(5 * 3600_000), '5H');
  assert.equal(vesselEventDurationLabel(5 * 24 * 3600_000), '5D');
  assert.equal(vesselEventDurationLabel(null), '—');
  assert.equal(vesselEventDurationLabel(-1), '—');
  assert.equal(vesselEventDurationLabel('x'), '—');
});

test('summary counts by type in registry order', () => {
  const summary = summarizeVesselEvents([
    { id: '1', type: 'fishing', startMs: 100 },
    { id: '2', type: 'gap', startMs: 300 },
    { id: '3', type: 'gap', startMs: 200 },
  ]);
  assert.equal(summary.count, 3);
  assert.equal(summary.newestMs, 300);
  // Registry order puts gaps first, which is also how the layer reads.
  assert.deepEqual(summary.types.map((t) => [t.id, t.count]), [['gap', 2], ['fishing', 1]]);

  const empty = summarizeVesselEvents([]);
  assert.equal(empty.count, 0);
  assert.equal(empty.newestMs, null);
  assert.deepEqual(empty.types, []);
});
