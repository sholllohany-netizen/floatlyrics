import { LyricView } from '../overlay/lines.js';
import { applySettings } from '../overlay/settings-apply.js';
import { DemoClock } from '../overlay/clock.js';
import { DEMO_LINES, DEMO_LOOP_SEC } from '../shared/demo-lines.js';

const viewport = document.getElementById('viewport');
const track = document.getElementById('track');

const view = new LyricView(track, viewport);
const clock = new DemoClock(DEMO_LOOP_SEC);

// Standalone fallback: mirrors src/renderer/shared/defaults.cjs so the page
// still renders when opened directly in a browser, where no parent window will
// postMessage the live settings. settings.js overrides this on load.
function defaultSettings() {
  return {
    appearance: {
      fontSizePx: 22,
      fontFamily: 'Segoe UI',
      fontWeight: '600',
      visibleLines: 2,
      lineSpacingPx: 2,
      colorCurrent: '#FFFFFF',
      colorNext: '#8A919C',
      colorFill: '#7C86FF',
      strokeEnabled: true,
      strokeColor: '#000000',
      strokeWidthPx: 0.5,
      glowEnabled: false,
      glowColor: '#22D3EE',
      glowRadiusPx: 18,
      textOpacity: 0.95,
      pillEnabled: false,
      pillColor: '#0D131E',
      pillOpacity: 0.24,
      pillRadiusPx: 14,
      pillPaddingX: 14,
      alignH: 'center',
      alignV: 'bottom',
      maxWidthPct: 1,
      transitionMs: 220,
      fillColorFromArt: false,
      showTranslation: false,
      translationScale: 0.72,
    },
    karaoke: { enabled: true, fillFeatherPx: 6, lineProgress: false },
    behavior: { showMetaOnTrackChange: true, showMetaCard: true },
  };
}

// Enough validation to avoid feeding LyricView a half-built appearance object.
function validAppearance(a) {
  return a && typeof a === 'object'
    && Number.isFinite(a.fontSizePx)
    && typeof a.alignH === 'string'
    && typeof a.alignV === 'string';
}

let settings = defaultSettings();
let playing = false;
// False while the settings page has the rail collapsed or the window is hidden.
let visible = true;
let rafId = 0;
const statusDot = document.getElementById('status-dot');

// Push the current settings into CSS vars (applySettings) and the view. Called
// once per settings change rather than every frame, so playback can run free.
function applyCurrentSettings() {
  applySettings(settings);
  const k = settings.karaoke || {};
  // lineProgress defaults to true when unset; only an explicit false disables
  // the whole-line "how far sung" indicator for line-level lyrics.
  view.setSettings(settings.appearance, !!k.enabled, Number(k.fillFeatherPx) || 0, k.lineProgress !== false);
}

// Re-show the line the demo clock is currently on (with the new look applied).
function paintAt(pos) {
  if (!view.lines.length) return;
  view.show(view.indexAt(pos));
  // LyricView only paints --fill-x (the karaoke sweep AND the line-progress bar)
  // from setFill(), so the preview would show no fill at all without this call.
  view.setFill(pos);
}

function stopTick() {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
}

function scheduleTick() {
  if (rafId || !playing || !visible) return;
  rafId = requestAnimationFrame(tick);
}

function tick() {
  rafId = 0;
  paintAt(clock.pos());
  if (playing && visible) rafId = requestAnimationFrame(tick);
}

// Live settings and playback controls from the parent settings page.
window.addEventListener('message', (e) => {
  const d = e.data;
  if (!d) return;
  if (d.type === 'floatlyrics:settings') {
    const s = d.settings;
    if (!s || !validAppearance(s.appearance)) return;
    settings = {
      appearance: s.appearance,
      karaoke: s.karaoke || settings.karaoke,
      behavior: s.behavior || settings.behavior,
    };
    applyCurrentSettings();
    const pos = clock.pos();
    view.show(view.indexAt(pos));
    view.remeasure();
    // Feather width and the line-progress setting changed, so repaint the fill
    // with the new values rather than waiting for the next play tick.
    view.setFill(pos);
    return;
  }
  if (d.type === 'floatlyrics:preview-play') {
    playing = !!d.playing;
    clock.playing = playing;
    statusDot?.classList.toggle('playing', playing);
    if (playing && visible) scheduleTick();
    else { stopTick(); paintAt(clock.pos()); }
    return;
  }
  if (d.type === 'floatlyrics:preview-active') {
    visible = !!d.active;
    if (visible && playing) scheduleTick();
    else stopTick();
    return;
  }
  if (d.type === 'floatlyrics:preview-bg') {
    const bg = d.bg === 'light' || d.bg === 'aurora' ? d.bg : 'dark';
    document.body.classList.remove('bg-dark', 'bg-light', 'bg-aurora');
    document.body.classList.add(`bg-${bg}`);
  }
});

// Initial setup: demo lyrics + default look, paused until the parent sends play.
view.setLines(DEMO_LINES);
applyCurrentSettings();
paintAt(clock.pos());
