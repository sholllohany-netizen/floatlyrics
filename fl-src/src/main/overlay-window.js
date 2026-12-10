import { app, BrowserWindow, screen } from 'electron';
import CH from '../renderer/shared/ipc-channels.cjs';
import { overlayLayout, positionFromFracs, fracsFromPosition } from '../renderer/shared/metrics.js';
import { overlayUrl, srcPath } from './util/paths.js';
import { getSettings, setPath } from './store.js';

const WIDTH_FRACTION = 0.48;
const MAX_WIDTH = 820;

let win = null;
let shuttingDown = false;
let savePositionTimer = null;
// Suppress 'moved' persistence while main process itself repositions the window
// (relayout, remembered per-app jump, display clamp, recenter) so programmatic
// moves never overwrite the user's saved defaultPosition or another app's slot.
let suppressMovedUntil = 0;
let displayCleanup = null;

function setBoundsProgrammatic(w, bounds) {
  suppressMovedUntil = Date.now() + 250;
  if (savePositionTimer) {
    clearTimeout(savePositionTimer);
    savePositionTimer = null;
  }
  w.setBounds(bounds);
}

function displayForSaved(frac, fallbackDisplay) {
  if (frac && Number.isFinite(frac.displayId)) {
    const match = screen.getAllDisplays().find((d) => d.id === frac.displayId);
    if (match) return match;
  }
  return fallbackDisplay || screen.getPrimaryDisplay();
}

// Which app's remembered position applies right now. Supplied by index.js from
// the foreground-window report so this module never has to know how the
// foreground is detected, and so it stays testable without Windows.
let appKeyProvider = () => '';

export function setAppKeyProvider(fn) {
  appKeyProvider = typeof fn === 'function' ? fn : () => '';
}

export function beginShutdown() {
  shuttingDown = true;
}

export function getOverlay() {
  return win && !win.isDestroyed() ? win : null;
}

function windowWidthFor(area, minW) {
  return Math.max(minW, Math.min(Math.round(area.width * WIDTH_FRACTION), MAX_WIDTH));
}

function boundsFor(settings, area, frac) {
  const { blockH, minW } = overlayLayout(settings);
  return positionFromFracs(frac, windowWidthFor(area, minW), blockH, area);
}

export function createOverlayWindow() {
  const settings = getSettings();
  const frac = (settings.window && settings.window.defaultPosition) || { xFrac: 0.5, yFrac: 0.82 };
  const area = displayForSaved(frac).workArea;


  win = new BrowserWindow({
    ...boundsFor(settings, area, frac),
    frame: false,
    transparent: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true,
    acceptFirstMouse: true,
    show: false,
    paintWhenInitiallyHidden: true,
    webPreferences: {
      preload: srcPath('preload', 'overlay.preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // Sandboxed: the preload inlines the channel names instead of requiring
      // the shared file (a sandboxed preload cannot resolve a relative path),
      // so this window cannot reach Node even if its renderer is compromised.
      sandbox: true,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });

  // 'screen-saver' is the highest z-order level Windows exposes; 'floating'
  // still ends up under a fullscreen browser.
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => {
    if (!String(url || '').startsWith('app://local/')) e.preventDefault();
  });

  win.once('ready-to-show', () => {
    // `startHidden` is an auto-start preference ("启动时不显示" under 开机自启动):
    // honour it only when Windows launched the app at login (or --hidden is
    // passed), never when the user explicitly opens FloatLyrics themselves.
    const openedAtLogin = (() => {
      try { return !!app.getLoginItemSettings().wasOpenedAtLogin; } catch { return false; }
    })() || process.argv.includes('--hidden');
    if (!(settings.behavior.startHidden && openedAtLogin)) {
      win.showInactive();
      raiseOverlay(win);
    }
    send(CH.OVERLAY_VISIBLE, win.isVisible());
  });

  win.on('blur', () => raiseOverlay(win));

  // Never really close: this is a tray application, and losing the overlay
  // window means losing the WebGL/compositor surface it took a while to warm up.
  win.on('close', (e) => {
    if (!shuttingDown) {
      e.preventDefault();
      win.hide();
      send(CH.OVERLAY_VISIBLE, false);
    }
  });

  // Native drag regions move the frameless window outside renderer pointer
  // events. Persist the final position here so dragging works without opening
  // settings and survives restart/display changes.
  win.on('moved', () => {
    if (Date.now() < suppressMovedUntil) return;
    if (savePositionTimer) clearTimeout(savePositionTimer);
    savePositionTimer = setTimeout(() => {
      savePositionTimer = null;
      if (Date.now() < suppressMovedUntil) return;
      const w = getOverlay();
      if (!w) return;
      const bounds = w.getBounds();
      const display = screen.getDisplayMatching(bounds);
      const frac = { ...fracsFromPosition(bounds, display.workArea), displayId: display.id };
      setPath('window.defaultPosition', frac);
      // The app in front when the drag ended is the one this position belongs
      // to. While dragging, the overlay itself is in front, so index.js reports
      // the last *foreign* app instead of "floatlyrics" - see visibility-policy.
      if (getSettings().behavior.rememberPerApp) {
        const app = appKeyProvider();
        if (app) setPath('window.perAppPositions', { ...getSettings().window.perAppPositions, [app]: frac });
      }
      send(CH.OVERLAY_GEOMETRY, bounds);
    }, 180);
  });

  win.on('closed', () => {
    if (savePositionTimer) clearTimeout(savePositionTimer);
    savePositionTimer = null;
    if (displayCleanup) {
      displayCleanup();
      displayCleanup = null;
    }
    win = null;
  });

  applyLock(settings.behavior.locked);
  watchDisplays();
  win.loadURL(overlayUrl);
  return win;
}

export function send(channel, payload) {
  const w = getOverlay();
  if (w) w.webContents.send(channel, payload);

}

function raiseOverlay(w) {
  if (!w || w.isDestroyed() || !w.isVisible()) return;
  w.setAlwaysOnTop(true, 'screen-saver');
  w.moveTop();
}

export function ensureTopmost() {
  raiseOverlay(getOverlay());
}

export function applyLock(locked) {
  const w = getOverlay();
  if (!w) return !!locked;
  // Deliberately binary. setIgnoreMouseEvents(true, { forward: true }) is where
  // every known Electron click-through regression lives, and a forwarded-move
  // hybrid buys nothing here: unlocked means draggable, locked means invisible
  // to the mouse.
  w.setIgnoreMouseEvents(!!locked);
  raiseOverlay(w);
  send(CH.OVERLAY_LOCK, !!locked);
  return !!locked;
}

export function toggleLock() {
  const next = !getSettings().behavior.locked;
  setPath('behavior.locked', next);
  return applyLock(next);
}

export function applyVisible(visible) {
  const w = getOverlay();
  if (!w) return false;
  if (visible) {
    w.showInactive();
    raiseOverlay(w);
  } else {
    w.hide();
  }
  send(CH.OVERLAY_VISIBLE, w.isVisible());
  return w.isVisible();
}

export function toggleVisible() {
  const w = getOverlay();
  if (!w) return false;
  return applyVisible(!w.isVisible());
}

// Recomputes the size from the current settings while preserving wherever the
// user actually put it, expressed as fractions of the free space.
export function relayout() {
  const w = getOverlay();
  if (!w) return null;
  const settings = getSettings();
  const old = w.getBounds();
  const area = screen.getDisplayMatching(old).workArea;
  const bounds = boundsFor(settings, area, fracsFromPosition(old, area));
  if (bounds.x !== old.x || bounds.y !== old.y || bounds.width !== old.width || bounds.height !== old.height) {
    setBoundsProgrammatic(w, bounds);
    send(CH.OVERLAY_GEOMETRY, bounds);
  }
  return bounds;
}

// Moves the overlay to the position remembered for `app`. An app with no
// remembered position leaves the window exactly where it is: the overlay must
// never jump around for someone who never used this feature.
export function applyRememberedPosition(app) {
  const w = getOverlay();
  if (!w || !app) return false;
  const settings = getSettings();
  const frac = (settings.window.perAppPositions || {})[app];
  if (!frac || !Number.isFinite(frac.xFrac) || !Number.isFinite(frac.yFrac)) return false;
  const current = w.getBounds();
  const display = displayForSaved(frac, screen.getDisplayMatching(current));
  const bounds = boundsFor(settings, display.workArea, frac);
  if (bounds.x === current.x && bounds.y === current.y && bounds.width === current.width && bounds.height === current.height) return false;
  setBoundsProgrammatic(w, bounds);
  send(CH.OVERLAY_GEOMETRY, bounds);
  return true;
}

export function recenter() {
  const w = getOverlay();
  if (!w) return null;
  const settings = getSettings();
  const display = screen.getDisplayMatching(w.getBounds());
  const frac = { xFrac: 0.5, yFrac: 0.82, displayId: display.id };
  setPath('window.defaultPosition', frac);
  const bounds = boundsFor(settings, display.workArea, frac);
  setBoundsProgrammatic(w, bounds);
  send(CH.OVERLAY_GEOMETRY, bounds);
  return bounds;
}

export function moveTo(x, y) {
  const w = getOverlay();
  if (!w) return null;
  const b = w.getBounds();
  setBoundsProgrammatic(w, { x: Math.round(x), y: Math.round(y), width: b.width, height: b.height });
  return w.getBounds();
}

export function moveAndSave(x, y) {
  const w = getOverlay();
  if (!w) return null;
  const bounds = moveTo(x, y);
  const display = screen.getDisplayMatching(bounds);
  const frac = { ...fracsFromPosition(bounds, display.workArea), displayId: display.id };
  setPath('window.defaultPosition', frac);
  if (getSettings().behavior.rememberPerApp) {
    const appKey = appKeyProvider();
    if (appKey) setPath('window.perAppPositions', { ...getSettings().window.perAppPositions, [appKey]: frac });
  }
  send(CH.OVERLAY_GEOMETRY, bounds);
  return bounds;
}

// A resolution or DPI change can leave the window straddling a monitor that no
// longer exists. Clamp rather than recompute from fractions: clamping keeps the
// display the user chose, recomputing would pull them back to the primary.
function clampToDisplays() {
  const w = getOverlay();
  if (!w) return;
  const b = w.getBounds();
  const area = screen.getDisplayMatching(b).workArea;
  const width = Math.max(1, Math.min(b.width, area.width));
  const height = Math.max(1, Math.min(b.height, area.height));
  const x = Math.min(Math.max(b.x, area.x), area.x + area.width - width);
  const y = Math.min(Math.max(b.y, area.y), area.y + area.height - height);
  if (x !== b.x || y !== b.y || width !== b.width || height !== b.height) {
    setBoundsProgrammatic(w, { x, y, width, height });
    send(CH.OVERLAY_GEOMETRY, w.getBounds());
  }
}

function watchDisplays() {
  if (displayCleanup) displayCleanup();
  const onChange = () => clampToDisplays();
  screen.on('display-metrics-changed', onChange);
  screen.on('display-added', onChange);
  screen.on('display-removed', onChange);
  displayCleanup = () => {
    screen.removeListener('display-metrics-changed', onChange);
    screen.removeListener('display-added', onChange);
    screen.removeListener('display-removed', onChange);
  };
}









