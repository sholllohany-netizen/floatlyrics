// A share page is fetched BY ID, and the id can be wrong.
//
// Field case (2026-11-23): 汽水 played a dozen unrelated tracks and every one of
// them showed the same Japanese lyric by nyamura. 汽水's queue cache had stopped
// updating `lastPlayedKey` (its main feed's `savedAt` froze at 11:01:57 while
// playback went on from another feed), so `trackId()` kept returning the id of
// the song played at 11:02. The share page for that id is perfectly correct - it
// is simply another recording.
//
// It still won everywhere, because qishuiLyricRows stamped the SAMPLE's title,
// artist and duration onto rows built from that page. The word-only identity
// gate in _adoptWordOnly then compared the recording to itself and passed, and
// the wrong 40-line chart took over lyrics that were already right (diag:
// "word takeover: qishui-krc 40 lines lineMatched 0", over netease's correct 50).
//
// The fix is one rule: identity comes from the PAGE, never from the hit.
import test from 'node:test';
import assert from 'node:assert/strict';

import { qishuiPageIdentity, qishuiProvider } from '../src/main/services/wordlyric.js';
import { Orchestrator } from '../src/main/services/orchestrator.js';

// 20 lines spread across `spanSec`, in the provider's word-timeline format.
const wordText = (spanSec, text = (i) => `line ${i} of this recording`) => {
  const step = (spanSec * 1000) / 20;
  return Array.from({ length: 20 }, (_, i) => {
    const start = Math.round(i * step);
    return `[${start},${Math.round(step)}](${start},${Math.round(step)},0)${text(i)}`;
  }).join('\n');
};

const sharePage = ({ id, name, artist, duration, spanSec = duration }) => {
  const sentences = Array.from({ length: 20 }, (_, i) => {
    const step = (spanSec * 1000) / 20;
    const start = Math.round(i * step);
    return { startMs: start, words: [{ text: `line ${i} of this recording`, startMs: start, endMs: start + Math.round(step) }] };
  });
  const data = {
    loaderData: {
      track_layout: {},
      track_page: {
        track_id: id,
        audioWithLyricsOption: {
          track_id: id, trackName: name, artistName: artist, duration, lyrics: { sentences },
        },
      },
    },
  };
  return `<html><script>window._ROUTER_DATA = ${JSON.stringify(data)};</script></html>`;
};

const ctxFor = (sample, html) => ({
  title: sample.title,
  artist: sample.artist,
  durationSec: sample.endTimeSec,
  trackId: sample.mediaId || '',
  refused: new Set(),
  getText: async () => html,
  getJson: async () => ({}),
});

const STALE_ID = '7690962732468619265';
const stalePage = sharePage({ id: STALE_ID, name: 'you are my curse (melty edition)', artist: 'nyamura', duration: 149.25 });
const sample = { title: 'Shut up My Moms Calling（情绪氛围版）', artist: 'Rorik', album: '', endTimeSec: 206.994, mediaId: STALE_ID };

const orch = () => new Orchestrator({ cache: {}, client: {} });

test('the page says what it is', () => {
  const got = qishuiPageIdentity(stalePage);
  assert.equal(got.trackName, 'you are my curse (melty edition)');
  assert.equal(got.artistName, 'nyamura');
  assert.equal(got.durationSec, 149.25);
  assert.equal(qishuiPageIdentity('<html>no router data</html>'), null);
});

test('a by-id answer carries the page identity, not the requested one', async () => {
  const rows = await qishuiProvider(ctxFor(sample, stalePage));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].trackName, 'you are my curse (melty edition)',
    'the row must report the recording the page actually served');
  assert.equal(rows[0].artistName, 'nyamura');
  assert.equal(rows[0].duration, 149.25);
});

test('and is therefore refused for the recording that asked for it', async () => {
  const rows = await qishuiProvider(ctxFor(sample, stalePage));
  const got = orch()._adoptWordOnly(sample, rows);
  assert.equal(got, null, 'another recording\'s chart must never be adopted');
});

test('the same row carrying the requested identity is what used to slip through', () => {
  // This is the pre-fix shape, reproduced on purpose: it documents the hole the
  // page identity closes. If qishuiLyricRows ever goes back to stamping the
  // hit, the two tests above fail and this one starts passing for real.
  const got = orch()._adoptWordOnly(sample, [{
    source: 'qishui-krc',
    text: wordText(206.994),
    trackName: sample.title,
    artistName: sample.artist,
    duration: sample.endTimeSec,
  }]);
  assert.ok(got && got.lines.length >= 15, 'a self-consistent row is indistinguishable from the truth');
});

test('a page that really is this recording is still adopted', async () => {
  const mine = { title: 'Wine N Dine', artist: 'hello abo', album: '', endTimeSec: 165.976, mediaId: '7351244812198971393' };
  const page = sharePage({ id: '7351244812198971393', name: 'Wine N Dine', artist: 'hello abo', duration: 165.976 });
  const rows = await qishuiProvider(ctxFor(mine, page));
  const got = orch()._adoptWordOnly(mine, rows);
  assert.ok(got && got.lines.length >= 15, 'verification must not cost the good case');
});

test('entries cached before the page-identity rule are re-judged, not replayed', () => {
  // The user's own cache already holds these rows from the broken build. Their
  // identity is the requested one, so replaying them would reproduce the bug on
  // every listen until the 30-day TTL expires - the schema bump is what makes
  // them read as wordless and sends the recording back through the providers.
  const poisoned = {
    wordOnly: true,
    wordSchema: 3,
    wordSource: 'qishui-krc',
    wordCandidates: [{
      source: 'qishui-krc',
      text: wordText(206.994),
      trackName: sample.title,
      artistName: sample.artist,
      duration: sample.endTimeSec,
    }],
  };
  const cacheWith = (payload) => ({ get: () => ({ kind: 'positive', entry: { payload } }) });
  const withPayload = (p) => new Orchestrator({ cache: cacheWith(p), client: {} })._cachedHasWords('k');

  assert.equal(withPayload(poisoned), false,
    'rows judged before the identity rule must never be served as already answered');
  assert.equal(withPayload({ ...poisoned, wordSchema: 4 }), true,
    'the current schema is still trusted');
});
