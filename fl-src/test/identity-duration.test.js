// Reusing an answer across two cuts of the same song.
//
// Field case (2026-11-13): 雨爱 by 杨丞琳 resolved while the player still
// reported 194.5s, then the album version came up at 261.6s. The identity layer
// keys on title+artist only, so the 3:14 timeline was handed to the 4:21 track
// and the lyrics ran 67 seconds behind for the whole song.
import test from 'node:test';
import assert from 'node:assert/strict';

import { Orchestrator } from '../src/main/services/orchestrator.js';
import { canonicalTrackId, isSameRecording } from '../src/renderer/shared/track-identity.js';

const sampleOf = (endTimeSec) => ({ title: '雨爱', artist: '杨丞琳', album: '', endTimeSec, mediaId: '' });

test('two cuts of one song keep the same identity but are not the same recording', () => {
  assert.equal(canonicalTrackId(sampleOf(194.5)), canonicalTrackId(sampleOf(261.6)), 'identity is title+artist on purpose');
  assert.equal(isSameRecording(sampleOf(194.5), sampleOf(261.6)), false, '67 seconds apart is a different cut');
});

test('a few seconds of drift is still the same recording', () => {
  assert.equal(isSameRecording(sampleOf(194.5), sampleOf(197)), true);
  assert.equal(isSameRecording(sampleOf(194.5), sampleOf(194.5)), true);
});

test('an unknown duration never counts as a different recording', () => {
  // SMTC reports 0 for a moment on every track change; that must not throw the
  // reused answer away and start a second search.
  assert.equal(isSameRecording(sampleOf(0), sampleOf(194.5)), true);
  assert.equal(isSameRecording(sampleOf(194.5), sampleOf(0)), true);
});

test('the orchestrator refuses to reuse an answer recorded at another length', () => {
  const orch = new Orchestrator({ cache: {}, client: {} });
  const short = sampleOf(194.5);
  const payload = { id: 'x', title: '雨爱', lines: [{ t: 0, text: 'x' }], source: 'lrclib' };
  orch._rememberIdentity(canonicalTrackId(short), short, 'positive', { payload });

  assert.equal(orch._identityHit(canonicalTrackId(short), sampleOf(261.6)), null, 'must re-resolve at the real length');
  assert.equal(orch._identityHit(canonicalTrackId(short), sampleOf(196))?.id, 'x', 'a compatible length still reuses it');
});
