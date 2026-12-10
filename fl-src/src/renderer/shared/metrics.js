// Pure layout math shared by the renderer and the main process.

// The main text line box. Deliberately unchanged by the translation feature:
// switching bilingual on must not move the glyphs the user is already reading.
export function mainLineHeightFor(a) {
  return Math.round(a.fontSizePx * 1.35 + a.lineSpacingPx);
}

// The band reserved under the main text for .trans, which is line-height 1.3 of
// fontSizePx * translationScale. Zero when the feature is off, so lineHeightFor()
// is then exactly the old formula and every existing layout, window size and test
// assertion is unaffected.
export function translationHeightFor(a) {
  if (!a || !a.showTranslation) return 0;
  const scale = Number.isFinite(Number(a.translationScale)) ? Number(a.translationScale) : 0.72;
  return Math.ceil(a.fontSizePx * scale * 1.3);
}

export function lineHeightFor(a) {
  return mainLineHeightFor(a) + translationHeightFor(a);
}

export function pillPadYFor(a) {
  return a.pillEnabled ? Math.max(2, Math.round(a.pillPaddingX * 0.34)) : 0;
}

export function clamp01(v) {
  if (!Number.isFinite(v)) return 0.5;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function overlayLayout(settings) {
  const a = settings.appearance;
  const lineH = lineHeightFor(a);
  const metaH = settings.behavior && settings.behavior.showMetaCard ? 16 : 0;
  return {
    lineH,
    // stage padding (20px) + card padding (12px) + optional metadata row.
    blockH: lineH * a.visibleLines + pillPadYFor(a) * 2 + metaH + 32,
    minW: 360,
  };
}

export function positionFromFracs(frac, blockW, blockH, area) {
  const xFrac = clamp01(Number(frac && frac.xFrac));
  const yFrac = clamp01(Number(frac && frac.yFrac));
  const width = Math.max(1, Math.min(blockW, area.width));
  const height = Math.max(1, Math.min(blockH, area.height));
  return {
    x: area.x + Math.round((area.width - width) * xFrac),
    y: area.y + Math.round((area.height - height) * yFrac),
    width,
    height,
  };
}

export function fracsFromPosition(bounds, area) {
  const freeW = area.width - bounds.width;
  const freeH = area.height - bounds.height;
  return {
    xFrac: freeW > 0 ? clamp01((bounds.x - area.x) / freeW) : 0.5,
    yFrac: freeH > 0 ? clamp01((bounds.y - area.y) / freeH) : 0.5,
  };
}
