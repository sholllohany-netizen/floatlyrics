// 汽水 album fallback.
//
// Field case (2026-11-14): "Stay Alone - Slowed + Reverb" by DVRST is playable
// in 汽水 and its own player shows the lyric, but /search never lists the track
// in its six-item `tracks` group - not even for the exact title, not even with
// the artist. Its `top_results` group does carry the album, and the album share
// page embeds the full track list. That album holds BOTH the 190s original and
// the 219s slowed cut, and only the second carries the lyric, which is why the
// duration gate below is not optional.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  qishuiRouterData,
  qishuiAlbumTracks,
  qishuiPickAlbum,
  qishuiPickAlbumTrack,
  qishuiBareTitle,
} from '../src/main/services/wordlyric.js';

const albumHtml = (payload) => `<html><body><script async>_ROUTER_DATA = ${JSON.stringify(payload)};</script></body></html>`;

const payload = {
  loaderData: {
    album_page: {
      album: { id: '7138265539339618305', name: 'Stay Alone', artists: [{ name: 'DVRST' }] },
      trackList: [
        { id: '7138265539742271489', name: 'Stay Alone', duration: 190000 },
        { id: '7138265540350445570', name: 'Stay Alone - Slowed + Reverb', duration: 219000 },
      ],
    },
  },
};

const ctx = { title: 'Stay Alone - Slowed + Reverb', artist: 'DVRST', durationSec: 219.2 };

test('the router blob is parsed out of the page, braces and all', () => {
  const data = qishuiRouterData(albumHtml(payload));
  assert.equal(data.loaderData.album_page.trackList.length, 2);
});

test('a blob that is not valid JSON is reported as absent, not thrown', () => {
  assert.equal(qishuiRouterData('<html><script>_ROUTER_DATA = {oops</script></html>'), null);
  assert.equal(qishuiRouterData('<html>no data</html>'), null);
});

test('album tracks come back with ids and seconds, not milliseconds', () => {
  const tracks = qishuiAlbumTracks(albumHtml(payload));
  assert.equal(tracks.length, 2);
  assert.equal(tracks[1].id, '7138265540350445570');
  assert.equal(Math.round(tracks[1].duration), 219);
  assert.equal(tracks[0].artistName, 'DVRST', 'album artist fills in when the track has none');
});

test('the slowed cut is chosen over the original by running time', () => {
  const tracks = qishuiAlbumTracks(albumHtml(payload));
  const hit = qishuiPickAlbumTrack(tracks, ctx);
  assert.equal(hit.id, '7138265540350445570', 'the 219s cut is the one playing');
});

test('a different length is not adopted', () => {
  // Only the 190s original: right title, wrong recording. Serving its timing to
  // the 219s cut is exactly the drift this app already fixed once.
  const onlyOriginal = qishuiAlbumTracks(albumHtml({
    loaderData: { album_page: { trackList: [{ id: '1', name: 'Stay Alone', duration: 190000 }] } },
  }));
  assert.equal(qishuiPickAlbumTrack(onlyOriginal, ctx), null);
});

test('the album is found in top_results, and a namesake by another artist is not', () => {
  const groups = {
    result_groups: [
      { id: 'top_results', data: [{ entity: { album: { id: 'aaa', name: 'Stay Alone', artists: [{ name: 'DVRST' }] } } }] },
      { id: 'albums', data: [{ entity: { album: { id: 'bbb', name: 'Stay Alone', artists: [{ name: 'Mahlow' }] } } }] },
    ],
  };
  const album = qishuiPickAlbum(groups, ctx);
  assert.equal(album.id, 'aaa');
});

test('a same-title album with no artist match is refused', () => {
  const groups = {
    result_groups: [{ id: 'top_results', data: [{ entity: { album: { id: 'ccc', name: 'Stay Alone', artists: [{ name: 'Mahlow' }] } } }] }],
  };
  assert.equal(qishuiPickAlbum(groups, ctx), null);
});

// The second query pass: strip the decoration tail so the album becomes
// reachable at all. "Stay Alone - Slowed + Reverb DVRST" returns no album;
// "Stay Alone DVRST" puts it in top_results.
test('the edition tail is stripped, and ordinary titles survive', () => {
  assert.equal(qishuiBareTitle('Stay Alone - Slowed + Reverb'), 'Stay Alone');
  assert.equal(qishuiBareTitle('Song - Nightcore'), 'Song');
  assert.equal(qishuiBareTitle('告白气球（女声版）'), '告白气球');
  assert.equal(qishuiBareTitle('Normal Song'), 'Normal Song');
  // Not an edition tail: the dash belongs to the title.
  assert.equal(qishuiBareTitle('Love - Hate'), 'Love - Hate');
});
