// The only gate between renderer-supplied values and the config file. Every
// value that can end up in a CSS custom property, a window bound or a
// globalShortcut accelerator is checked here in the main process, because a
// renderer is untrusted input no matter how it was opened.

// Where the appearance presets live: the panel renders one card per entry and
// the validator checks appearance.presetId against the same ids plus 'custom'.
// Imported rather than duplicated for the same reason SOURCE_KEYS is exported
// from here - a preset the panel can apply and the store then drops is exactly
// the silent-mismatch class of bug this file exists to prevent.
import { PRESET_IDS } from '../../renderer/shared/presets.js';
// The interface-language choices live with the translator, so the panel's
// selector and this validator cannot drift apart.
import { LANGUAGE_CHOICES } from '../../renderer/shared/i18n.js';

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
// Letters (including CJK font names), digits and the punctuation that appears
// in family names - but no quote, semicolon or backslash, since the value is
// interpolated into a CSS `font-family: '<value>'` declaration.
const FONT_RE = /^[\p{L}\p{N} _\-().,&]{1,48}$/u;
const APP_RE = /^[\p{L}\p{N}._\- ]{1,64}$/u;
const HOTKEY_PART_RE = /^[A-Za-z0-9,.;/\\[\]`'=-]+$/;
export const TRACK_KEY_RE = /^[\s\S]{1,200}$/;
export const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const MAX_PREFERRED_APPS = 32;
export const MAX_PER_SONG_OFFSETS = 500;
export const OFFSET_LIMIT_MS = 15000;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNumericInput = (v) => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '');

const num = (lo, hi) => (v) => {
  if (!isNumericInput(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= lo && n <= hi ? n : null;
};

const int = (lo, hi) => (v) => {
  if (!isNumericInput(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) && Number.isInteger(n) && n >= lo && n <= hi ? n : null;
};

const hotkey = (v) => {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  if (trimmed === '') return '';
  if (trimmed.length < 2 || trimmed.length > 48) return null;
  const parts = trimmed.split('+').map((p) => p.trim());
  if (!parts.length || parts.some((p) => !p || !HOTKEY_PART_RE.test(p))) return null;
  return parts.join('+');
};

const bool = (v) => (v === true || v === false ? v : null);

const str = (re) => (v) => (typeof v === 'string' && re.test(v) ? v : null);

const oneOf = (list) => (v) => (list.includes(v) ? v : null);

const appList = (v) => {
  if (!Array.isArray(v) || v.length > MAX_PREFERRED_APPS) return null;
  const clean = v.filter((e) => typeof e === 'string' && APP_RE.test(e.trim()) && e.trim());
  return clean.length === v.length ? clean.map((e) => e.trim()) : null;
};

// The five lyric sources, exported so the store migration and the renderer can
// agree on the set without hardcoding it twice.
export const SOURCE_KEYS = ['lrclib', 'netease', 'qq', 'kugou', 'qishui'];

// A priority order is a PERMUTATION of SOURCE_KEYS - no duplicates, no
// omissions, nothing unknown. Anything else is rejected (silently dropped by
// sanitizeSettings), which is safe because the renderer always sends the full
// list and the store backfills the default order.
const sourcePriority = (v) => {
  if (!Array.isArray(v) || v.length !== SOURCE_KEYS.length) return null;
  const clean = v.map((e) => (typeof e === 'string' ? e.trim() : ''));
  return new Set(clean).size === SOURCE_KEYS.length && clean.every((e) => SOURCE_KEYS.includes(e))
    ? clean
    : null;
};

const WEIGHTS = ['100', '200', '300', '400', '500', '600', '700', '800', '900', 'normal', 'bold'];

export const SCHEMA = {
  appearance: {
    fontSizePx: int(12, 96),
    fontFamily: str(FONT_RE),
    fontWeight: oneOf(WEIGHTS),
    visibleLines: int(1, 4),
    lineSpacingPx: num(0, 40),
    colorCurrent: str(COLOR_RE),
    colorNext: str(COLOR_RE),
    colorFill: str(COLOR_RE),
    fillColorFromArt: bool,
    strokeEnabled: bool,
    strokeColor: str(COLOR_RE),
    strokeWidthPx: num(0, 6),
    glowEnabled: bool,
    glowColor: str(COLOR_RE),
    glowRadiusPx: num(0, 30),
    textOpacity: num(0.2, 1),
    pillEnabled: bool,
    pillColor: str(COLOR_RE),
    pillOpacity: num(0, 0.6),
    pillRadiusPx: num(0, 40),
    pillPaddingX: num(0, 60),
    alignH: oneOf(['left', 'center', 'right']),
    alignV: oneOf(['top', 'center', 'bottom']),
    maxWidthPct: num(0.2, 1),
    transitionMs: num(0, 800),
    showTranslation: bool,
    translationScale: num(0.4, 1),
    // Validated against the same list the panel renders its preset cards from,
    // so a preset id that reaches the store is always one that exists.
    presetId: oneOf(PRESET_IDS),
  },
  karaoke: {
    enabled: bool,
    fillFeatherPx: num(0, 24),
    lineProgress: bool,
  },
  sources: {
    lrclib: bool,
    netease: bool,
    qq: bool,
    kugou: bool,
    qishui: bool,
    priority: sourcePriority,
  },
  behavior: {
    locked: bool,
    startHidden: bool,
    autoHideFullscreen: bool,
    rememberPerApp: bool,
    hideOnPause: bool,
    showMetaCard: bool,
    showMetaOnTrackChange: bool,
    showNotices: bool,
    autoStart: bool,
    demoMode: bool,
    preferredApps: appList,
    language: oneOf(LANGUAGE_CHOICES),
    anonymousStats: bool,
  },
  hotkeys: {
    toggleLock: hotkey,
    toggleVisible: hotkey,
    toggleDemo: hotkey,
    openSettings: hotkey,
    offsetPlus: hotkey,
    offsetMinus: hotkey,
  },
  offsets: {
    globalMs: int(-OFFSET_LIMIT_MS, OFFSET_LIMIT_MS),
  },
};

// Returns the subset of `patch` that passes validation, coerced to the type the
// rest of the app expects, plus the dot-paths that were dropped. Unknown groups
// and keys are dropped silently: they cannot be rendered, so reporting them as
// rejections would only noise up the UI.
export function sanitizeSettings(patch) {
  const clean = {};
  const rejected = [];
  if (!isPlainObject(patch)) return { clean, rejected: ['<root>'] };

  for (const [group, fields] of Object.entries(SCHEMA)) {
    const src = patch[group];
    if (src === undefined) continue;
    if (!isPlainObject(src)) {
      rejected.push(group);
      continue;
    }
    const out = {};
    for (const [key, validate] of Object.entries(fields)) {
      if (!(key in src)) continue;
      const ok = validate(src[key]);
      if (ok === null) rejected.push(`${group}.${key}`);
      else out[key] = ok;
    }
    if (Object.keys(out).length) clean[group] = out;
  }

  const perSongIn = isPlainObject(patch.offsets) ? patch.offsets.perSong : undefined;
  if (perSongIn !== undefined) {
    if (!isPlainObject(perSongIn)) {
      rejected.push('offsets.perSong');
    } else {
      const perSong = Object.create(null);
      let count = 0;
      let bad = 0;
      for (const [key, value] of Object.entries(perSongIn)) {
        const ms = int(-OFFSET_LIMIT_MS, OFFSET_LIMIT_MS)(value);
        if (FORBIDDEN_KEYS.has(key) || count >= MAX_PER_SONG_OFFSETS || !TRACK_KEY_RE.test(key) || ms === null) {
          bad += 1;
          continue;
        }
        perSong[key] = ms;
        count += 1;
      }
      if (bad) rejected.push('offsets.perSong');
      clean.offsets = { ...clean.offsets, perSong: { ...perSong } };
    }
  }

  return { clean, rejected };
}

