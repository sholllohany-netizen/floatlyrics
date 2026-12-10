// The spelling a player reports is not always the spelling a catalogue indexes.
//
// Field report 2026-11-03: YouTube Music showed 周杰倫, every Chinese song came
// back "not found", and the overlay was 1-2 lines behind on the ones that did.
// Measured against LRCLIB the same day:
//   /api/search?track_name=Mojito&artist_name=周杰倫  -> 200, []
//   /api/search?track_name=Mojito&artist_name=周杰伦  -> 200, 20 rows (185s)
import test from 'node:test';
import assert from 'node:assert/strict';

import { LrclibClient } from '../src/main/services/lrclib.js';
import { foldQuery } from '../src/renderer/shared/textnorm.js';

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const lrc = '[00:01.00]first\n[00:05.00]second';

test('foldQuery: traditional becomes simplified, Latin is untouched', () => {
  assert.equal(foldQuery('周杰倫'), '周杰伦');
  assert.equal(foldQuery('最偉大的作品'), '最伟大的作品');
  assert.equal(foldQuery('  Mojito  '), 'Mojito');
  assert.equal(foldQuery('PRIDE.'), 'PRIDE.');
  assert.equal(foldQuery(null), '');
});

test('the lookup asks for the simplified spelling', async () => {
  const urls = [];
  const client = new LrclibClient({
    fetchImpl: async (url) => {
      urls.push(url);
      return { ok: true, status: 200, json: async () => [] };
    },
    fallback: { search: async () => [] },
  });
  await client.search({ title: 'Mojito', artist: '周杰倫', durationSec: 185 });
  assert.ok(
    urls.some((u) => u.includes(encodeURIComponent('周杰伦'))),
    `no request carried the simplified name: ${urls.join(' ')}`,
  );
  assert.ok(
    !urls.some((u) => u.includes(encodeURIComponent('周杰倫'))),
    'a traditional query still went out',
  );
});

test('a cover answering first does not end the search', async () => {
  // LRCLIB is the preferred source and answers FIRST - with a live cover by
  // somebody else - while netease is 200ms behind and holds the real
  // recording. "has a synced lyric" used to count as an answer, so the cover
  // was returned and the real one was never looked at.
  const cover = {
    id: 1,
    trackName: 'Mojito - Live',
    artistName: '孙焱彬',
    duration: 530,
    syncedLyrics: lrc,
  };
  const client = new LrclibClient({
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => [cover] }),
    fallback: {
      search: async () => {
        await delay(200);
        return [{ id: 'netease:1', source: 'netease', trackName: 'Mojito', artistName: '周杰伦', duration: 185, syncedLyrics: lrc }];
      },
    },
  });
  const rows = await client.search({ title: 'Mojito', artist: '周杰倫', durationSec: 185 });
  assert.ok(
    rows.some((r) => r.artistName === '周杰伦'),
    `the real recording was dropped: ${rows.map((r) => r.artistName).join(', ')}`,
  );
});

test('a cover alone still comes back when nothing better exists', async () => {
  const client = new LrclibClient({
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => [] }),
    fallback: {
      search: async () => [{
        id: 'netease:2',
        source: 'netease',
        trackName: 'Mojito (Live)',
        artistName: '孙焱彬',
        duration: 530,
        syncedLyrics: lrc,
      }],
    },
  });
  const rows = await client.search({ title: 'Mojito', artist: '周杰倫', durationSec: 185 });
  assert.ok(rows.length >= 1, 'the only answer available must still be returned');
});
