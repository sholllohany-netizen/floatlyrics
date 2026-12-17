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

// Every on* returns an unsubscribe function; ipcRenderer itself is never exposed.
const on = (channel) => (cb) => {
  const listener = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('Overlay', {
  // Diagnostics only: a failed note must never surface as a page error.
  note: (kind, data) => { try { ipcRenderer.send(CH.DIAG_NOTE || 'diag:note', { kind: String(kind || ''), data: data || {} }); } catch { /* ignore */ } },
  onSample: on(CH.SMTC_SAMPLE),
  onLyrics: on(CH.LYRICS_LOAD),
  onNoLyrics: on(CH.LYRICS_NONE),
  onSettings: on(CH.SETTINGS_APPLY),
  onLock: on(CH.OVERLAY_LOCK),
  onVisible: on(CH.OVERLAY_VISIBLE),
  onGeometry: on(CH.OVERLAY_GEOMETRY),
  onDemo: on(CH.OVERLAY_DEMO),
  onOffset: on(CH.OVERLAY_OFFSET),
  onNotice: on(CH.APP_NOTICE),

  getBounds: () => ipcRenderer.invoke(CH.GET_BOUNDS),
  setBounds: (x, y) => ipcRenderer.invoke(CH.SET_BOUNDS, { x, y }),
  savePosition: (x, y) => ipcRenderer.invoke(CH.SAVE_POSITION, { x, y }),
  recenter: () => ipcRenderer.invoke(CH.RECENTER),

  getSettings: () => ipcRenderer.invoke(CH.SETTINGS_GET),
  setSettings: (patch) => ipcRenderer.invoke(CH.SETTINGS_SET, patch),

  // Asks main to re-send its last lyric verdict. Used when the overlay knows a
  // song is playing but has nothing on screen, which is otherwise permanent if
  // a single IPC message was lost.
  requestLyrics: () => ipcRenderer.invoke(CH.LYRICS_REPLAY),

  // The transport is addressed to the session the lyrics came from, so "next"
  // hits the same player the words came from.
  mediaCommand: (command) => ipcRenderer.invoke(CH.MEDIA_CONTROL, { command }),

  // A frameless window cannot draw its own menu, so main pops the native one.
  contextMenu: () => ipcRenderer.invoke(CH.OVERLAY_CONTEXT_MENU),

  getSongOffset: (trackKey) => ipcRenderer.invoke(CH.OFFSET_GET_SONG, { trackKey }),
  setSongOffset: (trackKey, offsetMs) => ipcRenderer.invoke(CH.OFFSET_SET_SONG, { trackKey, offsetMs }),
  nudgeOffset: (deltaMs) => ipcRenderer.invoke(CH.OFFSET_NUDGE, { deltaMs }),

  openSettings: () => ipcRenderer.invoke(CH.APP_OPEN_SETTINGS),
  openExtension: () => ipcRenderer.invoke(CH.APP_OPEN_EXTENSION),
  quit: () => ipcRenderer.invoke(CH.APP_QUIT),

  // Keyboard shortcuts pressed while the overlay itself has focus. Main runs
  // the same action the global hotkey does and immediately pushes the new
  // state back, so the overlay never has to guess whether it worked. The
  // command names are checked against a whitelist in main.
  overlayCommand: (command) => ipcRenderer.invoke(CH.OVERLAY_COMMAND, { command }),
});


