// Pure: given one SMTC envelope, decide which session the overlay should show.
// Kept free of Electron and I/O so the choice can be unit-tested against
// recorded envelopes.

// SourceAppUserModelId is whatever the player happened to register: measured
// live it is "Chrome" for a browser tab, but Win32 players report "Spotify.exe"
// and Store apps a full package id. Preference entries are typed by hand and
// usually look like a process name, so both sides lose a trailing .exe before
// matching - otherwise the shipped defaults never match any browser.
function appMatches(aumid, entry) {
  const a = String(aumid || '').toLowerCase().replace(/\.exe$/, '');
  const p = String(entry || '').toLowerCase().replace(/\.exe$/, '');
  return !!a && !!p && a.includes(p);
}

// The capture script reports a position together with the instant it was
// measured. Windows' SMTC timeline is event-driven, not a live clock: measured
// live, one Chrome session handed back the identical position for 46 seconds and
// then jumped +60.1s in a single step. Naming the stamp here - next to the policy
// that already decides "which session is this" - keeps the wire format a
// transport concern instead of something the renderer has to reverse-engineer.
//
// `emitMs` is the fallback: it claims only that the position was current when the
// script read it, which is what the app assumed before the stamp existed.
export function normalizeSmtcSession(session) {
  if (!session || typeof session !== 'object') return null;
  const stamped = Number(session.timelineUpdatedMs);
  const emitted = Number(session.emitMs);
  const rate = Number(session.playbackRate);
  return {
    ...session,
    capturedAtMs: Number.isFinite(stamped) && stamped > 0
      ? stamped
      : (Number.isFinite(emitted) && emitted > 0 ? emitted : undefined),
    playbackRate: Number.isFinite(rate) && rate > 0 ? rate : undefined,
  };
}

const DEDICATED_MUSIC_APP = /汽水|soda|qqmusic|kugou|kuwo|cloudmusic|netease|spotify|applemusic|itunes|foobar|musicbee|aimp|lx-music|yesplaymusic/i;

export function pickSession(envelope, { preferredApps = [], now = Date.now() } = {}) {
  const sessions = (envelope && Array.isArray(envelope.sessions)) ? envelope.sessions : [];
  const usable = sessions.filter((s) => s && s.title && s.status !== 'Closed');
  if (!usable.length) return null;

  const preferred = preferredApps.filter(Boolean);

  let best = null;
  let bestScore = -Infinity;
  for (const s of usable) {
    let score = 0;
    // Base gap between Playing (+200) and Paused (+40) guarantees no paused
    // preferred browser tab can ever outscore an actively playing session, even
    // when the playing session's event-driven timeline stamp is >30s old.
    if (s.status === 'Playing') score += 200;
    else if (s.status === 'Paused') score += 40;

    const rank = preferred.findIndex((p) => appMatches(s.aumid, p));
    if (rank >= 0) score += 50 - rank;

    const isMusicApp = !!(s.mediaId || DEDICATED_MUSIC_APP.test(String(s.aumid || '')));
    if (isMusicApp) score += 15;

    // A session reporting a duration is a real media player; ones that do not
    // are usually a browser tab mid-navigation.
    const duration = Number(s.endTimeSec) || 0;
    if (duration > 0) score += 5;
    if (Number.isFinite(s.positionSec)) score += 2;

    // Event-driven SMTC players (e.g. 汽水音乐) push TimelineProperties once at
    // track start (positionSec ≈ 0..0.1s) and do not emit periodic ticks while
    // playing. Project their position across elapsed wall time while inside
    // endTimeSec so they receive the active-playhead bonus and are not mistaken
    // for a frozen page after 30 seconds.
    const stamped = Number(s.timelineUpdatedMs);
    const hasStamp = Number.isFinite(stamped) && stamped > 0;
    const ageMs = hasStamp ? now - stamped : 0;
    const eventDrivenLive = s.status === 'Playing'
      && isMusicApp
      && hasStamp
      && duration > 0
      && ageMs >= 0
      && (Math.max(0, Number(s.positionSec) || 0) + ageMs / 1000) <= duration + 5;
    const effectivePos = eventDrivenLive
      ? Math.max(0, Number(s.positionSec) || 0) + ageMs / 1000
      : Number(s.positionSec);

    // Two sessions can both claim Playing: a browser tab left on an old video,
    // and the player the user is actually listening to. A playhead that has
    // moved outweighs the preferred-app bonus so a stuck tab at 0s never wins.
    if (s.status === 'Playing' && effectivePos > 0.5) score += 60;

    // A timeline nobody has touched for half a minute while still claiming to
    // play is a frozen page, not a playhead.
    if (hasStamp && ageMs > 30000 && !eventDrivenLive) score -= 40;

    if (score > bestScore) {
      bestScore = score;
      best = s;
    }
  }
  return best;
}

// Stable identity for change detection: the overlay only needs a new sample when
// the track or the playhead moved, but the clock wants every tick, so this is
// used for logging and for the lyrics orchestrator rather than for throttling.
export function sessionKey(s) {
  if (!s) return '';
  return [s.aumid || '', s.title || '', s.artist || ''].join('|');
}
