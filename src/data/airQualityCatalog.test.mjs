import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AIR_POLLUTANTS,
  AIR_POLLUTANT_IDS,
  DEFAULT_AIR_POLLUTANT,
  airPollutant,
  airQualityBand,
  buildMeasurementsUrl,
  buildStationDetailUrl,
  buildStationListUrl,
  extractStationNumbers,
  joinAirObservations,
  latestReadingByStation,
  normalizeAirPollutant,
  normalizeAirReading,
  normalizeAirStation,
  paginationPages,
  summarizeAirObservations,
} from './airQualityCatalog.js';

const NOW = Date.UTC(2026, 7, 25, 23, 0, 0);

/** A trimmed copy of a real `/stations/{id}` response. */
function stationPayload(overrides = {}) {
  return {
    data: {
      type: 'Traffic',
      components: ['PM25', 'NO2', 'PM10'],
      geometry: { type: 'point', coordinates: [5.857777, 51.841372] },
      municipality: 'Nijmegen',
      location: 'Nijmegen-Graafseweg',
      organisation: 'RIVM',
      ...overrides,
    },
  };
}

test('pollutant registry is unique, defaulted, and carries a cited guideline', () => {
  assert.deepEqual(AIR_POLLUTANT_IDS, ['NO2', 'PM25', 'PM10', 'O3']);
  assert.ok(AIR_POLLUTANT_IDS.includes(DEFAULT_AIR_POLLUTANT));
  for (const pollutant of AIR_POLLUTANTS) {
    assert.ok(pollutant.guideline > 0, pollutant.id);
    // The band scale is only defensible if the reference is stated.
    assert.match(pollutant.blurb, /WHO 2021/, pollutant.id);
  }
  assert.equal(airPollutant('NO2').guideline, 25);
  assert.equal(airPollutant('nope'), null);
});

test('pollutant ids normalize case-insensitively and reject the unknown', () => {
  assert.equal(normalizeAirPollutant('no2'), 'NO2');
  assert.equal(normalizeAirPollutant(' pm25 '), 'PM25');
  assert.equal(normalizeAirPollutant('SO2'), null);
  assert.equal(normalizeAirPollutant(null), null);
  assert.equal(normalizeAirPollutant(''), null);
});

test('bands are multiples of the pollutant guideline, not absolute numbers', () => {
  // 25 is the NO2 guideline, so the same concentration bands differently
  // against a pollutant with a different guideline.
  assert.equal(airQualityBand(10, 'NO2').id, 'good');
  assert.equal(airQualityBand(20, 'NO2').id, 'fair');
  assert.equal(airQualityBand(40, 'NO2').id, 'poor');
  assert.equal(airQualityBand(80, 'NO2').id, 'bad');
  // 20 µg/m³ is fine for PM10 (guideline 45) but not for PM2.5 (guideline 15).
  assert.equal(airQualityBand(20, 'PM10').id, 'good');
  assert.equal(airQualityBand(20, 'PM25').id, 'poor');
  // Exactly at the guideline is the top of FAIR, not the bottom of POOR.
  assert.equal(airQualityBand(25, 'NO2').id, 'fair');
  assert.ok(Math.abs(airQualityBand(25, 'NO2').ratio - 1) < 1e-9);
});

test('a non-measurement bands as unknown rather than as clean air', () => {
  for (const value of [null, undefined, '', NaN, 'x', -3]) {
    const band = airQualityBand(value, 'NO2');
    assert.equal(band.id, 'unknown', String(value));
    assert.equal(band.ratio, null);
  }
  // A genuine zero is a measurement.
  assert.equal(airQualityBand(0, 'NO2').id, 'good');
  assert.equal(airQualityBand(10, 'nope').id, 'unknown');
});

test('station list and detail urls are built safely', () => {
  assert.match(buildStationListUrl(1), /\/stations\?page=1$/);
  assert.match(buildStationListUrl(4), /page=4$/);
  assert.match(buildStationListUrl(0), /page=1$/, 'floors at page 1');
  assert.match(buildStationListUrl('x'), /page=1$/);

  assert.match(buildStationDetailUrl('NL10741'), /\/stations\/NL10741$/);
  // Never interpolate arbitrary text into an upstream path.
  assert.equal(buildStationDetailUrl('../../secret'), null);
  assert.equal(buildStationDetailUrl('NL 10741'), null);
  assert.equal(buildStationDetailUrl(''), null);
  assert.equal(buildStationDetailUrl(null), null);
});

test('the bulk measurements url carries the pollutant and a bounded window', () => {
  const url = new URL(buildMeasurementsUrl('NO2', NOW, 3));
  assert.equal(url.searchParams.get('formula'), 'NO2');
  assert.equal(url.searchParams.get('page'), '1');
  assert.equal(url.searchParams.get('end'), '2026-08-25T23:00:00Z');
  assert.equal(url.searchParams.get('start'), '2026-08-25T20:00:00Z');
  // Unknown pollutants and bad clocks produce no request at all.
  assert.equal(buildMeasurementsUrl('SO2', NOW), null);
  assert.equal(buildMeasurementsUrl('NO2', NaN), null);
});

test('station details normalize, and coordinate-less stations are dropped', () => {
  const station = normalizeAirStation('NL10741', stationPayload());
  assert.equal(station.id, 'NL10741');
  assert.ok(Math.abs(station.lat - 51.841372) < 1e-9);
  assert.ok(Math.abs(station.lon - 5.857777) < 1e-9);
  assert.equal(station.label, 'Nijmegen-Graafseweg');
  assert.equal(station.municipality, 'Nijmegen');
  // Siting changes what the number means, so it must survive normalization.
  assert.equal(station.kind, 'Traffic');
  assert.deepEqual(station.components, ['PM25', 'NO2', 'PM10']);

  assert.equal(normalizeAirStation('NL1', { data: {} }), null);
  assert.equal(normalizeAirStation('NL1', stationPayload({ geometry: null })), null);
  assert.equal(normalizeAirStation('', stationPayload()), null);
  assert.equal(
    normalizeAirStation('NL1', stationPayload({ geometry: { coordinates: [5, 200] } })),
    null,
    'out-of-range latitude is refused',
  );
});

test('readings normalize and instrument artifacts are discarded', () => {
  const reading = normalizeAirReading({
    station_number: 'NL53020',
    value: 13.1,
    formula: 'NO2',
    timestamp_measured: '2026-08-25T23:00:00+00:00',
  });
  assert.equal(reading.stationId, 'NL53020');
  assert.equal(reading.value, 13.1);
  assert.equal(reading.timeMs, Date.parse('2026-08-25T23:00:00Z'));

  // A negative concentration is an artifact, not clean air.
  assert.equal(normalizeAirReading({ station_number: 'A', value: -1, formula: 'NO2', timestamp_measured: '2026-08-25T23:00:00Z' }), null);
  assert.equal(normalizeAirReading({ station_number: 'A', formula: 'NO2', timestamp_measured: '2026-08-25T23:00:00Z' }), null);
  assert.equal(normalizeAirReading({ station_number: 'A', value: 1, formula: 'NO2', timestamp_measured: 'nope' }), null);
  assert.equal(normalizeAirReading(null), null);
  // Zero is a real reading.
  assert.equal(normalizeAirReading({ station_number: 'A', value: 0, formula: 'NO2', timestamp_measured: '2026-08-25T23:00:00Z' }).value, 0);
});

test('list pagination is read from the payload and floors at one page', () => {
  assert.equal(paginationPages({ pagination: { last_page: 5 } }), 5);
  assert.equal(paginationPages({}), 1);
  assert.equal(paginationPages(null), 1);
  assert.deepEqual(
    extractStationNumbers({ data: [{ number: 'NL1' }, { number: '' }, { nope: 1 }] }),
    ['NL1'],
  );
  assert.deepEqual(extractStationNumbers(null), []);
});

test('only the newest reading in the window counts as current air', () => {
  const latest = latestReadingByStation([
    { stationId: 'A', value: 10, timeMs: 100, formula: 'NO2' },
    { stationId: 'A', value: 30, timeMs: 300, formula: 'NO2' },
    { stationId: 'A', value: 20, timeMs: 200, formula: 'NO2' },
    { stationId: 'B', value: 5, timeMs: 150, formula: 'NO2' },
    null,
  ]);
  assert.equal(latest.size, 2);
  assert.equal(latest.get('A').value, 30, 'newest wins regardless of input order');
  assert.equal(latest.get('B').value, 5);
  assert.equal(latestReadingByStation(null).size, 0);
});

function station(overrides = {}) {
  return {
    id: 'NL1', lat: 52, lon: 5, label: 'Somewhere', municipality: 'Town',
    kind: 'Traffic', components: ['NO2'], ...overrides,
  };
}

test('joining omits stations with nothing to report, worst first', () => {
  const stations = [
    station({ id: 'NL1' }),
    station({ id: 'NL2' }),
    station({ id: 'NL3' }),
  ];
  const readings = [
    { stationId: 'NL1', value: 10, timeMs: 100, formula: 'NO2' },
    { stationId: 'NL2', value: 60, timeMs: 100, formula: 'NO2' },
  ];
  const joined = joinAirObservations(stations, readings, 'NO2');
  // NL3 is offline; an offline instrument has not measured clean air, so it
  // does not appear at all.
  assert.deepEqual(joined.map((o) => o.id), ['NL2', 'NL1']);
  assert.equal(joined[0].band, 'bad');
  assert.equal(joined[1].band, 'good');
  assert.equal(joined[0].pollutant, 'NO2');
  assert.ok(joined[0].color.startsWith('#'));
  // Siting is carried onto the observation for interpretation.
  assert.equal(joined[0].kind, 'Traffic');
});

test('equal readings order by station id so polls do not reshuffle', () => {
  const joined = joinAirObservations(
    [station({ id: 'NLb' }), station({ id: 'NLa' })],
    [
      { stationId: 'NLb', value: 20, timeMs: 100, formula: 'NO2' },
      { stationId: 'NLa', value: 20, timeMs: 100, formula: 'NO2' },
    ],
    'NO2',
  );
  assert.deepEqual(joined.map((o) => o.id), ['NLa', 'NLb']);
  assert.deepEqual(joinAirObservations(null, [], 'NO2'), []);
});

test('summary counts bands and names the worst station', () => {
  const joined = joinAirObservations(
    [station({ id: 'NL1' }), station({ id: 'NL2', label: 'Bad Street' })],
    [
      { stationId: 'NL1', value: 5, timeMs: 100, formula: 'NO2' },
      { stationId: 'NL2', value: 70, timeMs: 200, formula: 'NO2' },
    ],
    'NO2',
  );
  const summary = summarizeAirObservations(joined);
  assert.equal(summary.count, 2);
  assert.equal(summary.newestMs, 200);
  assert.equal(summary.worst.label, 'Bad Street');
  assert.deepEqual(summary.bands.map((b) => b.id), ['good', 'bad']);
  assert.deepEqual(summary.bands.map((b) => b.count), [1, 1]);

  const empty = summarizeAirObservations([]);
  assert.equal(empty.count, 0);
  assert.equal(empty.worst, null);
  assert.deepEqual(empty.bands, []);
});
