// A playback position is only true at the instant it was measured. Windows'
// SMTC timeline is not a live clock: it changes only when the player pushes an
// update, so the identical position comes back for tens of seconds.
//
// Measured on a live Chrome session (2026-09-14, "Money Trees"):
//   tick  0  pos=302.172  timelineStamp 46.3s old
//   tick 14  pos=362.269  stamped 0.3s ago   <- one refresh, +60.1s in a step
//   tick 29  pos=377.134  stamped 0.6s ago
// Presenting the raw value as "the position right now" therefore parked the
// playhead up to a minute behind the audio, and every refresh landed as one
// enormous jump forward - the "sometimes early, sometimes late" report.
//
// The fix is to carry the stamp alongside the position and extrapolate on read.
// Callers that own only a raw position (no stamp) keep the old behaviour.

export const DEFAULT_PLAYBACK_RATE = 1;

// Nothing legitimate freezes a timeline this long while still reporting
// Playing. Past it the extrapolation is clamped rather than trusted, so a
// stuck sample cannot run the lyric off the end of the song.
export const MAX_EXTRAPOLATION_SEC = 900;

export function playbackRateOf(sample) {
  const rate = Number(sample && sample.playbackRate);
  return Number.isFinite(rate) && rate > 0 ? rate : DEFAULT_PLAYBACK_RATE;
}

// How old the position in `sample` is, in seconds, or null when unknown.
export function sampleAgeSec(sample, nowMs) {
  const capturedAt = Number(sample && sample.capturedAtMs);
  if (!Number.isFinite(capturedAt)) return null;
  const age = (Number(nowMs) - capturedAt) / 1000;
  return Number.isFinite(age) ? age : null;
}

// The position that belongs to `nowMs`. Both `capturedAtMs` and `nowMs` are
// Unix epoch milliseconds, which every process on the machine shares - the
// renderer can call this with Date.now() against a stamp produced by the
// PowerShell capture script.
export function positionAt(sample, nowMs) {
  const base = Math.max(0, Number(sample && sample.positionSec) || 0);
  // A paused or stopped player does not advance, so its position is already
  // the right answer however old the stamp is.
  if (!sample || sample.status !== 'Playing') return base;

  const age = sampleAgeSec(sample, nowMs);
  // No stamp: the caller has nothing better than "assume it is current", which
  // is exactly what this module did before the stamp existed.
  if (age === null || age <= 0) return base;

  const advance = Math.min(age, MAX_EXTRAPOLATION_SEC) * playbackRateOf(sample);
  const position = base + advance;

  // A duration is a hard ceiling: the last line of a song must not be pushed
  // past its own end by a stale timeline.
  const duration = Number(sample.endTimeSec) || 0;
  if (duration > 0) return Math.min(position, Math.max(base, duration));
  return position;
}
