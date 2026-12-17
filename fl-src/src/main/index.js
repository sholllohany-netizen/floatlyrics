import { app, shell, Menu, dialog, Notification, nativeImage } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import CH from '../renderer/shared/ipc-channels.cjs';
import { registerAppScheme, installAppSchemeHandler, extensionPath, scriptPath } from './util/paths.js';
import { attachDevProbe } from './dev-probe.js';
import {
  createOverlayWindow,
  getOverlay,
  toggleLock,
  toggleVisible,
  applyLock,
  applyVisible,
  ensureTopmost,
  relayout,
  recenter,
  beginShutdown,
  send,
  applyRememberedPosition,
  setAppKeyProvider,
} from './overlay-window.js';
import { createTray, setTrayState, destroyTray } from './tray.js';
import { applyHotkeys, unregisterHotkeys } from './hotkeys.js';
import { registerIpc, setDiagSink } from './ipc.js';
import { createNeteaseFix } from './bootstrap/netease-fix.js';
import { openSettingsWindow, broadcastSettings, getSettingsWindow, sendToSettings } from './settings-window.js';
import { getSettings, setPath, nudgeGlobalOffset, resetSettingsToDefaults } from './store.js';
import { SOURCE_KEYS } from './util/validate.js';
// The same identity the orchestrator and the overlay use. Re-implementing it
// here is what let a song arriving from two sources at once look like two
// different songs, which froze the lyric and reset the karaoke fill mid-line.
import { canonicalTrackId } from '../renderer/shared/track-identity.js';
import { computeAutoHide, isForeignProcess, normalizeProcess, shouldStillHide } from './services/visibility-policy.js';
import { SmtcBridge } from './services/smtc-bridge.js';
import { DeadReckoner } from './services/dead-reckoning.js';
import { pickSession } from './services/session-picker.js';
import { choosePicked, advancePublished } from './services/source-preference.js';
import { StateLog } from './services/state-log.js';
import { createSourceHealth } from './services/source-health.js';
import { LyricCache } from './services/cache.js';
import { LrclibClient } from './services/lrclib.js';
import { WordLyricsService, DEFAULT_PROVIDERS, PROVIDER_KEYS } from './services/wordlyric.js';
import { Orchestrator } from './services/orchestrator.js';
import { createCoverColor } from './services/cover-color.js';
import { MONO_ART_PALETTE, hasOpaquePixels, lyricPalette, pickArtColor } from '../renderer/shared/art-color.js';
import { LocalLyrics } from './services/local-lyrics.js';
import { LyricSearch } from './services/lyric-search.js';
import { NeteaseFixer, humanizeFailedSteps } from './services/netease-fixer.js';
import { NeteaseNudge } from './services/netease-nudge.js';
import { BrowserBridge } from './services/browser-bridge.js';
import { createSodaNow } from './services/soda-now.js';
// The tray's transport items call this. It was extracted into its own service
// and wired into ipc.js, but the import here was never added, so every
// previous/play-pause/next click threw a ReferenceError.
import { runMediaCommand } from './services/media-control.js';
import { TelemetryUpdateService, isAllowedReleaseUrl, GITHUB_RELEASES_PAGE } from './services/telemetry-update.js';
import { isStoreBuild } from './util/edition.js';
// Interface language. The main process owns the tray menu, the dialogs and the
// notifications, so the locale has to be resolved here as well as in the panel.
import { setLocale, resolveLocale, t, translateText } from '../renderer/shared/i18n.js';

// Software compositing by default for the frameless transparent `screen-saver`
// overlay: DirectComposition / ANGLE swapchains on layered windows add DWM
// presentation queue latency (especially alongside live wallpaper / dock hooks)
// and alter glyph antialiasing. Opt into hardware acceleration explicitly via
// FLOATLYRICS_ENABLE_GPU=1 when desired.
const gpuFallbackFlag = (() => {
  try {
    return path.join(app.getPath('userData'), 'gpu-fallback');
  } catch {
    return '';
  }
})();
const gpuDisabled = process.env.FLOATLYRICS_ENABLE_GPU !== '1'
  || process.env.FLOATLYRICS_DISABLE_GPU === '1'
  || (gpuFallbackFlag && fs.existsSync(gpuFallbackFlag));
if (gpuDisabled) {
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-gpu-compositing');
  app.commandLine.appendSwitch('in-process-gpu');
  app.disableHardwareAcceleration();
}

// Chromium otherwise decides a transparent always-on-top window is occluded the
// moment anything covers it and stops painting, which shows up as a frozen or
// blank overlay that never recovers.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.setAppUserModelId('com.floatlyrics.overlay');
registerAppScheme();

process.on('uncaughtException', (err) => {
  console.error('[FloatLyrics] uncaught exception:', err);
});

let quitting = false;
let bridge = null;
let browserBridge = null;
let currentTrackKey = '';
let cache = null;
let lastPicked = null;
let lastForeground = null;
let hasMediaForTray = false;
// Single-flight guard for the NetEase fix pipeline: a second trigger while the
// first is still running (tray, settings panel, nudge notification) would race
// the same temp files and the same UAC prompt.
const fixState = { running: false };
let wordLyricsService = null;
let lineClient = null;
let lastLyricStatus = null;
let lastWordStatuses = null;
let diag = null;
// Per-source latency + breaker state, one per pipeline (line / word). Persisted
// so a restart does not re-learn that a source is dead.
let lineHealth = null;
let wordHealth = null;
let telemetryUpdate = null;
const STORE_EDITION = isStoreBuild();

// Auto-hide bookkeeping. `hidden` records that *we* hid the window, so recovery
// never re-shows a window the user hid themselves, and so a deliberate toggle
// always wins over a standing auto-hide condition.
const autoHide = { hidden: false, reason: '', lastForeign: '', lastForeignHwnd: 0 };
// Grace before hiding the overlay on a pause/idle sample. Track changes report a
// non-playing status for a few hundred milliseconds, and hiding on the first
// one of those was the flash between songs. Long enough to cover a SMTC gap,
// short enough that a real pause still feels immediate.
const AUTOHIDE_GRACE_MS = 1200;
let autoHideTimer = 0;
// When the followed track last changed. computeAutoHide uses it to tell the
// player's "Paused while swapping sessions" apart from a real pause; see
// TRACK_CHANGE_HIDE_GRACE_MS in visibility-policy.js.
let lastTrackChangeAt = 0;

// Which app's remembered window position applies. Reported as the last app that
// was in front other than the overlay itself: while dragging, the overlay is in
// front, so the app the user came from is what the position belongs to.
setAppKeyProvider(() => (getSettings().behavior.rememberPerApp ? autoHide.lastForeign : ''));

// Opened from the tray, the hotkey and the overlay's own "open settings" button,
// so all three funnel through the singleton in settings-window.js.
async function openExtensionFolder() {
  return shell.openPath(extensionPath());
}

function openSettingsPanel(tab) {
  const created = !getSettingsWindow();
  const win = openSettingsWindow(tab);
  if (created) attachDevProbe(win, 'settings');
  return true;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let gpuCrashTimes = [];
  app.on('child-process-gone', (_event, details) => {
    if (!details || details.type !== 'GPU' || details.reason === 'clean-exit') return;
    const now = Date.now();
    gpuCrashTimes = gpuCrashTimes.filter((ts) => now - ts < 60000).concat(now);
    if (gpuCrashTimes.length >= 2 && gpuFallbackFlag) {
      try { fs.writeFileSync(gpuFallbackFlag, `${new Date().toISOString()} ${details.reason}\n`); } catch { /* ignore */ }
    }
  });
  app.on('second-instance', () => {
    if (autoHideTimer) {
      clearTimeout(autoHideTimer);
      autoHideTimer = 0;
    }
    autoHide.hidden = false;
    autoHide.reason = '';
    applyVisible(true);
    if (app.isReady()) openSettingsPanel();
    syncTray();
  });
  app.on('window-all-closed', () => {});
  app.on('before-quit', () => cleanupOnQuit());
  void app.whenReady().then(start);
}

function syncTray() {
  const s = getSettings();
  const w = getOverlay();
  setTrayState({
    locked: !!s.behavior.locked,
    demo: !!s.behavior.demoMode,
    visible: w ? w.isVisible() : false,
    // The transport items are only meaningful with a session to talk to.
    hasMedia: !!(lastPicked && lastPicked.title),
    fixing: fixState.running,
    storeEdition: STORE_EDITION,
  });
}

// Matches how the settings panel addresses a song and how the orchestrator
// decides a recording changed: normalised title and artist, nothing else. One
// implementation, so the offset key, the lyric cache and the overlay cannot
// drift apart - which is exactly what used to happen.
function trackKeyFor(s) {
  return canonicalTrackId(s);
}

// The user-configured ask order, normalized to a full list: keys the saved
// order omits (or that are unknown) are appended in default order, so sorting
// by this list can never lose a source.
function sourcePriorityList() {
  const saved = getSettings().sources && Array.isArray(getSettings().sources.priority)
    ? getSettings().sources.priority
    : [];
  const known = saved.filter((k) => SOURCE_KEYS.includes(k));
  const rest = SOURCE_KEYS.filter((k) => !known.includes(k));
  return [...known, ...rest];
}

// The sources panel's toggles, applied to the two services that ask the
// network. A disabled provider answers with an empty set rather than being
// ripped out, so flipping a switch mid-song is safe and reversible. Line-level
// lyrics must come from somewhere: if both line sources are off, LRCLIB stays
// on rather than the app showing nothing at all. `priority` reorders who is
// asked first (and breaks equal-result ties) without changing who is allowed.
function applySourceToggles() {
  const s = getSettings().sources || {};
  const prio = sourcePriorityList();
  if (lineClient) {
    lineClient.enabled = {
      lrclib: s.lrclib !== false,
      netease: s.netease !== false,
    };
    if (!lineClient.enabled.lrclib && !lineClient.enabled.netease) lineClient.enabled.lrclib = true;
    lineClient.priority = prio.filter((k) => k === 'lrclib' || k === 'netease');
  }
  if (wordLyricsService) {
    const enabled = DEFAULT_PROVIDERS.filter((p) => s[PROVIDER_KEYS.get(p)] !== false);
    const sorted = [...enabled].sort(
      (a, b) => prio.indexOf(PROVIDER_KEYS.get(a)) - prio.indexOf(PROVIDER_KEYS.get(b)),
    );
    wordLyricsService.providers = sorted.length ? sorted : [...DEFAULT_PROVIDERS];
  }
}

// Word-timeline sources report names like "qishui-krc"; their rank is the
// position of the owning source key in the user's priority list.
function providerRank(source) {
  const key = String(source || '').split('-')[0];
  const idx = sourcePriorityList().indexOf(key);
  return idx === -1 ? Number.POSITIVE_INFINITY : idx;
}

// Set once at boot, then compared on every settings write: only a real change
// of the source toggles justifies re-resolving the playing song. The compare
// itself runs inside ready()'s onSettingsChanged, where the orchestrator lives.
let lastSourcesSnapshot = null;

function applyForeground(foreground) {
  const s = getSettings();
  let foreignChanged = false;
  if (foreground && isForeignProcess(foreground.process)) {
    const app = normalizeProcess(foreground.process);
    const hwnd = Number(foreground.hwnd) || 0;
    if (app !== autoHide.lastForeign) {
      autoHide.lastForeign = app;
      foreignChanged = true;
      // An app with no remembered position leaves the overlay where it is, so
      // this is a no-op until the user has actually placed it once per app.
      if (s.behavior.rememberPerApp) applyRememberedPosition(app);
    }
    if (hwnd && hwnd !== autoHide.lastForeignHwnd) {
      autoHide.lastForeignHwnd = hwnd;
      foreignChanged = true;
    }
  }
  const { hide, reason } = computeAutoHide({
    autoHideFullscreen: !!s.behavior.autoHideFullscreen,
    hideOnPause: !!s.behavior.hideOnPause,
    foreground,
    status: lastPicked ? lastPicked.status : '',
    sinceTrackChangeMs: lastTrackChangeAt ? Date.now() - lastTrackChangeAt : Number.POSITIVE_INFINITY,
  });
  // Cancel any pending hide countdown immediately when the hide condition clears,
  // even while autoHide.hidden is still false (the previous early return made
  // timer cancellation unreachable and caused a blink on brief pauses).
  if (!hide && autoHideTimer) {
    clearTimeout(autoHideTimer);
    autoHideTimer = 0;
  }
  if (!hide && foreignChanged && !autoHide.hidden) {
    ensureTopmost();
  }
  if (hide === autoHide.hidden) return;
  // At launch nothing has been picked yet, so "no status" reads as "not playing"
  // and the overlay hid itself a moment after appearing. That hide-show pair was
  // the flash people saw when the app opened.
  if (hide && !lastPicked) return;
  if (hide) {
    if (autoHideTimer) return;
    const armedStatus = (lastPicked && lastPicked.status) || '';
    const armedTitle = (lastPicked && lastPicked.title) || '';
    autoHideTimer = setTimeout(() => {
      autoHideTimer = 0;
      if (autoHide.hidden) return;
      const cur = getSettings();
      const still = computeAutoHide({
        autoHideFullscreen: !!cur.behavior.autoHideFullscreen,
        hideOnPause: !!cur.behavior.hideOnPause,
        foreground: lastForeground,
        status: lastPicked ? lastPicked.status : '',
        sinceTrackChangeMs: lastTrackChangeAt ? Date.now() - lastTrackChangeAt : Number.POSITIVE_INFINITY,
      });
      if (!still.hide) return;
      if (still.reason === 'paused' && !shouldStillHide({ lastTrackChangeAt, now: Date.now() })) {
        if (diag) {
          diag.write('hide-skipped', {
            reason: still.reason,
            sinceTrackChangeMs: Date.now() - lastTrackChangeAt,
            armedTitle,
            movedTo: (lastPicked && lastPicked.title) || '',
          }, { key: 'hide-skipped' });
        }
        return;
      }
      // Never take ownership of a window the user already hid manually.
      const overlayWin = getOverlay();
      if (!overlayWin || !overlayWin.isVisible()) return;
      autoHide.hidden = true;
      autoHide.reason = still.reason || reason;
      if (diag) {
        diag.write('hide', {
          reason: autoHide.reason,
          sinceTrackChangeMs: Date.now() - lastTrackChangeAt,
          armedStatus,
          status: (lastPicked && lastPicked.status) || '',
          title: armedTitle,
        }, { key: 'hide' });
      }
      applyVisible(false);
      syncTray();
    }, AUTOHIDE_GRACE_MS);
    return;
  }
  autoHide.hidden = false;
  autoHide.reason = '';
  applyVisible(true);
  syncTray();
}

// The renderer adds totalMs to its clock on read; the anchor is never touched,
// so a calibration survives the next SMTC sample.
function pushOffsets({ syncPanel = false } = {}) {
  const s = getSettings();
  const songMs = currentTrackKey ? s.offsets.perSong[currentTrackKey] || 0 : 0;
  send(CH.OVERLAY_OFFSET, {
    globalMs: s.offsets.globalMs,
    songMs,
    totalMs: s.offsets.globalMs + songMs,
  });
  if (syncPanel) broadcastSettings(s);
}

const OFFSET_STEP_MS = 500;

function nudgeOffset(deltaMs) {
  nudgeGlobalOffset(deltaMs);
  pushOffsets({ syncPanel: true });
}

// One-shot user-facing message. It goes to both windows because the same fact
// (a hotkey taken by another program, a reset that was applied) is worth seeing
// wherever the user happens to be looking.
//
// Gated by behavior.showNotices, and gated HERE rather than at each call site:
// the notices float over the lyrics, so a user who finds them intrusive wants
// them gone everywhere, not one call site at a time. A settings write flips the
// flag and the next notice simply does not go out — no restart, no stale OSD.
//
// The `t()` lookup happens in the callers, so a muted notice costs nothing.
function notice(text, ms) {
  if (!text) return;
  if (!getSettings().behavior.showNotices) return;
  const payload = { text, ms: Number(ms) || 4000 };
  send(CH.APP_NOTICE, payload);
  sendToSettings(CH.APP_NOTICE, payload);
}

/**
 * Windows-drawn surfaces need translating by hand.
 *
 * A modal dialog and a system notification are painted by Windows from strings
 * handed to Electron — there is no renderer document, so the i18n text-node
 * walk can never see them. Every such string therefore has to be looked up
 * explicitly.
 *
 * Doing that at each call site would leave the next dialog someone adds
 * untranslated. Wrapping the two Electron entry points instead means the whole
 * file is covered by one place, including calls added later.
 *
 * It also has to be usable piecewise. A message assembled as `a + b + c` cannot
 * be looked up as one key, because the key would have to be the exact
 * concatenation; each fragment is translated before it is joined instead, so
 * the assembled result is English throughout.
 *
 * It goes through `translateText` rather than `t` so that sentences carrying
 * runtime values (`\n\n注意：你的网易云版本 3.1.25 未在…`) still match, via the
 * catalogue's `{placeholder}` patterns. When nothing matches it returns the
 * input unchanged, so a missing entry leaves the Chinese text in place rather
 * than putting a raw key on screen.
 */
const say = (text) => {
  if (typeof text !== 'string' || !text) return text;
  const out = translateText(text);
  return out === null || out === undefined ? text : out;
};

async function msgBox(opts) {
  return dialog.showMessageBox({
    ...opts,
    title: say(opts.title),
    message: say(opts.message),
    detail: say(opts.detail),
    checkboxLabel: say(opts.checkboxLabel),
    buttons: Array.isArray(opts.buttons) ? opts.buttons.map(say) : opts.buttons,
  });
}

function notify(opts) {
  return new Notification({ ...opts, title: say(opts.title), body: say(opts.body) }).show();
}

// Which language the main process draws its own strings in.
//
// `app.getLocale()` reports the OS locale, which is what 'auto' follows. A user
// who pinned a language gets that instead. Called at boot and again on every
// settings write, so flipping the selector relabels the tray menu immediately
// rather than at the next launch.
function applyInterfaceLanguage(settings) {
  const choice = (settings && settings.behavior && settings.behavior.language) || 'auto';
  let system = 'en';
  try {
    system = app.getLocale() || 'en';
  } catch {
    /* before ready, or an exotic platform: fall through with the default */
  }
  return setLocale(resolveLocale(choice, system));
}

// "Start with Windows" only means anything for an installed build: in a dev run
// the login item would point at electron.exe, so logging in would spawn a bare
// Electron process with no app behind it.
function applyAutoStart(settings) {
  if (!app.isPackaged) return false;
  const want = !!(settings.behavior && settings.behavior.autoStart);
  try {
    if (app.getLoginItemSettings().openAtLogin !== want) {
      app.setLoginItemSettings({ openAtLogin: want, path: process.execPath });
    }
    return true;
  } catch (err) {
    console.warn('[FloatLyrics] autostart failed:', err && err.message);
    return false;
  }
}

// Transport commands are addressed to the session the overlay is following, so
// "next" hits the same player the lyrics came from when several are open.
function mediaCommand(command) {
  return runMediaCommand(command, (lastPicked && lastPicked.aumid) || '', scriptPath('media-control.ps1'));
}

function doToggleLock() {
  toggleLock();
  broadcastSettings(getSettings());
  syncTray();
}

function doToggleVisible() {
  if (autoHideTimer) {
    clearTimeout(autoHideTimer);
    autoHideTimer = 0;
  }
  // A deliberate show/hide cancels any standing auto-hide, so the overlay can
  // never be pulled back out from under the user by the condition it was
  // hiding from (it stays visible until that condition clears and returns).
  autoHide.hidden = false;
  autoHide.reason = '';
  toggleVisible();
  syncTray();
}

function doToggleDemo() {
  const next = !getSettings().behavior.demoMode;
  setPath('behavior.demoMode', next);
  send(CH.OVERLAY_DEMO, next);
  broadcastSettings(getSettings());
  syncTray();
}

function cleanupOnQuit() {
  if (quitting) return;
  quitting = true;
  if (autoHideTimer) {
    clearTimeout(autoHideTimer);
    autoHideTimer = 0;
  }
  beginShutdown();
  if (bridge) bridge.stop();
  if (browserBridge) browserBridge.stop();
  if (telemetryUpdate) telemetryUpdate.stop();
  // Write the latency/breaker snapshot now: the debounced save would otherwise
  // lose the last few seconds of samples on every clean exit.
  try { lineHealth?.flush(); } catch { /* never block quitting on stats */ }
  try { wordHealth?.flush(); } catch { /* same */ }
  unregisterHotkeys();
  destroyTray();
}

function quitApp() {
  cleanupOnQuit();
  app.quit();
}

// Opening DNS + TCP + TLS for the hosts the first lookup will hit.
//
// A cold connection costs 150-300ms on this network, and the first track after
// launch pays it inside the lyric budget, on top of the search itself. The
// probes are deliberately tiny and their results are thrown away - all they are
// for is leaving warm sockets in the pool.
//
// kugou is missing on purpose: msearchcdn.kugou.com answers with a certificate
// for a different hostname on some of its CDN nodes, so undici refuses it
// (ERR_TLS_CERT_ALTNAME_INVALID). That is also why the kugou provider fails in
// bursts; the per-source breaker in source-health.js is what keeps those bursts
// out of the critical path.
let warmedHosts = false;
function warmLyricHosts(settings) {
  if (warmedHosts) return;
  warmedHosts = true;
  const src = (settings && settings.sources) || {};
  const probes = [];
  if (src.lrclib !== false) probes.push('https://lrclib.net/api/search?q=a');
  if (settings?.appearance?.fillColorFromArt) probes.push('https://itunes.apple.com/search?term=a&entity=song&limit=1');
  if (src.qq !== false) probes.push('https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?format=json&key=a');
  const ua = `FloatLyrics/${app.getVersion()} (warmup)`;
  for (const url of probes) {
    void fetch(url, {
      headers: { 'User-Agent': ua },
      signal: AbortSignal.timeout(3000),
    }).then((res) => res.arrayBuffer()).catch(() => {});
  }
}

function start() {
  installAppSchemeHandler();
  const settings = getSettings();
  // Before anything draws: the tray, the dialogs and every notification read
  // their strings through t(), so the locale has to be settled first.
  applyInterfaceLanguage(settings);
  createOverlayWindow();
  warmLyricHosts(settings);

  const neteaseFixer = STORE_EDITION ? null : new NeteaseFixer();
  const neteaseNudge = STORE_EDITION ? null : new NeteaseNudge({ statePath: path.join(app.getPath('userData'), 'netease-nudge.json') });
  // Detection, prompt, download and install live in their own module now; the
  // only thing it borrows is the running flag, which the tray reads too.
  const { fixNeteaseSync, showNudgePrompt, showNudgeVerified, showNudgeStale } = STORE_EDITION
    ? {
        fixNeteaseSync: async () => {
          await msgBox({
            type: 'info',
            title: 'FloatLyrics',
            message: '微软商店版不包含第三方客户端组件写入功能。网易云桌面版将自动使用本地时间估算同步歌词，或在网页版搭配浏览器扩展使用。',
          });
          return false;
        },
        showNudgePrompt: () => {},
        showNudgeVerified: () => {},
        showNudgeStale: () => {},
      }
    : createNeteaseFix({
        fixer: neteaseFixer,
        nudge: neteaseNudge,
        say,
        msgBox,
        notify,
        syncTray,
        state: fixState,
      });

  const actions = {
    toggleLock: doToggleLock,
    toggleVisible: doToggleVisible,
    toggleDemo: doToggleDemo,
    openSettings: openSettingsPanel,
    openExtension: openExtensionFolder,
    fixNetease: fixNeteaseSync,
    recenter,
    offsetPlus: () => nudgeOffset(OFFSET_STEP_MS),
    offsetMinus: () => nudgeOffset(-OFFSET_STEP_MS),
    // The tray's 上一首 / 播放暂停 / 下一首 read these names. They were missing
    // from this object while mediaCommand existed, so every transport item in
    // the tray menu was a no-op - enabled, clickable, and silent.
    mediaPrev: () => mediaCommand('previous'),
    mediaToggle: () => mediaCommand('toggle'),
    mediaNext: () => mediaCommand('next'),
    quit: quitApp,
  };

  // Shortcuts pressed while the overlay window itself has focus. The overlay
  // cannot run these itself: locking, hiding and the offset all live in main,
  // and a renderer that reimplemented them would drift from the tray and the
  // global hotkeys. The map IS the whitelist - a name that is not a key here is
  // refused, so a typo in the renderer can never fall through to a default.
  const overlayCommands = {
    toggleVisible: doToggleVisible,
    toggleLock: doToggleLock,
    toggleDemo: doToggleDemo,
    offsetPlus: () => nudgeOffset(OFFSET_STEP_MS),
    offsetMinus: () => nudgeOffset(-OFFSET_STEP_MS),
    recenter: () => recenter(),
    openSettings: () => openSettingsPanel(),
    mediaPrevious: () => mediaCommand('previous'),
    mediaToggle: () => mediaCommand('toggle'),
    mediaNext: () => mediaCommand('next'),
  };

  const cacheDir = path.join(app.getPath('userData'), 'lyrics-cache');
  // Which source was followed, which recording its lyric was resolved for, and
  // every time the renderer had to ask again. The overlay has no console, so
  // this file is the only record of a lyric that failed to follow the music.
  diag = new StateLog(path.join(app.getPath('userData'), 'diag.ndjson'));
  setDiagSink(({ kind, data }) => diag && diag.write('app', { kind, ...(data || {}) }, { key: 'app' }));
  diag.write('start', { version: app.getVersion(), electron: process.versions.electron }, { key: 'start' });

  // "The log isn't timely" was a poll that ran every ten seconds, so a track
  // change could sit stale on screen for the whole gap. Every accepted entry
  // now pushes; bursts are coalesced because a single resolve writes four to
  // six entries inside one second and each refresh rebuilds the whole board.
  let sourcesPush = null;
  diag.onWrite = () => {
    // Nobody is looking: the panel is closed, so this is not a wake-up call.
    if (!getSettingsWindow()) return;
    if (sourcesPush) return;
    sourcesPush = setTimeout(() => {
      sourcesPush = null;
      sendToSettings(CH.SOURCES_UPDATE, { at: Date.now() });
    }, 200);
    if (sourcesPush.unref) sourcesPush.unref();
  };

  let lastHotkeysSnapshot = JSON.stringify(settings.hotkeys || {});
  let lastAutoStart = !!settings.behavior?.autoStart;
  let lastLanguage = settings.behavior?.language || 'auto';
  let lastLocked = !!settings.behavior?.locked;
  let lastDemo = !!settings.behavior?.demoMode;
  let lastAnonymousStats = settings.behavior?.anonymousStats !== false;
  let lastLayoutSnapshot = JSON.stringify({
    fontSizePx: settings.appearance?.fontSizePx,
    visibleLines: settings.appearance?.visibleLines,
    lineSpacingPx: settings.appearance?.lineSpacingPx,
    pillEnabled: settings.appearance?.pillEnabled,
    pillPaddingX: settings.appearance?.pillPaddingX,
    showTranslation: settings.appearance?.showTranslation,
    translationScale: settings.appearance?.translationScale,
    showMetaCard: settings.behavior?.showMetaCard,
  });

  const ctx = {
    onSettingsChanged(next) {
      const snapshot = JSON.stringify(next.sources || {});
      const sourcesChanged = lastSourcesSnapshot !== null && snapshot !== lastSourcesSnapshot;
      lastSourcesSnapshot = snapshot;
      if (sourcesChanged) {
        applySourceToggles();
        if (orchestrator) {
          const result = orchestrator.refresh(lastPicked);
          diag.write('sources', { changed: true, reResolve: result }, { key: 'sources' });
        }
      }
      send(CH.SETTINGS_APPLY, next);
      broadcastSettings(next);

      const layoutSnap = JSON.stringify({
        fontSizePx: next.appearance?.fontSizePx,
        visibleLines: next.appearance?.visibleLines,
        lineSpacingPx: next.appearance?.lineSpacingPx,
        pillEnabled: next.appearance?.pillEnabled,
        pillPaddingX: next.appearance?.pillPaddingX,
        showTranslation: next.appearance?.showTranslation,
        translationScale: next.appearance?.translationScale,
        showMetaCard: next.behavior?.showMetaCard,
      });
      if (layoutSnap !== lastLayoutSnapshot) {
        lastLayoutSnapshot = layoutSnap;
        relayout();
      }

      const locked = !!next.behavior?.locked;
      const demo = !!next.behavior?.demoMode;
      const language = next.behavior?.language || 'auto';
      const autoStart = !!next.behavior?.autoStart;
      const hotkeysSnap = JSON.stringify(next.hotkeys || {});

      if (locked !== lastLocked) {
        lastLocked = locked;
        applyLock(locked);
      }
      if (demo !== lastDemo) {
        lastDemo = demo;
        send(CH.OVERLAY_DEMO, demo);
      }
      if (language !== lastLanguage) {
        lastLanguage = language;
        applyInterfaceLanguage(next);
      }
      if (hotkeysSnap !== lastHotkeysSnapshot) {
        lastHotkeysSnapshot = hotkeysSnap;
        const unavailable = applyHotkeys(next, actions);
        if (unavailable.length) notice(t('这些快捷键被别的程序占用了：{list}', { list: unavailable.join('、') }), 6000);
      }
      if (autoStart !== lastAutoStart) {
        lastAutoStart = autoStart;
        applyAutoStart(next);
      }
      const anonymousStats = next.behavior?.anonymousStats !== false;
      if (anonymousStats !== lastAnonymousStats) {
        lastAnonymousStats = anonymousStats;
        if (telemetryUpdate) telemetryUpdate.setEnabled(anonymousStats);
      }
      applyForeground(lastForeground);
      if (next.appearance?.fillColorFromArt && lastPicked && lastPicked.title) {
        send(CH.SMTC_SAMPLE, withCoverColor(lastPicked));
      }
      if (locked !== lastLocked || demo !== lastDemo || language !== lastLanguage) syncTray();
      else syncTray();
    },
    onOffsetsChanged: () => pushOffsets({ syncPanel: true }),
    openSettings: openSettingsPanel,
    openExtension: openExtensionFolder,
    checkUpdate: () => (telemetryUpdate
      ? telemetryUpdate.checkForUpdates()
      : { ok: false, error: 'unavailable', releaseUrl: GITHUB_RELEASES_PAGE }),
    openRelease: ({ url } = {}) => {
      const target = isAllowedReleaseUrl(url) ? url : GITHUB_RELEASES_PAGE;
      void shell.openExternal(target);
      return true;
    },
    // The settings panel's one-click entry shares this pipeline with the tray.
    fixNetease: () => fixNeteaseSync(),
    quit: quitApp,
    // The overlay's own transport buttons and the tray's items address the same
    // session, so both funnel through here.
    mediaCommand,
    // Restores a settings group (or all preferences) to the shipped defaults.
    // Routed through onSettingsChanged so a source reset re-resolves the song
    // that is playing, exactly like a manual toggle would.
    resetSettings: (scope) => {
      const out = resetSettingsToDefaults(scope);
      ctx.onSettingsChanged(out.settings);
      diag.write('reset', { scope: scope || 'all', groups: out.reset }, { key: 'reset' });
      return { settings: out.settings, reset: out.reset };
    },
    // Everything the app knows about itself, in one pasteable block: the first
    // thing to ask for when a lyric "does not match", instead of a screenshot.
    diagnosticPack: () => {
      const s = getSettings();
      const st = ctx.sourcesStatus();
      const stats = ctx.cacheStats();
      const last = st.lastLyric;
      const L = [];
      L.push('FloatLyrics 诊断包');
      L.push(`版本 ${app.getVersion()} · Electron ${process.versions.electron} · ${process.platform} ${process.arch}`);
      L.push(`时间 ${new Date().toLocaleString()}`);
      L.push('');
      L.push(`[正在播放] ${st.nowPlaying ? `${st.nowPlaying.title} — ${st.nowPlaying.artist || '未知歌手'} (${st.nowPlaying.status || '—'})` : '没有检测到音乐'}`);
      L.push(`[歌词判定] ${!last ? '还没有判定' : last.none
        ? `未找到（${last.reason || '未知原因'}）`
        : `${last.wordSource ? '逐字' : '逐行'} · ${last.wordSource || last.source || '—'}${last.lines ? ` · ${last.lines} 行` : ''}${last.partsLines ? ` · 逐字行 ${last.partsLines}` : ''}`}`);
      L.push(`[浏览器扩展] ${st.extensionConnected ? '已连接' : '未连接（走系统识别）'}`);
      L.push(`[来源开关] ${SOURCE_KEYS.map((k) => `${k}=${s.sources[k] === false ? 'off' : 'on'}`).join(' ')}`);
      L.push(`[来源优先级] ${(s.sources.priority || []).join(' > ')}`);
      L.push(`[缓存] ${stats.positive} 首正 / ${stats.negative} 首负 / ${(stats.bytes / 1024).toFixed(1)} KB`);
      L.push(`[偏移] 全局 ${s.offsets.globalMs}ms · 本曲 ${(currentTrackKey && s.offsets.perSong[currentTrackKey]) || 0}ms`);
      L.push(`[外观] ${s.appearance.fontSizePx}px ${s.appearance.fontFamily} 字重${s.appearance.fontWeight} 行数${s.appearance.visibleLines} 不透明度${s.appearance.textOpacity} 描边${s.appearance.strokeEnabled ? 'on' : 'off'} 发光${s.appearance.glowEnabled ? 'on' : 'off'} 胶囊${s.appearance.pillEnabled ? 'on' : 'off'} 最大宽度${s.appearance.maxWidthPct} 跟随封面取色${s.appearance.fillColorFromArt ? 'on' : 'off'} 预设${s.appearance.presetId} 双语${s.appearance.showTranslation ? 'on' : 'off'} 译文比例${s.appearance.translationScale}`);
      // The two answers that are NOT cache entries: a lyric the user picked by
      // hand and one they supplied outright. Without them a support dump cannot
      // explain why the screen shows something no source would have returned.
      const localState = localLyrics.status(lastPicked);
      L.push(`[本地歌词] ${localState.hasLocal ? `有（${localState.lines} 行，${new Date(localState.savedAt).toLocaleString('zh-CN')}）` : '无'}`);
      L.push(`[卡拉OK] ${s.karaoke.enabled ? 'on' : 'off'} · 羽化${s.karaoke.fillFeatherPx}px · 行级进度条${s.karaoke.lineProgress === false ? 'off' : 'on'}`);
      L.push(`[行为] 锁定${s.behavior.locked ? 'on' : 'off'} 开机自启${s.behavior.autoStart ? 'on' : 'off'} 全屏隐藏${s.behavior.autoHideFullscreen ? 'on' : 'off'} 暂停隐藏${s.behavior.hideOnPause ? 'on' : 'off'} 记住每个程序${s.behavior.rememberPerApp ? 'on' : 'off'}`);
      L.push(`[热键] ${Object.entries(s.hotkeys).map(([k, v]) => `${k}=${v}`).join(' ')}`);
      L.push('');
      L.push('[最近事件]');
      for (const e of (st.recent || []).slice(0, 20)) {
        L.push(`${new Date(e.t).toLocaleTimeString('zh-CN')} ${String(e.kind || '')} ${JSON.stringify(e).slice(0, 200)}`);
      }
      return L.join('\n');
    },
    // A frameless transparent window cannot draw a menu, so the overlay asks and
    // main pops the native one. Items are disabled rather than hidden when there
    // is no session to talk to.
    overlayContextMenu: () => {
      const w = getOverlay();
      if (!w) return false;
      const s = getSettings();
      const hasMedia = !!(lastPicked && lastPicked.title);
      Menu.buildFromTemplate([
        { label: s.behavior.locked ? t('解锁歌词（可拖动）') : t('锁定歌词（鼠标穿透）'), click: doToggleLock },
        { label: t('显示 / 隐藏歌词'), click: doToggleVisible },
        { type: 'separator' },
        { label: t('歌词提前 500ms'), click: () => nudgeOffset(-OFFSET_STEP_MS) },
        { label: t('歌词推迟 500ms'), click: () => nudgeOffset(OFFSET_STEP_MS) },
        { label: t('重新识别这首歌'), click: () => { if (ctx.replayLyrics) ctx.replayLyrics(); } },
        { label: t('重新居中'), click: () => recenter() },
        { type: 'separator' },
        { label: t('上一首'), enabled: hasMedia, click: () => mediaCommand('previous') },
        { label: t('播放 / 暂停'), enabled: hasMedia, click: () => mediaCommand('toggle') },
        { label: t('下一首'), enabled: hasMedia, click: () => mediaCommand('next') },
        { type: 'separator' },
        { label: t('设置…'), click: () => openSettingsPanel() },
      ]).popup({ window: w });
      return true;
    },
    // Manual lyric search. The search fans out to every enabled source, keeps
    // the lyric bodies in main and answers with metadata; adopting a row names
    // it back to us and writes it under the playing recording's key, so the
    // overlay reloads it exactly like a provider answer.
    lyricSearch: (query) => lyricSearch.search(query, {
      current: lastPicked && lastPicked.title
        ? {
          title: lastPicked.title,
          artist: lastPicked.artist || '',
          source: (lastLyricStatus && (lastLyricStatus.wordSource || lastLyricStatus.source)) || '',
          endTimeSec: lastPicked.endTimeSec || 0,
        }
        : null,
    }),
    lyricAdopt: ({ searchId, index } = {}) => {
      const found = lyricSearch.adopt(searchId, index);
      if (!found.ok) return found;
      if (!lastPicked || !lastPicked.title) return { ok: false, error: 'no-track' };
      const out = orchestrator.adoptRow(lastPicked, found.row);
      diag.write('adopt', {
        ok: out.ok,
        error: out.error || '',
        kind: found.row.kind,
        source: found.row.source,
        index: found.row.index,
        title: lastPicked.title,
      }, { key: 'adopt' });
      // Says what changed, because the row the user clicked and the lyric that
      // appears are two different things to a person watching the overlay. The
      // source and kind travel back too: the panel names the winner in its own
      // toast, and it can only do that if we tell it which row won.
      if (out.ok) notice(t('已改用「{src}」的歌词', { src: found.row.source }), 3000);
      return { ...out, source: found.row.source, kind: found.row.kind, rows: found.rows };
    },
    // The playing recording's local .lrc override. Both writes re-resolve the
    // song so the change is visible without waiting for the next track change;
    // a bypassCache resolve still consults the override first, so saving costs
    // no network traffic.
    // `localLyricsStatus` gains `active`: is the stored override the lyric
    // currently on screen, or is a provider's version showing while the
    // override sits unused? The panel labels the former 正在生效.
    localLyricsStatus: () => {
      const st = localLyrics.status(lastPicked);
      return { ...st, active: !!(lastLyricStatus && !lastLyricStatus.none && lastLyricStatus.source === 'local') };
    },
    localLyricsSet: ({ lrc } = {}) => {
      const out = localLyrics.set(lastPicked, lrc);
      diag.write('local-lyrics', { action: 'set', ok: out.ok, error: out.error || '', lines: out.status ? out.status.lines : 0 }, { key: 'local-lyrics' });
      if (out.ok) {
        if (lastPicked && lastPicked.title && orchestrator) orchestrator.refresh(lastPicked);
        notice(t('已应用本地歌词'), 3000);
      }
      return out;
    },
    localLyricsClear: () => {
      const out = localLyrics.clear(lastPicked);
      diag.write('local-lyrics', { action: 'clear', ok: out.ok }, { key: 'local-lyrics' });
      if (out.ok) {
        if (lastPicked && lastPicked.title && orchestrator) orchestrator.refresh(lastPicked);
        notice(t('已移除本地歌词'), 3000);
      }
      return out;
    },
    // Keyboard shortcuts pressed while the overlay has focus. The action runs
    // through the same functions the tray and the global hotkeys use, and each
    // of those pushes the new state back to the overlay, so the renderer never
    // has to guess whether it worked.
    overlayCommand: ({ command } = {}) => {
      const fn = overlayCommands[command];
      if (typeof fn !== 'function') return { ok: false, error: 'unknown-command' };
      try {
        fn();
      } catch (err) {
        return { ok: false, error: (err && err.message) || String(err) };
      }
      return { ok: true, command };
    },
    appInfo: () => ({
      version: app.getVersion(),
      electron: process.versions.electron,
      platform: `${process.platform} ${process.arch}`,
      configPath: path.join(app.getPath('userData'), 'config.json'),
      cacheDir,
      extensionDir: extensionPath(),
      storeEdition: STORE_EDITION,
    }),
    nowPlaying: () => ({
      sample: lastPicked,
      trackKey: currentTrackKey,
      songMs: currentTrackKey ? getSettings().offsets.perSong[currentTrackKey] || 0 : 0,
      globalMs: getSettings().offsets.globalMs,
    }),
    cacheStats: () => (cache ? cache.stats() : { positive: 0, negative: 0, bytes: 0 }),
    clearNegativeCache: () => (cache ? cache.clearNegative() : 0),
    clearAllCache: () => (cache ? cache.clearAll() : 0),
    // Re-sends the verdict for the recording that is playing *now*, resolving it
    // if there is none. The overlay asks for this whenever the words it has do
    // not belong to the sample being played, which is the only repair available
    // for a message lost in flight or a change the debounce never let through.
    replayLyrics: () => {
      const result = orchestrator ? orchestrator.reconcile(lastPicked) : 'nothing';
      diag.write('reconcile', {
        result,
        id: canonicalTrackId(lastPicked || {}),
        title: (lastPicked && lastPicked.title) || '',
      }, { key: 'reconcile' });
      return result;
    },
    // Live picture for the sources panel: which toggles are on, what is
    // playing, what the last resolution decided, and the recent decisions.
    sourcesStatus: () => {
      const s = getSettings();
      let extensionConnected = false;
      try { extensionConnected = !!browserBridge && browserBridge.ageMs() < 10000; } catch {}
      return {
        sources: { ...(s.sources || {}) },
        priority: sourcePriorityList(),
        nowPlaying: lastPicked && lastPicked.title
          ? { title: lastPicked.title, artist: lastPicked.artist || '', status: lastPicked.status || '' }
          : null,
        lastLyric: lastLyricStatus,
        wordStatuses: lastWordStatuses,
        extensionConnected,
        recent: diag ? diag.read().slice(-40).reverse() : [],
        // Latency + breaker state per source. Kept separated by pipeline
        // because `netease` appears in both with very different timings (line
        // search vs per-character lookup); merging would misreport one of them.
        health: {
          line: lineHealth ? lineHealth.snapshot() : {},
          word: wordHealth ? wordHealth.snapshot() : {},
        },
      };
    },
  };

  registerIpc(ctx);

  const failed = applyHotkeys(settings, actions);
  if (failed.length) {
    console.warn('[FloatLyrics] hotkeys unavailable:', failed.join(', '));
    // Reported once the overlay has had time to appear: a hotkey that silently
    // does nothing is otherwise indistinguishable from a broken app.
    setTimeout(() => notice(t('这些快捷键被别的程序占用了：{list}', { list: failed.join('、') }), 6000), 2500);
  }
  applyAutoStart(settings);

  createTray(actions);
  syncTray();

  cache = new LyricCache(cacheDir);
  // Defer cache sweep so synchronous reads of up to 1500 entries never delay
  // initial window/bridge boot.
  const sweepTimer = setTimeout(() => {
    try {
      const swept = cache.sweep();
      if (swept) console.log('[FloatLyrics] cache sweep removed', swept, 'stale entries');
    } catch (err) {
      console.warn('[FloatLyrics] cache sweep failed:', err && err.message);
    }
  }, 4000);
  if (sweepTimer.unref) sweepTimer.unref();
  // 汽水's own queue cache carries the id its media session refuses to expose.
  // Created before wordLyricsService / lyricSearch so both live resolves and
  // manual searches can match track IDs out of QueueCache `playables`.
  const sodaNow = createSodaNow({
    appDataDir: app.getPath('appData'),
    log: (...args) => console.warn('[FloatLyrics]', ...args),
  });
  const resolveSodaTrackId = async ({ title, artist, durationSec, staleId = '' } = {}) => {
    const hint = { title, artist, durationSec };
    const found = sodaNow.findTrackId(hint);
    if (found && found !== staleId) return found;
    if (!staleId) return found;
    // QueueCache flushes ~0.4-1.4s after SMTC announces a track switch; poll
    // briefly so we pick up the new id the moment it hits disk.
    for (let i = 0; i < 6; i += 1) {
      await new Promise((r) => setTimeout(r, 250));
      const next = sodaNow.trackId(hint);
      if (next && next !== staleId) return next;
    }
    return '';
  };

  // One health store per pipeline, persisted to disk. Two files rather than one
  // shared map because `netease` appears in both pipelines with different
  // timings (line search ~4.5s ceiling, per-character lookup ~0.7s median):
  // merging them would make each look wrong to the other.
  lineHealth = createSourceHealth({ file: path.join(app.getPath('userData'), 'source-stats-line.json') });
  wordHealth = createSourceHealth({ file: path.join(app.getPath('userData'), 'source-stats-word.json') });
  lineClient = new LrclibClient({ health: lineHealth });
  wordLyricsService = new WordLyricsService({
    health: wordHealth,
    resolveTrackId: resolveSodaTrackId,
    log: (...args) => console.warn('[FloatLyrics]', ...args),
  });
  applySourceToggles();
  lastSourcesSnapshot = JSON.stringify(getSettings().sources || {});
  // User content, not a preference: one .lrc per recording, next to the cache
  // rather than inside config.json, so restoring defaults cannot delete it.
  const localLyrics = new LocalLyrics(path.join(app.getPath('userData'), 'local-lyrics'));
  const lyricSearch = new LyricSearch({
    client: lineClient,
    wordLyrics: wordLyricsService,
    resolveTrackId: ({ title, artist, durationSec }) => sodaNow.findTrackId({ title, artist, durationSec }),
  });
  // Decoration only, and only when the OS supplied no artwork (see withCoverColor).
  // Decoding stays here: the colour module must not know about Electron, which
  // is also what lets its tests run without a browser or a display.
  const decodeCoverImage = (buf) => {
    const img = nativeImage.createFromBuffer(buf);
    if (img.isEmpty()) return null;
    // 64, not 16: at 16x16 a sleeve is averaged so hard that most covers lose
    // their saturation entirely, pickArtColor found no bucket, and every song
    // reported "cover colour: none" - which is what "跟随封面没反应" looked
    // like from the outside. 64x64 is 16KB of bitmap and keeps the hue.
    const DECODE_PX = 64;
    const bitmap = img.resize({ width: DECODE_PX, height: DECODE_PX, quality: 'good' }).toBitmap();
    // toBitmap is BGRA on Windows; pickArtColor wants RGBA.
    const rgba = Buffer.alloc(DECODE_PX * DECODE_PX * 4);
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = bitmap[i + 2];
      rgba[i + 1] = bitmap[i + 1];
      rgba[i + 2] = bitmap[i];
      rgba[i + 3] = bitmap[i + 3];
    }
    return rgba;
  };
  const coverColor = createCoverColor({
    decodeImage: decodeCoverImage,
    log: (...args) => console.warn('[FloatLyrics]', ...args),
    // Which route failed and why, per lookup. "跟随封面没反应" has three very
    // different causes (no catalogue hit, an image that will not decode, a
    // colour the overlay never applied) and they look identical on screen.
    onMiss: ({ key, trace }) => diag && diag.write('cover-miss', { key, trace }, { key: 'coverMiss' }),
  });
  const orchestrator = new Orchestrator({
    cache,
    client: lineClient,
    wordLyrics: wordLyricsService,
    localLyrics,
    // The user's source-priority list breaks ties between two provider
    // timelines that match equally well; without this the ↑/↓ order was
    // silently ignored whenever both answered.
    providerRank,
    onLyrics: (p) => {
      const partsLines = (p.lines || []).filter((l) => l.parts && l.parts.length).length;
      lastLyricStatus = {
        title: p.title || '',
        artist: p.artist || '',
        source: p.source || '',
        wordSource: p.wordSource || '',
        wordMatched: p.wordMatched || 0,
        wordOnly: !!p.wordOnly,
        placeholder: !!p.placeholder,
        lines: (p.lines || []).length,
        partsLines,
        at: Date.now(),
      };
      diag.write('verdict', { verdict: 'lyrics', id: p.id, title: p.title, src: p.source || '', lines: p.lines.length, wordSource: p.wordSource || '', partsLines, placeholder: !!p.placeholder }, { key: 'verdict' });
      send(CH.LYRICS_LOAD, p);
    },
    onNoLyrics: (p) => {
      lastLyricStatus = {
        title: p.title || '',
        artist: p.artist || '',
        none: true,
        reason: p.reason || '',
        at: Date.now(),
      };
      diag.write('verdict', { verdict: 'none', id: p.id, reason: p.reason, title: p.title }, { key: 'verdict' });
      send(CH.LYRICS_NONE, p);
    },
    // Orchestrator notes double as console warnings and diag entries: the
    // suppressed "no lyrics" and failed-search decisions used to be invisible
    // to the sources console, which made "why is the karaoke gone" unanswerable.
    // StateLog dedupes identical payloads, so a repeating note costs one line.
    log: (...args) => {
      console.warn('[FloatLyrics]', ...args);
      diag.write('note', { msg: args.map(String).join(' ') }, { key: 'note' });
    },
    // Machine-readable resolution events: the sources console renders these in
    // Chinese prose, and the per-source word statuses feed the panel's board.
    onDiag: (kind, data) => {
      diag.write(kind, data, { key: kind });
      if (kind === 'word' && Array.isArray(data.statuses)) {
        // The answer carries the song it was asked for: the board labels the
        // statuses with it, so a previous song's result is never mistaken for
        // the playing song's (the "汽水 says it has lyrics while a note
        // plays" report was exactly that, a stale status).
        lastWordStatuses = { at: Date.now(), statuses: data.statuses, title: data.title || '' };
      }
      if (data && data.ok === false) console.warn('[FloatLyrics]', kind, data.error || '');
    },
  });

  let browserSample = null;
  // The latest SMTC reading, kept so a browser sample can be arbitrated
  // against it at the moment it arrives instead of only on the SMTC tick.
  let lastSmtcSample = null;
  // The content-script version Chrome is actually running vs the one on disk.
  // Chrome snapshots unpacked extensions at load time: after an app update the
  // files change, but every open tab keeps the OLD script until the extension
  // is reloaded - which is exactly how the 2026-09-20 night burned three fix
  // rounds on a canvas bug whose fix had been sitting on disk for hours. The
  // samples carry their own version (content.js extVersion), so the mismatch
  // is sayable instead of guessable. Logged once per run.
  const installedExtensionVersion = (() => {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(extensionPath(), 'manifest.json'), 'utf8'));
      return typeof m.version === 'string' ? m.version : '';
    } catch { return ''; }
  })();
  let extensionMismatchLogged = false;
  const checkExtensionVersion = (sample) => {
    const reported = (sample && sample.extVersion) || '';
    if (!reported || !installedExtensionVersion || extensionMismatchLogged) return;
    if (reported !== installedExtensionVersion) {
      extensionMismatchLogged = true;
      orchestrator.log(`扩展版本不一致：页面在跑 v${reported}，磁盘上已是 v${installedExtensionVersion} —— 请在 chrome://extensions 重载 FloatLyrics Music Bridge，并刷新音乐网页标签页，否则采样的还是旧代码`);
    }
  };
  // What we are following, and what it replaced - see source-preference.js.
  let published = { id: '', previousId: '' };
  // The pick log records track changes, not samples: the payload carries the
  // playhead position, so writing it per sample flooded the ring buffer and a
  // 400-line history shrank to the last two minutes of one song.
  let diagPickId = '';
  let diagPickAt = 0;
  // One position sample every 5s. `pick` only fires when the followed track
  // changes, so it can never show whether a player's timeline actually moves -
  // and that is the difference between "the lyric is late because the clock is
  // wrong" and "the lyric is late because the source has no clock at all".
  let diagPosAt = 0;

  // Album-art tint when the OS gives us none. 汽水 publishes a Thumbnail whose
  // stream is 0 bytes, so `artData` arrives empty and the fill silently stayed
  // on the user's own colour - "follow the cover" looked broken because it had
  // no input. The catalogue answer carries the sleeve's own palette, so the tint
  // comes from there instead. Look-ups are per recording, off the sample path,
  // and cached: decoration must never make the 800ms loop wait.
  const decodeDataUrlColor = (dataUrl) => {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) return null;
    const comma = dataUrl.indexOf(',');
    if (comma < 0) return null;
    if (!/;base64/i.test(dataUrl.slice(5, comma))) return null;
    try {
      const buf = Buffer.from(dataUrl.slice(comma + 1), 'base64');
      if (!buf.length || buf.length > 2 * 1024 * 1024) return null;
      const rgba = decodeCoverImage(buf);
      if (!rgba || rgba.length < 16 * 16 * 4) return null;
      const rgb = pickArtColor(rgba);
      if (rgb) return lyricPalette(rgb);
      if (hasOpaquePixels(rgba)) {
        return {
          fill: [...MONO_ART_PALETTE.fill],
          base: [...MONO_ART_PALETTE.base],
          next: [...MONO_ART_PALETTE.next],
        };
      }
      return null;
    } catch {
      return null;
    }
  };
  const COVER_CACHE_MAX = 128;
  const COVER_MISS_TTL_MS = 60 * 1000;
  const coverColors = new Map();
  const coverMisses = new Map();
  const coverInFlight = new Set();

  const rememberCover = (id, color) => {
    if (coverColors.size >= COVER_CACHE_MAX) {
      const oldest = coverColors.keys().next().value;
      if (oldest !== undefined) coverColors.delete(oldest);
    }
    coverColors.set(id, color);
    coverMisses.delete(id);
  };

  const rememberCoverMiss = (id, mediaId) => {
    if (coverMisses.size >= COVER_CACHE_MAX) {
      const oldest = coverMisses.keys().next().value;
      if (oldest !== undefined) coverMisses.delete(oldest);
    }
    coverMisses.set(id, { at: Date.now(), mediaId });
  };

  const withCoverColor = (picked) => {
    if (!picked || !picked.title) return picked;
    if (!getSettings().appearance?.fillColorFromArt) return picked;
    const id = canonicalTrackId(picked);
    const cached = coverColors.get(id);
    if (cached) return { ...picked, artColor: cached };
    // When the OS/browser supplies an inline thumbnail (only emitted on tick 1
    // by nowplaying.ps1), decode and cache its palette right here so tick 2+
    // (where artData is null) keeps the exact same cover colour without flashing
    // back to defaults or firing redundant network lookups.
    if (picked.artData) {
      const fromThumb = decodeDataUrlColor(picked.artData);
      if (fromThumb) {
        rememberCover(id, fromThumb);
        diag.write('cover', { title: picked.title, ok: true, fill: fromThumb.fill.join(','), src: 'thumb' }, { key: 'cover' });
        return { ...picked, artColor: fromThumb };
      }
    }
    const mediaId = String(picked.mediaId || '').trim();
    const missed = coverMisses.get(id);
    if (missed && Date.now() - missed.at < COVER_MISS_TTL_MS && (!mediaId || mediaId === missed.mediaId)) {
      return { ...picked, artColor: null };
    }
    if (!coverInFlight.has(id)) {
      coverInFlight.add(id);
      void coverColor.colorFor(picked).then((color) => {
        diag.write('cover', { title: picked.title, ok: !!color, fill: color ? color.fill.join(',') : '' }, { key: 'cover' });
        if (!color) {
          rememberCoverMiss(id, mediaId);
          if (lastPicked && canonicalTrackId(lastPicked) === id) {
            send(CH.SMTC_SAMPLE, { ...lastPicked, artColor: null });
          }
          return;
        }
        rememberCover(id, color);
        if (lastPicked && canonicalTrackId(lastPicked) === id) {
          send(CH.SMTC_SAMPLE, { ...lastPicked, artColor: color });
        }
      }).catch(() => {}).finally(() => {
        coverInFlight.delete(id);
      });
    }
    return picked;
  };

  const publishPicked = (picked, reason = '') => {
    lastPicked = picked || null;
    send(CH.SMTC_SAMPLE, withCoverColor(picked) || EMPTY_SAMPLE);
    const key = picked ? trackKeyFor(picked) : '';
    if (key !== currentTrackKey) {
      currentTrackKey = key;
      lastTrackChangeAt = Date.now();
      pushOffsets();
      // Keep the tray honest without rebuilding it every 810ms: only a real
      // track change touches the label.
      setTrayState({ now: picked ? picked.title + (picked.artist ? ' — ' + picked.artist : '') : '' });
    }
    if (picked && picked.title) published = advancePublished(published, picked);
    // One line per change of what is being followed, never per sample: this is
    // read by a person asking "why did the overlay show the wrong words?".
    // Plus a minute-heartbeat so a long session still shows what was playing.
    const nowMs = Date.now();
    if (published.id !== diagPickId || nowMs - diagPickAt > 60000) {
      diagPickId = published.id;
      diagPickAt = nowMs;
      diag.write('pick', {
        id: published.id,
        title: (picked && picked.title) || '',
        artist: (picked && picked.artist) || '',
        src: (picked && (picked.source || picked.aumid)) || '',
        titleSrc: (picked && picked.titleSource) || '',
        extVer: (picked && picked.extVersion) || '',
        pos: picked ? Math.round((Number(picked.positionSec) || 0) * 10) / 10 : 0,
        // Whether the sample carried a duration decides more than it looks:
        // without one the exact LRCLIB lookup is skipped and every duration
        // gate stands down. A player that omits it explains a run of misses.
        dur: picked ? Math.round((Number(picked.endTimeSec) || 0) * 10) / 10 : 0,
        rate: (picked && picked.playbackRate) || 1,
        status: (picked && picked.status) || 'None',
        reason,
      }, { key: 'pick' });
    }
    // Checked on every sample, not only when the foreground changes, so
    // "hide on pause" reacts within one tick of the play state changing.
    applyForeground(lastForeground);
    // Only rebuilds the tray menu when the transport items actually change
    // state, not on every 800ms tick.
    const hasMedia = !!(picked && picked.title);
    if (hasMedia !== hasMediaForTray) {
      hasMediaForTray = hasMedia;
      syncTray();
    }
    orchestrator.onPicked(picked);
  };

  // Local playhead for timeline-less SMTC sessions — see dead-reckoning.js.
  const deadReckoner = new DeadReckoner();

  // The optional YouTube Music extension reads the page's real <video> clock.
  // Prefer it while fresh, then fall back automatically to Windows SMTC when
  // the extension is not installed or the browser tab is closed.
  browserBridge = new BrowserBridge({
    onSample: (sample) => {
      browserSample = sample;
      checkExtensionVersion(sample);
      const { sample: rawPicked, reason } = choosePicked({
        browser: sample,
        browserAgeMs: 0,
        smtc: lastSmtcSample,
        previousId: published.previousId,
      });
      const picked = deadReckoner.estimate(rawPicked);
      publishPicked(picked, reason);
    },
    onStatus: (status) => {
      if (!status.ok) console.warn('[FloatLyrics] browser bridge:', status.reason);
    },
  });
  browserBridge.start();

  const SODA_APP = /汽水|soda/i;
  // Stamped onto the session, so it flows into the sample, the cache key and the
  // lyric lookup without any of them knowing where it came from.
  const attachSodaTrackId = (envelope) => {
    const sessions = envelope && Array.isArray(envelope.sessions) ? envelope.sessions : null;
    if (!sessions || !sessions.length) return;
    for (const s of sessions) {
      if (!s || s.mediaId || !SODA_APP.test(String(s.aumid || ''))) continue;
      const id = sodaNow.trackId({ title: s.title, artist: s.artist, durationSec: s.endTimeSec });
      if (id) s.mediaId = id;
    }
  };

  bridge = new SmtcBridge({
    // How long a track change can hide. The script is a resident PowerShell
    // process (not one spawn per tick), so the tick only costs WinRT calls:
    // at 800ms a switch was invisible for up to 0.8s before any lookup could
    // even start, and the median cache hit measured 818ms - almost all of it
    // this wait. 250ms is four calls a second; see the CPU note in NOTES.
    tickMs: 250,
    onEnvelope: (envelope) => {
      attachSodaTrackId(envelope);
      lastForeground = (envelope && envelope.foreground) || null;
      const fallback = pickSession(envelope, { preferredApps: getSettings().behavior.preferredApps });
      lastSmtcSample = fallback;
      const { sample, reason } = choosePicked({
        browser: browserSample,
        browserAgeMs: browserBridge.ageMs(),
        smtc: fallback,
        previousId: published.previousId,
      });
      // Players that never push an SMTC timeline (netease's desktop client:
      // position/endTime/stamp all stay 0 while Playing) otherwise render no
      // line at all. The estimator counts seconds locally for exactly those
      // sessions and passes everything else through untouched.
      const picked = deadReckoner.estimate(sample);
      if (diag && sample && sample.title && Date.now() - diagPosAt >= 5000) {
        diagPosAt = Date.now();
        diag.write('pos', {
          title: sample.title,
          raw: Math.round((Number(sample.positionSec) || 0) * 10) / 10,
          est: Math.round((Number(picked && picked.positionSec) || 0) * 10) / 10,
          end: Math.round((Number(sample.endTimeSec) || 0) * 10) / 10,
          stamp: Number(sample.timelineUpdatedMs) || 0,
          status: sample.status || 'None',
        }, { key: 'pos' });
      }
      publishPicked(picked, reason);
      // Watch NetEase's broken-timeline symptom and nudge the user toward the
      // one-click fix; once applied, confirm the timeline came back.
      if (neteaseNudge) {
        neteaseNudge.observe(picked).then((action) => {
          if (action === 'prompt') showNudgePrompt();
          else if (action === 'verify') showNudgeVerified();
          else if (action === 'fix-stale') showNudgeStale();
        }).catch(() => {});
      }
    },
    onStatus: (status) => {
      if (!status.ok) console.warn('[FloatLyrics] smtc bridge:', status.reason);
    },
  });
  bridge.start();

  attachDevProbe(getOverlay());

  telemetryUpdate = new TelemetryUpdateService({
    appVersion: app.getVersion(),
    platform: `${process.platform}-${process.arch}`,
    enabled: settings.behavior?.anonymousStats !== false,
    onUpdateAvailable: (info) => {
      notice(t('发现 FloatLyrics 新版本 v{ver}，可在「设置 → 系统 → 关于」前往下载。', { ver: info.latestVersion }), 8000);
    },
  });
  telemetryUpdate.start();

  // A dead renderer is invisible: the window stays transparent, nothing is
  // drawn, no dialog appears, and the main process is still healthy - so the
  // only symptom is "the lyrics stopped" with no way back except a restart.
  // Reload it, but never in a loop: a crash caused by the lyric being rendered
  // would repeat on every reload, and a reload storm is worse than a blank
  // overlay. Four in a minute and it stops and says so.
  let overlayCrashes = [];
  const overlayWindow = getOverlay();
  if (overlayWindow) {
    overlayWindow.webContents.on('render-process-gone', (_event, details) => {
      const at = Date.now();
      overlayCrashes = overlayCrashes.filter((t0) => at - t0 < 60000).concat(at);
      diag.write('crash', { reason: details.reason, exitCode: details.exitCode, lastMinute: overlayCrashes.length }, { key: 'crash' });
      if (details.reason === 'clean-exit') return;
      if (overlayCrashes.length > 3) {
        notice(t('浮窗连续崩溃，已停止自动恢复。可重启 FloatLyrics。'), 8000);
        return;
      }
      notice(t('浮窗崩溃，正在自动恢复'), 2500);
      setTimeout(() => {
        const w = getOverlay();
        if (w && !w.isDestroyed()) {
          w.webContents.once('did-finish-load', () => {
            send(CH.SETTINGS_APPLY, getSettings());
            pushOffsets();
          });
          w.reload();
        }
      }, 800);
    });
  }

  // First run: open the quick-start guide instead of leaving a bare overlay
  // the user has to figure out. The marker file, not the config, decides -
  // the config is written by the store on every boot.
  try {
    const onboardedFlag = path.join(app.getPath('userData'), 'onboarded');
    if (!fs.existsSync(onboardedFlag)) {
      fs.writeFileSync(onboardedFlag, new Date().toISOString());
      setTimeout(() => openSettingsPanel('guide'), 1500);
    }
  } catch (err) {
    // Non-fatal, the app works without the guide - but a silent catch here
    // once hid a missing `fs` import for an entire release: the quick-start
    // guide never opened and nothing said why.
    console.warn('[FloatLyrics] first-run guide failed:', err && err.message);
  }

  // Dev-only: auto-open the settings window so an automation can capture/drive it.
  if (!app.isPackaged && process.env.FLOATLYRICS_SETTINGS_AUTOOPEN) {
    setTimeout(openSettingsPanel, Number(process.env.FLOATLYRICS_SETTINGS_AUTOOPEN) || 1500);
  }
}

const EMPTY_SAMPLE = {
  title: '',
  artist: '',
  album: '',
  positionSec: 0,
  endTimeSec: 0,
  status: 'None',
};






