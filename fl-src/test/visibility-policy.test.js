// "Hide on pause" is a user setting, and a track change is not a pause: players
// report Paused for a second or two while they swap media sessions. The old
// 1.2s grace covered the fast switches only, so the overlay vanished and came
// back on some changes and not others - the "it only flashes sometimes" report.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeAutoHide,
  shouldStillHide,
  TRACK_CHANGE_HIDE_GRACE_MS,
} from '../src/main/services/visibility-policy.js';

const pause = (sinceTrackChangeMs) => computeAutoHide({
  hideOnPause: true,
  status: 'Paused',
  foreground: { process: 'QQMusic' },
  sinceTrackChangeMs,
});

test('a pause inside the track-change window does not hide the window', () => {
  const result = pause(800);
  assert.equal(result.hide, false);
  assert.equal(result.suppressed, 'track-change');
});

test('the window covers a slow player switch, not just a fast one', () => {
  // 1.2s was the old grace and it was not enough: a player that reports Paused
  // for 1.5s during a change still blinked the overlay off and on.
  assert.ok(TRACK_CHANGE_HIDE_GRACE_MS > 1500,
    'the grace has to exceed the pause players report while switching tracks');
  assert.equal(pause(1500).hide, false);
  assert.equal(pause(2400).hide, false);
});

test('a real pause still hides once the window has passed', () => {
  const result = pause(TRACK_CHANGE_HIDE_GRACE_MS + 1);
  assert.deepEqual(result, { hide: true, reason: 'pause' });
});

test('with no track change on record the setting behaves exactly as before', () => {
  assert.deepEqual(pause(Number.POSITIVE_INFINITY), { hide: true, reason: 'pause' });
});

test('fullscreen hiding is not affected by the track-change window', () => {
  const result = computeAutoHide({
    autoHideFullscreen: true,
    hideOnPause: true,
    status: 'Playing',
    foreground: { process: 'vlc', fullscreen: true },
    sinceTrackChangeMs: 0,
  });
  assert.deepEqual(result, { hide: true, reason: 'fullscreen' });
});

// The countdown outruns the song. This is the Berserk case from the log: the
// player reported Paused 4.8s after HIT! started (so arming was legitimate),
// the 1.2s grace started, Berserk began inside it, and the timer fired 919ms
// after that switch - the window blinked off for a song the user had just put
// on. The verdict has to be re-decided when the timer fires, not when it arms.
test('a hide armed before a track change is cancelled when it fires', () => {
  const switchedToBerserkAt = 5000; // new song inside the 1.2s grace
  const firedAt = 5919; // 919ms after the switch
  assert.equal(shouldStillHide({
    lastTrackChangeAt: switchedToBerserkAt,
    now: firedAt,
  }), false);
});

test('a hide with no switch in between still fires', () => {
  // Arming is only possible once the grace has already elapsed, so a timer that
  // fires with no switch in between is past it too.
  assert.equal(shouldStillHide({
    lastTrackChangeAt: 1000,
    now: 2200 + TRACK_CHANGE_HIDE_GRACE_MS,
  }), true);
});

test('firing inside the grace never hides, even without a switch', () => {
  assert.equal(shouldStillHide({
    lastTrackChangeAt: 1000,
    now: 1000 + TRACK_CHANGE_HIDE_GRACE_MS - 1,
  }), false);
});
