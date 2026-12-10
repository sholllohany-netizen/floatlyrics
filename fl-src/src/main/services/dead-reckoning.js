// Estimated playback position for players that never push a timeline.
//
// Verified live (2026-09-16, cloudmusic.exe — 网易云音乐's desktop client with
// its newly found SMTC toggle): the session carries title/artist/album but
// positionSec stays 0, endTimeSec stays 0, and timelineUpdatedMs is the
// ticks-0 epoch (-11644473600000) minute after minute while Playing — two
// probes 8s apart returned identical zeros. The overlay's clock is
// position-driven (positionAt -> the active line), so such a session renders
// no line at all even though the lyrics resolved fine.
//
// The generic fix needs no player-side plugin: when a session demonstrably
// has no timeline, count the seconds locally. Track identity resets the
// count, Pause folds and freezes it, and sessions that DO push a timeline are
// passed through untouched. Only samples carrying the SMTC timeline stamp
// field are ever considered — browser-bridge samples have no such field and
// keep their own (real) clock.
//
// Known limit: a player with no timeline also reports no seeks, so a manual
// seek inside the player drifts the estimate; the next track change resets
// it. A replay of the same recording looks like a continuation for the same
// reason. Both are inherent to the source having no clock at all.
// A non-playing status shorter than this is the player being busy (buffering,
// switching sessions, reconnecting its media session), not the listener
// stopping. Confirmed against the 250ms SMTC tick: a blink spans two or three
// ticks, while a deliberate pause lasts longer than the eye takes to notice.
export const PAUSE_CONFIRM_MS = 1200;

export class DeadReckoner {
  constructor(now = () => Date.now()) {
    this.now = now;
    this.trackKey = '';
    this.elapsedMs = 0;
    this.playingSince = null;
    // When a non-playing sample was first seen but not yet believed. A player
    // reports Paused/None for a tick while it buffers or reconnects, and folding
    // the count at that first tick froze the estimate for however long the blink
    // lasted - permanently, for the rest of the song. One song inherited the
    // error and the next did not, which is the "sometimes it's spot on, sometimes
    // it isn't" report. The pause has to persist before it counts as one.
    this.pendingPauseAt = 0;
  }

  reset() {
    this.trackKey = '';
    this.elapsedMs = 0;
    this.playingSince = null;
    this.pendingPauseAt = 0;
  }

  // -> the sample, with positionSec replaced by the local estimate when (and
  // only when) the player never pushes a timeline. Everything else — status,
  // metadata, the timeline stamp itself — travels unchanged.
  estimate(sample) {
    if (!sample || !sample.title) {
      this.reset();
      return sample;
    }
    // Guard: only SMTC samples carry timelineUpdatedMs. A browser-bridge
    // sample reads the real <video> clock and must never be touched.
    if (!Object.prototype.hasOwnProperty.call(sample, 'timelineUpdatedMs')) return sample;
    const stamped = Number(sample.timelineUpdatedMs);
    if (Number.isFinite(stamped) && stamped > 0) {
      // This player pushes a real timeline; any running count is stale.
      this.reset();
      return sample;
    }

    const key = [sample.aumid || '', sample.title || '', sample.artist || ''].join('|');
    const now = this.now();
    const playing = sample.status === 'Playing';
    if (key !== this.trackKey) {
      // New recording (or a repeat whose count already ran past the song):
      // the estimate restarts from the intro. The first sample establishes
      // the anchor instead of advancing — at pick time the song has just
      // started, and one tick of position 0 is the honest answer.
      this.trackKey = key;
      this.elapsedMs = 0;
      this.playingSince = playing ? now : null;
      this.pendingPauseAt = 0;
    } else if (playing) {
      if (this.pendingPauseAt) {
        // Back to playing. A blink shorter than the confirmation window was the
        // player being busy, not the listener stopping, so the whole interval
        // counts - that is what keeps the estimate on the song's clock. A real
        // pause only counts up to the moment it started.
        const blipped = now - this.pendingPauseAt <= PAUSE_CONFIRM_MS;
        const resumeFrom = blipped ? now : this.pendingPauseAt;
        if (this.playingSince !== null) {
          this.elapsedMs += Math.max(0, resumeFrom - this.playingSince);
        }
        this.pendingPauseAt = 0;
        this.playingSince = now;
      } else if (this.playingSince === null) {
        this.playingSince = now;
      } else {
        this.elapsedMs += Math.max(0, now - this.playingSince);
        this.playingSince = now;
      }
    } else if (this.playingSince !== null && !this.pendingPauseAt) {
      // First non-playing sample: remember when, but do not fold the count yet.
      // Whether this was a blink or a pause is only knowable on the next sample.
      this.pendingPauseAt = now;
    }

    const sec = Math.max(0, this.elapsedMs) / 1000;
    return {
      ...sample,
      positionSec: Math.round(sec * 10) / 10,
      // Re-anchored to this sample so the renderer's own extrapolation
      // (positionAt) adds only the sub-tick remainder, never a double count.
      capturedAtMs: now,
    };
  }
}
