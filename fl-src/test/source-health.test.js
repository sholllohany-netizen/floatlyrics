// Source health: a source that keeps failing must stop costing its timeout on
// every track. Field data: qq failed 50 of 106 word rounds, each miss holding the
// round for its full timeout while the other sources had already answered.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createSourceHealth } from '../src/main/services/source-health.js';

const controlled = (start = 1000) => {
  let t = start;
  const health = createSourceHealth({ failureThreshold: 3, cooldownMs: 60000, now: () => t });
  return { health, tick: (ms) => { t += ms; } };
};

test('three failures in a row open the breaker', () => {
  const { health } = controlled();
  assert.equal(health.isOpen('qq'), false);
  health.noteFail('qq');
  health.noteFail('qq');
  assert.equal(health.isOpen('qq'), false, 'two failures is still worth trying');
  health.noteFail('qq');
  assert.equal(health.isOpen('qq'), true);
});

test('one success closes the breaker again', () => {
  const { health } = controlled();
  for (let i = 0; i < 3; i += 1) health.noteFail('kugou');
  assert.equal(health.isOpen('kugou'), true);
  health.noteOk('kugou', 800);
  assert.equal(health.isOpen('kugou'), false);
});

test('the cooldown expires and the source is tried again', () => {
  const { health, tick } = controlled();
  for (let i = 0; i < 3; i += 1) health.noteFail('qishui');
  assert.equal(health.isOpen('qishui'), true);
  tick(61000);
  assert.equal(health.isOpen('qishui'), false, 'after the cooldown one attempt is allowed');
});

test('breakers are per source', () => {
  const { health } = controlled();
  for (let i = 0; i < 3; i += 1) health.noteFail('qq');
  assert.equal(health.isOpen('qq'), true);
  assert.equal(health.isOpen('kugou'), false);
});

test('latency ranking puts the fastest source first and unknown ones last', () => {
  const { health } = controlled();
  health.noteOk('qq', 3400);
  health.noteOk('netease', 700);
  health.noteOk('qq', 3600);
  const ranked = health.rank(['qq', 'netease', 'kugou']);
  assert.equal(ranked[0], 'netease');
  assert.equal(ranked[ranked.length - 1], 'kugou');
  assert.ok(health.latency('netease') < health.latency('qq'));
});

test('wouldSkip is a pure read: it must not consume the half-open probe', () => {
  const { health, tick } = controlled();
  for (let i = 0; i < 3; i += 1) health.noteFail('qishui');
  assert.equal(health.wouldSkip('qishui'), true);
  tick(61000);
  // Asking "is everything down?" must not spend the one attempt a half-open
  // breaker allows, or the caller's own decision would flip under it.
  assert.equal(health.wouldSkip('qishui'), false);
  assert.equal(health.isOpen('qishui'), false);
  // And the state is still clean after both reads.
  assert.equal(health.isOpen('qishui'), false);
});

// ---------------------------------------------------------------------------
// What counts as a failure. The user's worry, in one line: "万一只是搜不到呢?"
// Getting this wrong disables a healthy source for doing its job.
// ---------------------------------------------------------------------------

test('"not in this catalogue" is not a failure and never opens the breaker', () => {
  const { health } = controlled();
  for (let i = 0; i < 20; i += 1) health.record('qq', { outcome: 'empty' });
  assert.equal(health.isOpen('qq'), false, 'a source with nothing for these songs is still healthy');
  // And it must not become a latency sample either: it returns fast, and a
  // fast average would shorten the wait for it elsewhere.
  assert.equal(health.latency('qq'), Number.POSITIVE_INFINITY);
  assert.equal(health.samples('qq'), 0);
});

test('an empty answer between failures neither clears the streak nor extends it', () => {
  const { health } = controlled();
  health.record('kugou', { outcome: 'failed' });
  health.record('kugou', { outcome: 'failed' });
  health.record('kugou', { outcome: 'empty' }); // the third song just isn't there
  assert.equal(health.isOpen('kugou'), false, 'two technical failures are still below the threshold');
  health.record('kugou', { outcome: 'failed' });
  assert.equal(health.isOpen('kugou'), true, 'the streak survived the empty answer');
});

test('a rate-limited answer counts as a failure, unlike an empty one', () => {
  const { health } = controlled();
  for (let i = 0; i < 2; i += 1) health.record('qishui', { outcome: 'refused' });
  assert.equal(health.isOpen('qishui'), false, 'two is still worth trying');
  health.record('qishui', { outcome: 'refused' });
  assert.equal(health.isOpen('qishui'), true, 'three refusals in a row is a real problem');
});

test('one success clears the streak, including after two failures', () => {
  const { health } = controlled();
  health.record('qq', { outcome: 'failed' });
  health.record('qq', { outcome: 'failed' });
  health.record('qq', { outcome: 'ok', ms: 900 });
  health.record('qq', { outcome: 'failed' });
  health.record('qq', { outcome: 'failed' });
  assert.equal(health.isOpen('qq'), false, 'the streak restarted after the success');
});

test('a local outage does not get every source cooled down', () => {
  // Three sources failing inside a minute is the network, not the sources.
  const { health, tick } = controlled();
  health.record('qq', { outcome: 'failed' });
  health.record('qq', { outcome: 'failed' });
  tick(1000);
  health.record('kugou', { outcome: 'failed' });
  health.record('kugou', { outcome: 'failed' });
  tick(1000);
  health.record('qishui', { outcome: 'failed' });
  health.record('qishui', { outcome: 'failed' });
  // Now the third distinct source fails for the third time: the guard is active.
  health.record('kugou', { outcome: 'failed' });
  health.record('qishui', { outcome: 'failed' });
  health.record('qq', { outcome: 'failed' });
  assert.equal(health.isOpen('qq'), false, 'network outage must not cool sources down');
});

test('cooldowns escalate 1 min -> 5 min -> 15 min and stop there', () => {
  const { health, tick } = controlled();
  const open = () => { for (let i = 0; i < 3; i += 1) health.record('qq', { outcome: 'failed' }); };
  open();
  assert.equal(health.isOpen('qq'), true);
  assert.equal(health.snapshot().qq.cooldownLeftMs, 60000);
  tick(61000);
  assert.equal(health.isOpen('qq'), false, 'first tier expired');
  open();
  assert.equal(health.snapshot().qq.cooldownLeftMs, 300000, 'second tier is five minutes');
  tick(301000);
  open();
  assert.equal(health.snapshot().qq.cooldownLeftMs, 900000, 'third tier is fifteen minutes');
  tick(901000);
  open();
  assert.equal(health.snapshot().qq.cooldownLeftMs, 900000, 'capped, never a day');
});

test('a long cooldown still probes once every five minutes', () => {
  const { health, tick } = controlled();
  for (let i = 0; i < 9; i += 1) health.record('qq', { outcome: 'failed' }); // reach tier 3
  assert.equal(health.isOpen('qq'), true);
  tick(4 * 60 * 1000);
  assert.equal(health.isOpen('qq'), true, 'no probe before the interval');
  tick(61 * 1000);
  assert.equal(health.isOpen('qq'), false, 'one probe is let through after five minutes');
  assert.equal(health.isOpen('qq'), true, 'and the next caller is skipped again');
});

test('latency and success rate survive a restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fl-health-'));
  const file = path.join(dir, 'source-stats.json');
  const first = createSourceHealth({ now: () => 5000, file });
  first.noteOk('qq', 2000);
  first.noteOk('qq', 2200);
  first.noteEmpty('qq');
  first.flush();

  const second = createSourceHealth({ now: () => 6000, file });
  assert.ok(second.latency('qq') > 1900 && second.latency('qq') < 2300, 'latency restored');
  assert.equal(second.samples('qq'), 2);
  assert.equal(second.successRate('qq'), 2 / 3, 'the empty answer is part of the rate');
});
