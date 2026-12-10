// Album-art colour extraction.
//
// Lives in shared/ rather than in the overlay so the sampling rules can be
// tested without a DOM: the overlay module touches document at import time.
// A black or near-black cover would make the fill colour invisible against the
// dark card, so the sampled colour is moved into a lightness band that always
// reads, with a saturation ceiling that avoids muddy tones.
//
// The band is what makes an art-derived fill read as light instead of paint. At
// 0.55-0.92 with saturation up to 0.85 a cover's pure #004CFF arrived as itself:
// saturated blue text that looks like it was printed, and that fights the cover
// it came from. Lifting the floor and halving the ceiling turns the same sample
// into a tint of that blue - bright enough to read as "lit", quiet enough to sit
// under the artwork rather than compete with it.
const ART_LIGHT_MIN = 0.62;
const ART_LIGHT_MAX = 0.78;
const ART_SAT_MAX = 0.80;

// Neutral silver-white palette for genuine monochrome / black-and-white sleeves
// (e.g. phonk / indie covers with 0% saturation) so they still read as matching
// the artwork instead of snapping back to an unrelated static fill colour.
export const MONO_ART_PALETTE = Object.freeze({
  fill: Object.freeze([234, 238, 245]),
  base: Object.freeze([156, 163, 174]),
  next: Object.freeze([102, 108, 120]),
});

// Picks the colour that best represents a cover, from a grid of its pixels.
//
// The average is the wrong answer for artwork: red-and-black averages to brown,
// a photo averages to grey, and both then get clamped into near-white. What
// people mean by "the colour of the cover" is the vivid hue they can see, so
// every pixel votes for its 15-degree hue bucket, weighted by how saturated it
// is and how far it sits from the extremes of black and white. The winning
// bucket is averaged and handed back; the caller still clamps lightness.
//
// Returns null when the artwork carries no usable hue (black, white, greyscale),
// which lets the caller fall back to the plain average.
export function pickArtColor(pixels) {
  const buckets = new Map();
  // Covers that lose their hue are not "no colour": a 16x16 downscale averages
  // a sleeve into grey often enough that the whole feature looked dead (every
  // song reported "cover colour: none"). Keep a mid-lightness average as a
  // fallback so a desaturated cover still tints the lyrics instead of silently
  // doing nothing.
  let greyR = 0; let greyG = 0; let greyB = 0; let greyN = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 200) continue;
    const [h, s, l] = rgbToHsl(pixels[i], pixels[i + 1], pixels[i + 2]);
    if (l <= 0.1 || l >= 0.95) continue;
    // Only washed-out-but-still-tinted pixels count. A truly neutral sleeve has
    // no hue to follow and keeps answering "none" - that contract is pinned by
    // the older test. What must stop happening is a *tinted* cover being read as
    // "no colour" because averaging pushed it under the vivid threshold.
    if (s >= 0.04) { greyR += pixels[i]; greyG += pixels[i + 1]; greyB += pixels[i + 2]; greyN += 1; }
    if (s < 0.12) continue;
    const key = Math.round(h * 24) % 24;
    const weight = s * (1 - Math.min(1, Math.abs(l - 0.5) * 1.8));
    const cur = buckets.get(key);
    if (cur) {
      cur.weight += weight;
      cur.h += h;
      cur.s += s;
      cur.l += l;
      cur.n += 1;
    } else {
      buckets.set(key, { weight, h, s, l, n: 1 });
    }
  }
  let best = null;
  for (const bucket of buckets.values()) {
    if (!best || bucket.weight > best.weight) best = bucket;
  }
  if (!best) {
    if (!greyN) return null;
    return [Math.round(greyR / greyN), Math.round(greyG / greyN), Math.round(greyB / greyN)];
  }
  return hslToRgb(best.h / best.n, best.s / best.n, best.l / best.n);
}

export function clampArtColor(r, g, b) {
  const [h, s, l] = rgbToHsl(r, g, b);
  const cl = Math.min(ART_LIGHT_MAX, Math.max(ART_LIGHT_MIN, l));
  // Gently lift muted hues so cover tints stay recognisable instead of washing
  // out to grey/white, while leaving neutral greys untouched.
  const boosted = s >= 0.08 ? Math.max(s * 1.15, 0.34) : s;
  const cs = Math.min(ART_SAT_MAX, boosted);
  return hslToRgb(h, cs, cl);
}

// The three lyric colours, all from one hue: sung fill (brightest, vivid),
// unsung current line (clearly below fill so the karaoke sweep stands out),
// and coming lines (quietest). Shared between main cover-color and overlay.
export function lyricPalette(rgb) {
  const fill = clampArtColor(...rgb);
  const [h, s, l] = rgbToHsl(...fill);
  const base = hslToRgb(h, Math.min(0.24, s * 0.42), Math.min(0.66, Math.max(0.46, l - 0.16)));
  const next = hslToRgb(h, Math.min(0.28, s * 0.50), Math.max(0.34, Math.min(0.46, l - 0.32)));
  return { fill, base, next };
}

// Returns true when an RGBA buffer contains at least some visible opaque pixels
// (distinguishes a genuine monochrome sleeve from a blank/transparent decode).
export function hasOpaquePixels(pixels) {
  if (!pixels || pixels.length < 4) return false;
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i] >= 200) return true;
  }
  return false;
}

// The unsung state while an art fill is in use. It cannot stay white: a tint can
// never be brighter than white, so white-unsung with a tinted fill would make
// the sung half look DIMMER than the half that has not been sung yet. A near-
// neutral grey carrying a whisper of the cover's hue is the only base that keeps
// the sweep pointing the right way, and it still belongs to the same picture.
export function unsungForArt(h) {
  return hslToRgb(h, 0.05, 0.60);
}

export function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  const d = max - min;
  if (d !== 0) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = (g - b) / d + (g < b ? 6 : 0); break;
      case g: h = (b - r) / d + 2; break;
      default: h = (r - g) / d + 4; break;
    }
    h /= 6;
  }
  return [h, s, l];
}

export function hslToRgb(h, s, l) {
  let r;
  let g;
  let b;
  if (s === 0) {
    r = g = b = l;
  } else {
    const hue2rgb = (p, q, t) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}
