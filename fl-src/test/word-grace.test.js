// The grace window: how long a round keeps waiting after the first usable answer.
//
// The invariant under test: it may only shrink when every source still in flight
// is a known under-producer. One unknown or one productive straggler and the
// full window stays - those are the answers worth waiting for, and cutting them
// off is how a "speed" change quietly loses karaoke.
import test from 'node:test';
import assert from 'node:assert/strict';

import { WordLyricsService } from '../src/main/services/wordlyric.js';
import { createSourceHealth } from '../src/main/services/source-health.js';

function harness() {
  const health = createSourceHealth({ now: () => 10_000 });
  const service = new WordLyricsService({ health, now: () => 10_000, graceMs: 3000 });
  return { health, service };
}

const statuses = [{ provider: 'qq' }, { provider: 'kugou' }];

test('an unknown source keeps the full window', () => {
  const { service } = harness();
  assert.equal(service._graceFor(statuses, [false, false], [0, 0]), 3000);
});

test('a source that usually delivers keeps the full window', () => {
  const { service, health } = harness();
  for (let i = 0; i < 10; i += 1) health.noteOk('qq', 900);
  health.noteEmpty('qq'); // 10/11 delivered
  assert.equal(service._graceFor([{ provider: 'qq' }], [false], [0]), 3000);
});

test('a known under-producer shortens it to what it still needs', () => {
  const { service, health } = harness();
  // One hit in ten: it rarely has anything, and it is slow when it does.
  health.noteOk('qq', 2000);
  for (let i = 0; i < 9; i += 1) health.noteEmpty('qq');
  // 1000ms already spent, so it needs ~1000ms more (+400 slack).
  assert.equal(service._graceFor([{ provider: 'qq' }], [false], [9_000]), 1400);
});

test('it never goes below the floor, and never above the full window', () => {
  const { service, health } = harness();
  health.noteOk('qq', 6000);
  for (let i = 0; i < 9; i += 1) health.noteEmpty('qq');
  // Expected to need 6000ms and it was only just started: clamp to the window.
  assert.equal(service._graceFor([{ provider: 'qq' }], [false], [10_000]), 3000);
  // Already had far more than it needs: clamp to the 600ms floor.
  assert.equal(service._graceFor([{ provider: 'qq' }], [false], [0]), 600);
});

test('one productive straggler among unproductive ones keeps the window', () => {
  const { service, health } = harness();
  health.noteOk('qq', 800);
  for (let i = 0; i < 10; i += 1) health.noteOk('qq', 800);
  for (let i = 0; i < 10; i += 1) health.noteEmpty('kugou'); // never delivers
  const result = service._graceFor([{ provider: 'qq' }, { provider: 'kugou' }], [false, false], [0, 0]);
  assert.equal(result, 3000, 'qq still usually delivers, so its window must not shrink');
});
