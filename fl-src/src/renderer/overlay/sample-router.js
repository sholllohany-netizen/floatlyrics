// Pure decision layer for an incoming media sample.
//
// The overlay used to make these decisions inline, keyed on a string that
// included the sample's media id and source. Because the browser extension
// supplies a YouTube video id and Windows SMTC does not, the same song produced
// two different keys: every alternating sample looked like a new track, so the
// overlay cleared the lyric it had just loaded (it then froze, because the lyric
// orchestrator had already marked that song as resolved and would not re-emit)
// and rebuilt the interpolation clock mid-line (the karaoke fill visibly jumped
// backwards).
//
// This module owns the answer to "did the song change?" so it can be tested
// without a DOM, and so it cannot drift from the main process's notion of the
// same thing - both use canonicalTrackId / isSameRecording.
//
// It never decides *which source to trust*. Sources differ in position quality,
// not in identity, so a change of source must never be a change of track.

import {
  canonicalTrackId,
  isSameTrackText,
  isExactPosition,
  isImplausibleFirstPosition,
  INTRO_POSITION_SEC,
} from '../shared/track-identity.js';

export const KIND_NO_PLAYBACK = 'no-playback';
export const KIND_TRACK_CHANGE = 'track-change';
export const KIND_SAME_TRACK = 'same-track';

// How recently a track must have been followed for a big position on a brand
// new one to count as the old playhead. Covers the auto-switch flow: previous
// song -> a tick of "nothing playing" -> new metadata still carrying the old
// playhead. A cold start hours later is not a transition.
export const TRANSITION_GAP_MS = 12000;
// How long the transition guard stays awake afterwards: stale playhead ticks
// arrive for a second or two; a listener who genuinely starts mid-song is only
// delayed this long, never stuck.
export const AWAIT_INTRO_MS = 15000;
// A stale playhead sits at the END of the previous song. A follow-up sample
// this close to that end is still the old video's clock, not a real position.
export const PREV_END_NEAR_SEC = 12;
// How long the memory of "what was playing before the silence" counts as a
// resume. The end of a song reports "nothing playing" for a few seconds before
// the same recording (or its next segment) starts again; a deliberate replay
// minutes later is a fresh start, not a resume.
export const RESUME_WINDOW_MS = 30000;

export class SampleRouter {
  constructor(now = () => Date.now()) {
    this.now = now;
    // These survive reset() on purpose - see the comment there.
    this.lastTrackSeenAt = 0;
    this.lastEndSec = NaN;
    this.resumeFrom = null;
    this.resumeFromAt = 0;
    this.reset();
  }

  reset() {
    this.current = null;
    this.id = '';
    this.awaitingIntro = false;
    this.awaitingIntroSince = 0;
    this.staleRefEnd = NaN;
    // lastTrackSeenAt / lastEndSec deliberately survive a "nothing playing"
    // reset: the next real sample must still know that a track was being
    // followed a moment ago, which is exactly what an auto-switch gap used to
    // erase - and why the old playhead leaked into the new song's intro.
    // resumeFrom survives too (the no-playback branch re-captures it): it is
    // what makes the same song's next sample a resume instead of a change.
  }

  // True while a song is known to be playing.
  get hasTrack() {
    return this.current !== null;
  }

  // sample: { title, artist, endTimeSec, positionSec, status, source, positionSuspect }
  // Returns a decision; the caller applies it and never re-derives one.
  route(sample) {
    const playsNothing = !sample || !String(sample.title || '').trim();

    if (playsNothing) {
      const wasPlaying = this.current !== null;
      // Remember who was playing before the reset: the same recording's next
      // sample is a RESUME (the end-of-track gap case), not a change, and must
      // not throw the lyric away or restart the clock at zero.
      const resume = wasPlaying
        ? { title: this.current.title, artist: this.current.artist || '' }
        : this.resumeFrom;
      this.reset();
      this.resumeFrom = resume;
      if (wasPlaying) this.resumeFromAt = this.now();
      // Idempotent: a stream of "nothing playing" ticks must not keep clearing
      // a lyric the user is still looking at.
      return {
        kind: KIND_NO_PLAYBACK,
        id: '',
        changed: wasPlaying,
        // Nothing is playing, so there is nothing to stay in sync with. The
        // clock is parked rather than rebuilt: the next real sample either
        // continues the same song (no reset at all) or arrives as a change.
        resetClock: wasPlaying,
        clearLyrics: wasPlaying,
        holdPosition: true,
        exact: false,
        positionSec: 0,
        status: (sample && sample.status) || 'None',
        title: '',
        artist: '',
      };
    }

    const hadTrack = this.current !== null;
    // A track that was followed before the "nothing playing" gap: if the very
    // next real sample is the same recording, this is that song RESUMING (an
    // instrumental tail, an ad gap) - not a change. Treating it as one cleared
    // the lyric, rebuilt the clock at ~0, and the re-anchored lyric then
    // visibly jumped back to the top of the song. The resume keeps the clock,
    // keeps the position, and is checked BEFORE the stale-transition logic so
    // a near-end position is read as the tail it is.
    const resumedSame = !hadTrack && !!this.resumeFrom
      && this.now() - this.resumeFromAt < RESUME_WINDOW_MS
      && isSameTrackText(this.resumeFrom, sample);
    // Text only. A flapping duration (a late mediaSession update, a source
    // reporting 0, two sources disagreeing) used to read as a track change
    // here, which rebuilt the clock and cleared the lyric mid-line - the
    // karaoke visibly jammed - and sent main searching the same song again.
    const changed = !resumedSame && !isSameTrackText(this.current, sample);
    if (changed) this.resumeFrom = null;
    const prevSeenAt = this.lastTrackSeenAt;
    const prevEndSec = this.lastEndSec;
    this.current = sample;
    this.id = canonicalTrackId(sample);

    const pos = Math.max(0, Number(sample.positionSec) || 0);
    const end = Number(sample.endTimeSec);
    // A position past the recording's own length is never a measurement: it is
    // the previous video's playhead showing through freshly changed metadata.
    const impossiblePos = Number.isFinite(end) && end > 0 && pos > end + 1;

    const recentlyFollowed = hadTrack || this.now() - prevSeenAt < TRANSITION_GAP_MS;
    // A transition sample at a big position is the old playhead (the original
    // rule). Its follow-ups used to leak through: the guard only looked at the
    // first sample, so tick two jumped the karaoke to the end of the new song
    // and tick three snapped back - the flicker. A follow-up is still stale
    // while it sits near the PREVIOUS track's end, until a plausible position
    // or the wait window ends it. A resume is exempt: its big position IS the
    // song's own tail.
    const staleTransition = !resumedSame && changed && recentlyFollowed && isImplausibleFirstPosition(sample);
    if (staleTransition) {
      this.awaitingIntro = true;
      this.awaitingIntroSince = this.now();
      this.staleRefEnd = prevEndSec;
    }
    if (changed && !recentlyFollowed) this.awaitingIntro = false;
    const nearPrevEnd = Number.isFinite(this.staleRefEnd) && this.staleRefEnd > 0 && pos >= this.staleRefEnd - PREV_END_NEAR_SEC;
    const staleFollowUp = !changed && this.awaitingIntro && nearPrevEnd && pos > INTRO_POSITION_SEC;
    if (this.awaitingIntro && (this.now() - this.awaitingIntroSince > AWAIT_INTRO_MS || pos <= INTRO_POSITION_SEC)) {
      this.awaitingIntro = false;
    }
    this.lastTrackSeenAt = this.now();
    this.lastEndSec = end;

    const stalePlayhead = impossiblePos || staleTransition || staleFollowUp;

    return {
      kind: changed ? KIND_TRACK_CHANGE : KIND_SAME_TRACK,
      id: this.id,
      changed,
      resetClock: changed,
      clearLyrics: changed,
      // A suspect position keeps the identity but must not move the playhead:
      // the sample is still the authoritative source of *what* is playing.
      holdPosition: !!sample.positionSuspect,
      // The zeroed position is a placeholder for "the intro", not a measurement,
      // so it is never treated as an authoritative page-clock reading.
      exact: !sample.positionSuspect && !stalePlayhead && isExactPosition(sample),
      positionSec: stalePlayhead ? 0 : pos,
      status: sample.status || 'None',
      title: sample.title,
      artist: sample.artist || '',
      // Timing metadata travels with the position it belongs to. Dropped when
      // the position itself was replaced by a placeholder: stamping the old
      // capture instant onto a synthetic 0 would extrapolate an intro that is
      // whatever the previous sample's age happened to be.
      capturedAtMs: stalePlayhead ? undefined : sample.capturedAtMs,
      playbackRate: sample.playbackRate,
      endTimeSec: sample.endTimeSec,
    };
  }
}
