// Which OS media session to follow when more than one is Playing.
//
// Field report (2026-11-20 01:11): the lyric ran slower than the song for the
// first part, then caught up. The log showed a browser tab stuck at position 0
// on a 141s upload of the same track, competing with the player the user was
// actually listening to at 86.4s. The preferred-app bonus (Chrome is in the
// default list) outweighed "has a real playhead" by 50 to 2, so the overlay
// followed the frozen page.
import test from 'node:test';
import assert from 'node:assert/strict';

import { pickSession } from '../src/main/services/session-picker.js';

const NOW = 1_800_000_000_000;

const session = (over = {}) => ({
  aumid: 'Chrome',
  title: 'Cherry Candy',
  artist: 'Lunak - Topic',
  status: 'Playing',
  positionSec: 0,
  endTimeSec: 141.1,
  timelineUpdatedMs: NOW - 800,
  ...over,
});

const PREF = ['chrome.exe', 'msedge.exe'];

test('a browser tab pinned at 0 does not outrank the player that is advancing', () => {
  const tab = session();
  const player = session({
    aumid: '汽水音乐', title: 'Cherry Candy （Edit）', artist: 'Lunak',
    positionSec: 86.4, endTimeSec: 207.3,
  });
  const picked = pickSession({ sessions: [tab, player] }, { preferredApps: PREF, now: NOW });
  assert.equal(picked, player,
    'the playhead that moved has to win over a preferred app parked at the intro');
});

test('a preferred app that is really playing still wins', () => {
  const tab = session({ positionSec: 30.2 });
  const player = session({
    aumid: '汽水音乐', title: 'Cherry Candy （Edit）',
    positionSec: 86.4, endTimeSec: 207.3,
  });
  const picked = pickSession({ sessions: [tab, player] }, { preferredApps: PREF, now: NOW });
  assert.equal(picked, tab, 'preference still decides between two live playheads');
});

test('a timeline frozen for half a minute is demoted', () => {
  const frozen = session({ timelineUpdatedMs: NOW - 60000, positionSec: 0 });
  const live = session({
    aumid: '汽水音乐', title: 'Cherry Candy （Edit）',
    positionSec: 86.4, endTimeSec: 207.3, timelineUpdatedMs: NOW - 500,
  });
  const picked = pickSession({ sessions: [frozen, live] }, { preferredApps: PREF, now: NOW });
  assert.equal(picked, live);
});

test('a paused preferred app loses to a playing one', () => {
  const paused = session({ status: 'Paused', positionSec: 40 });
  const playing = session({ aumid: '汽水音乐', positionSec: 12, endTimeSec: 200 });
  const picked = pickSession({ sessions: [paused, playing] }, { preferredApps: PREF, now: NOW });
  assert.equal(picked, playing);
});

test('a single usable session is returned as-is', () => {
  const only = session({ positionSec: 5 });
  assert.equal(pickSession({ sessions: [only] }, { now: NOW }), only);
});

test('closed and titleless sessions are ignored', () => {
  const dead = session({ status: 'Closed' });
  const nameless = session({ title: '' });
  assert.equal(pickSession({ sessions: [dead, nameless] }, { now: NOW }), null);
});
