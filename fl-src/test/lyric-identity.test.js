// Regression tests for "the overlay shows another song's words".
//
// Both cases below are taken from a real session (2026-10-28 19:06): the app was
// playing EA7-Shake a leg by еяхат музыка (264.077s) and displayed the lyric of
// EA7-Diamonds by the same artist (264.025s) - a different track on the same
// release, every track the same length.
//
// Run: node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';

import {pickBestMatch, looksInstrumental } from '../src/main/services/match.js';
import { editionsOf } from '../src/renderer/shared/textnorm.js';
import { Orchestrator } from '../src/main/services/orchestrator.js';

// Line-level LRC ([mm:ss.xx]text) - what parseLrc reads for a candidate.
const times = (count, fromSec, toSec) => {
  const step = (toSec - fromSec) / Math.max(1, count - 1);
  return Array.from({ length: count }, (_, i) => {
    const t = fromSec + step * i;
    const mm = String(Math.floor(t / 60)).padStart(2, '0');
    const ss = (t % 60).toFixed(2).padStart(5, '0');
    return `[${mm}:${ss}]line ${i} of this recording`;
  }).join('\n');
};

// Word-level rows ([startMs,durationMs]<offset,dur,0>text) - what
// parseWordLyric reads. A plain [mm:ss] line carries no word marks and is
// dropped, which is why the word-only cases cannot share the helper above.
const wordLrc = (count, fromSec, toSec) => {
  const step = (toSec - fromSec) / Math.max(1, count - 1);
  return Array.from({ length: count }, (_, i) => {
    const startMs = Math.round((fromSec + step * i) * 1000);
    return `[${startMs},2500]<0,2500,0>line ${i} of this recording`;
  }).join('\n');
};

const sampleOf = (title, artist, endTimeSec) => ({ title, artist, album: '', endTimeSec, mediaId: '' });

test('line-level: a same-artist, same-length sibling is not adopted as a translation', () => {
  const sibling = {
    id: 'netease:1',
    source: 'netease',
    trackName: 'EA7-Diamonds',
    artistName: 'еяхат музыка',
    duration: 264.025,
    syncedLyrics: times(8, 2, 250),
  };
  const got = pickBestMatch([sibling], {
    title: 'EA7-Shake a leg',
    artist: 'еяхат музыка',
    durationSec: 264.077,
  });
  assert.equal(got, null, 'another track of the same length must not stand in');
});

test('line-level: a genuinely translated title is still adopted', () => {
  const translated = {
    id: 'netease:2',
    source: 'netease',
    trackName: 'Into the Night',
    artistName: 'YOASOBI',
    duration: 264.1,
    syncedLyrics: times(8, 2, 250),
  };
  const got = pickBestMatch([translated], {
    title: '夜に駆ける',
    artist: 'YOASOBI',
    durationSec: 264.0,
  });
  assert.ok(got, 'cross-script title with the same artist and length is a translation');
  assert.equal(got.candidate, translated);
});

test('line-level: an exact title still wins', () => {
  const exact = {
    id: 'netease:3',
    source: 'netease',
    trackName: 'Numb',
    artistName: 'Linkin Park',
    duration: 185.0,
    syncedLyrics: times(8, 2, 180),
  };
  const got = pickBestMatch([exact], { title: 'Numb', artist: 'Linkin Park', durationSec: 185.0 });
  assert.ok(got);
  assert.equal(got.candidate, exact);
});

test('word-only: a same-artist, same-length sibling is rejected', () => {
  const orch = new Orchestrator({ cache: {}, client: {} });
  const rows = [{
    source: 'qishui-krc',
    trackName: 'EA7-Diamonds',
    artistName: 'еяхат музыка',
    duration: 264.025,
    text: wordLrc(10, 2, 250),
  }];
  const got = orch._adoptWordOnly(sampleOf('EA7-Shake a leg', 'еяхат музыка', 264.077), rows);
  assert.equal(got, null, 'same-script sibling must not be adopted word-only');
});

test('word-only: a cross-script translation is still adopted', () => {
  const orch = new Orchestrator({ cache: {}, client: {} });
  const rows = [{
    source: 'kugou-krc',
    trackName: 'Into the Night',
    artistName: 'YOASOBI',
    duration: 264.1,
    text: wordLrc(10, 2, 250),
  }];
  const got = orch._adoptWordOnly(sampleOf('夜に駆ける', 'YOASOBI', 264.0), rows);
  assert.ok(got, 'translated title must still reach karaoke');
  assert.equal(got.payload.wordOnly, true);
});

test('word-only: a chart too dense for the reported runtime is rejected', () => {
  const orch = new Orchestrator({ cache: {}, client: {} });
  // 72 rows over an 11-second reading: the shape that produced
  // "word-level fill: qq-qrc 24/72 lines (+48 synthesized)" in the field.
  const rows = [{
    source: 'qq-qrc',
    trackName: 'BREGA DO LOVE',
    artistName: 'Nxxkz',
    duration: 0,
    text: wordLrc(72, 0, 118),
  }];
  const got = orch._adoptWordOnly(sampleOf('BREGA DO LOVE', 'Nxxkz', 11), rows);
  assert.equal(got, null, '72 lines cannot be sung in 11 seconds');
});

test('word-only: a full-length chart for a normal runtime is untouched', () => {
  const orch = new Orchestrator({ cache: {}, client: {} });
  const rows = [{
    source: 'qq-qrc',
    trackName: 'BREGA DO LOVE',
    artistName: 'Nxxkz',
    duration: 124,
    text: wordLrc(72, 1, 120),
  }];
  const got = orch._adoptWordOnly(sampleOf('BREGA DO LOVE', 'Nxxkz', 124.017), rows);
  assert.ok(got, 'the density guard must not reject a plausible chart');
});

test('editionsOf: only performance editions count', () => {
  assert.equal(editionsOf('After Hours'), '');
  assert.equal(editionsOf('After Hours - Live'), 'live');
  assert.equal(editionsOf('After Hours (Live)'), 'live');
  assert.equal(editionsOf('Song - Remastered 2011'), '');
  assert.equal(editionsOf('Song (Acoustic)'), 'acoustic');
  // Tempo edits are the SAME vocals: matching them is a win, not a risk.
  assert.equal(editionsOf('Song - Sped Up'), '');
  assert.equal(editionsOf('Song (Slowed + Reverb)'), '');
  assert.equal(editionsOf('Song (Remix)'), '');
});

// 2026-11-02 20:07: 汽水 played 若如初见（纯享版）, its own panel said 纯音乐，请欣赏,
// and the overlay sang "We never choose" over it. QQ lists a vocal English
// recording by the same artist at 154s: "We Never(若如初见)". The Chinese
// instrumental markers were not in the edition list, so both titles read as
// plain recordings and the 1.8s duration error let the vocal version through.
test('editionsOf: 纯享版 and 伴奏 are the Chinese instrumental markers', () => {
  assert.equal(editionsOf('若如初见（纯享版）'), 'instrumental');
  assert.equal(editionsOf('若如初见 (伴奏)'), 'instrumental');
  assert.equal(editionsOf('晴天 - 纯音乐'), 'instrumental');
  assert.equal(editionsOf('We Never (若如初见)'), '', 'a vocal alias is a plain recording');
});

test('word-only: the vocal English alias is not adopted for the instrumental', () => {
  const orch = new Orchestrator({ cache: {}, client: {} });
  const rows = [{
    source: 'qq-qrc',
    trackName: 'We Never(若如初见)',
    artistName: '秋成',
    duration: 154,
    text: wordLrc(60, 5, 148),
  }];
  const got = orch._adoptWordOnly(sampleOf('若如初见（纯享版）', '秋成', 152.227), rows);
  assert.equal(got, null, 'the instrumental must not take the vocal chart');
});

test('word-only: strict mode closes the cross-language escape', () => {
  // Backstop for the case above: if a row does share the edition marker, the
  // "translated title" escape must still not overturn an instrumental claim.
  const orch = new Orchestrator({ cache: {}, client: {} });
  const rows = [{
    source: 'qq-qrc',
    trackName: 'Into the Night（纯享版）',
    artistName: 'YOASOBI',
    duration: 264.1,
    text: wordLrc(10, 2, 250),
  }];
  const sample = sampleOf('夜に駆ける（纯享版）', 'YOASOBI', 264.0);
  assert.ok(orch._adoptWordOnly(sample, rows), 'the escape still works when not strict');
  assert.equal(
    orch._adoptWordOnly(sample, rows, { strict: true }),
    null,
    'strict: a claim of "nothing to sing" needs the same title, not a translation',
  );
});


test('line-level: a live take is not the studio recording', () => {
  // The field case: "After Hours" played for two weeks with the words of
  // lrclib 4436883 "After Hours - Live" because normTitle folded the tail away
  // and the artist - genuinely the same - carried it through.
  const live = {
    id: 'lrclib:4436883',
    source: 'lrclib',
    trackName: 'After Hours - Live',
    artistName: 'The Weeknd',
    duration: 361,
    syncedLyrics: times(10, 4, 340),
  };
  const got = pickBestMatch([live], { title: 'After Hours', artist: 'The Weeknd', durationSec: 361.02 });
  assert.equal(got, null, 'a live version must not stand in for the studio take');
});

test('line-level: the matching edition and a remaster still resolve', () => {
  const studio = {
    id: 'lrclib:1', source: 'lrclib', trackName: 'After Hours', artistName: 'The Weeknd',
    duration: 361, syncedLyrics: times(10, 4, 340),
  };
  assert.ok(pickBestMatch([studio], { title: 'After Hours', artist: 'The Weeknd', durationSec: 361.02 }));

  // A remaster is the same performance: rejecting it would lose most old records.
  const remaster = {
    id: 'lrclib:2', source: 'lrclib', trackName: 'After Hours (2011 Remaster)', artistName: 'The Weeknd',
    duration: 361, syncedLyrics: times(10, 4, 340),
  };
  assert.ok(pickBestMatch([remaster], { title: 'After Hours', artist: 'The Weeknd', durationSec: 361.02 }));

  // And a user actually playing a live album still resolves a live chart.
  const liveChart = {
    id: 'lrclib:3', source: 'lrclib', trackName: 'After Hours - Live', artistName: 'The Weeknd',
    duration: 361, syncedLyrics: times(10, 4, 340),
  };
  assert.ok(pickBestMatch([liveChart], { title: 'After Hours (Live)', artist: 'The Weeknd', durationSec: 361 }));
});

test('word-only: a live chart is rejected for the studio recording', () => {
  const orch = new Orchestrator({ cache: {}, client: {} });
  const rows = [{
    source: 'qishui-krc',
    trackName: 'After Hours - Live',
    artistName: 'The Weeknd',
    duration: 361,
    text: wordLrc(10, 4, 340),
  }];
  const got = orch._adoptWordOnly(sampleOf('After Hours', 'The Weeknd', 361.02), rows);
  assert.equal(got, null);
});

test('tempo edits still resolve: same vocals, different clock', () => {
  // Both of these were turned into "no lyrics" by the first, too-broad version
  // of the edition gate.
  for (const query of ['Strange (Sped Up)', 'DESIRE - Slowed']) {
    const plain = {
      id: 'lrclib:9', source: 'lrclib', trackName: query.split(/[-(]/)[0].trim(),
      artistName: 'Somebody', duration: 90, syncedLyrics: times(10, 4, 80),
    };
    const got = pickBestMatch([plain], { title: query, artist: 'Somebody', durationSec: 90 });
    assert.ok(got, `${query} must still find the plain recording`);
  }
});

test('instrumental is decided by evidence, never by "no lyric found"', () => {
  // The catalogue said so.
  assert.equal(looksInstrumental({ title: 'Anything' }, [{ instrumental: true }]), true);
  // The release says so.
  assert.equal(looksInstrumental({ title: 'Autumn (Instrumental)', album: '' }), true);
  assert.equal(looksInstrumental({ title: 'Someone Like You (伴奏)', album: '' }), true);
  assert.equal(looksInstrumental({ title: 'Song', album: 'Off Vocal Ver.' }), true);
  assert.equal(looksInstrumental({ title: 'Song (Karaoke Version)' }), true);
  // A normal song with no lyric is a MISS, not an instrumental - the whole
  // distinction this exists to keep.
  assert.equal(looksInstrumental({ title: 'Beat It', album: 'Thriller' }, []), false);
  assert.equal(looksInstrumental({ title: 'Wings', album: '' }, [{ trackName: 'Wings', instrumental: false }]), false);
  assert.equal(looksInstrumental({ title: 'Vengeance (Sped Up)' }, [{ trackName: 'Vengeance' }]), false);
});
