// The word-chart takeover: same DOM, different timing.
//
// The bug these lock down: with one span per PART, `.layer span` being
// inline-block meant each part kept its internal kerning while single-character
// spans could not, so a line got measurably narrower the moment karaoke
// arrived - reported as "the font and letter-spacing suddenly change". And the
// sweep restarted from the left edge mid-line, which read as typing.
import test from 'node:test';
import assert from 'node:assert/strict';

import { partCharRanges } from '../src/renderer/overlay/lines.js';
import { Karaoke } from '../src/renderer/overlay/karaoke.js';

test('parts map onto character ranges that cover the whole line', () => {
  const parts = [
    { words: 'Hello', startTimeMs: 0, durationMs: 500 },
    { words: ' ', startTimeMs: 500, durationMs: 100 },
    { words: 'world', startTimeMs: 600, durationMs: 900 },
  ];
  const ranges = partCharRanges(parts, 11);
  assert.equal(ranges.length, 3);
  assert.deepEqual(ranges[0], [0, 5]);
  assert.equal(ranges[ranges.length - 1][1], 11, 'the last range must reach the final character');
  // No gaps and no overlaps.
  for (let i = 1; i < ranges.length; i += 1) {
    assert.equal(ranges[i][0], ranges[i - 1][1], `range ${i} must start where ${i - 1} ended`);
  }
});

test('part lengths that disagree with the text are distributed, not trusted', () => {
  // Providers drop trailing punctuation from word tags; a mismatch must still
  // produce a full, monotonic cover of the line.
  const parts = [
    { words: 'a', startTimeMs: 0, durationMs: 100 },
    { words: 'b', startTimeMs: 100, durationMs: 100 },
  ];
  const ranges = partCharRanges(parts, 7);
  assert.equal(ranges[ranges.length - 1][1], 7);
  assert.ok(ranges[0][1] > ranges[0][0]);
  for (let i = 1; i < ranges.length; i += 1) assert.ok(ranges[i][0] >= ranges[i - 1][0]);
});

test('karaoke takes its x positions from character ranges', () => {
  const k = new Karaoke();
  k.loadFromParts([
    { words: 'ab', startTimeMs: 1000, durationMs: 500 },
    { words: 'cd', startTimeMs: 1500, durationMs: 500 },
  ]);
  // Four characters, one box each, 10px wide, starting at 0.
  const kids = [0, 1, 2, 3].map((i) => ({ offsetLeft: i * 10, offsetWidth: 10 }));
  const ok = k.measure({ children: kids }, [[0, 2], [2, 4]]);
  assert.equal(ok, true);
  assert.equal(k.full, 40, 'the sweep must end at the last character');
  // Halfway through the first part lands inside its two characters.
  const mid = k.xAt(1.25);
  assert.ok(mid >= 0 && mid <= 20, `expected inside the first part, got ${mid}`);
  // The end of the line is fully covered.
  assert.equal(k.xAt(99), 40);
});

test('a measure with too few spans reports "not ready" instead of guessing', () => {
  const k = new Karaoke();
  k.loadFromParts([{ words: 'abc', startTimeMs: 0, durationMs: 300 }]);
  assert.equal(k.measure({ children: [{ offsetLeft: 0, offsetWidth: 10 }] }, [[0, 3]]), false);
  assert.equal(k.ready, false);
});
