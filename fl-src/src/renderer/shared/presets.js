// Shipped appearance presets.
//
// Shared by two sides that must not disagree: the settings panel renders one
// card per preset and writes its `values` through the normal save path, and the
// main process validates the resulting `appearance.presetId` against this same
// id list. A preset that exists in the panel but not here would be saved and
// then silently dropped, which is the class of bug this app has spent the day
// removing.
//
// ESM on purpose: the renderer imports it as a module over app://, and the main
// process (also ESM) imports the ids for validate.js. Nothing here may reference
// the DOM or Node, so both sides can use it unchanged.
//
// Every key below must also exist in util/validate.js SCHEMA.appearance, or the
// save path would drop it while the UI showed it as applied.
export const PRESETS = [
  {
    id: 'minimal',
    name: '极简白',
    values: {
      fontSizePx: 22,
      fontWeight: '600',
      colorCurrent: '#A6AEBC',
      colorNext: '#737B8C',
      colorFill: '#FFFFFF',
      fillColorFromArt: false,
      strokeEnabled: false,
      glowEnabled: false,
      textOpacity: 0.95,
      pillEnabled: false,
      maxWidthPct: 1,
      transitionMs: 220,
    },
  },
  {
    id: 'outline',
    name: '描边',
    values: {
      fontSizePx: 24,
      fontWeight: '800',
      colorCurrent: '#B8C2D1',
      colorNext: '#8C96A6',
      colorFill: '#FFFFFF',
      fillColorFromArt: false,
      strokeEnabled: true,
      strokeColor: '#000000',
      strokeWidthPx: 2.5,
      glowEnabled: false,
      textOpacity: 1,
      pillEnabled: false,
      maxWidthPct: 1,
      transitionMs: 240,
    },
  },
  {
    // The id stays 'neon' so a config that saved against it still resolves to a
    // preset; the look it used to name is gone. A saturated cyan fill with a cyan
    // glow behind white text was the tackiest thing in the app, it fought the
    // album art, and on a dark wallpaper it read as neon signage rather than
    // light. Warm champagne reads as illumination, which is what the fill is.
    id: 'neon',
    name: '暖光',
    values: {
      fontSizePx: 26,
      fontWeight: '700',
      colorCurrent: '#8E8B84',
      colorNext: '#6E6A64',
      colorFill: '#F0DDB4',
      fillColorFromArt: false,
      strokeEnabled: true,
      strokeColor: '#000000',
      strokeWidthPx: 2,
      glowEnabled: true,
      glowColor: '#1A1206',
      glowRadiusPx: 14,
      textOpacity: 1,
      pillEnabled: false,
      maxWidthPct: 1,
      transitionMs: 280,
    },
  },
  {
    id: 'pill',
    name: '半透明胶囊',
    values: {
      fontSizePx: 22,
      fontWeight: '600',
      colorCurrent: '#CBD5E1',
      colorNext: '#8C96A6',
      colorFill: '#7C86FF',
      fillColorFromArt: false,
      strokeEnabled: false,
      glowEnabled: false,
      textOpacity: 0.96,
      pillEnabled: true,
      pillColor: '#0E1118',
      pillOpacity: 0.42,
      pillRadiusPx: 14,
      pillPaddingX: 16,
      maxWidthPct: 0.9,
      transitionMs: 260,
    },
  },
];

// 'custom' is not a preset: it is what the panel shows once a value has been
// edited by hand, so the active card never lies about a look that drifted.
export const PRESET_IDS = [...PRESETS.map((preset) => preset.id), 'custom'];

export const PRESET_BY_ID = new Map(PRESETS.map((preset) => [preset.id, preset]));
