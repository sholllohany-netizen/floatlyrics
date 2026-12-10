// 汽水 hands its catalogue id over in its own queue cache, and that id is the
// only way into the krc of uploads the search index cannot see.
//
//   %APPDATA%\SodaMusic\LunaStorage\QueueCache = "LUNA" + gzip(JSON)
//   JSON["u_<uid>:feed"].lastPlayedKey = "track-<19 digits>"   (one per feed)
//
// Verified against a live install before this was written; the parser is pure so
// a format change can be caught here instead of in the field.
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';

import { parseSodaQueue } from '../src/main/services/soda-now.js';
import { qishuiProvider } from '../src/main/services/wordlyric.js';

const pack = (obj) => Buffer.concat([Buffer.from('LUNA', 'latin1'), zlib.gzipSync(Buffer.from(JSON.stringify(obj), 'utf8'))]);

const queue = {
  'u_3109052337105715:feed': {
    version: 1,
    cursor: 0,
    lastPlayedKey: 'track-7678172305827366948',
  },
  'u_3109052337105715:feedMode:feedMode_familiar': { items: [] },
};

test('the current track id is read out of the queue cache', () => {
  assert.equal(parseSodaQueue(pack(queue)), '7678172305827366948');
});

test('the account prefix is not hardcoded', () => {
  assert.equal(parseSodaQueue(pack({ 'u_42:feed': { lastPlayedKey: 'track-7472848720159131649' } })), '7472848720159131649');
});

test('foreign files and damaged bodies answer empty instead of throwing', () => {
  assert.equal(parseSodaQueue(Buffer.alloc(0)), '');
  assert.equal(parseSodaQueue(Buffer.from('LUNA', 'latin1')), '');
  assert.equal(parseSodaQueue(Buffer.from('NOPEnotgzipatall', 'latin1')), '');
  assert.equal(parseSodaQueue(Buffer.concat([Buffer.from('LUNA', 'latin1'), Buffer.from('not gzip')])), '');
});

test('a key that is not a track answers empty', () => {
  assert.equal(parseSodaQueue(pack({ 'u_1:feed': { lastPlayedKey: 'album-123' } })), '');
  assert.equal(parseSodaQueue(pack({ 'u_1:feed': {} })), '');
  assert.equal(parseSodaQueue(pack({ 'u_1:other': { lastPlayedKey: 'track-123456789012345678' } })), '');
});

// 2026-11-23: the main feed's `lastPlayedKey` froze at the track played at
// 19:01:57 while playback moved to another feed. Every song afterwards was
// handed that id, and 汽水's share page - correct as always - returned the wrong
// recording's krc for all of them. The newest `savedAt` is the feed in use.
test('the feed being played from wins, not the first :feed key', () => {
  const t = Date.parse('2026-11-23T19:26:06Z');
  const stale = {
    'u_1:feed': { savedAt: t - 25 * 60 * 1000, lastPlayedKey: 'track-7690962732468619265' },
    'u_1:feedMode:feedMode_fresh': { savedAt: t, lastPlayedKey: 'track-7699401191379552271' },
    'u_1:feedMode:feedMode_familiar': { savedAt: t - 21 * 24 * 3600 * 1000, lastPlayedKey: 'track-7467668462434650128' },
  };
  assert.equal(parseSodaQueue(pack(stale)), '7699401191379552271');
  // Order of the keys must not matter.
  const reversed = Object.fromEntries(Object.entries(stale).reverse());
  assert.equal(parseSodaQueue(pack(reversed)), '7699401191379552271');
});

test('a fresher feed without a usable key does not blank out the answer', () => {
  const t = Date.parse('2026-11-23T19:26:06Z');
  assert.equal(parseSodaQueue(pack({
    'u_1:feed': { savedAt: t - 60 * 1000, lastPlayedKey: 'track-7690962732468619265' },
    'u_1:feedMode:feedMode_fresh': { savedAt: t, lastPlayedKey: '' },
  })), '7690962732468619265');
});

// --- the provider half -----------------------------------------------------

const stubCtx = (seen) => ({
  title: 'Chemistry',
  artist: 'Gigi Perez',
  durationSec: 284.14,
  refused: new Set(),
  getText: async (url) => { seen.push(url); return ''; },
  getJson: async (url) => { seen.push(url); return {}; },
});

test('a known id is fetched from the share page before any search', async () => {
  const seen = [];
  await qishuiProvider({ ...stubCtx(seen), trackId: '7678172305827366948' }).catch(() => []);
  assert.ok(seen.length > 0, 'the provider must make at least one request');
  assert.match(seen[0], /\/qishui\/share\/track\?track_id=7678172305827366948$/,
    'the first request must be the by-id share page, not a search');
});

test('without an id the provider searches as before', async () => {
  const seen = [];
  await qishuiProvider({ ...stubCtx(seen), trackId: '' }).catch(() => []);
  assert.ok(seen.length > 0);
  assert.doesNotMatch(seen[0], /share\/track/);
});
