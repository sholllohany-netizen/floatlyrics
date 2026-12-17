'use strict';

const { contextBridge, ipcRenderer } = require('electron');
// Inlined copy of src/renderer/shared/ipc-channels.cjs.
//
// A sandboxed preload cannot require a relative file: with sandbox:true its
// require() resolves only electron and a few Node builtins. This list is the
// price of the sandbox - test/ipc-channels-parity.test.js fails if it drifts
// from the shared module, which stays the source of truth for main and the
// renderers.
const CH = {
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
  APP_NOTICE: 'app:notice',
  MEDIA_SAMPLE: 'media:sample',
  MEDIA_WIDGET_VISIBLE: 'media:widget-visible',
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
  APP_INFO: 'app:info',
  APP_DEFAULTS: 'app:defaults',
  APP_NOW_PLAYING: 'app:now-playing',
  APP_SOURCES_STATUS: 'app:sources-status',
  SOURCES_UPDATE: 'sources:update',
  SETTINGS_NAVIGATE: 'settings:navigate',
  CACHE_STATS: 'cache:stats',
  CACHE_CLEAR_NEGATIVE: 'cache:clear-negative',
  CACHE_CLEAR_ALL: 'cache:clear-all',
  MEDIA_CONTROL: 'media:control',
  APP_RESET_SETTINGS: 'app:reset-settings',
  APP_DIAGNOSTIC: 'app:diagnostic-pack',
  DIAG_NOTE: 'diag:note',
  FIX_NETEASE: 'app:fix-netease',
  LYRIC_SEARCH: 'lyrics:search',
  LYRIC_ADOPT: 'lyrics:adopt',
  LOCAL_LYRICS_STATUS: 'local-lyrics:status',
  LOCAL_LYRICS_SET: 'local-lyrics:set',
  LOCAL_LYRICS_CLEAR: 'local-lyrics:clear',
  OVERLAY_COMMAND: 'overlay:command',
  OVERLAY_CONTEXT_MENU: 'overlay:context-menu',
  APP_CHECK_UPDATE: 'app:check-update',
  APP_OPEN_RELEASE: 'app:open-release',
};

const on = (channel) => (cb) => {
  const listener = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('Settings', {
  get: () => ipcRenderer.invoke(CH.SETTINGS_GET),
  // Resolves to { settings, rejected } — rejected lists the dot-paths the main
  // process refused, so the panel can show why a value snapped back.
  set: (patch) => ipcRenderer.invoke(CH.SETTINGS_SET, patch),
  onApplied: on(CH.SETTINGS_APPLY),
  onNotice: on(CH.APP_NOTICE),
  // scope: 'appearance' | 'karaoke' | 'sources' | 'behavior' | 'hotkeys' | 'all'
  resetSettings: (scope) => ipcRenderer.invoke(CH.APP_RESET_SETTINGS, { scope }),
  diagnosticPack: () => ipcRenderer.invoke(CH.APP_DIAGNOSTIC),
  // Runs the same one-click NetEase fix as the tray item; resolves false if a
  // fix is already in flight.
  fixNetease: () => ipcRenderer.invoke(CH.FIX_NETEASE),

  getSongOffset: (trackKey) => ipcRenderer.invoke(CH.OFFSET_GET_SONG, { trackKey }),
  setSongOffset: (trackKey, offsetMs) => ipcRenderer.invoke(CH.OFFSET_SET_SONG, { trackKey, offsetMs }),
  nudgeOffset: (deltaMs, opts) => ipcRenderer.invoke(CH.OFFSET_NUDGE, { deltaMs, ...(opts || {}) }),

  cacheStats: () => ipcRenderer.invoke(CH.CACHE_STATS),
  clearNegative: () => ipcRenderer.invoke(CH.CACHE_CLEAR_NEGATIVE),
  clearAll: () => ipcRenderer.invoke(CH.CACHE_CLEAR_ALL),

  appInfo: () => ipcRenderer.invoke(CH.APP_INFO),
  // Shipped defaults, used by the per-row ↺. A copy, never a live reference:
  // the renderer must not be able to mutate what the main process validates.
  defaults: () => ipcRenderer.invoke(CH.APP_DEFAULTS),
  openExtension: () => ipcRenderer.invoke(CH.APP_OPEN_EXTENSION),
  checkUpdate: () => ipcRenderer.invoke(CH.APP_CHECK_UPDATE),
  openRelease: (url) => ipcRenderer.invoke(CH.APP_OPEN_RELEASE, { url }),
  nowPlaying: () => ipcRenderer.invoke(CH.APP_NOW_PLAYING),
  sourcesStatus: () => ipcRenderer.invoke(CH.APP_SOURCES_STATUS),
  // Fires whenever main logs a new decision (pick / verdict / word / search).
  // The panel refetches sourcesStatus() on its own debounce, so a burst of
  // entries costs one refresh rather than one per entry.
  onSourcesUpdate: on(CH.SOURCES_UPDATE),
  onNavigate: on(CH.SETTINGS_NAVIGATE),
  quit: () => ipcRenderer.invoke(CH.APP_QUIT),

  // Manual lyric search. search() resolves to
  //   { searchId, query, rows: [{ index, source, trackName, artistName,
  //     duration, lineCount, wordCount, wordOnly, current, adopted }] }
  // and adopt() names one of those rows by (searchId, index). Nothing but
  // metadata travels here: the lyric bodies stay in the main process until one
  // is chosen, so listing 40 candidates costs 40 short records, not 40 lyrics.
  lyricSearch: (query) => ipcRenderer.invoke(CH.LYRIC_SEARCH, query),
  lyricAdopt: (searchId, index) => ipcRenderer.invoke(CH.LYRIC_ADOPT, { searchId, index }),

  // The current recording's local .lrc override. status() -> { hasLocal,
  // trackKey, title, artist, lines, savedAt, active } and set() accepts
  // { lrc } - the title/artist of the playing song are read in main, so the
  // panel cannot save an override under the wrong song.
  localLyrics: {
    status: () => ipcRenderer.invoke(CH.LOCAL_LYRICS_STATUS),
    set: (payload) => ipcRenderer.invoke(CH.LOCAL_LYRICS_SET, payload),
    clear: () => ipcRenderer.invoke(CH.LOCAL_LYRICS_CLEAR),
  },
});

