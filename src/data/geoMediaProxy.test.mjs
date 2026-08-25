import assert from 'node:assert/strict';
import test from 'node:test';

import { createGeoMediaThumbnailAllowlist } from '../../vite.config.js';

const A = 'https://live.staticflickr.test/a.jpg';
const B = 'https://upload.wikimedia.test/b.jpg';
const C = 'https://scontent-cdg.xx.fbcdn.test/c.jpg';

test('only a published URL is relayable', () => {
  const list = createGeoMediaThumbnailAllowlist(10);
  assert.equal(list.has(A), false, 'nothing is relayable before it is published');
  list.allow(A);
  assert.equal(list.has(A), true);
  // The whole point of the guard: an arbitrary URL is not fetchable just
  // because it looks like the ones we do serve.
  assert.equal(list.has('https://live.staticflickr.test/other.jpg'), false);
  assert.equal(list.has('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(list.has('file:///etc/passwd'), false);
});

test('non-string and empty inputs are neither stored nor matched', () => {
  const list = createGeoMediaThumbnailAllowlist(10);
  list.allow('');
  list.allow(null);
  list.allow(undefined);
  list.allow(42);
  assert.equal(list.size(), 0);
  assert.equal(list.has(''), false);
  assert.equal(list.has(null), false);
  assert.equal(list.has(undefined), false);
});

test('republishing a URL does not duplicate it', () => {
  const list = createGeoMediaThumbnailAllowlist(10);
  list.allow(A);
  list.allow(A);
  list.allow(A);
  assert.equal(list.size(), 1);
  assert.equal(list.has(A), true);
});

test('the list is bounded and evicts oldest first', () => {
  const list = createGeoMediaThumbnailAllowlist(2);
  list.allow(A);
  list.allow(B);
  list.allow(C);
  assert.equal(list.size(), 2);
  assert.equal(list.has(A), false, 'oldest evicted');
  assert.equal(list.has(B), true);
  assert.equal(list.has(C), true);
});

test('republishing refreshes position so an on-screen thumbnail survives a burst', () => {
  const list = createGeoMediaThumbnailAllowlist(2);
  list.allow(A);
  list.allow(B);
  // A is still on screen and gets re-published by the next query.
  list.allow(A);
  list.allow(C);
  assert.equal(list.has(A), true, 'refreshed entry survives');
  assert.equal(list.has(B), false, 'stale entry evicted instead');
  assert.equal(list.has(C), true);
});

test('a degenerate bound still holds exactly one entry', () => {
  for (const bound of [1, 0, -5, NaN, undefined]) {
    const list = createGeoMediaThumbnailAllowlist(bound);
    list.allow(A);
    list.allow(B);
    assert.equal(list.size(), 1, String(bound));
    assert.equal(list.has(B), true);
    assert.equal(list.has(A), false);
  }
});
