import path from 'node:path';
import { app } from 'electron';
import Store from 'electron-store';

// Optional isolated data directory keeps portable/dev runs from touching the user's live config.
if (process.env.FLOATLYRICS_USER_DATA) app.setPath('userData', path.resolve(process.env.FLOATLYRICS_USER_DATA));
import defaults from '../renderer/shared/defaults.cjs';
import { PRESET_IDS } from '../renderer/shared/presets.js';
import { SOURCE_KEYS, OFFSET_LIMIT_MS, FORBIDDEN_KEYS } from './util/validate.js';

// No AJV schema on purpose: every user-supplied value is validated in
// util/validate.js on write instead, which keeps the rules readable and testable.
const store = new Store({ name: 'config', defaults, clearInvalidConfig: true });

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function deepMerge(base, over) {
  if (!isPlainObject(base) || !isPlainObject(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const key of Object.keys(over)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    out[key] = deepMerge(base[key], over[key]);
  }
  return out;
}

// Backfill keys introduced by a newer version than the config on disk.
const persisted = store.store;
const migrated = deepMerge(defaults, persisted);

// Version 2 introduced the compact transparent surface. Version 3 is a
// corrective migration: older builds could persist the pre-fix 32px/two-line
// layout, which is exactly the clipped, oversized surface users saw. Reset the
// presentation-only values for configs from those builds; playback/cache data,
// position, colors, and explicit behavior choices are kept intact.
if ((Number(persisted.schemaVersion) || 1) < 3) {
  const appearance = migrated.appearance;
  appearance.fontSizePx = 24;
  appearance.visibleLines = 1;
  appearance.lineSpacingPx = 2;
  appearance.textOpacity = 0.88;
  appearance.pillEnabled = false;
  appearance.pillOpacity = 0.18;
  appearance.pillRadiusPx = 12;
  appearance.pillPaddingX = 12;
  appearance.maxWidthPct = 0.72;
  migrated.behavior.showMetaCard = false;
  migrated.schemaVersion = 3;
}

// Version 4 is the first release where autoHideFullscreen, hideOnPause and
// rememberPerApp are actually read. They were rendered as working checkboxes in
// every earlier build while nothing consumed them, so whatever is persisted is
// not a choice the user ever saw take effect. Resetting them to their defaults
// means enabling the features now can never change behaviour behind their back -
// a persisted rememberPerApp:true would otherwise start moving the overlay on
// every window switch the moment this build runs.
if ((Number(persisted.schemaVersion) || 1) < 4) {
  migrated.behavior.autoHideFullscreen = false;
  migrated.behavior.hideOnPause = false;
  migrated.behavior.rememberPerApp = false;
  migrated.schemaVersion = 4;
}

// Version 5 adds the source toggles (defaults.cjs carries them, so deepMerge
// backfills them into every older config). Nothing to reset: the toggles all
// default to on, which is exactly the behaviour every earlier build had.
if ((Number(persisted.schemaVersion) || 1) < 5) {
  migrated.schemaVersion = 5;
}

// Version 6 adds sources.priority (the user-configurable ask order). deepMerge
// backfills the default order from defaults.cjs; this block only guards against
// a persisted value that is not a full permutation of the known keys - deepMerge
// returns a non-object override as-is, so a corrupted array slot would survive
// the backfill without this check.
if ((Number(persisted.schemaVersion) || 1) < 6) {
  const p = migrated.sources && migrated.sources.priority;
  const ok = Array.isArray(p)
    && p.length === SOURCE_KEYS.length
    && new Set(p).size === SOURCE_KEYS.length
    && p.every((k) => SOURCE_KEYS.includes(k));
  if (!ok) migrated.sources = { ...migrated.sources, priority: [...SOURCE_KEYS] };
  migrated.schemaVersion = 6;
}

// Version 7 is the release where maxWidthPct finally does something. Until now
// it was written to a CSS custom property that no rule consumed, so a persisted
// 0.72 described nothing the user ever saw. Normalise it to 1 - the behaviour
// every earlier build actually had - so switching the control on cannot shrink
// everybody's text width behind their back; it is theirs to lower from there.
if ((Number(persisted.schemaVersion) || 1) < 7) {
  migrated.appearance.maxWidthPct = 1;
  migrated.schemaVersion = 7;
}

// Version 8 adds the translation line (showTranslation / translationScale) and
// appearance.presetId. All three are backfilled from defaults.cjs, and the two
// display keys default to OFF / 'custom', which is exactly how every earlier
// build behaved: nothing to reset. The one guard worth keeping is presetId - a
// config written by a build that knew a preset id this build has since renamed
// would otherwise light up a card that does not exist, so an unknown id is
// folded back to 'custom' rather than trusted.
if ((Number(persisted.schemaVersion) || 1) < 8) {
  if (!PRESET_IDS.includes(migrated.appearance.presetId)) {
    migrated.appearance.presetId = 'custom';
  }
  migrated.schemaVersion = 8;
}
// Version 9 replaces the palette: the factory white/grey/cyan trio described a
// look that fought the album art and read as neon signage. Only a value still
// sitting at the OLD factory value is migrated - anyone who picked their own
// colours by hand keeps them, because overwriting a choice is a bug, not a
// migration. The old values are spelled out here rather than read from defaults,
// which by now holds the new ones.
if ((Number(persisted.schemaVersion) || 1) < 9) {
  const OLD_FACTORY_COLOURS = { colorCurrent: '#FFFFFF', colorNext: '#A0A8B4', colorFill: '#38BDF8' };
  for (const [key, old] of Object.entries(OLD_FACTORY_COLOURS)) {
    if (String(migrated.appearance[key] || '').toUpperCase() === old) {
      migrated.appearance[key] = defaults.appearance[key];
    }
  }
  migrated.schemaVersion = 9;
}
// Version 10 repairs `behavior.startHidden`: builds before 2.5.2 wrote
// `setPath('behavior.startHidden', w.isVisible())` inside toggleVisible(),
// which saved `true` whenever a visible overlay was hidden with Ctrl+Alt+H and
// left later launches permanently invisible.
if ((Number(persisted.schemaVersion) || 1) < 10) {
  migrated.behavior.startHidden = false;
  migrated.schemaVersion = 10;
}

// Only flush config.json when migration or backfilling actually changed it.
if (JSON.stringify(persisted) !== JSON.stringify(migrated)) {
  store.store = migrated;
}

// Groups that "restore defaults" may touch. offsets and window are deliberately
// absent: per-song calibration and the chosen position are work the user did,
// not a preference a reset should throw away.
const RESETTABLE_GROUPS = ['appearance', 'karaoke', 'sources', 'behavior', 'hotkeys'];

export function resettableGroups() {
  return [...RESETTABLE_GROUPS];
}

// Replaces whole groups with a fresh copy of the shipped defaults. `scope` is a
// group name from RESETTABLE_GROUPS, or 'all'.
export function resetSettingsToDefaults(scope) {
  const groups = !scope || scope === 'all' ? RESETTABLE_GROUPS : [String(scope)];
  const next = { ...store.store };
  let touched = 0;
  for (const group of groups) {
    if (!RESETTABLE_GROUPS.includes(group)) continue;
    next[group] = JSON.parse(JSON.stringify(defaults[group]));
    touched += 1;
  }
  if (touched) store.store = next;
  return { settings: store.store, reset: touched ? groups : [] };
}

export function getSettings() {
  return store.store;
}

export function setSettings(patch) {
  const merged = deepMerge(store.store, patch);
  // Replace offsets.perSong wholesale when supplied, so deleted keys do not
  // come back from the previous object.
  if (patch && isPlainObject(patch.offsets) && isPlainObject(patch.offsets.perSong)) {
    merged.offsets = { ...merged.offsets, perSong: { ...patch.offsets.perSong } };
  }
  store.store = merged;
  return store.store;
}

export function getPath(dotPath) {
  return store.get(dotPath);
}

export function setPath(dotPath, value) {
  store.set(dotPath, value);
}

// Shared by the hotkey handlers and the OFFSET_NUDGE IPC handler so the clamp
// lives in exactly one place.
export function nudgeGlobalOffset(deltaMs, { reset = false } = {}) {
  const next = reset
    ? 0
    : Math.max(
      -OFFSET_LIMIT_MS,
      Math.min(OFFSET_LIMIT_MS, (Math.round(Number(getSettings().offsets.globalMs)) || 0) + Math.round(Number(deltaMs) || 0)),
    );
  setPath('offsets.globalMs', next);
  return next;
}

export default store;


