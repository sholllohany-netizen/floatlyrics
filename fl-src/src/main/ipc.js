import { ipcMain } from 'electron';
import CH from '../renderer/shared/ipc-channels.cjs';
import defaults from '../renderer/shared/defaults.cjs';
import { getSettings, setSettings, setPath, nudgeGlobalOffset } from './store.js';
import { FORBIDDEN_KEYS, MAX_PER_SONG_OFFSETS, OFFSET_LIMIT_MS, TRACK_KEY_RE, sanitizeSettings } from './util/validate.js';
import * as overlay from './overlay-window.js';

// The only place the IPC contract is implemented. Renderers never see
// ipcRenderer; they see the promise-returning surface in the preload.
// The renderer can write one diagnostics line per interesting event. It exists
// because the overlay's decisions (which colour it painted, why it skipped one)
// are invisible from the main process and were being guessed at.
let diagSink = null;
export function setDiagSink(fn) { diagSink = typeof fn === 'function' ? fn : null; }

export function registerIpc(ctx) {
  ipcMain.on(CH.DIAG_NOTE, (_event, payload) => {
    if (!diagSink || !payload) return;
    try { diagSink(payload); } catch { /* diagnostics must never throw */ }
  });
  ipcMain.handle(CH.SETTINGS_GET, () => getSettings());

  ipcMain.handle(CH.SETTINGS_SET, (_event, patch) => {
    const { clean, rejected } = sanitizeSettings(patch);
    if (!Object.keys(clean).length) return { settings: getSettings(), rejected };
    const next = setSettings(clean);
    ctx.onSettingsChanged(next);
    return { settings: next, rejected };
  });

  ipcMain.handle(CH.GET_BOUNDS, () => { const w = overlay.getOverlay(); return w ? w.getBounds() : null; });
  ipcMain.handle(CH.SET_BOUNDS, (_event, p) => {
    if (!p) return null;
    const x = Number(p.x);
    const y = Number(p.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return overlay.moveTo(x, y);
  });
  ipcMain.handle(CH.SAVE_POSITION, (_event, p) => {
    if (!p) return null;
    const x = Number(p.x);
    const y = Number(p.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return overlay.moveAndSave(x, y);
  });
  ipcMain.handle(CH.RECENTER, () => overlay.recenter());
  ipcMain.handle(CH.LYRICS_REPLAY, () => (ctx.replayLyrics ? ctx.replayLyrics() : 'nothing'));
  ipcMain.handle(CH.APP_OPEN_SETTINGS, () => ctx.openSettings && ctx.openSettings());
  ipcMain.handle(CH.APP_OPEN_EXTENSION, () => ctx.openExtension && ctx.openExtension());
  ipcMain.handle(CH.APP_CHECK_UPDATE, () => (ctx.checkUpdate ? ctx.checkUpdate() : { ok: false, error: 'unavailable' }));
  ipcMain.handle(CH.APP_OPEN_RELEASE, (_event, payload) => (ctx.openRelease ? ctx.openRelease(payload) : false));
  ipcMain.handle(CH.APP_QUIT, () => ctx.quit());
  ipcMain.handle(CH.APP_INFO, () => ctx.appInfo());
  // Deep-copied on the way out: the panel gets a snapshot to reset single
  // fields against, and a shared reference would let it edit the defaults.
  ipcMain.handle(CH.APP_DEFAULTS, () => JSON.parse(JSON.stringify(defaults)));
  ipcMain.handle(CH.APP_NOW_PLAYING, () => ctx.nowPlaying());
  ipcMain.handle(CH.APP_SOURCES_STATUS, () => (ctx.sourcesStatus ? ctx.sourcesStatus() : null));
  ipcMain.handle(CH.MEDIA_CONTROL, (_event, { command } = {}) => (
    ctx.mediaCommand ? ctx.mediaCommand(command) : { ok: false, error: 'unavailable' }
  ));

  ipcMain.handle(CH.CACHE_STATS, () => ctx.cacheStats());
  ipcMain.handle(CH.CACHE_CLEAR_NEGATIVE, () => ctx.clearNegativeCache());
  ipcMain.handle(CH.CACHE_CLEAR_ALL, () => ctx.clearAllCache());

  // Restores a group of preferences (or all of them) to the shipped defaults.
  // Callers re-read the returned settings, so the panel and the overlay can
  // never disagree about what "default" means.
  ipcMain.handle(CH.APP_RESET_SETTINGS, (_event, { scope } = {}) => (
    ctx.resetSettings ? ctx.resetSettings(scope) : null
  ));

  ipcMain.handle(CH.APP_DIAGNOSTIC, () => (ctx.diagnosticPack ? ctx.diagnosticPack() : ''));

  // The settings panel's 一键修复网易云同步. Resolves false when a fix is
  // already running (single-flight in index.js), so the button can say so
  // instead of queueing a second run.
  ipcMain.handle(CH.FIX_NETEASE, () => (ctx.fixNetease ? ctx.fixNetease() : false));

  ipcMain.handle(CH.OVERLAY_CONTEXT_MENU, () => (
    ctx.overlayContextMenu ? ctx.overlayContextMenu() : false
  ));

  // Manual lyric search: a metadata-only result set, then an adopt call that
  // names one row. The lyric bodies stay in the main process between the two.
  ipcMain.handle(CH.LYRIC_SEARCH, (_event, query) => (
    ctx.lyricSearch ? ctx.lyricSearch(query) : { searchId: '', query: null, rows: [], errors: ['unavailable'] }
  ));
  ipcMain.handle(CH.LYRIC_ADOPT, (_event, payload) => (
    ctx.lyricAdopt ? ctx.lyricAdopt(payload) : { ok: false, error: 'unavailable' }
  ));

  // The playing recording's local override. Title and artist are read in main,
  // so the panel cannot save a lyric under the wrong song.
  ipcMain.handle(CH.LOCAL_LYRICS_STATUS, () => (
    ctx.localLyricsStatus ? ctx.localLyricsStatus() : null
  ));
  ipcMain.handle(CH.LOCAL_LYRICS_SET, (_event, payload) => (
    ctx.localLyricsSet ? ctx.localLyricsSet(payload) : { ok: false, error: 'unavailable' }
  ));
  ipcMain.handle(CH.LOCAL_LYRICS_CLEAR, () => (
    ctx.localLyricsClear ? ctx.localLyricsClear() : { ok: false, error: 'unavailable' }
  ));

  // Shortcuts pressed while the overlay has focus run the SAME actions the
  // global hotkeys and the right-click menu run. The whitelist lives in main;
  // an unknown name is refused rather than silently doing nothing.
  ipcMain.handle(CH.OVERLAY_COMMAND, (_event, payload) => (
    ctx.overlayCommand ? ctx.overlayCommand(payload) : { ok: false, error: 'unavailable' }
  ));

  ipcMain.handle(CH.OFFSET_GET_SONG, (_event, { trackKey } = {}) => {
    const s = getSettings();
    return {
      globalMs: s.offsets.globalMs,
      songMs: (trackKey && s.offsets.perSong[trackKey]) || 0,
    };
  });

  ipcMain.handle(CH.OFFSET_SET_SONG, (_event, { trackKey, offsetMs } = {}) => {
    if (typeof trackKey !== 'string' || !trackKey || FORBIDDEN_KEYS.has(trackKey) || !TRACK_KEY_RE.test(trackKey)) {
      return false;
    }
    // Written as a whole object rather than a dot path: a trackKey containing a
    // dot would otherwise address a nested key that does not exist.
    const perSong = { ...getSettings().offsets.perSong };
    const ms = Math.max(-OFFSET_LIMIT_MS, Math.min(OFFSET_LIMIT_MS, Math.round(Number(offsetMs) || 0)));
    if (ms === 0) {
      delete perSong[trackKey];
    } else {
      if (!(trackKey in perSong) && Object.keys(perSong).length >= MAX_PER_SONG_OFFSETS) {
        return false;
      }
      perSong[trackKey] = ms;
    }
    setPath('offsets.perSong', perSong);
    ctx.onOffsetsChanged && ctx.onOffsetsChanged();
    return true;
  });

  ipcMain.handle(CH.OFFSET_NUDGE, (_event, { deltaMs, reset } = {}) => {
    const next = nudgeGlobalOffset(deltaMs, { reset: !!reset });
    ctx.onOffsetsChanged && ctx.onOffsetsChanged();
    return next;
  });
}




