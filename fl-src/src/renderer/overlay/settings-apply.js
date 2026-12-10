import { lineHeightFor, mainLineHeightFor, pillPadYFor } from '../shared/metrics.js';

const root = document.documentElement;
const set = (name, value) => root.style.setProperty(name, value);

// A disabled effect still has to produce a valid shadow token, because the CSS
// uses `text-shadow: var(--stroke), var(--glow)` and "none" inside a
// comma-separated list makes the whole declaration invalid.
const NO_SHADOW = '0 0 0 transparent';

function buildStroke(enabled, color, widthPx) {
  if (!enabled || !(widthPx > 0)) return NO_SHADOW;
  // Sub-pixel values cannot render as a stroke. Eight shadows at 0.5px each
  // land inside one device pixel and composite into a broken grey rim that
  // reads as a bitten edge (measured side by side on 2026-11-14: 0.5px ragged,
  // 1px even). Below one pixel the only honest choices are off and 1px, so
  // anything the slider leaves above zero is raised to 1.
  const d = Number(Math.max(1, widthPx).toFixed(2));
  const dirs = [
    [-d, 0], [d, 0], [0, -d], [0, d],
    [-d, -d], [d, -d], [-d, d], [d, d],
  ];
  return dirs.map(([dx, dy]) => `${dx}px ${dy}px 0 ${color}`).join(', ');
}

// 8-directional shadows rather than -webkit-text-stroke: the stroke property
// insets the glyph edge, which fights the fill mask at small font sizes.
function buildGlow(enabled, color, radiusPx) {
  if (!enabled || !(radiusPx > 0)) return NO_SHADOW;
  const r = Number(radiusPx.toFixed(2));
  return `0 0 ${r}px ${color}, 0 0 ${(r * 2).toFixed(2)}px ${color}`;
}

// Translates a settings object into CSS custom properties. Every value has
// already been validated in the main process before it reaches here.
export function applySettings(s) {
  const a = s.appearance;
  const k = s.karaoke;

  set('--fs', `${a.fontSizePx}px`);
  set('--ff', `'${a.fontFamily}'`);
  set('--fw', String(a.fontWeight));
  // --line-gap is not written: line spacing already flows through --lh
  // (lineHeightFor), so this token was never read by any stylesheet.
  set('--lh', `${lineHeightFor(a)}px`);
  // The main glyph band alone. Equal to --lh when bilingual is off, so the
  // on-state rule that shrinks .layer to this band is then a no-op.
  set('--lh-main', `${mainLineHeightFor(a)}px`);
  set('--visible-lines', String(a.visibleLines));

  set('--c-cur', a.colorCurrent);
  set('--c-next', a.colorNext);
  set('--c-fill', a.colorFill);
  // Translation sub-line colour defaults to the "next" line colour; the panel's
  // appearance.translationScale drives its size as a fraction of the main line.
  set('--c-trans', a.colorNext);
  set('--trans-scale', String(a.translationScale));
  // The master switch for the translation sub-line, mirrored onto <body> so the
  // stylesheet can hide it entirely when the user turns the feature off.
  document.body.classList.toggle('show-translation', !!a.showTranslation);

  set('--stroke', buildStroke(a.strokeEnabled, a.strokeColor, a.strokeWidthPx));
  set('--stroke-thin', buildStroke(a.strokeEnabled, a.strokeColor, Math.min(1.5, a.strokeWidthPx * 0.5)));
  set('--glow', buildGlow(a.glowEnabled, a.glowColor, a.glowRadiusPx));
  set('--text-opacity', String(a.textOpacity));

  // --pill-display is gone: the .pill element is permanently display:none, so
  // writing it did nothing. The capsule background is driven by the pill-on
  // rule consuming --pill-color / --pill-opacity / --pill-radius / --pill-pad-x.
  // --line-gap is gone: line spacing already flows through --lh (lineHeightFor),
  // so this token was never read by any stylesheet.
  document.body.classList.toggle('pill-on', !!a.pillEnabled);
  document.body.classList.toggle('meta-off', !(s.behavior && s.behavior.showMetaCard));
  set('--pill-color', a.pillColor);
  set('--pill-opacity', String(a.pillOpacity));
  set('--pill-radius', `${a.pillRadiusPx}px`);
  set('--pill-pad-x', `${a.pillPaddingX}px`);
  set('--pill-pad-y', `${pillPadYFor(a)}px`);
  set('--max-width-pct', String(a.maxWidthPct));

  set('--transition-ms', `${a.transitionMs}ms`);
  set('--feather', `${k.fillFeatherPx}px`);

  const stage = document.getElementById('stage');
  if (stage) {
    stage.className = `al-h-${a.alignH} al-v-${a.alignV}`;
  }
  document.body.classList.toggle('karaoke-off', !k.enabled);

  return {
    lineH: lineHeightFor(a),
    karaokeEnabled: k.enabled,
    // Reported so LyricView can push a finished line's fill one feather width
    // past its right edge (see LyricView.setFill).
    fillFeatherPx: Number(k.fillFeatherPx) || 0,
    // Reported so LyricView can toggle the line-level progress bar (default on).
    lineProgress: k.lineProgress !== false,
  };
}


