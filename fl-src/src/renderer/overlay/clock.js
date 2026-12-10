import { positionAt, playbackRateOf } from '../shared/position-timing.js';

// SMTC only reports the playback position every ~800ms and can lag behind the
// real playhead. Rendering straight off those samples makes the karaoke fill
// visibly stutter, so the renderer interpolates locally between them and nudges
// the anchor towards each new sample.
//
// Interpolation alone is not enough: the sample has to be aged first. A sample
// carries the instant its position was measured, and positionAt() extrapolates
// it to now, so a value that is 40 seconds old - or a copy of a 400ms-old value
// re-forwarded by the other capture source - no longer reads as the current
// playhead. Only samples with no stamp at all fall back to "assume current".
export class InterpolatedClock {
  constructor() {
    this.anchorPos = 0;
    this.anchorWall = performance.now();
    this.playing = false;
    this.offsetSec = 0;
    this.lastSamplePos = null;
    // A correction below this is spread over ~4 ticks; above it (seek, track
    // change) the clock snaps, because being smoothly wrong is worse.
    this.snapThresholdSec = 0.35;
    this.smoothing = 0.25;
    // How close the sample after a held backward jump must land to the held
    // position (plus elapsed wall time) for the jump to count as a real seek.
    this.confirmWindowSec = 0.6;
    this.pendingBack = null;
    // A backward jump past this is a real user seek - the progress bar was
    // dragged - not a stale sample. Stale timeline readings land sub-second
    // behind the playhead (the recorded traces show ~0.5s), so anything a
    // couple of seconds back is the listener moving the playhead, and holding
    // it for a confirmation tick read as "the lyric waits until the song is
    // sung there". Small backward drift still goes through the hold.
    this.seekSnapSec = 2;
    // Players commonly report the paused position again on the first Playing
    // sample after a pause; against the elapsed pause that reads as a huge
    // backward jump, so that one sample bypasses the hold.
    this.resumeGrace = false;
    // How fast the playhead runs between samples. A 1.25x video advances 25%
    // faster, and free-running at 1x would fall a fifth of a second further
    // behind on every sample.
    this.rate = 1;
  }

  setOffset(ms) {
    this.offsetSec = (Number(ms) || 0) / 1000;
  }

  // YouTube Music's extension reads the real HTMLMediaElement clock, and stamps
  // it with the page's own Date.now() at read time. It is authoritative, so a
  // backward jump is a seek/track reset, never a stale SMTC sample that should
  // be held for confirmation. The value is still aged: the same sample object is
  // re-forwarded whenever the SMTC tick fires, and every forward re-application
  // of a 400ms-old position used to rewind the fill by a whole syllable.
  syncExact(sample) {
    const now = Number.isFinite(sample.wallMs) ? sample.wallMs : performance.now();
    const pos = Math.max(0, positionAt(sample, this.wallMs()));
    this.anchorPos = pos;
    this.anchorWall = now;
    this.rate = playbackRateOf(sample);
    this.lastSamplePos = pos;
    this.pendingBack = null;
    this.resumeGrace = false;
    this.playing = sample.status === 'Playing';
  }

  // Sampled positions are stamped on the capture side with the Unix epoch, which
  // is the one clock every process on the machine agrees on. performance.now()
  // stays for the anchor maths because it cannot jump when the system clock is
  // adjusted mid-song.
  wallMs() {
    return Date.now();
  }

  // sample: { positionSec, status, wallMs?, capturedAtMs?, playbackRate?, endTimeSec? }
  onSample(sample) {
    const now = Number.isFinite(sample.wallMs) ? sample.wallMs : performance.now();
    const pos = positionAt(sample, this.wallMs());
    if (sample.status === 'Playing') {
      const grace = this.resumeGrace;
      this.resumeGrace = false;
      const previousRate = this.rate;
      this.rate = playbackRateOf(sample);
      // A held backward jump keeps the old anchor for one tick, so a single
      // stale sample cannot rewind the line; the reprojected sample above is
      // already current, so nothing is held for a repeat that carries the same
      // stamp as the one before it.
      if (pos !== this.lastSamplePos) {
        // Projected with the rate that was in force over the interval, not the
        // one this sample just reported: the playhead really did run at the old
        // speed until now.
        const predicted = this.anchorPos + ((now - this.anchorWall) / 1000) * previousRate;
        const drift = pos - predicted;
        if (grace || drift >= -this.snapThresholdSec || drift <= -this.seekSnapSec || this.confirmBack(pos, now)) {
          this.pendingBack = null;
          this.anchorPos = Math.abs(drift) < this.snapThresholdSec
            ? predicted + drift * this.smoothing
            : pos;
          this.anchorWall = now;
        }
        // Else the jump is held for one tick: the playhead keeps free-running
        // from the old anchor so a lone stale sample cannot rewind the line.
      }
      this.lastSamplePos = pos;
      this.playing = true;
    } else if (sample.status === 'Paused') {
      this.pendingBack = null;
      this.resumeGrace = true;
      this.anchorPos = pos;
      this.anchorWall = now;
      // Invalidated on purpose: the first Playing sample after a pause usually
      // repeats the paused position, and treating that as stale would keep the
      // anchor at the pause instant and jump forward by the whole pause.
      this.lastSamplePos = null;
      this.playing = false;
    }
    // Any other status (Stopped, Changing, ...) leaves the clock untouched so a
    // transient sample cannot rewind the fill mid-line.
  }

  // A backward jump past the snap threshold is either a real seek or a single
  // stale timeline sample, and the next sample tells them apart: a seek keeps
  // playing from the new position, a stale sample is followed by one that jumps
  // back past it. Holding the jump costs one tick of seek latency and buys a
  // playhead that never flickers backwards mid-line.
  confirmBack(pos, now) {
    const held = this.pendingBack;
    if (!held) {
      this.pendingBack = { pos, wall: now };
      return false;
    }
    const expected = held.pos + ((now - held.wall) / 1000) * this.rate;
    if (Math.abs(pos - expected) < this.confirmWindowSec) {
      this.pendingBack = null;
      return true;
    }
    this.pendingBack = { pos, wall: now };
    return false;
  }

  // The offset is applied on read, never baked into the anchor: folding it in
  // would let the next drift correction overwrite the user's calibration.
  pos(nowMs = performance.now()) {
    const run = this.playing ? ((nowMs - this.anchorWall) / 1000) * this.rate : 0;
    return this.anchorPos + run + this.offsetSec;
  }
}

// Free-running clock for the demo track, so every visual knob can be tuned
// without putting a song on. Same surface as InterpolatedClock.
export class DemoClock {
  constructor(loopSec) {
    this.loopSec = loopSec;
    this.t = 0;
    this.last = performance.now();
    this.playing = true;
  }

  onSample() {}

  setOffset() {}

  pos() {
    const now = performance.now();
    // Clamped: a throttled or occluded window would otherwise jump minutes.
    const dt = Math.min(0.25, (now - this.last) / 1000);
    this.last = now;
    if (this.playing) this.t = (this.t + dt) % this.loopSec;
    return this.t;
  }
}
