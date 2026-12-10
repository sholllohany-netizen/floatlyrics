// The local timer is the whole clock for players with no SMTC timeline (汽水
// reports 0 on every sample), so any second it loses is a second the lyric is
// late - for the rest of that song. These cases pin the accounting.
import test from 'node:test';
import assert from 'node:assert/strict';

import { DeadReckoner, PAUSE_CONFIRM_MS } from '../src/main/services/dead-reckoning.js';

const sample = (over = {}) => ({
  title: 'Niagara Falls',
  artist: 'The Weeknd',
  status: 'Playing',
  timelineUpdatedMs: 0,
  positionSec: 0,
  endTimeSec: 180,
  ...over,
});

function rig() {
  let t = 1_000_000;
  const dr = new DeadReckoner(() => t);
  return {
    dr,
    advance(ms) { t += ms; return dr.estimate(sample()); },
    play(ms) { t += ms; return dr.estimate(sample({ status: 'Playing' })); },
    pause(ms) { t += ms; return dr.estimate(sample({ status: 'Paused' })); },
    // Jump without changing the reported status - the shape of a stale tick.
    tick(ms, status) { t += ms; return dr.estimate(sample({ status })); },
  };
}

test('steady playback tracks wall time', () => {
  const r = rig();
  r.dr.estimate(sample());
  let last;
  for (let i = 0; i < 40; i += 1) last = r.play(250);
  assert.ok(Math.abs(last.positionSec - 10) < 0.2, `expected ~10s, got ${last.positionSec}`);
});

test('a blink of Paused does not cost the song time', () => {
  const r = rig();
  r.dr.estimate(sample());
  r.play(250);
  r.tick(250, 'Paused'); // the player is buffering, the song keeps playing
  r.play(250);
  const last = r.play(250);
  // One second of wall time passed; the estimate must still say one second.
  assert.ok(Math.abs(last.positionSec - 1) < 0.15,
    `a ${PAUSE_CONFIRM_MS}ms-or-shorter blink must not freeze the count, got ${last.positionSec}s`);
});

test('a real pause is still excluded', () => {
  const r = rig();
  r.dr.estimate(sample());
  r.play(250);
  r.pause(250);
  r.pause(1500); // keeps reporting Paused, so this is a real pause
  r.pause(1500);
  const resumed = r.play(250);
  // 250ms of playback before the pause, none of the 3.25s pause.
  assert.ok(Math.abs(resumed.positionSec - 0.5) < 0.2,
    `the pause must not be counted as playback, got ${resumed.positionSec}s`);
});

test('a second blink later in the song does not accumulate a lag', () => {
  const r = rig();
  r.dr.estimate(sample());
  for (let i = 0; i < 20; i += 1) r.play(250); // 5s
  r.tick(250, 'Paused');
  r.play(250);
  for (let i = 0; i < 20; i += 1) r.play(250); // 5s more
  const last = r.play(0);
  assert.ok(Math.abs(last.positionSec - 10.5) < 0.3,
    `two blinks must not leave the song lagging, got ${last.positionSec}s`);
});

test('a sample with a real timeline is passed through untouched', () => {
  const r = rig();
  const out = r.dr.estimate(sample({ timelineUpdatedMs: 1794999000000, positionSec: 42.5 }));
  assert.equal(out.positionSec, 42.5);
});

test('a new recording restarts the count', () => {
  const r = rig();
  r.dr.estimate(sample());
  for (let i = 0; i < 8; i += 1) r.play(250); // 2s in
  const fresh = r.dr.estimate(sample({ title: 'Berserk', artist: 'LUCIFR' }));
  assert.equal(fresh.positionSec, 0);
});
