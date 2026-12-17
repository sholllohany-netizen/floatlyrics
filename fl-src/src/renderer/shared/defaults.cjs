// Default settings. Imported by the main-process store and by the settings UI,
// so a default can never drift between what is written and what is rendered.
'use strict';

module.exports = {
  schemaVersion: 10,

  appearance: {
    fontSizePx: 22,
    fontFamily: 'Segoe UI',
    fontWeight: '600',
    visibleLines: 2,
    lineSpacingPx: 2,
    colorCurrent: '#E2E7F2',
    colorNext: '#8A919C',
    colorFill: '#7C86FF',
    // Whether --c-fill follows the album art's dominant colour. On by default
    // so each track's cover tints the karaoke fill; falls back to colorFill
    // when no cover is available or the cover is monochrome.
    fillColorFromArt: true,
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
    // 1 means "use the whole overlay card". It used to be written to a CSS
    // variable nothing consumed, so 0.72 never described anything on screen.
    maxWidthPct: 1,
    transitionMs: 220,
    // The translation line under the original. Off by default: it adds a row to
    // the overlay, and a layout change nobody asked for is exactly the kind of
    // surprise this app has been burned by. Only shown when the winning source
    // actually carried a translation.
    showTranslation: false,
    // Translation size as a fraction of the main line - 0.72 reads as a
    // sub-line without dropping below legibility at the default 24px.
    translationScale: 0.72,
    // Which shipped preset the appearance values currently describe, or
    // 'custom' once the user edits one by hand. The panel needs this to be
    // honest about which card is lit: comparing values instead would call a
    // hand-tuned look "极简白" the moment it drifted one pixel towards it.
    //
    // The values above are the author's own tuned look, so a fresh install
    // starts on 自定义 rather than on one of the four cards.
    presetId: 'custom',
  },

  karaoke: {
    enabled: true,
    fillFeatherPx: 6,
    // A 2px position bar under the current line when it has no per-word
    // timeline. Not fake karaoke: it never fills glyphs, it only shows where
    // in the line the singer is. The author runs with it off - the per-word
    // fill already carries the position.
    lineProgress: false,
  },

  // Which lyric sources the app may ask. All on by default: each source only
  // answers for the catalogues it has, and turning one off is a debugging or
  // preference choice, not a requirement. `priority` is the order the sources
  // are asked in (and the tie-break when two answer equally well).
  sources: {
    lrclib: true,
    netease: true,
    qq: true,
    kugou: true,
    qishui: true,
    priority: ['qishui', 'qq', 'kugou', 'netease', 'lrclib'],
  },

  behavior: {
    // Locked out of the box: the overlay sits over everything, and a click that
    // lands on it instead of the window underneath is the most annoying thing
    // it can do. Ctrl+Alt+L unlocks it for dragging (the hint appears then).
    locked: true,
    startHidden: false,
    autoHideFullscreen: false,
    // Off by default: a remembered position per app makes the overlay move when
    // the user switches windows, which is surprising unless it was asked for.
    rememberPerApp: false,
    preferredApps: ['chrome.exe', 'msedge.exe', 'firefox.exe', 'brave.exe', 'opera.exe'],
    // Off while paused: no song, no lyrics. The author's setting, and the one
    // that stops a leftover line sitting on screen after playback stops.
    hideOnPause: true,
    showMetaCard: true,
    // Floating one-shot notices ("switched to X's lyrics", "shortcut taken by
    // another program"). On by default — that is what every earlier build did —
    // but they land on top of the lyrics, which some users do not want. Carried
    // here so deepMerge backfills it into every older config: no migration and
    // no schemaVersion bump, exactly like `language` below.
    showNotices: true,
    // The song identity card is off by default, but the first seconds after a
    // track change are exactly when the user needs to see what was recognised.
    showMetaOnTrackChange: true,
    // Applied through app.setLoginItemSettings; inert in an unpackaged run.
    autoStart: false,
    demoMode: false,
    // Interface language. 'auto' follows the system locale, which is what an
    // English-language user gets without touching anything; 'zh' / 'en' pin it.
    // deepMerge backfills this key into every older config, so no migration and
    // no schemaVersion bump is needed.
    language: 'auto',
    // Opt-out anonymous online presence counter (sends only a per-launch random
    // session id and app version, never track metadata or hardware ids).
    anonymousStats: true,
  },

  offsets: {
    globalMs: 0,
    perSong: {},
  },

  hotkeys: {
    toggleLock: 'Ctrl+Alt+L',
    toggleVisible: 'Ctrl+Alt+H',
    toggleDemo: 'Ctrl+Alt+D',
    openSettings: 'Ctrl+Alt+S',
    offsetPlus: 'Ctrl+Alt+Up',
    offsetMinus: 'Ctrl+Alt+Down',
  },

  window: {
    // Fractional so a resolution or DPI change restores proportionally
    // instead of landing the overlay off-screen. Top-right corner: above most
    // players' controls, and out of the way of subtitles at the bottom.
    defaultPosition: { xFrac: 0.9657, yFrac: 0.0121 },
    perAppPositions: {},
  },

  cache: {
    clearOnNextStart: false,
  },
};



