import { Karaoke } from './karaoke.js';
import { lineHeightFor } from '../shared/metrics.js';

const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// A backward position change larger than this is a seek or a restart, not
// sampling noise, so the fill is allowed to rewind for it.
const REWIND_ALLOW_SEC = 2;

// Shrinking the font is how a line that does not fit is handled, but it used to
// be allowed to reach 35% of the configured size - 8.4px at the default 24px,
// which is not text any more.
//
// Measured over the 8199 real lyric lines in this machine's cache, with the
// panel using its full width: a floor of 0.7 leaves 14 lines (0.17%) that still
// cannot fit, and those are pathological rather than typical - Kendrick's
// spoken-word skits laid out as a single 200-character lyric line, and a couple
// of `Spanish^English` bilingual pairs. They are slid instead (see _panCurrent),
// which keeps them readable without shrinking everything else.
const MIN_FIT_SCALE = 0.7;

// Where the sung edge sits inside the window while a row slides. Keeping it past
// the middle leaves the upcoming words visible ahead of it, which is what makes
// a moving row readable instead of a line crawling off the edge.
const PAN_HEAD_FRAC = 0.6;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// Character index spans for each word part, against the line's own character
// array. The DOM is one span per character in every state (see _fillNode), so a
// part has to be translated into a character RANGE rather than owning its own
// spans; that is what keeps the text metrics identical before and after a word
// chart arrives.
//
// The counts do not always add up - providers ship word tags that drop a space,
// or a trailing punctuation mark - so the ranges are distributed proportionally
// over the real character count rather than trusting the parts to reconstruct
// the line. A row shifted by one character is invisible inside a sweep; a
// non-uniform DOM is not.
export function partCharRanges(parts, charCount) {
  if (!parts || !parts.length || !(charCount > 0)) return null;
  const lengths = parts.map((p) => Array.from(String(p.words || '')).length);
  const total = lengths.reduce((a, b) => a + b, 0);
  if (!total) return null;
  const ranges = [];
  let cum = 0;
  for (const len of lengths) {
    const a = Math.round((cum * charCount) / total);
    cum += len;
    const b = Math.round((cum * charCount) / total);
    ranges.push([a, Math.max(a + 1, b)]);
  }
  // The last end must land exactly on the line, or the final character would
  // never be painted.
  ranges[ranges.length - 1][1] = charCount;
  return ranges;
}

// Owns the line DOM and the slide-up transition.
//
// The track holds visibleLines + 1 nodes representing lyric indices
// [idx-1 .. idx+visibleLines-1], and sits at translateY(-lineH) so node 1 is the
// current line. A line change is a three-step trick that never shows a jump:
//   1. move the track to translateY(0) with the transition off
//   2. rewrite every node's content shifted down by one
//   3. transition back to translateY(-lineH)
// Steps 1 and 2 cancel out visually; step 3 is the scroll the user sees.
export class LyricView {
  constructor(trackEl, viewportEl) {
    this.track = trackEl;
    this.viewport = viewportEl;
    this.nodes = [];
    this.lines = [];
    this.visible = 2;
    this.lineH = 48;
    this.baseFontSize = 24;
    this.alignH = 'center';
    this.karaoke = new Karaoke();
    // Lines before this index are drawn whole-line even though a word chart may
    // exist for them. Set when a word chart lands in the middle of a line: the
    // line that is already running finishes the way it started, and the NEXT one
    // takes over word sync - a takeover mid-line is what read as "the karaoke
    // suddenly starts typing". -1 means "no hold".
    this._holdWholeLineUntil = -1;
    // The line index whose fill is already pushed to "fully sung". A rebuild of
    // that same line (a word chart arriving) must not blank it and light it up
    // again - that flash is what read as a rewind.
    this._litIdx = -1;
    // In-flight takeover: the fill eases from the whole-line position to the
    // word timeline position instead of snapping backwards. See setFill().
    this._takeover = null;
    this.karaokeEnabled = true;
    // Whether the translation sub-line is shown at all. Driven by
    // appearance.showTranslation; the per-line text only paints when this is on
    // AND the line actually carries a `trans`.
    this.showTranslation = false;
    // Width of the fill mask's feather ramp, in px. A finished line must push
    // its fill edge this far past its right edge, or the ramp keeps the last
    // few px of the line half transparent (see setFill).
    this.fillFeatherPx = 0;
    // Fraction of the viewport the lyrics may use (user's maxWidthPct). Mirrors
    // the CSS .row max-width so the fit/pan maths and the stylesheet agree.
    this.maxWidthPct = 1;
    // Show the line-level progress bar under lines without a word timeline.
    this.lineProgress = true;
    // Tracks whether the current row is showing its progress bar, so the
    // every-frame write only toggles the class when it actually changes.
    this._lpActive = false;
    this._lpWritten = '0%';
    this.idx = -1;
    this.medianGap = 0;
    // Fill bookkeeping for the monotonic guard in setFill().
    this._fillX = 0;
    this._fillLineIdx = -1;
    this._fillPos = 0;
    // Whole-line sung color for lines without a word timeline (see setFill).
    this._fullFill = false;
    // The fill edge last actually written to the DOM, in px. Custom properties
    // are not compared by the style engine: re-setting --fill-x to the value it
    // already has still invalidates .layer.fill, and that layer is masked text
    // carrying a stroke and a glow, so a "no change" write costs a full repaint.
    // At 60fps that was sixty repaints a second for a paused track.
    this._fillWritten = null;
    // How far a floored row has been slid, in px. Reset wherever the rows are
    // rebuilt, because it describes the row's transform, not the view's.
    this._panX = 0;
    this._buildNodes();
  }

  setSettings(appearance, karaokeEnabled, fillFeatherPx = 0, lineProgress = true) {
    const visibleChanged = appearance.visibleLines !== this.visible;
    this.visible = appearance.visibleLines;
    this.alignH = appearance.alignH;
    this.lineH = lineHeightFor(appearance);
    this.karaokeEnabled = karaokeEnabled;
    // The translation sub-line is opt-in; off by default so the layout the user
    // already has does not shift.
    this.showTranslation = !!appearance.showTranslation;
    // Lives on the view, not on a node, so _buildNodes() cannot clobber it.
    this.fillFeatherPx = Number(fillFeatherPx) || 0;
    // Mirrors fillFeatherPx: a 4th optional arg. The default keeps the bar on
    // when a caller (e.g. a test) passes only three args.
    this.lineProgress = lineProgress !== false;
    this.maxWidthPct = Number(appearance.maxWidthPct) || 1;
    this.baseFontSize = appearance.fontSizePx;
    if (visibleChanged) this._buildNodes();
    for (const node of this.nodes) {
      node.line.className = `line al-h-${this.alignH}`;
      node.row.style.fontSize = '';
    }
    // Re-anchor the track even when there are no lines yet: the constructor
    // positioned it with the placeholder lineH, and a stale offset here shows up
    // as an uneven first slide.
    this._shift(1);
    const keep = this.idx;
    const prevFillX = this._fillX;
    const prevFillPos = this._fillPos;
    const prevFillLineIdx = this._fillLineIdx;
    const prevLitIdx = this._litIdx;
    this.idx = -1;
    if (this.lines.length) {
      const target = Math.max(0, keep);
      this.show(target, { immediate: true });
      if (prevFillLineIdx === target && !this._fullFill && prevFillX > 0) {
        this._fillX = prevFillX;
        this._fillPos = prevFillPos;
        this._fillLineIdx = target;
        this._writeFill(prevFillX);
      } else if (prevLitIdx === target && this._fullFill) {
        this._litIdx = prevLitIdx;
      }
    } else {
      this._clearNodes();
    }
  }

  // `preserve` is for a payload UPGRADE of the recording already on screen - the
  // same lyrics gaining a word chart a second or two in. Rebuilding from line 0
  // there restarts the sweep and (before the per-character DOM) changed the text
  // metrics; instead the current line keeps running and the next one switches.
  setLines(lines, { preserve = false } = {}) {
    const keepIdx = preserve ? this.idx : -1;
    const keepFull = preserve && this._fullFill;
    // _clearNodes() resets the mask to zero - correct for a new song, wrong for
    // a rebuild of the line that is already painted. Capture both facts first
    // and put them back, or the takeover would ease from 0 and the line would
    // visibly go dark for a frame.
    const prevFillX = this._fillX;
    const prevLitIdx = this._litIdx;
    this.lines = Array.isArray(lines) ? lines : [];
    const gaps = [];
    for (let i = 1; i < this.lines.length; i += 1) {
      const g = this.lines[i].t - this.lines[i - 1].t;
      if (g > 0 && g < 30) gaps.push(g);
    }
    this.medianGap = median(gaps);
    this._clearNodes();
    if (preserve) {
      this._fillX = prevFillX;
      this._litIdx = prevLitIdx;
      this._fillWritten = -1;
      this._writeFill(prevFillX);
    } else {
      this.idx = -1;
    }
    this._holdWholeLineUntil = -1;
    if (!this.lines.length) return;
    if (keepIdx >= 0) {
      const target = Math.min(keepIdx, this.lines.length - 1);
      const line = this.lines[target];
      // Take over IMMEDIATELY. Waiting for the next line made the word chart
      // land a full line late, which reads as "slow". The takeover no longer
      // reflows (one span per character in both states), so the only thing to
      // smooth is the fill position itself - see _beginTakeover.
      this._holdWholeLineUntil = -1;
      this.show(target, { immediate: true });
      return;
    }
    this.show(0, { immediate: true });
  }

  // Index of the line active at posSec, or -1 before the first line.
  indexAt(posSec) {
    const ls = this.lines;
    if (!ls.length || posSec < ls[0].t) return -1;
    let lo = 0;
    let hi = ls.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (ls[mid].t <= posSec) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  show(idx, { immediate = false } = {}) {
    if (!this.lines.length) return;
    const target = Math.max(0, Math.min(idx, this.lines.length - 1));
    if (target === this.idx && !immediate) return;

    const sequential = !immediate && this.idx >= 0 && target === this.idx + 1;
    const start = target - 1;
    for (let i = 0; i < this.nodes.length; i += 1) this._fillNode(this.nodes[i], start + i);
    for (let i = 0; i < this.nodes.length; i += 1) {
      this.nodes[i].line.classList.toggle('current', i === 1);
      // The progress bar belongs to exactly one row at a time, so any carry-over
      // from the line that just stopped being current is cleared here; setFill()
      // re-establishes it for the new current line on the next frame.
      this.nodes[i].row.classList.remove('show-progress');
    }
    this._lpActive = false;
    this._fitRows();

    this.track.classList.remove('animated');
    this._shift(sequential ? 0 : 1);
    void this.track.offsetHeight; // commit the pre-transition state in this frame
    if (sequential) {
      this.track.classList.add('animated');
      this._shift(1);
    }

    this.idx = target;
    this._loadKaraoke(target);
  }

  // Eases the fill edge from wherever the whole-line paint left it to where the
  // word timeline says the singer is. 160ms: long enough that the tail of the
  // line visibly recedes instead of being cut off, short enough that it is over
  // before the next word.
  _beginTakeover(from, to, ms = 160) {
    if (!Number.isFinite(from) || !Number.isFinite(to) || Math.abs(from - to) < 1) {
      this._fillX = to;
      this._writeFill(to);
      return;
    }
    this._takeover = { from, to, t0: performance.now(), ms };
    this._fillX = from;
  }

  setFill(posSec) {
    const currentRow = this.nodes[1] ? this.nodes[1].row : null;
    // A takeover owns the edge for its 160ms: the playhead is still advancing,
    // but writing the word position straight away is the snap this exists to
    // avoid.
    if (this._takeover) {
      const { from, to, t0, ms } = this._takeover;
      const p = Math.min(1, (performance.now() - t0) / ms);
      const eased = from + (to - from) * (1 - (1 - p) ** 3);
      this._fillX = eased;
      this._writeFill(eased);
      this._panCurrent(eased);
      if (p >= 1) this._takeover = null;
      return;
    }
    if (!this.karaokeEnabled) {
      this._fullFill = false;
      this._fillX = 0;
      this._fillLineIdx = -1;
      this._fillPos = posSec;
      this._writeFill(0);
      this._hideLineProgress(currentRow);
      this._panCurrent(0);
      return;
    }
    // A line without a word timeline is sung as one unit: keep the whole
    // current line in the same sung color the karaoke sweep paints, by holding
    // the fill mask past the line's width. It lights up only once the playhead
    // has actually entered the line - see the _fullFill branch in setFill().
    if (this._fullFill) {
      this._fillPos = posSec;
      this._fillLineIdx = -1;
      const reached = this.indexAt(posSec) === this.idx;
      const x = reached ? 100000 : 0;
      if (reached) this._litIdx = this.idx;
      this._fillX = x;
      this._writeFill(x);
      // The playhead is inside this line: show a thin progress bar tracking how
      // far through the line we are. This is NOT karaoke - the glyphs are never
      // filled by it (the whole line is already the sung colour); it is a
      // position indicator for lines that have no per-word timeline.
      if (this.lineProgress && reached) {
        const line = this.lines[this.idx];
        const next = this.lines[this.idx + 1];
        const spanEnd = next ? next.t : line.t + (this.medianGap || 4);
        const p = clamp((posSec - line.t) / Math.max(0.001, spanEnd - line.t), 0, 1);
        const lpStr = `${(p * 100).toFixed(1)}%`;
        if (lpStr !== this._lpWritten) {
          this._lpWritten = lpStr;
          this.track.style.setProperty('--line-progress', lpStr);
        }
        this._showLineProgress(currentRow);
      } else {
        this._hideLineProgress(currentRow);
      }
      this._panCurrent(0);
      return;
    }
    // Lines that do have a word timeline show position with the karaoke sweep
    // itself, so the line-level bar would be redundant - keep it hidden.
    this._hideLineProgress(currentRow);
    // Not measurable yet (the spans for this line were just written, or a font
    // landed late). Retry against the live DOM and leave the previous fill
    // alone; collapsing to 0 would look like the sweep restarting.
    if (!this.karaoke.ready) {
      this._measureCurrent();
      if (!this.karaoke.ready) return;
    }
    let x = this.karaoke.xAt(posSec);
    // The mask's feather ramp trails behind the sung edge, so once the line's
    // own timeline is done, xAt() plateaus at the line's right edge and the
    // last fillFeatherPx px would sit inside the ramp, letting the base
    // layer's color read through at the end of every sung line. Push the fill
    // edge one feather width past the edge for those px; the monotonic guard
    // below keeps it there, and _loadKaraoke resets the guard on a new line.
    const full = this.karaoke.full;
    if (full > 0 && x >= full && this.fillFeatherPx > 0) {
      x = full + this.fillFeatherPx * 0.5;
    }
    // A single line's sweep must never travel backwards. The upstream position
    // is sampled coarsely (~800ms from Windows, ~450ms from the extension) and
    // can land slightly behind the interpolated playhead, which used to drag
    // the fill back a few pixels several times a line - the visible jitter.
    // A real seek is allowed through: it either moves the line index or moves
    // the playhead far enough that holding the fill would be a lie.
    const seekBack = posSec < this._fillPos - REWIND_ALLOW_SEC;
    this._fillPos = posSec;
    if (!seekBack && this._fillLineIdx === this.idx && x < this._fillX) x = this._fillX;
    this._fillLineIdx = this.idx;
    this._fillX = x;
    this._writeFill(x);
    this._panCurrent(x);
  }

  // Quantised to half a pixel: below that the eye cannot see the difference, and
  // an unchanged write is pure repaint cost (see _fillWritten).
  _writeFill(x) {
    const q = Math.round(x * 2) / 2;
    if (q === this._fillWritten) return;
    this._fillWritten = q;
    this.track.style.setProperty('--fill-x', `${q.toFixed(1)}px`);
  }

  // A hard reset: the nodes may have been rebuilt, so the cached value is void
  // and the DOM has to be told again even if the number happens to match.
  _resetFill() {
    this.track.style.setProperty('--fill-x', '0px');
    this._fillWritten = 0;
  }

  _shift(lines) {
    this.track.style.transform = `translateY(${(-lines * this.lineH).toFixed(2)}px)`;
  }

  _buildNodes() {
    this.track.textContent = '';
    this.nodes = [];
    const count = this.visible + 1;
    for (let i = 0; i < count; i += 1) {
      const line = document.createElement('div');
      line.className = `line al-h-${this.alignH}`;
      const row = document.createElement('div');
      row.className = 'row';
      const pill = document.createElement('div');
      pill.className = 'pill';
      const base = document.createElement('div');
      base.className = 'layer base';
      // The translation sub-line. It is a SIBLING of the karaoke layers, never a
      // child of .layer.base / .layer.fill: had it lived inside them, the fill
      // mask would sweep across it too. It is appended as the third row child
      // (after .pill and .layer.base) and positioned absolutely in CSS, so it
      // takes no part in the row's height - the line positioning math in this
      // file (driven by metrics.lineHeightFor) is untouched by its presence.
      const trans = document.createElement('div');
      trans.className = 'trans';
      const fill = document.createElement('div');
      fill.className = 'layer fill';
      // Thin progress bar for lines that have no per-word timeline (see setFill).
      const progress = document.createElement('div');
      progress.className = 'line-progress';
      row.append(pill, base, trans, fill, progress);
      line.append(row);
      this.track.append(line);
      this.nodes.push({ line, row, pill, base, fill, progress, trans, lyricIdx: -2, text: null, transText: '', overflowPx: 0 });
    }
    this.track.style.transform = `translateY(${(-1 * this.lineH).toFixed(2)}px)`;
  }

  _clearNodes() {
    for (const node of this.nodes) {
      node.base.textContent = '';
      node.fill.textContent = '';
      node.trans.textContent = '';
      node.trans.classList.remove('show');
      node.lyricIdx = -2;
      node.text = null;
      node.transText = '';
      node.overflowPx = 0;
      node.row.style.fontSize = '';
      node.row.style.width = '';
      node.row.style.maxWidth = '';
      node.row.style.transform = '';
      node.line.classList.remove('over-wide');
      node.row.classList.remove('show-progress');
      node.line.classList.add('empty');
    }
    this._panX = 0;
    this.karaoke.clear();
    this._fullFill = false;
    this._fillX = 0;
    this._fillLineIdx = -1;
    this._lpActive = false;
    this._lpWritten = '0%';
    this._resetFill();
    this.track.style.setProperty('--line-progress', '0%');
  }

  // Text only ever enters the DOM through textContent: lyric content comes from
  // a remote API and must never be parsed as markup.
  _fillNode(node, lyricIdx) {
    const data = lyricIdx >= 0 ? this.lines[lyricIdx] : null;
    const text = data ? data.text : '';
    // The translation sub-line: only when the feature is on AND this line carries
    // a `trans` (attachTranslations set it from the provider's official
    // translation). Empty otherwise, which CSS hides via :empty + the body flag.
    const trans = this.showTranslation && data && data.trans ? data.trans : '';
    node.line.classList.toggle('empty', !text);
    // ONE span per character, in every state.
    //
    // This used to be per-PART when a word chart existed and per-character
    // otherwise, and `.layer span` is an inline-block - so word chunks kept the
    // kerning inside a chunk while single characters could not, and the line got
    // measurably narrower the moment karaoke arrived. That reflow is the "font
    // and letter-spacing suddenly changed" the user reports. Splitting the same
    // way in both states makes the takeover a change of TIMING only.
    const chunks = Array.from(text);
    // Where each word part starts in that character array, so the sweep can be
    // driven by part timings while the DOM stays character-uniform.
    node.charRanges = data && data.parts && data.parts.length
      ? partCharRanges(data.parts, chunks.length)
      : null;
    if (node.lyricIdx === lyricIdx && node.text === text && node.chunkCount === chunks.length && node.transText === trans) return;
    node.lyricIdx = lyricIdx;
    node.text = text;
    node.chunkCount = chunks.length;
    node.transText = trans;
    node.base.textContent = '';
    node.fill.textContent = '';
    node.trans.textContent = '';
    node.trans.classList.remove('show');
    if (!text) return;
    if (trans) {
      node.trans.textContent = trans;
      node.trans.classList.add('show');
    }
    const fragBase = document.createDocumentFragment();
    const fragFill = document.createDocumentFragment();
    for (const chunk of chunks) {
      const sb = document.createElement('span');
      sb.textContent = chunk;
      const sf = document.createElement('span');
      sf.textContent = chunk;
      fragBase.append(sb);
      fragFill.append(sf);
    }
    node.base.append(fragBase);
    node.fill.append(fragFill);
  }

  // A line wider than the window would be clipped; shrink the font instead of
  // wrapping, because the fill mask is a single horizontal gradient and would
  // fill both wrapped rows at once.
  //
  // The shrink stops at MIN_FIT_SCALE. A line that is still too wide at that
  // point keeps the readable size and is slid horizontally by _panCurrent()
  // rather than being reduced to something nobody can read.
  // The width the lyrics may occupy: the viewport scaled by the user's
  // maxWidthPct (matches the CSS .row max-width) minus the same 8px slack the
  // old code used. Centralised so _fitRows and _panCurrent cannot drift apart.
  _availWidth() {
    return Math.max(0, this.viewport.clientWidth * this.maxWidthPct - 8);
  }

  _fitRows() {
    const avail = this._availWidth();
    if (avail <= 0) return;
    // Pass 1: reset inline overrides before reading layout metrics.
    for (const node of this.nodes) {
      node.row.style.fontSize = '';
      node.row.style.width = '';
      node.row.style.maxWidth = '';
      node.row.style.transform = '';
      node.line.classList.remove('over-wide');
      node.overflowPx = 0;
    }
    // Pass 2: batch all scrollWidth reads so the browser performs a single layout.
    const widths = this.nodes.map((node) => (node.text ? node.base.scrollWidth : 0));
    // Pass 3: apply shrink/pan overrides without interleaving reads.
    for (let i = 0; i < this.nodes.length; i += 1) {
      const node = this.nodes[i];
      const natural = widths[i];
      if (!(natural > avail)) continue;
      const exact = avail / natural;
      const scale = Math.max(MIN_FIT_SCALE, exact);
      node.row.style.fontSize = `${(this.baseFontSize * scale).toFixed(2)}px`;
      if (scale > exact) {
        // Floored. The row's box is grown to its content for two reasons: the
        // fill mask is sized to the box, so a row wider than its own box would
        // stop filling partway; and the slide needs the real content width.
        const contentW = Math.ceil(natural * scale);
        node.row.style.maxWidth = 'none';
        node.row.style.width = `${contentW}px`;
        node.line.classList.add('over-wide');
        node.overflowPx = Math.max(0, contentW - avail);
      }
    }
    this._panX = 0;
  }

  // Slides a floored row so the point being sung stays inside the window. Only
  // the current line slides: a context line has no playhead to follow, so it is
  // left at its start, which is also where the slide begins when it is promoted
  // - so no line ever jumps as it becomes current.
  _panCurrent(x) {
    const node = this.nodes[1];
    if (!node) return;
    if (!node.overflowPx) {
      if (this._panX !== 0) {
        this._panX = 0;
        node.row.style.transform = '';
      }
      return;
    }
    const avail = this._availWidth();
    const target = clamp(x - avail * PAN_HEAD_FRAC, 0, node.overflowPx);
    // Sub-pixel writes would invalidate the row's paint every frame for nothing.
    if (Math.abs(target - this._panX) < 0.5) return;
    this._panX = target;
    node.row.style.transform = `translateX(${(-target).toFixed(1)}px)`;
  }

  // Toggles the current row's progress bar without churning the DOM every
  // frame: the class only flips on a real change, and --line-progress (the bar
  // width) is written once per frame by the caller.
  _showLineProgress(row) {
    if (!row) return;
    if (!this._lpActive) {
      this._lpActive = true;
      row.classList.add('show-progress');
    }
  }

  _hideLineProgress(row) {
    if (!row) return;
    if (this._lpActive) {
      this._lpActive = false;
      this._lpWritten = '0%';
      row.classList.remove('show-progress');
      this.track.style.setProperty('--line-progress', '0%');
    }
  }

  _loadKaraoke(idx) {
    const line = this.lines[idx];
    if (!line) {
      this.karaoke.clear();
      return;
    }
    // Karaoke is only for lines that carry a real per-word timeline - a word
    // source, or enhanced-LRC word tags, which parseLrc() turns into parts.
    // A line-level source cannot know when each word is sung, and faking it
    // from the line's own span read as a sweep that had nothing to do with the
    // singer, so those lines are shown plain: no fill, no pan.
    const parts = line.parts;
    // A word chart that landed mid-line must not take over mid-line: the line
    // finishes as a whole line and the NEXT one starts word-synced. See
    // _holdWholeLineUntil.
    const holdWhole = !!(parts && parts.length) && idx <= this._holdWholeLineUntil;
    if (!parts || !parts.length || holdWhole) {
      this.karaoke.clear();
      this._fillLineIdx = -1;
      this._fillPos = line.t;
      this._panCurrent(0);
      if (this.karaokeEnabled) {
        // Whole current line in the sung color (--c-fill, identical to the
        // karaoke sweep): the fill mask is pushed past the line's width. It
        // starts uncolored and setFill() lights it up once the playhead has
        // entered the line, so the intro preview of the upcoming first line
        // reads as "not yet sung" - the same state an unswept word line is in.
        this._fullFill = true;
        // A rebuild that preserved the fill must not blank the line it is
        // preserving - that is the visible "dim then light again" flash.
        if (this._litIdx !== idx) {
          this._fillX = 0;
          this._resetFill();
        }
      } else {
        // Karaoke disabled: plain line, no fill layer at all.
        this._fullFill = false;
        this._fillX = 0;
        this._resetFill();
      }
      return;
    }
    this._fullFill = false;
    this.karaoke.loadFromParts(parts);
    // A line that was already lit as a whole line continues from where its own
    // word timeline says the singer is, instead of blinking back to the left
    // edge and re-sweeping what has already been read. A genuinely new line
    // starts its sweep at zero, as before.
    const wasLit = this._litIdx === idx;
    const pos = this._fillPos;
    this._fillLineIdx = -1;
    this._fillPos = line.t;
    this._measureCurrent();
    if (wasLit) {
      // The line was already fully lit; ease the edge to where the word
      // timeline says the singer is, rather than cutting the tail off instantly.
      this._beginTakeover(this._fillX, Math.max(0, this.karaoke.xAt(pos)));
    } else {
      this._fillX = 0;
    }
    this._litIdx = -1;
  }

  // Measures the current line's char spans against the live DOM. False means the
  // spans are not laid out yet; the caller retries on the next frame.
  _measureCurrent() {
    const current = this.nodes[1];
    if (!current) return false;
    return this.karaoke.measure(current.fill, current.charRanges || null);
  }

  // Re-fit and re-measure without changing the line. Needed whenever something
  // moved the text after the last measure: a resize, a settings change that
  // altered the font, or a webfont finishing after the first paint.
  remeasure() {
    this._fitRows();
    if (this.karaoke.t) this._measureCurrent();
  }
}

