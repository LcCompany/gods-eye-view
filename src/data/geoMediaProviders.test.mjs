import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_GEO_MEDIA_PROVIDER_SELECTION,
  DEFAULT_GEO_MEDIA_WINDOW,
  GEO_MEDIA_MAX_LIMIT,
  GEO_MEDIA_MAX_RADIUS_KM,
  GEO_MEDIA_MIN_RADIUS_KM,
  GEO_MEDIA_PROVIDERS,
  GEO_MEDIA_WINDOW_IDS,
  LIVE_GEO_MEDIA_PROVIDER_IDS,
  WIKIMEDIA_IMAGEINFO_BATCH_LIMIT,
  WIKIMEDIA_MAX_BOUNDED_PAGES,
  WIKIMEDIA_MIN_PAGES,
  buildFlickrRequestUrl,
  buildMapillaryRequestUrl,
  buildWikimediaRequestUrl,
  decodeGeoMediaProviderSelection,
  dedupeGeoMediaRecords,
  encodeGeoMediaProviderSelection,
  extractGeoMediaRows,
  filterGeoMediaByRadius,
  filterGeoMediaByWindow,
  flickrTimestampMs,
  geoMediaAgeLabel,
  geoMediaBoundingBox,
  geoMediaCacheKey,
  geoMediaDistanceKm,
  geoMediaProvider,
  geoMediaWindowBounds,
  geoMediaWindowMs,
  mergeWikimediaPages,
  normalizeCustomRecord,
  normalizeFlickrRecord,
  normalizeGeoMediaProviderSelection,
  normalizeInstagramRecord,
  normalizeGeoMediaQuery,
  normalizeMapillaryRecord,
  normalizeWikimediaRecord,
  selectGeoMediaThumbnailCohort,
  sortGeoMediaRecords,
  summarizeGeoMediaProviders,
  wikimediaContinuation,
  wikimediaPageBudget,
} from './geoMediaProviders.js';

const NOW = Date.UTC(2026, 7, 25, 12, 0, 0);

function record(overrides = {}) {
  return {
    id: 'flickr:1',
    provider: 'flickr',
    kind: 'photo',
    lat: 30.27,
    lon: -97.74,
    capturedAtMs: NOW - 3600_000,
    title: 'Untitled',
    author: null,
    thumbnailUrl: 'https://example.test/t.jpg',
    pageUrl: 'https://example.test/p',
    license: null,
    ...overrides,
  };
}

test('registry declares unique ids and a live subset', () => {
  const ids = GEO_MEDIA_PROVIDERS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const provider of GEO_MEDIA_PROVIDERS) {
    assert.ok(['live', 'unavailable'].includes(provider.state), provider.id);
    if (provider.state === 'unavailable') {
      assert.equal(typeof provider.reason, 'string', `${provider.id} must explain its absence`);
      assert.ok(provider.reason.length > 0);
    }
  }
  assert.deepEqual(LIVE_GEO_MEDIA_PROVIDER_IDS, ['flickr', 'wikimedia', 'mapillary']);
});

test('walled platforms stay declared but never queried', () => {
  for (const id of ['instagram', 'tiktok', 'x']) {
    const provider = geoMediaProvider(id);
    assert.equal(provider.state, 'unavailable', id);
    assert.ok(!LIVE_GEO_MEDIA_PROVIDER_IDS.includes(id), id);
  }
});

test('window ids resolve to spans, all is unbounded', () => {
  assert.deepEqual(GEO_MEDIA_WINDOW_IDS, ['24h', '7d', '30d', '1y', 'all']);
  assert.equal(geoMediaWindowMs('24h'), 24 * 3600_000);
  assert.equal(geoMediaWindowMs('all'), null);
  assert.equal(geoMediaWindowMs('nope'), null);
  assert.equal(geoMediaWindowBounds('all', NOW).startMs, null);
  assert.equal(geoMediaWindowBounds('7d', NOW).startMs, NOW - 7 * 24 * 3600_000);
});

test('query normalization clamps ranges and rejects unusable coordinates', () => {
  assert.equal(normalizeGeoMediaQuery(null), null);
  assert.equal(normalizeGeoMediaQuery({ lat: 'x', lon: 3 }), null);
  assert.equal(normalizeGeoMediaQuery({ lat: 91, lon: 3 }), null);
  assert.equal(normalizeGeoMediaQuery({ lat: 3, lon: 181 }), null);

  const clampedHigh = normalizeGeoMediaQuery({ lat: 30, lon: -97, radiusKm: 9999 });
  assert.equal(clampedHigh.radiusKm, GEO_MEDIA_MAX_RADIUS_KM);
  const clampedLow = normalizeGeoMediaQuery({ lat: 30, lon: -97, radiusKm: 0.0001 });
  assert.equal(clampedLow.radiusKm, GEO_MEDIA_MIN_RADIUS_KM);

  const defaults = normalizeGeoMediaQuery({ lat: 30, lon: -97 });
  assert.equal(defaults.windowId, DEFAULT_GEO_MEDIA_WINDOW);
  assert.deepEqual(defaults.providers, [...LIVE_GEO_MEDIA_PROVIDER_IDS]);

  const capped = normalizeGeoMediaQuery({ lat: 30, lon: -97, limit: 10_000 });
  assert.equal(capped.limit, GEO_MEDIA_MAX_LIMIT);
});

test('provider list is canonicalized to registry order and filtered to known ids', () => {
  const query = normalizeGeoMediaQuery({
    lat: 30,
    lon: -97,
    providers: 'mapillary, bogus ,flickr',
  });
  assert.deepEqual(query.providers, ['flickr', 'mapillary']);

  const arrayForm = normalizeGeoMediaQuery({
    lat: 30,
    lon: -97,
    providers: ['mapillary', 'flickr'],
  });
  assert.deepEqual(arrayForm.providers, query.providers);
});

test('cache key is stable across caller-order and sub-quantum drift', () => {
  const a = normalizeGeoMediaQuery({ lat: 30.2701, lon: -97.7401, providers: ['flickr', 'wikimedia'] });
  const b = normalizeGeoMediaQuery({ lat: 30.2702, lon: -97.7402, providers: ['wikimedia', 'flickr'] });
  assert.equal(geoMediaCacheKey(a), geoMediaCacheKey(b));

  const far = normalizeGeoMediaQuery({ lat: 31.27, lon: -97.74, providers: ['flickr', 'wikimedia'] });
  assert.notEqual(geoMediaCacheKey(a), geoMediaCacheKey(far));
});

test('bounding box widens with latitude and saturates near the poles', () => {
  const equator = geoMediaBoundingBox(0, 0, 111.32);
  assert.ok(Math.abs(equator.maxLat - 1) < 1e-6);
  assert.ok(Math.abs(equator.maxLon - 1) < 1e-6);

  const high = geoMediaBoundingBox(60, 0, 111.32);
  assert.ok(high.maxLon > 1.9 && high.maxLon < 2.1, `expected ~2°, got ${high.maxLon}`);

  const polar = geoMediaBoundingBox(89.9, 0, 500);
  assert.ok(polar.minLon >= -180 && polar.maxLon <= 180);
  assert.ok(polar.maxLat <= 90 && polar.minLat >= -90);
});

test('distance matches a known separation', () => {
  // Austin, TX → San Antonio, TX is ~118 km.
  const km = geoMediaDistanceKm(30.2672, -97.7431, 29.4241, -98.4936);
  assert.ok(km > 110 && km < 130, `got ${km}`);
  assert.equal(geoMediaDistanceKm(10, 10, 10, 10), 0);
});

test('flickr url carries the place, the window, and the newest-first sort', () => {
  const query = normalizeGeoMediaQuery({ lat: 30.27, lon: -97.74, radiusKm: 40, windowId: '7d' });
  const url = new URL(buildFlickrRequestUrl(query, 'KEY', NOW));
  assert.equal(url.searchParams.get('method'), 'flickr.photos.search');
  assert.equal(url.searchParams.get('api_key'), 'KEY');
  assert.equal(url.searchParams.get('has_geo'), '1');
  assert.equal(url.searchParams.get('media'), 'all');
  assert.equal(url.searchParams.get('sort'), 'date-taken-desc');
  // Flickr's own ceiling is 32 km even though the query asked for 40.
  assert.equal(url.searchParams.get('radius'), '32');
  const min = Number(url.searchParams.get('min_taken_date'));
  assert.equal(min, Math.floor((NOW - 7 * 24 * 3600_000) / 1000));
});

test('flickr url omits the lower bound on the unbounded window', () => {
  const query = normalizeGeoMediaQuery({ lat: 30, lon: -97, windowId: 'all' });
  const url = new URL(buildFlickrRequestUrl(query, 'KEY', NOW));
  assert.equal(url.searchParams.get('min_taken_date'), null);
  assert.ok(url.searchParams.get('max_taken_date'));
});

test('wikimedia url is keyless, file-namespaced, and radius-capped at 10 km', () => {
  const query = normalizeGeoMediaQuery({ lat: 30.27, lon: -97.74, radiusKm: 45, windowId: 'all' });
  const url = new URL(buildWikimediaRequestUrl(query));
  assert.equal(url.searchParams.get('generator'), 'geosearch');
  assert.equal(url.searchParams.get('ggsnamespace'), '6');
  assert.equal(url.searchParams.get('ggsradius'), '10000');
  assert.equal(url.searchParams.get('ggscoord'), '30.27|-97.74');
  assert.equal(url.searchParams.get('api_key'), null);
});

test('wikimedia generator is pinned to the imageinfo batch limit', () => {
  // Asking the generator for more does NOT fail — it returns pages with no
  // imageinfo, which are unusable. Extra candidates come from `continue`.
  const query = normalizeGeoMediaQuery({ lat: 30.27, lon: -97.74, limit: 200, windowId: '7d' });
  assert.equal(
    new URL(buildWikimediaRequestUrl(query)).searchParams.get('ggslimit'),
    String(WIKIMEDIA_IMAGEINFO_BATCH_LIMIT),
  );
  const small = normalizeGeoMediaQuery({ lat: 30.27, lon: -97.74, limit: 20, windowId: 'all' });
  assert.equal(new URL(buildWikimediaRequestUrl(small)).searchParams.get('ggslimit'), '20');
});

test('wikimedia continuation parameters are echoed verbatim onto the next request', () => {
  const query = normalizeGeoMediaQuery({ lat: 30.27, lon: -97.74, windowId: '7d' });
  const cont = { cocontinue: '60111078|546592889', continue: '||imageinfo' };
  const url = new URL(buildWikimediaRequestUrl(query, cont));
  assert.equal(url.searchParams.get('cocontinue'), '60111078|546592889');
  assert.equal(url.searchParams.get('continue'), '||imageinfo');
  // The place query still travels with it.
  assert.equal(url.searchParams.get('ggscoord'), '30.27|-97.74');
});

test('continuation extraction ignores absent and non-scalar blobs', () => {
  assert.deepEqual(
    wikimediaContinuation({ continue: { cocontinue: 'a|b', continue: '||' } }),
    { cocontinue: 'a|b', continue: '||' },
  );
  assert.equal(wikimediaContinuation({}), null);
  assert.equal(wikimediaContinuation(null), null);
  assert.equal(wikimediaContinuation({ continue: {} }), null);
  assert.equal(wikimediaContinuation({ continue: { bad: { nested: 1 } } }), null);
});

test('page budget walks far enough to complete properties, not just to fill the limit', () => {
  // Bounded: geosearch cannot filter by date, so the walk goes the distance.
  for (const windowId of ['24h', '7d', '30d', '1y']) {
    const bounded = normalizeGeoMediaQuery({ lat: 30, lon: -97, limit: 20, windowId });
    assert.equal(wikimediaPageBudget(bounded), WIKIMEDIA_MAX_BOUNDED_PAGES, windowId);
  }
  // Unbounded still clears the property-completion floor: one page returns
  // coordinates for only a fraction of the rows it already fetched.
  const small = normalizeGeoMediaQuery({ lat: 30, lon: -97, limit: 5, windowId: 'all' });
  assert.equal(wikimediaPageBudget(small), WIKIMEDIA_MIN_PAGES);
  // At the largest limit the layer can request (250), five pages cover it.
  const large = normalizeGeoMediaQuery({ lat: 30, lon: -97, limit: 250, windowId: 'all' });
  assert.equal(wikimediaPageBudget(large), 5);
  // The bounded-page ceiling is a defensive guard, never exceeded either way.
  for (const limit of [1, 50, 120, 250]) {
    const q = normalizeGeoMediaQuery({ lat: 30, lon: -97, limit, windowId: 'all' });
    assert.ok(wikimediaPageBudget(q) <= WIKIMEDIA_MAX_BOUNDED_PAGES, String(limit));
    assert.ok(wikimediaPageBudget(q) >= WIKIMEDIA_MIN_PAGES, String(limit));
  }
});

test('commons pages merge by pageid because properties arrive across continuations', () => {
  // This is the shape Commons actually returns: page 1 carries imageinfo for
  // every row but coordinates for only some, with a `cocontinue` promising the
  // rest. Read in isolation, row 2 would be dropped from BOTH pages.
  const pageOne = [
    { pageid: 1, title: 'File:A.jpg', coordinates: [{ lat: 1, lon: 2 }], imageinfo: [{ url: 'a' }] },
    { pageid: 2, title: 'File:B.jpg', imageinfo: [{ url: 'b' }] },
  ];
  const pageTwo = [
    { pageid: 2, coordinates: [{ lat: 3, lon: 4 }] },
    { pageid: 3, title: 'File:C.jpg', coordinates: [{ lat: 5, lon: 6 }] },
  ];
  const merged = mergeWikimediaPages([pageOne, pageTwo]);
  assert.equal(merged.length, 3);
  const two = merged.find((row) => row.pageid === 2);
  assert.deepEqual(two.coordinates, [{ lat: 3, lon: 4 }]);
  assert.deepEqual(two.imageinfo, [{ url: 'b' }]);
  assert.equal(two.title, 'File:B.jpg');

  // Merging is what makes the row normalizable at all.
  assert.equal(normalizeWikimediaRecord(pageOne[1]), null, 'unmerged row is unusable');
  assert.ok(normalizeWikimediaRecord(two), 'merged row normalizes');
});

test('page merge keeps earlier values and tolerates malformed input', () => {
  const merged = mergeWikimediaPages([
    [{ pageid: 7, title: 'File:First.jpg', coordinates: [{ lat: 1, lon: 1 }] }],
    [{ pageid: 7, title: 'File:Second.jpg', coordinates: [{ lat: 9, lon: 9 }] }],
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].title, 'File:First.jpg', 'later pages only fill gaps');
  assert.deepEqual(merged[0].coordinates, [{ lat: 1, lon: 1 }]);

  assert.deepEqual(mergeWikimediaPages(null), []);
  assert.deepEqual(mergeWikimediaPages([null, undefined]), []);
  assert.deepEqual(mergeWikimediaPages([[{ title: 'no pageid' }]]), []);
});

test('mapillary url is bbox-shaped with an ISO captured-at window', () => {
  const query = normalizeGeoMediaQuery({ lat: 30.27, lon: -97.74, radiusKm: 5, windowId: '24h' });
  const url = new URL(buildMapillaryRequestUrl(query, 'TOKEN', NOW));
  assert.equal(url.searchParams.get('access_token'), 'TOKEN');
  const bbox = url.searchParams.get('bbox').split(',').map(Number);
  assert.equal(bbox.length, 4);
  assert.ok(bbox[0] < query.lon && bbox[2] > query.lon);
  assert.ok(bbox[1] < query.lat && bbox[3] > query.lat);
  assert.equal(
    url.searchParams.get('start_captured_at'),
    new Date(NOW - 24 * 3600_000).toISOString(),
  );
});

test('flickr timestamps prefer the unambiguous upload instant', () => {
  assert.equal(flickrTimestampMs({ dateupload: '1700000000' }), 1700000000000);
  assert.equal(
    flickrTimestampMs({ datetaken: '2026-08-24 09:30:00' }),
    Date.UTC(2026, 7, 24, 9, 30, 0),
  );
  assert.equal(flickrTimestampMs({}), null);
  assert.equal(flickrTimestampMs({ datetaken: 'not a date' }), null);
});

test('flickr rows normalize and drop stripped geo', () => {
  const normalized = normalizeFlickrRecord({
    id: '123',
    owner: '99@N00',
    ownername: 'Someone',
    title: 'Congress Ave',
    latitude: '30.27',
    longitude: '-97.74',
    media: 'video',
    dateupload: '1700000000',
    url_s: 'https://live.staticflickr.test/s.jpg',
  });
  assert.equal(normalized.id, 'flickr:123');
  assert.equal(normalized.kind, 'video');
  assert.equal(normalized.author, 'Someone');
  assert.equal(normalized.pageUrl, 'https://www.flickr.com/photos/99@N00/123');

  assert.equal(normalizeFlickrRecord({ id: '1', latitude: 0, longitude: 0 }), null);
  assert.equal(normalizeFlickrRecord({ latitude: 1, longitude: 1 }), null);
  assert.equal(normalizeFlickrRecord(null), null);
});

test('wikimedia pages normalize and shed the File: prefix', () => {
  const normalized = normalizeWikimediaRecord({
    pageid: 42,
    title: 'File:Texas Capitol.jpg',
    coordinates: [{ lat: 30.2747, lon: -97.7404 }],
    imageinfo: [{
      timestamp: '2026-08-20T10:00:00Z',
      user: 'Photographer',
      mediatype: 'BITMAP',
      thumburl: 'https://upload.wikimedia.test/thumb.jpg',
      descriptionurl: 'https://commons.wikimedia.test/wiki/File:Texas_Capitol.jpg',
      extmetadata: { LicenseShortName: { value: 'CC BY-SA 4.0' } },
    }],
  });
  assert.equal(normalized.id, 'wikimedia:42');
  assert.equal(normalized.title, 'Texas Capitol.jpg');
  assert.equal(normalized.license, 'CC BY-SA 4.0');
  assert.equal(normalized.capturedAtMs, Date.UTC(2026, 7, 20, 10, 0, 0));

  assert.equal(normalizeWikimediaRecord({ pageid: 1, imageinfo: [{}] }), null);
  assert.equal(normalizeWikimediaRecord({ pageid: 1, coordinates: [{ lat: 1, lon: 1 }] }), null);
});

test('mapillary images normalize from GeoJSON coordinate order', () => {
  const normalized = normalizeMapillaryRecord({
    id: 'abc',
    captured_at: 1700000000000,
    geometry: { type: 'Point', coordinates: [-97.74, 30.27] },
    thumb_256_url: 'https://images.mapillary.test/t.jpg',
  });
  assert.equal(normalized.lat, 30.27);
  assert.equal(normalized.lon, -97.74);
  assert.equal(normalized.capturedAtMs, 1700000000000);
  assert.equal(normalizeMapillaryRecord({ id: 'a', geometry: {} }), null);
});

test('custom feed records are re-validated as untrusted input', () => {
  const ok = normalizeCustomRecord({
    id: 'x1',
    lat: 30,
    lon: -97,
    kind: 'video',
    title: 'Internal clip',
    thumbnailUrl: 'https://cdn.example.test/t.jpg',
    pageUrl: 'https://cdn.example.test/p',
  });
  assert.equal(ok.id, 'custom:x1');
  assert.equal(ok.kind, 'video');

  // Non-https URLs are dropped, not rendered.
  const hostile = normalizeCustomRecord({
    id: 'x2',
    lat: 30,
    lon: -97,
    thumbnailUrl: 'javascript:alert(1)',
    pageUrl: 'http://insecure.example.test/p',
  });
  assert.equal(hostile.thumbnailUrl, null);
  assert.equal(hostile.pageUrl, null);

  assert.equal(normalizeCustomRecord({ id: 'x3', lat: 999, lon: 0 }), null);
  assert.equal(normalizeCustomRecord({ lat: 0, lon: 0 }), null);
});

test('bridge records are re-validated because a bridge is untrusted input', () => {
  // Instagram records arrive from a process this repo does not control, over
  // an unofficial API. `pageUrl` is handed to window.open on the second click,
  // so a non-https scheme must never survive normalization.
  const hostile = normalizeInstagramRecord({
    id: '123',
    lat: 48.8584,
    lon: 2.2945,
    pageUrl: 'javascript:alert(document.cookie)',
    thumbnailUrl: 'data:text/html,<script>alert(1)</script>',
  });
  assert.equal(hostile.pageUrl, null);
  assert.equal(hostile.thumbnailUrl, null);
  assert.equal(hostile.id, 'instagram:123');

  const good = normalizeInstagramRecord({
    id: '456',
    lat: 48.8584,
    lon: 2.2945,
    kind: 'video',
    title: 'Sunset',
    author: 'someone',
    capturedAtMs: 1_700_000_000_000,
    thumbnailUrl: 'https://scontent.test/t.jpg',
    pageUrl: 'https://www.instagram.com/p/ABC/',
  });
  assert.equal(good.provider, 'instagram');
  assert.equal(good.kind, 'video');
  assert.equal(good.pageUrl, 'https://www.instagram.com/p/ABC/');

  // Structurally unusable rows are dropped, not rendered at 0/0.
  assert.equal(normalizeInstagramRecord({ id: 'x', lat: 91, lon: 0 }), null);
  assert.equal(normalizeInstagramRecord({ lat: 1, lon: 1 }), null);
  assert.equal(normalizeInstagramRecord(null), null);
});

test('both bridges share one envelope and one validation path', () => {
  const row = { id: 'z', lat: 1, lon: 2, pageUrl: 'http://insecure.test/p' };
  // Same rules, different identity namespace.
  assert.equal(normalizeInstagramRecord(row).id, 'instagram:z');
  assert.equal(normalizeCustomRecord(row).id, 'custom:z');
  assert.equal(normalizeInstagramRecord(row).pageUrl, null);
  assert.equal(normalizeCustomRecord(row).pageUrl, null);
  assert.deepEqual(extractGeoMediaRows('instagram', { records: [1, 2] }), [1, 2]);
});

test('an explicit null timestamp stays unknown instead of becoming 1970', () => {
  // Number(null) is 0. A bridge that reports an unknown capture time as an
  // explicit null (the reference bridge does exactly this) must not have every
  // such item dated to the epoch and sorted as ancient.
  const record = normalizeInstagramRecord({
    id: '1', lat: 1, lon: 2, capturedAtMs: null,
  });
  assert.equal(record.capturedAtMs, null);
  assert.equal(normalizeCustomRecord({ id: '1', lat: 1, lon: 2, capturedAtMs: '' }).capturedAtMs, null);
  // A real zero is still a real value.
  assert.equal(normalizeCustomRecord({ id: '1', lat: 1, lon: 2, capturedAtMs: 0 }).capturedAtMs, 0);

  // And a null coordinate rejects the row rather than placing it at 0/0.
  assert.equal(normalizeInstagramRecord({ id: '1', lat: null, lon: 2 }), null);
  assert.equal(normalizeInstagramRecord({ id: '1', lat: 1, lon: '' }), null);

  // The same guard protects the query codec's coordinates.
  assert.equal(normalizeGeoMediaQuery({ lat: null, lon: 2 }), null);
  assert.equal(normalizeGeoMediaQuery({ lat: '', lon: 2 }), null);
});

test('row extraction understands each provider envelope', () => {
  assert.deepEqual(extractGeoMediaRows('flickr', { photos: { photo: [1, 2] } }), [1, 2]);
  assert.deepEqual(extractGeoMediaRows('wikimedia', { query: { pages: [1] } }), [1]);
  assert.deepEqual(extractGeoMediaRows('mapillary', { data: [1] }), [1]);
  assert.deepEqual(extractGeoMediaRows('custom', { records: [1] }), [1]);
  assert.deepEqual(extractGeoMediaRows('flickr', { photos: {} }), []);
  assert.deepEqual(extractGeoMediaRows('unknown', { data: [1] }), []);
  assert.deepEqual(extractGeoMediaRows('flickr', null), []);
});

test('radius filter discards bbox corners outside the circle', () => {
  const query = normalizeGeoMediaQuery({ lat: 30.27, lon: -97.74, radiusKm: 2 });
  const inside = record({ id: 'a', lat: 30.275, lon: -97.742 });
  const outside = record({ id: 'b', lat: 30.4, lon: -97.9 });
  assert.deepEqual(filterGeoMediaByRadius([inside, outside], query).map((r) => r.id), ['a']);
  assert.deepEqual(filterGeoMediaByRadius(null, query), []);
});

test('unknown-age records survive ALL but never a bounded window', () => {
  const dated = record({ id: 'a', capturedAtMs: NOW - 3600_000 });
  const old = record({ id: 'b', capturedAtMs: NOW - 40 * 24 * 3600_000 });
  const undated = record({ id: 'c', capturedAtMs: null });

  assert.deepEqual(
    filterGeoMediaByWindow([dated, old, undated], '24h', NOW).map((r) => r.id),
    ['a'],
  );
  assert.deepEqual(
    filterGeoMediaByWindow([dated, old, undated], 'all', NOW).map((r) => r.id),
    ['a', 'b', 'c'],
  );
});

test('dedupe keeps first occurrence and tolerates holes', () => {
  const a = record({ id: 'x' });
  const b = record({ id: 'x', title: 'Later copy' });
  const c = record({ id: 'y' });
  const out = dedupeGeoMediaRecords([a, null, b, c]);
  assert.deepEqual(out.map((r) => r.id), ['x', 'y']);
  assert.equal(out[0].title, 'Untitled');
});

test('sort is newest-first with a stable id tie-break', () => {
  const older = record({ id: 'b', capturedAtMs: 100 });
  const newer = record({ id: 'c', capturedAtMs: 200 });
  const tieA = record({ id: 'a', capturedAtMs: 200 });
  const undated = record({ id: 'z', capturedAtMs: null });
  const sorted = sortGeoMediaRecords([older, newer, tieA, undated]);
  assert.deepEqual(sorted.map((r) => r.id), ['a', 'c', 'b', 'z']);
  // Pure: the input array is untouched.
  assert.equal(older.id, 'b');
});

test('thumbnail cohort round-robins so one dense provider cannot take every slot', () => {
  const records = [];
  for (let i = 0; i < 20; i += 1) {
    records.push(record({
      id: `mapillary:${i}`,
      provider: 'mapillary',
      capturedAtMs: NOW - i * 1000,
    }));
  }
  records.push(record({ id: 'flickr:1', provider: 'flickr', capturedAtMs: NOW - 500_000 }));
  records.push(record({ id: 'flickr:2', provider: 'flickr', capturedAtMs: NOW - 600_000 }));

  const cohort = selectGeoMediaThumbnailCohort(sortGeoMediaRecords(records), 6);
  assert.equal(cohort.length, 6);
  const providers = cohort.map((r) => r.provider);
  assert.equal(providers.filter((p) => p === 'flickr').length, 2);
  assert.equal(providers.filter((p) => p === 'mapillary').length, 4);
});

test('thumbnail cohort skips records with no thumbnail and honours a zero cap', () => {
  const withThumb = record({ id: 'a' });
  const without = record({ id: 'b', thumbnailUrl: null });
  assert.deepEqual(
    selectGeoMediaThumbnailCohort([withThumb, without], 5).map((r) => r.id),
    ['a'],
  );
  assert.deepEqual(selectGeoMediaThumbnailCohort([withThumb], 0), []);
  assert.deepEqual(selectGeoMediaThumbnailCohort(null, 5), []);
});

test('age labels degrade to an em dash rather than reading as brand new', () => {
  assert.equal(geoMediaAgeLabel(record({ capturedAtMs: null }), NOW), '—');
  assert.equal(geoMediaAgeLabel(record({ capturedAtMs: NOW - 5 * 60_000 }), NOW), '5M');
  assert.equal(geoMediaAgeLabel(record({ capturedAtMs: NOW - 5 * 3600_000 }), NOW), '5H');
  assert.equal(geoMediaAgeLabel(record({ capturedAtMs: NOW - 5 * 24 * 3600_000 }), NOW), '5D');
  assert.equal(geoMediaAgeLabel(record({ capturedAtMs: NOW - 800 * 24 * 3600_000 }), NOW), '2Y');
  // A future stamp clamps to zero instead of producing a negative age.
  assert.equal(geoMediaAgeLabel(record({ capturedAtMs: NOW + 60_000 }), NOW), '0M');
});

test('provider selection canonicalizes to registry order and rejects empty', () => {
  assert.equal(
    normalizeGeoMediaProviderSelection(['mapillary', 'flickr']),
    'flickr,mapillary',
  );
  assert.equal(
    normalizeGeoMediaProviderSelection('wikimedia, flickr'),
    'flickr,wikimedia',
  );
  // "No providers" and "layer off" are the same picture; the codec refuses it.
  assert.equal(normalizeGeoMediaProviderSelection([]), null);
  assert.equal(normalizeGeoMediaProviderSelection('nonesuch'), null);
  assert.equal(normalizeGeoMediaProviderSelection(null), null);
  // Instagram IS selectable — not because Meta opened anything up, but because
  // an operator can stand up their own bridge. It stays `unavailable` in the
  // registry until GEV_INSTAGRAM_BRIDGE_URL is set, so selecting it without a
  // bridge simply yields nothing rather than erroring.
  assert.equal(normalizeGeoMediaProviderSelection('instagram'), 'instagram');
  assert.equal(
    normalizeGeoMediaProviderSelection(['instagram', 'flickr']),
    'flickr,instagram',
    'registry order, not caller order',
  );
  assert.equal(DEFAULT_GEO_MEDIA_PROVIDER_SELECTION, 'flickr,wikimedia,mapillary');
});

test('provider selection survives a share-link encode/decode round trip', () => {
  const cases = [
    'flickr,wikimedia,mapillary',
    'flickr',
    'flickr,mapillary',
    'wikimedia,custom',
  ];
  for (const selection of cases) {
    const code = encodeGeoMediaProviderSelection(selection);
    assert.equal(decodeGeoMediaProviderSelection(code), selection, code);
  }
  assert.equal(encodeGeoMediaProviderSelection('flickr,mapillary'), 'fm');
});

test('malformed provider codes reject the whole token rather than shortening it', () => {
  assert.equal(decodeGeoMediaProviderSelection('fz'), null, 'unknown code');
  assert.equal(decodeGeoMediaProviderSelection('ff'), null, 'repeated code');
  assert.equal(decodeGeoMediaProviderSelection(''), null);
  assert.equal(decodeGeoMediaProviderSelection('fwmcx'), null, 'longer than the registry');
});

test('provider summary reports counts, proxy outcomes, and standing reasons', () => {
  const summary = summarizeGeoMediaProviders(
    [record({ id: 'flickr:1' }), record({ id: 'wikimedia:2', provider: 'wikimedia' })],
    [
      { id: 'flickr', state: 'ok', error: null },
      { id: 'wikimedia', state: 'ok', error: null },
      { id: 'mapillary', state: 'key-missing', error: null },
    ],
  );
  const byId = Object.fromEntries(summary.map((entry) => [entry.id, entry]));
  assert.equal(byId.flickr.count, 1);
  assert.equal(byId.wikimedia.count, 1);
  assert.equal(byId.mapillary.state, 'key-missing');
  assert.equal(byId.instagram.state, 'unavailable');
  assert.match(byId.instagram.reason, /No public location API/);
  // A live provider the proxy never reported on is idle, not unavailable.
  const quiet = summarizeGeoMediaProviders([], []);
  assert.equal(quiet.find((e) => e.id === 'flickr').state, 'idle');
});
