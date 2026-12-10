// The fallback spellings are alternatives, not a queue.
//
// Sequential retry cost one full round per spelling: the first had to time out
// before the second was sent. Field case 2026-11-04 (Whatever Happens — Lenis):
// alternate #1 answered at 08:16:21.8, #2 at 08:16:24.0, lyric on screen at
// +16.4s. This test makes the second spelling the one that works and the first
// the slow one - the answer must arrive on the fast round, not after both.
import test from 'node:test';
import assert from 'node:assert/strict';

import { Orchestrator } from '../src/main/services/orchestrator.js';

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const wordLrc = (count, fromSec, toSec) => {
  const step = (toSec - fromSec) / Math.max(1, count - 1);
  return Array.from({ length: count }, (_, i) => {
    const startMs = Math.round((fromSec + step * i) * 1000);
    return `[${startMs},2500]<0,2500,0>line ${i} of this recording`;
  }).join('\n');
};

const sample = { title: 'Whatever Happens', artist: 'Lenis', album: '', endTimeSec: 184.3, mediaId: '' };

test('the second spelling answers without waiting for the first', async () => {
  const emitted = [];
  const orch = new Orchestrator({
    cache: {},
    client: {},
    wordLyrics: { allWithStatus: async () => ({ rows: [], failed: false, elapsedMs: 0, statuses: [] }) },
    onLyrics: (p) => emitted.push(p),
  });
  const key = 'whatever happens|lenis';
  // The retry body drops its answer when the generation moved on; this test has
  // no resolve loop behind it, so the sample is the current generation.
  orch.resolveGeneration = 1;
  orch.cache = { keyFor: () => key, setPositive: () => {}, setNegative: () => {} };

  // Spelling #1 is slow AND useless; #2 is fast and correct.
  orch._alternateWordQueries = async () => [
    { title: 'Whatever Happens', artist: 'Michael Jackson', durationSec: 184.3 },
    { title: 'Whatever Happens', artist: 'Lenis', durationSec: 184.3 },
  ];
  orch._askWordLyrics = async (_sample, _gate, query) => {
    if (query.artist === 'Michael Jackson') {
      await delay(900);
      return { rows: [{ source: 'qishui-krc', trackName: 'Whatever Happens', artistName: 'Michael Jackson', duration: 296.7, text: wordLrc(10, 2, 180) }] };
    }
    await delay(100);
    return { rows: [{ source: 'qishui-krc', trackName: 'Whatever Happens', artistName: 'Lenis', duration: 184.3, text: wordLrc(10, 2, 180) }] };
  };

  const t0 = Date.now();
  const started = orch._retryWordOnlyWithAlternates(sample, 1, key, true, { strict: false });
  assert.equal(started, true, 'the retry should have been accepted');

  // Wait for the emit rather than a fixed sleep.
  for (let i = 0; i < 40 && !emitted.length; i += 1) await delay(25);
  const elapsed = Date.now() - t0;

  assert.ok(emitted.length, 'no lyric was emitted');
  assert.ok(
    elapsed < 650,
    `took ${elapsed}ms - the fast spelling was still queued behind the slow one`,
  );
  assert.equal(emitted.length, 1, 'one win, one emit');
});
