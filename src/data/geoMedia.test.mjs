import assert from 'node:assert/strict';
import test from 'node:test';

import geoMediaLayer, {
  GEO_MEDIA_OVERLAY_SOURCE_ID,
  GEO_MEDIA_SELECTED_OVERLAY_SOURCE_ID,
  geoMediaActiveAtAltitude,
  geoMediaRadiusForAltitude,
  geoMediaShouldRequery,
  setGeoMediaOverlayHost,
} from './geoMedia.js';
import { DEFAULT_GEO_MEDIA_WINDOW } from './geoMediaProviders.js';

/** Overlay host stub — the layer must never reach the real Cesium compositor here. */
function stubOverlayHost() {
  const calls = { setEntries: [], setVisible: [], clearSource: [] };
  setGeoMediaOverlayHost({
    setEntries: (sourceId, entries, options) => calls.setEntries.push({ sourceId, entries, options }),
    setVisible: (sourceId, visible) => calls.setVisible.push({ sourceId, visible }),
    clearSource: (sourceId) => calls.clearSource.push(sourceId),
  });
  return calls;
}

test('search radius scales with altitude inside fixed bounds', () => {
  // A rooftop camera looks at a block, not a metro area.
  assert.equal(geoMediaRadiusForAltitude(500), 0.5, 'floored');
  assert.equal(geoMediaRadiusForAltitude(2_000), 1.2);
  assert.equal(geoMediaRadiusForAltitude(20_000), 12);
  // Above this every provider clamps anyway, so the layer stops asking for more.
  assert.equal(geoMediaRadiusForAltitude(100_000), 25, 'capped');
  assert.equal(geoMediaRadiusForAltitude(Infinity), 5, 'safe default');
  assert.equal(geoMediaRadiusForAltitude(NaN), 5);
});

test('altitude gate latches with hysteresis so a hovering camera cannot flap', () => {
  // Cold start: must come below the ENTER threshold, not merely the nominal one.
  assert.equal(geoMediaActiveAtAltitude(150_000, false), false);
  assert.equal(geoMediaActiveAtAltitude(144_000, false), true);
  // Already active: survives up to the higher EXIT threshold.
  assert.equal(geoMediaActiveAtAltitude(150_000, true), true);
  assert.equal(geoMediaActiveAtAltitude(154_000, true), true);
  assert.equal(geoMediaActiveAtAltitude(156_000, true), false);
  assert.equal(geoMediaActiveAtAltitude(Infinity, true), false);
});

test('re-query is skipped for sub-threshold drift but forced by a zoom', () => {
  const previous = { lat: 30.2672, lon: -97.7431, radiusKm: 5 };
  assert.equal(geoMediaShouldRequery(null, previous), true, 'no prior query');

  // ~20 m of pan: the same place for search purposes.
  assert.equal(
    geoMediaShouldRequery(previous, { ...previous, lat: 30.26738 }),
    false,
  );
  // ~1.1 km of pan: a different neighbourhood.
  assert.equal(
    geoMediaShouldRequery(previous, { ...previous, lat: 30.2772 }),
    true,
  );
  // Same centre, materially different radius — a zoom is a new question.
  assert.equal(
    geoMediaShouldRequery(previous, { ...previous, radiusKm: 12 }),
    true,
  );
  assert.equal(
    geoMediaShouldRequery(previous, { ...previous, radiusKm: 5.4 }),
    false,
    'a small radius nudge is not a new question',
  );
});

test('layer declares the manager contract', () => {
  assert.equal(geoMediaLayer.id, 'geo-media');
  assert.equal(typeof geoMediaLayer.name, 'string');
  assert.equal(typeof geoMediaLayer.init, 'function');
  assert.equal(typeof geoMediaLayer.enable, 'function');
  assert.equal(typeof geoMediaLayer.disable, 'function');
  assert.equal(typeof geoMediaLayer.update, 'function');
  assert.equal(typeof geoMediaLayer.destroy, 'function');
  assert.equal(typeof geoMediaLayer.getStats, 'function');
  assert.equal(typeof geoMediaLayer.getRowControls, 'function');
  assert.equal(typeof geoMediaLayer.getParams, 'function');
  assert.equal(typeof geoMediaLayer.setParams, 'function');
});

test('params default to the documented window and every live provider', () => {
  const params = geoMediaLayer.getParams();
  assert.equal(params.window, DEFAULT_GEO_MEDIA_WINDOW);
  assert.equal(params.providers, 'flickr,wikimedia,mapillary');
  // getParams hands back a copy — a caller must not be able to mutate layer state.
  params.window = 'tampered';
  assert.equal(geoMediaLayer.getParams().window, DEFAULT_GEO_MEDIA_WINDOW);
});

test('setParams accepts valid values and ignores junk', () => {
  stubOverlayHost();
  geoMediaLayer.setParams({ window: '24h' });
  assert.equal(geoMediaLayer.getParams().window, '24h');

  geoMediaLayer.setParams({ window: 'last tuesday' });
  assert.equal(geoMediaLayer.getParams().window, '24h', 'unknown window ignored');

  geoMediaLayer.setParams({ providers: ['mapillary', 'flickr'] });
  assert.equal(geoMediaLayer.getParams().providers, 'flickr,mapillary');

  // An all-invalid selection must not blank the layer.
  geoMediaLayer.setParams({ providers: ['nonesuch'] });
  assert.equal(geoMediaLayer.getParams().providers, 'flickr,mapillary');
  geoMediaLayer.setParams({ providers: [] });
  assert.equal(geoMediaLayer.getParams().providers, 'flickr,mapillary');

  // Instagram is selectable (an operator can bridge it), and canonicalizes
  // into registry order like any other provider.
  geoMediaLayer.setParams({ providers: ['instagram', 'flickr'] });
  assert.equal(geoMediaLayer.getParams().providers, 'flickr,instagram');

  geoMediaLayer.setParams(null);
  geoMediaLayer.setParams('nope');
  assert.equal(geoMediaLayer.getParams().window, '24h');

  // Restore defaults for the tests that follow.
  geoMediaLayer.setParams({
    window: DEFAULT_GEO_MEDIA_WINDOW,
    providers: 'flickr,wikimedia,mapillary',
  });
});

test('row chips cover every window and every selectable provider', () => {
  stubOverlayHost();
  const { chips } = geoMediaLayer.getRowControls();
  const windowChips = chips.filter((chip) => chip.id.startsWith('window-'));
  assert.deepEqual(
    windowChips.map((chip) => chip.label),
    ['24H', '7D', '30D', '1Y', 'ALL'],
  );
  assert.equal(windowChips.filter((chip) => chip.active).length, 1);

  const providerChips = chips.filter((chip) => chip.id.startsWith('provider-'));
  const ids = providerChips.map((chip) => chip.id);
  assert.ok(ids.includes('provider-flickr'));
  assert.ok(ids.includes('provider-wikimedia'));
  assert.ok(ids.includes('provider-mapillary'));
  // Instagram is absent here because no bridge is configured in this process,
  // not because it can never appear — with GEV_INSTAGRAM_BRIDGE_URL set the
  // proxy reports it as `idle` and the chip shows up (marked unofficial).
  assert.ok(!ids.includes('provider-instagram'));
  // TikTok and X have no bridge contract at all: nothing to toggle, ever.
  assert.ok(!ids.includes('provider-tiktok'));
  assert.ok(!ids.includes('provider-x'));
});

test('the last selected provider cannot be toggled off into a blank layer', () => {
  stubOverlayHost();
  geoMediaLayer.setParams({ providers: ['flickr'] });
  const { chips } = geoMediaLayer.getRowControls();
  const flickr = chips.find((chip) => chip.id === 'provider-flickr');
  assert.equal(flickr.active, true);
  assert.equal(flickr.disabled, true, 'turning off the last provider is refused');
  assert.equal(flickr.params, null, 'a disabled chip carries no params to apply');

  // With two selected, either may be turned off.
  geoMediaLayer.setParams({ providers: ['flickr', 'wikimedia'] });
  const second = geoMediaLayer.getRowControls().chips
    .find((chip) => chip.id === 'provider-flickr');
  assert.equal(second.disabled, false);
  assert.deepEqual(second.params, { providers: ['wikimedia'] });

  geoMediaLayer.setParams({ providers: 'flickr,wikimedia,mapillary' });
});

test('stats report the active window and never claim a provider that produced nothing', () => {
  stubOverlayHost();
  // Set the params this test asserts on rather than inheriting whatever the
  // previous test left behind — these tests share one module-level layer.
  geoMediaLayer.setParams({
    window: DEFAULT_GEO_MEDIA_WINDOW,
    providers: 'flickr,wikimedia,mapillary',
  });
  const stats = geoMediaLayer.getStats();
  assert.equal(stats.count, 0);
  assert.equal(stats.window, DEFAULT_GEO_MEDIA_WINDOW);
  assert.equal(stats.windowLabel, '30D');
  assert.equal(stats.selectedId, null);
  assert.equal(Array.isArray(stats.providers), true);
  const instagram = stats.providers.find((entry) => entry.id === 'instagram');
  assert.equal(instagram.state, 'unavailable');
  assert.equal(instagram.count, 0);
});

test('disable tears down both overlay sources and clears transient state', () => {
  const calls = stubOverlayHost();
  geoMediaLayer.disable();
  const cleared = new Set(calls.clearSource);
  assert.ok(cleared.has(GEO_MEDIA_OVERLAY_SOURCE_ID));
  assert.ok(cleared.has(GEO_MEDIA_SELECTED_OVERLAY_SOURCE_ID));
  assert.ok(calls.setVisible.some(
    (call) => call.sourceId === GEO_MEDIA_OVERLAY_SOURCE_ID && call.visible === false,
  ));
  const stats = geoMediaLayer.getStats();
  assert.equal(stats.count, 0);
  assert.equal(stats.error, null);
  assert.equal(stats.loading, false);
  // Disabled is not the same as stood-down: the panel must not read ZOOM IN
  // for a layer the user simply turned off.
  assert.equal(stats.unavailable, false);
  assert.equal(stats.status, null);
  setGeoMediaOverlayHost(null);
});

test('update is a no-op while the layer is disabled', async () => {
  stubOverlayHost();
  assert.equal(await geoMediaLayer.update(), false);
  setGeoMediaOverlayHost(null);
});

test('analyst records are empty while disabled', () => {
  assert.deepEqual(geoMediaLayer.getAnalystRecords(), []);
});
