// Single source of truth for every IPC channel name. Shared by main (ESM),
// preload (CJS) and renderer (ESM) so a typo cannot silently break a channel.
'use strict';

const CH = Object.freeze({
  // main -> overlay (push)
  SMTC_SAMPLE: 'smtc:sample',
  LYRICS_LOAD: 'lyrics:load',
  LYRICS_NONE: 'lyrics:none',
  LYRICS_REPLAY: 'lyrics:replay',
  SETTINGS_APPLY: 'settings:apply',
  OVERLAY_LOCK: 'overlay:lock',
  OVERLAY_VISIBLE: 'overlay:visible',
  OVERLAY_GEOMETRY: 'overlay:geometry',
  OVERLAY_DEMO: 'overlay:demo',
  OVERLAY_OFFSET: 'overlay:offset',
  // main -> overlay + settings: one-shot user-facing message (a hotkey that
  // could not be registered, a reset that was applied, …). Pushed instead of
  // polled, because it describes something that just happened.
  APP_NOTICE: 'app:notice',
  MEDIA_SAMPLE: 'media:sample',
  MEDIA_WIDGET_VISIBLE: 'media:widget-visible',

  // overlay / settings -> main (invoke)
  GET_BOUNDS: 'overlay:get-bounds',
  SET_BOUNDS: 'overlay:set-bounds',
  SAVE_POSITION: 'overlay:save-position',
  RECENTER: 'overlay:recenter',
  SETTINGS_GET: 'settings:get',
  SETTINGS_SET: 'settings:set',
  OFFSET_GET_SONG: 'offset:get-song',
  OFFSET_SET_SONG: 'offset:set-song',
  OFFSET_NUDGE: 'offset:nudge',
  APP_OPEN_SETTINGS: 'app:open-settings',
  APP_OPEN_EXTENSION: 'app:open-extension',
  APP_QUIT: 'app:quit',
  // renderer -> main, fire-and-forget: a line in the diagnostics ring. Used for
  // things only the renderer can see (which colour it painted, why it did not).
  DIAG_NOTE: 'diag:note',
  APP_INFO: 'app:info',
  // The shipped defaults, so a single row can be reset without the renderer
  // keeping a second copy of defaults.cjs (a <select> hands back the first
  // option as "default" and a number input has no value attribute at all).
  APP_DEFAULTS: 'app:defaults',
  APP_NOW_PLAYING: 'app:now-playing',
  APP_SOURCES_STATUS: 'app:sources-status',
  // main -> settings: a new diagnostic entry landed, so the source board /
  // activity log on screen is stale. Pushed instead of waiting for the next
  // poll - the panel used to sit up to ten seconds behind reality.
  SOURCES_UPDATE: 'sources:update',
  SETTINGS_NAVIGATE: 'settings:navigate',
  CACHE_STATS: 'cache:stats',
  CACHE_CLEAR_NEGATIVE: 'cache:clear-negative',
  CACHE_CLEAR_ALL: 'cache:clear-all',
  MEDIA_CONTROL: 'media:control',
  // Restores a settings group (or everything) to the shipped defaults.
  APP_RESET_SETTINGS: 'app:reset-settings',
  // One-pasteable report of everything the app knows about the current state.
  APP_DIAGNOSTIC: 'app:diagnostic-pack',
  // One-click NetEase CloudMusic sync fix, shared by the tray and the settings
  // panel so both run the identical pipeline.
  FIX_NETEASE: 'app:fix-netease',
  // Manual lyric search. Two calls on purpose: the search keeps its result set
  // in main and answers with metadata only (source, names, duration, line and
  // word counts), so the lyric bodies never cross IPC just to be listed; the
  // adopt call names a row by the search id it came from plus its index.
  LYRIC_SEARCH: 'lyrics:search',
  LYRIC_ADOPT: 'lyrics:adopt',
  // Per-recording local .lrc overrides (pasted text or a dropped file). Keyed
  // by canonical track id, stored outside the settings file: it is user
  // content, not a preference.
  LOCAL_LYRICS_STATUS: 'local-lyrics:status',
  LOCAL_LYRICS_SET: 'local-lyrics:set',
  LOCAL_LYRICS_CLEAR: 'local-lyrics:clear',
  // Overlay-local keyboard shortcuts ask main to run the SAME action the global
  // hotkey and the right-click menu run, rather than reimplementing the lock /
  // visibility / offset logic inside the renderer.
  OVERLAY_COMMAND: 'overlay:command',
  // Overlay right-click: main pops the native menu, because a frameless
  // transparent window has no menu of its own.
  OVERLAY_CONTEXT_MENU: 'overlay:context-menu',
  // Manual update check & opening the official GitHub Releases page.
  APP_CHECK_UPDATE: 'app:check-update',
  APP_OPEN_RELEASE: 'app:open-release',
});

module.exports = CH;



