const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// Holds the two lookup tables the per-frame fill needs: time -> char index, and
// char index -> pixel range. Both are rebuilt only on a line change, so the rAF
// loop is a binary search plus one custom-property write.
export class Karaoke {
  constructor() {
    this.clear();
  }

  clear() {
    this.t = null;
    this.te = null;
    this.xs = null;
    this.xe = null;
    this.full = 0;
  }

  get ready() {
    return this.t !== null && this.xs !== null;
  }

  loadFromParts(parts) {
    if (!parts || parts.length === 0) {
      this.clear();
      return;
    }
    const n = parts.length;
    const t = new Float64Array(n + 1);
    const te = new Float64Array(n);
    for (let i = 0; i < n; i += 1) t[i] = parts[i].startTimeMs / 1000;
    t[n] = (parts[n - 1].startTimeMs + parts[n - 1].durationMs) / 1000;
    for (let i = 1; i <= n; i += 1) if (t[i] < t[i - 1]) t[i] = t[i - 1];
    for (let i = 0; i < n; i += 1) {
      const durSec = (Number(parts[i].durationMs) || 0) / 1000;
      const rawEnd = durSec > 0 ? t[i] + durSec : t[i + 1];
      te[i] = clamp(rawEnd, t[i], t[i + 1]);
    }
    this.t = t;
    this.te = te;
    this.xs = null;
    this.xe = null;
    this.full = 0;
  }

  // Reads the laid-out position of every part. The fill layer is absolutely
  // positioned, so it is the offsetParent and offsetLeft is already in the mask
  // gradient's coordinate space.
  //
  // `ranges` maps each part to the character spans it covers (see
  // partCharRanges): the layer holds one span per CHARACTER in every state, so a
  // part can no longer be assumed to own exactly one span. Without ranges the
  // old one-span-per-part layout is used, which keeps the numeric behaviour for
  // any caller that still builds layers that way.
  //
  // Returns false when the DOM is not ready to be measured (wrong span count),
  // which happens for one frame after a line is written or when a webfont lands
  // late. The caller must then keep the previous fill on screen: writing 0
  // instead reads as the sweep restarting from the left edge.
  measure(fillLayer, ranges = null) {
    if (!this.t) return false;
    const n = this.t.length - 1;
    const kids = fillLayer.children;
    if (!kids.length) {
      this.xs = null;
      return false;
    }
    const xs = new Float64Array(n);
    const xe = new Float64Array(n);
    if (ranges && ranges.length === n) {
      const last = ranges[n - 1][1];
      if (kids.length < last) {
        this.xs = null;
        return false;
      }
      for (let i = 0; i < n; i += 1) {
        const a = Math.min(ranges[i][0], kids.length - 1);
        const b = Math.min(Math.max(a, ranges[i][1] - 1), kids.length - 1);
        xs[i] = kids[a].offsetLeft;
        xe[i] = kids[b].offsetLeft + kids[b].offsetWidth;
      }
    } else {
      if (kids.length !== n) {
        this.xs = null;
        return false;
      }
      for (let i = 0; i < n; i += 1) {
        xs[i] = kids[i].offsetLeft;
        xe[i] = kids[i].offsetLeft + kids[i].offsetWidth;
      }
    }
    this.xs = xs;
    this.xe = xe;
    this.full = xe[n - 1];
    return true;
  }

  xAt(posSec) {
    if (!this.t || !this.xs) return 0;
    const n = this.t.length - 1;
    if (posSec <= this.t[0]) return 0;
    if (posSec >= this.t[n]) return this.full;
    let lo = 0;
    let hi = n;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (this.t[mid] <= posSec) lo = mid;
      else hi = mid;
    }
    const end = this.te ? this.te[lo] : this.t[lo + 1];
    const span = end - this.t[lo];
    const frac = span > 0 ? clamp((posSec - this.t[lo]) / span, 0, 1) : 1;
    return this.xs[lo] + frac * (this.xe[lo] - this.xs[lo]);
  }
}
