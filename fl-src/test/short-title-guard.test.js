// A five-letter title is not evidence.
//
// Field case (2026-11-14): 汽水 played "SLICK" by 维妮 (95.9s). QQ answered with
// "SLICK (Explicit)" by VictoryQ - same normalized title, 95.4s - but with an
// empty artist field, so the artist gate had nothing to compare. The 77-line
// chart was adopted word-only and the lyrics sang at another recording's pace
// (the user's report: "速度不一样").
//
// The same row WITH an artist is rejected already, which is why this is a
// missing-field hole rather than a threshold one.
import test from 'node:test';
import assert from 'node:assert/strict';

import { Orchestrator } from '../src/main/services/orchestrator.js';

const wordLrc = (count, text = (i) => `line ${i} of this recording`) => {
  const step = 80 / count;
  return Array.from({ length: count }, (_, i) => `[${Math.round(i * step * 1000)},2500]<0,2500,0>${text(i)}`).join('\n');
};

const sampleOf = (title, artist, endTimeSec) => ({ title, artist, album: '', endTimeSec, mediaId: '' });
const orch = () => new Orchestrator({ cache: {}, client: {} });

test('a short title with no artist on the hit is refused', () => {
  const got = orch()._adoptWordOnly(sampleOf('SLICK', '维妮', 95.9), [{
    source: 'qq-qrc', trackName: 'SLICK (Explicit)', artistName: '', duration: 95.4, text: wordLrc(60),
  }]);
  assert.equal(got, null, 'nothing in that row says it is this recording');
});

test('the same row with the artist named is refused too', () => {
  const got = orch()._adoptWordOnly(sampleOf('SLICK', '维妮', 95.9), [{
    source: 'qq-qrc', trackName: 'SLICK (Explicit)', artistName: 'VictoryQ', duration: 95.4, text: wordLrc(60),
  }]);
  assert.equal(got, null);
});

test('a long title with no artist still adopts - the title carries the evidence', () => {
  const got = orch()._adoptWordOnly(sampleOf('Strange Memory', 'Narvent', 180), [{
    source: 'qq-qrc', trackName: 'Strange Memory', artistName: '', duration: 180, text: wordLrc(40),
  }]);
  assert.ok(got && got.lines.length >= 30, 'this must not be collateral damage');
});

test('a short CJK title is exempt - its characters are far more specific', () => {
  const got = orch()._adoptWordOnly(sampleOf('告白气球', '周杰伦', 215), [{
    source: 'kugou-krc', trackName: '告白气球', artistName: '', duration: 215,
    text: wordLrc(30, (i) => `告白气球 第${i}句`),
  }]);
  assert.ok(got && got.lines.length >= 20);
});
