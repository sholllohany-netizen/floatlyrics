// Pure: given what Windows says is in front and what the media session is
// doing, decide whether an *automatic* reason to hide the overlay applies.
//
// Kept free of Electron so the rules can be unit tested and so index.js stays a
// wiring layer. A manual visibility toggle always wins: main clears its own
// "auto hidden" flag whenever the user toggles, so an auto-hide can never fight
// a deliberate show.

// Windows' own shell windows cover the screen while saying nothing about
// whether the user is watching something, so they never count as "fullscreen".
const SHELL_PROCESSES = [
  'explorer',
  'sihost',
  'startmenuexperiencehost',
  'shellexperiencehost',
  'searchhost',
  'textinputhost',
  'lockapp',
];

// Our own overlay, and the hidden PowerShell helper that reports the foreground
// window. Either one being "in front" says nothing about intent, and hiding on
// them would make the overlay vanish the moment it is clicked.
const SELF_PROCESSES = new Set(['floatlyrics', 'powershell', 'pwsh']);
const SHELL_SET = new Set(SHELL_PROCESSES);
const IGNORED_PROCESSES = new Set([...SELF_PROCESSES, ...SHELL_PROCESSES]);

export function normalizeProcess(name) {
  return String(name || '').trim().toLowerCase().replace(/\.exe$/, '');
}

// True when a process name is a real user-facing app rather than our own window
// or the shell. Used to key per-app remembered positions, where "floatlyrics"
// would otherwise become a key of its own.
export function isForeignProcess(name) {
  const process = normalizeProcess(name);
  return !!process && !IGNORED_PROCESSES.has(process);
}

// A pause this soon after a track change is the player's, not the user's: the
// media session blanks or flips to Paused while the next recording loads. Short
// enough that a deliberate pause right after skipping still hides the overlay.
export const TRACK_CHANGE_HIDE_GRACE_MS = 3000;

// The hide itself is delayed, so the verdict that armed the delay can be stale by
// the time it fires: the grace is armed by the player reporting Paused at the end
// of one song, and the next song may start inside it. Re-deciding on fire is what
// this answers - "was the pause still ours by the time the countdown finished?".
// No separate "did the track change" flag is needed: a switch inside the grace
// always leaves `now - lastTrackChangeAt` under it, which is the same answer.
export function shouldStillHide({ lastTrackChangeAt, now }) {
  return now - lastTrackChangeAt >= TRACK_CHANGE_HIDE_GRACE_MS;
}

export function computeAutoHide({
  autoHideFullscreen = false,
  hideOnPause = false,
  foreground = null,
  status = '',
  // How long ago the followed track last changed, in ms. `Paused` for the first
  // second or two of a switch is the player swapping sessions, not the user
  // stopping: a fast switch recovered inside the old 1.2s grace, a slower one
  // did not, and the window vanished and came back - the "it only flashes
  // sometimes" report. Infinity means "no track change on record".
  sinceTrackChangeMs = Number.POSITIVE_INFINITY,
} = {}) {
  const process = normalizeProcess(foreground && foreground.process);
  // Never hide while the user is interacting with FloatLyrics itself (or our
  // hidden helper). Windows shell surfaces (desktop, taskbar, explorer) still
  // respect hideOnPause and are only ignored for fullscreen detection.
  if (process && SELF_PROCESSES.has(process)) return { hide: false, reason: '' };
  // Pause is checked first: it is the more specific signal, and a paused
  // fullscreen player should report "pause" so the reason stays truthful.
  if (hideOnPause && status === 'Paused') {
    if (sinceTrackChangeMs < TRACK_CHANGE_HIDE_GRACE_MS) {
      return { hide: false, reason: '', suppressed: 'track-change' };
    }
    return { hide: true, reason: 'pause' };
  }
  if (autoHideFullscreen && foreground && foreground.fullscreen === true && !(process && SHELL_SET.has(process))) {
    return { hide: true, reason: 'fullscreen' };
  }
  return { hide: false, reason: '' };
}
