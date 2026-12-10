// Canonical identity of the *recording*, shared by the main process and the
// overlay.
//
// Why this exists: the same song reaches the app through two independent
// sources. The optional browser extension reads the page's <video> element and
// reports a YouTube video id; Windows SMTC reports the same song with no id at
// all. If either side folds the source or the media id into "did the track
// change?", the two samples look like two different tracks and the overlay
// fights itself - it clears the lyric, rebuilds the clock and re-arms the
// lyric lookup on every alternating sample. That is the stutter and the
// freeze. Identity therefore depends on the song text only.
//
// Duration is deliberately excluded from the identity:
//   - SMTC's timeline duration is coarse and can jitter by a few hundred ms,
//     which flips a rounded duration bucket back and forth;
//   - the two sources disagree about duration for the same upload.
// It still participates in the *cache key* (see cache.keyFor), so two different
// recordings that share a title and artist each resolve to their own lyric.
// A real duration change (album cut vs. extended cut) is caught separately by
// isSameRecording() instead of by the identity string.

import { normArtist, normTitle } from './textnorm.js';

// Tolerated disagreement between the two sources' duration for one recording.
export const DURATION_TOLERANCE_SEC = 8;

// Below this a reported duration is a bad reading, not a short song (Spotify's
// 6-8s canvas artwork loops were read as "the song's duration" by an old copy
// of the content script). Matching uses the same floor - see orchestrator's
// trustedDurationSec.
export const PLAUSIBLE_DURATION_SEC = 30;

export function canonicalTrackId(sample) {
  if (!sample) return '';
  const title = normTitle(sample.title);
  if (!title) return '';
  return `${title}|${normArtist(sample.artist)}`;
}

function plausibleDuration(sample) {
  const d = Number(sample && sample.endTimeSec);
  return Number.isFinite(d) && d >= PLAUSIBLE_DURATION_SEC ? d : 0;
}

// One side not knowing the duration must never count as a change: SMTC reports
// 0 for a moment on every track change, and the extension reports 0 until the
// video has metadata. The same protection now covers an IMPLAUSIBLE duration:
// 244s and 8s are one recording whose second source read a canvas loop, and
// letting that gap vote "different song" made the resolver re-resolve the same
// track twice a second (the resolve storm of 2026-09-20 01:20, generation
// climbing ~120 per minute while the overlay rebuilt mid-line).
export function durationCompatible(a, b) {
  const da = plausibleDuration(a);
  const db = plausibleDuration(b);
  if (!da || !db) return true;
  return Math.abs(da - db) <= DURATION_TOLERANCE_SEC;
}

export function isSameRecording(a, b) {
  const id = canonicalTrackId(a);
  if (!id) return false;
  return id === canonicalTrackId(b) && durationCompatible(a, b);
}

// Song text only, no duration. This is the comparison for *visual continuity*:
// a captured duration that flaps (mediaSession updating late, a source
// reporting 0, a coarse timeline) must never read as a track change, or the
// overlay rebuilds its clock and karaoke mid-line and the lyric resolver
// searches the same song again and again. Whether two same-text recordings are
// distinct cuts still matters to the cache key (keyFor) and to main's active
// guard, which keep the full isSameRecording.
export function isSameTrackText(a, b) {
  const id = canonicalTrackId(a);
  if (!id) return false;
  return id === canonicalTrackId(b);
}

// A position reported at the moment a new track starts is usually the previous
// video's playhead, not the new intro. Treated as "start at zero" so the first
// lyric line is not skipped.
export const INTRO_POSITION_SEC = 8;

export function isImplausibleFirstPosition(sample) {
  return Number(sample && sample.positionSec) > INTRO_POSITION_SEC;
}

// True when the sample's position came from the page video clock, which is
// authoritative: it is the real HTMLMediaElement.currentTime rather than
// Windows' ~800ms timeline sampling.
export function isExactPosition(sample) {
  return !!sample && sample.source === 'browser-extension';
}
