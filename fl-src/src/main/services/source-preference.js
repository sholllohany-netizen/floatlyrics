// Which of the two sample sources the overlay should follow, as a decision that
// can be tested without a browser, a player or a clock.
//
// The app has two independent readings of the same music:
//   - the optional browser extension, which reads the page's own <video> element
//     and its player bar (sub-second, but it can be briefly silent while a
//     player swaps its media element);
//   - Windows SMTC, which reports whatever the player last announced to the OS
//     (always available, but its metadata lags: a track change can leave the
//     previous title in place for a while).
//
// "Prefer the extension while it is fresh" is not enough on its own. When the
// two *disagree about what is playing*, one of them is describing the track the
// user has just left, and following that one puts the previous song's words
// under the new song's name - the reported "the name changed but the lyrics
// didn't". The rule here is directional: a source may only move the app forward.
// Re-asserting the recording we were playing *before* the most recent change,
// while the source that announced the change still vouches for it, is lagging
// metadata rather than a rewind.
//
// Pure: no Electron, no I/O.

import { canonicalTrackId, isSameRecording } from '../../renderer/shared/track-identity.js';

// How recently the extension must have reported to be treated as live. Its own
// cadence is under half a second, so this only expires when it has genuinely
// stopped (the tab was closed, or the video element has no metadata yet).
export const FRESH_MS = 2500;

// How long a change announced by the extension stays "vouched for" after the
// extension falls silent. Bounded so that a tab that is closed mid-song hands
// control back to SMTC instead of pinning the app to a frozen reading.
export const VOUCH_MS = 12000;

// A hidden or reused video element can sit at its old near-end position while
// the visible player has just restarted at the intro. The browser clock is
// normally authoritative, but this one disagreement is safer resolved in favour
// of the live SMTC position: a real seek is transient and the next tick
// converges, whereas believing the stale reading skips the whole song.
function browserPositionStale(browser, smtc) {
  const bp = Number(browser.positionSec) || 0;
  const sp = Number(smtc.positionSec) || 0;
  const duration = Number(browser.endTimeSec) || Number(smtc.endTimeSec) || 0;
  if (!(duration > 30)) return false;
  const browserNearEnd = bp > duration - 12;
  const smtcEarly = sp < duration * 0.7;
  return browser.status === 'Playing' && smtc.status === 'Playing' && browserNearEnd && smtcEarly && bp - sp > 12;
}

// A browser clock below 30s against a real SMTC timeline is the canvas/preview
// case again (see MIN duration reasoning in orchestrator): Spotify's artwork
// loops are 6-8s <video> elements, and an old copy of the content script that
// picked one reports the LOOP's clock and play state - position pinned at 7.9s
// and status "Paused" while the song is playing. Both sources named the same
// recording, so this sample won as "extension-authoritative", and with
// hide-on-pause enabled it HID the overlay during playback (diag 2026-09-20
// 01:59: verdict lyrics emitted, screen empty). The loop's position AND its
// paused state are the loop's, not the song's, so when the two sources agree
// on the recording but the browser clock is implausibly short while SMTC
// carries a full-length timeline, the SMTC reading wins outright. A fixed
// extension reports the real duration and never enters this branch.
function browserClockImplausible(browser, smtc) {
  const browserDuration = Number(browser.endTimeSec) || 0;
  const smtcDuration = Number(smtc.endTimeSec) || 0;
  return browserDuration > 0 && browserDuration < 30 && smtcDuration >= 30;
}

// -> { sample, reason }. `reason` is for the diagnostic log: when a lyric fails
// to follow the music, which source won and why is the first question.
export function choosePicked({
  browser = null,
  browserAgeMs = Infinity,
  smtc = null,
  previousId = '',
  freshMs = FRESH_MS,
  vouchMs = VOUCH_MS,
} = {}) {
  const fresh = browserAgeMs <= freshMs;
  const vouched = browserAgeMs <= vouchMs;
  if (!browser) return { sample: smtc, reason: 'no-extension' };
  if (!smtc) {
    // A closed browser tab leaves `browser` in memory while SMTC is gone.
    // Expire it once the vouch window passes so the overlay can clear.
    if (!vouched) return { sample: null, reason: 'extension-expired' };
    return { sample: browser, reason: 'extension-only' };
  }

  const browserId = canonicalTrackId(browser);
  const smtcId = canonicalTrackId(smtc);

  if (browserId === smtcId || isSameRecording(browser, smtc)) {
    if (!fresh) return { sample: smtc, reason: 'extension-quiet' };
    return browserPositionStale(browser, smtc) || browserClockImplausible(browser, smtc)
      ? { sample: smtc, reason: 'extension-position-stale' }
      : { sample: browser, reason: 'extension-authoritative' };
  }

  // A paused browser tab must never hijack an actively playing desktop player.
  if (browser.status !== 'Playing' && smtc.status === 'Playing') {
    return { sample: smtc, reason: 'smtc-playing' };
  }

  if (previousId) {
    // One of them is still naming the recording we have already left.
    if (smtcId === previousId && browserId !== previousId && (fresh || vouched)) {
      return { sample: browser, reason: 'smtc-lagging' };
    }
    if (browserId === previousId && smtcId !== previousId) {
      return { sample: smtc, reason: 'extension-lagging' };
    }
  }
  if (!fresh) return { sample: smtc, reason: 'extension-quiet' };
  return { sample: browser, reason: 'extension-newest' };
}

// The published identity, and the one it replaced. Kept next to the decision so
// the two cannot drift: `previousId` is only what the app was showing before the
// most recent change.
export function advancePublished(published, sample) {
  const id = canonicalTrackId(sample);
  if (id === published.id) return published;
  return { id, previousId: published.id };
}
