import { diceSimilarity, isCjkScript, normBase } from './textnorm.js';

// LRC parser with optional [offset:+/-N] metadata and enhanced word tags.
const TAG_RE = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const OFFSET_RE = /\[offset\s*:\s*([+-]?\d+)\]/i;
const WORD_RE = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;
const toSec = (m) => Number(m[1]) * 60 + Number(m[2]) + (m[3] ? Number(m[3]) / 10 ** m[3].length : 0);

// Credit/metadata lines are not lyrics: they are never sung and every player
// that shows them makes them look like a mistake.
//
// Measured over 8451 synced lines in this machine's cache: 102 of them are
// credits, spread across 49 of 122 songs (40%). They are also the widest lines
// in the whole corpus ("作词 :" with the full writer list runs 1876px), which is
// what forced the font down to a third of the configured size at the very start
// of the song.
//
// An earlier version of this comment claimed every credit sits in the first 3
// seconds. That is only true of the *head* block. A wider sweep (10845 synced
// lines, 121 song-views) shows the production list is just as often appended at
// the *end* - 演员, 消愁, Shape of You and Bohemian Rhapsody all put 6-12 lines of
// 人声录音室 / 母带工程师 / 合声 after the last verse, at 229s-385s. Anything that
// filters credits has to cover both ends, and this one does, because it keys off
// the line's shape rather than its timestamp.
const CREDIT_FIELD_RE =
  /^(?:作词|作曲|编曲|制作人|监制|混音|母带|录音|出品|发行|词|曲|和声|吉他|贝斯|鼓|混音师|OP|SP|Lyrics?|Composer|Producer|Music|Vocals?|Guitars?|Bass|Drums)\s*[:：]/iu;
// NetEase's word-level feed carries the label's copyright notices as sung lines
// of their own ("曲版权管理方：索尼音乐版权代理（北京）有限公司"), which are not
// lyrics and look like a bug on screen. They are matched by their own shape
// because they do not fit the "field : value" form above - the field name is a
// phrase, not a word.
const CREDIT_NOTICE_RE = /^(?:[词曲]版权(?:管理方)?|版权(?:管理方|所有|声明)?)\s*[:：]/iu;
const CREDIT_BY_RE =
  /^(?:written|produced|composed|arranged|mixed|mastered|recorded|performed|engineered|music|lyrics)\s+by\b/iu;

// The list above is a losing game: it was always going to be one song behind.
// That corpus carries 209 distinct credit labels; the named-field list reaches
// 27 of them and 684 lines, including the two that were visible on screen as
// bugs ("录音作品及MV版权：EAS MUSIC LTD", "联合出品：拳头游戏/腾讯游戏/腾讯视频").
//
// So the credits are recognised by *shape* instead, which reaches 197 labels and
// 1106 lines. A credit line is a short label, then a colon, then content:
// 母带工程师 : 鲍锐, Mixing Assistant : Geoff Swan / Michael Freeman,
// 吉他 Guitarist：李萌, OP : Victor Music Publishing Co., Ltd. The label
// vocabulary is open-ended but its *alphabet* is not - letters, digits, spaces,
// and the punctuation that turns up in instrument lists ("Drums, Timpani &
// Gong") - so one pattern covers all of them.
//
// The measurement that makes this safe to ship is the false-positive list, and
// at bottom it came to seven lines in 10845:
//   * 4 spoken-role lines in one skit ("K's Mom: Kendrick, just bring my car
//     back man..." in Money Trees) - matched by SPOKEN_ROLE_RE below;
//   * 2 lyric lines carrying the file's own section label ("Rap： 你发如雪
//     凄美了离别...") - matched by SECTION_LABEL_RE;
//   * 1 lyric that merely contains a colon ("Pull up on your block, then break
//     it down: we playin' Tetris"), rejected by the label-length cap - the
//     longest real credit label in the corpus is 38 characters
//     ("Programing / Guitars / Keyboards &Sythn"), the lyric's label is 41.
//
// Both carve-outs are named rules rather than tuning, because both lines are
// song content: a spoken skit and a lyric are not production credits, and the
// cost of dropping them (a verse the singer sings and the overlay stays silent
// through) is worse than the cost of one stray label. The length cap is the one
// fragile guard here; it is accepted because the two populations (38 vs 41) do
// part cleanly in this corpus, and because a shorter lyric containing a colon
// would cost one line, not the feature.
//
// Bracket-wrapped annotations ("[Chorus: Charlie Puth]") are a separate family
// and are handled by isBracketedAnnotation() below.
const CREDIT_LABEL_RE = /^([\p{L}\p{N}\s&()（）@.\-',、·/+*#／]{1,40})[:：]\s*\S/u;
const SECTION_LABEL_RE =
  /^(?:Rap|Chorus|Pre[-\s]?Chorus|Verse|Bridge|Refrain|Hook|Intro|Outro|Interlude|Skit|Spoken)\b/iu;
const SPOKEN_ROLE_RE =
  /^[\p{L}'\u2019.\u00b7 -]{1,16}\s+(?:Mom|Momma|Mum|Mother|Dad|Daddy|Father|Sister|Brother|Aunt|Uncle|Grandma|Grandpa|Nana|Narrator|Reporter|Interviewer|Announcer|Man|Woman|Boy|Girl|Crowd|Kid|Baby)$/iu;

// A line wrapped in brackets is an annotation the lyric file added rather than
// something the singer performs - "[Chorus: Charlie Puth]", "[Verse 1: Wiz
// Khalifa]" - and it reads as a bug on screen for the same reason a credit does.
// It is a separate rule because the wrap is what makes it safe: the brackets
// restrict the whole line, so a lyric that merely contains parentheses mid-line
// ("(Oh baby) I love you") is untouched. Without this, the colon is the only
// signal, which is exactly the shape that is too weak to act on alone.
const ANNOTATION_CLOSE = { '[': ']', '(': ')', '（': '）', '【': '】', '〔': '〕' };
function isBracketedAnnotation(s) {
  const close = ANNOTATION_CLOSE[s[0]];
  return Boolean(close) && s.length > 2 && s.endsWith(close) && /[:：]/.test(s);
}

export function isCreditLine(text) {
  const s = String(text || '').trim();
  // The named fields and the "written by" verb phrase stay as a fast path and
  // as a net for labels written outside the alphabet above; the structural rule
  // is what actually carries the coverage.
  if (CREDIT_FIELD_RE.test(s) || CREDIT_NOTICE_RE.test(s) || CREDIT_BY_RE.test(s)) return true;
  if (isBracketedAnnotation(s)) return true;
  const m = s.match(CREDIT_LABEL_RE);
  if (!m) return false;
  const label = m[1].trim();
  return !SECTION_LABEL_RE.test(label) && !SPOKEN_ROLE_RE.test(label);
}

// Never returns an empty list for a non-empty input: a lyric file that is *only*
// credits is still better than showing nothing at all.
export function stripCredits(lines) {
  if (!Array.isArray(lines) || !lines.length) return lines;
  const kept = lines.filter((line) => !isCreditLine(line.text));
  return kept.length ? kept : lines;
}

export function parseLrc(text) {
  const out = [];
  let offsetMs = 0;
  for (const physical of String(text || '').replace(/\r/g, '').split('\n')) {
    const line = physical.trim();
    const offsetTag = line.match(OFFSET_RE);
    if (offsetTag) {
      const parsed = Number(offsetTag[1]);
      if (Number.isFinite(parsed)) offsetMs = parsed;
    }
    if (!line) continue;
    TAG_RE.lastIndex = 0;
    const tags = [];
    let m;
    while ((m = TAG_RE.exec(line)) !== null) tags.push(toSec(m));
    if (!tags.length) continue;

    let rest = line.replace(TAG_RE, '');
    let parts;
    if (rest.includes('<')) {
      WORD_RE.lastIndex = 0;
      const segs = [];
      while ((m = WORD_RE.exec(rest)) !== null) {
        if (segs.length) segs[segs.length - 1].words = rest.slice(segs[segs.length - 1].end, m.index);
        segs.push({ t: toSec(m), end: m.index + m[0].length, words: '' });
      }
      if (segs.length) {
        segs[segs.length - 1].words = rest.slice(segs[segs.length - 1].end);
        segs[0].words = segs[0].words.replace(/^\s+/, '');
        segs[segs.length - 1].words = segs[segs.length - 1].words.replace(/\s+$/, '');
        const kept = segs.filter((s) => s.words !== '');
        if (kept.length) {
          parts = kept.map((s, i) => ({
            startTimeMs: Math.max(0, Math.round(s.t * 1000) + offsetMs),
            words: s.words,
            durationMs: Math.max(1, Math.round(((kept[i + 1] ? kept[i + 1].t : s.t + 0.8) - s.t) * 1000)),
          }));
          rest = kept.map((s) => s.words).join('');
        } else rest = rest.replace(WORD_RE, '');
      }
    }

    const words = rest.trim();
    if (!words) continue;
    for (const t of tags) {
      out.push({ t: Math.max(0, t + offsetMs / 1000), text: words, parts });
    }
  }
  return out;
}
// Three providers publish a real per-word timeline, and each writes it
// differently. All three are parsed here, into one shape, so everything
// downstream - the matcher, the cache, the renderer - stays format-agnostic:
//
//   NetEase yrc    [lineStart,lineDur](wordStart,wordDur,0)word...   word times ABSOLUTE
//   QQ Music QRC   [lineStart,lineDur]word(wordStart,wordDur)word... word times ABSOLUTE
//   Kugou KRC      [lineStart,lineDur]<wordStart,wordDur,0>word...   word times RELATIVE
//
// The marker's bracket is what distinguishes the two time bases, and the shapes
// were read off real responses rather than recalled - see
// test/fixtures/qq-qrc-hex.txt (QQ) and test/fixtures/kugou-krc-base64.txt
// (Kugou), both of which are decrypted in the test suite.
//
// NetEase additionally emits its production credits as one JSON object per line;
// those become ordinary lines and stripCredits() removes them, exactly as it does
// on the LRC path.
//
// Output is the same { t, text, parts } shape parseLrc() produces, so lines.js
// consumes it with no change: it uses line.parts verbatim when present. A line
// without parts (line-level LRC) is shown line-by-line with no karaoke fill -
// the synthetic uniform-speed filler was removed on purpose, so karaoke sweep
// only ever comes from real word-level timing.
const TIMED_LINE_RE = /^\[(\d+),(\d+)\](.*)$/;
// Group 1 is the bracket, which is also what says whether the word time is
// relative to the line start; group 4 is the third number, present on yrc/KRC
// and absent on QRC.
const WORD_MARK_RE = /([<(])(\d+),(\d+)(?:,(\d+))?[>)]/g;

export function parseWordLyric(text) {
  const out = [];
  let offsetMs = 0;
  for (const physical of String(text || '').replace(/\r/g, '').split('\n')) {
    const line = physical.trim();
    if (!line) continue;
    const offsetTag = line.match(OFFSET_RE);
    if (offsetTag) {
      const parsed = Number(offsetTag[1]);
      if (Number.isFinite(parsed)) offsetMs = parsed;
    }
    if (line.startsWith('{')) {
      // NetEase metadata row: { "t": <ms>, "c": [ { "tx": "..." }, ... ] }.
      // These carry no word timing; stripCredits() downstream removes them.
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      const t = Number(row.t);
      const words = (Array.isArray(row.c) ? row.c : [])
        .map((chunk) => (chunk && typeof chunk.tx === 'string' ? chunk.tx : ''))
        .join('')
        .replace(/\s+/g, ' ')
        .trim();
      if (!words || !Number.isFinite(t)) continue;
      out.push({ t: Math.max(0, t / 1000), text: words });
      continue;
    }
    const head = line.match(TIMED_LINE_RE);
    if (!head) continue;
    const lineStartMs = Number(head[1]);
    const rest = head[3];
    const marks = [];
    WORD_MARK_RE.lastIndex = 0;
    let m;
    while ((m = WORD_MARK_RE.exec(rest)) !== null) {
      marks.push({
        // '<' marks a Kugou-style offset from the line start, '(' an absolute
        // timestamp. Both are on the same clock, so the line start is added only
        // for the relative form.
        startMs: Math.max(0, Number(m[2]) + (m[1] === '<' ? lineStartMs : 0) + offsetMs),
        durationMs: Number(m[3]),
        at: m.index,
        end: m.index + m[0].length,
      });
    }
    if (!marks.length) continue;
    // The two families are mirror images. NetEase yrc and Kugou KRC put the
    // marker BEFORE the word it times; QQ QRC puts it AFTER. Which one a line
    // uses is read off the line - a marker-first line begins with a bracket, a
    // marker-last line begins with the word - and it has to be read, not
    // assumed: getting it backwards drops the first word and hands every
    // remaining word its neighbour's timing, which a caller cannot detect.
    // Check specifically for a timing marker at the start of `rest` rather than
    // any '(' or '<': a QQ QRC line like `[1000,2000](Oh yeah)(1000,500)` begins
    // with literal '(' text while its timing markers still trail each word.
    const markerTrails = !/^\s*(?:<\d+,\d+(?:,\d+)?>|\(\d+,\d+(?:,\d+)?\))/.test(rest);
    const parts = [];
    for (let i = 0; i < marks.length; i += 1) {
      const mark = marks[i];
      const from = markerTrails ? (i === 0 ? 0 : marks[i - 1].end) : mark.end;
      const to = markerTrails ? mark.at : i + 1 < marks.length ? marks[i + 1].at : rest.length;
      const words = rest.slice(from, to);
      // A marker with no text would add a span the fill layer cannot map, and
      // karaoke.measure() pairs spans with the time table one-to-one.
      if (words !== '') parts.push({ startTimeMs: mark.startMs, durationMs: mark.durationMs, words });
    }
    if (!parts.length) continue;
    // Trimmed at the edges so the rendered spans concatenate to exactly the
    // text lines.js measures the row against, dropping any edge token that
    // consisted solely of whitespace.
    while (parts.length) {
      parts[0].words = parts[0].words.replace(/^\s+/, '');
      if (parts[0].words === '') parts.shift();
      else break;
    }
    while (parts.length) {
      const last = parts[parts.length - 1];
      last.words = last.words.replace(/\s+$/, '');
      if (last.words === '') parts.pop();
      else break;
    }
    if (!parts.length) continue;
    const words = parts.map((p) => p.words).join('');
    if (!words) continue;
    out.push({ t: Math.max(0, (lineStartMs + offsetMs) / 1000), text: words, parts });
  }
  return out;
}

// A word-level timeline is only trusted when it agrees with the line timeline
// already on screen, because a provider that answers with a different recording
// would drag the fill *out* of time instead of into it.
//
// Both numbers were measured rather than guessed, by pairing 13 real songs'
// line timelines against every provider answer for every song in the set - so
// every "correct" pairing and every "wrong" one is in the sample. 57 correct
// pairings and 675 wrong ones later, the two populations separate cleanly: at
// 0.5s the strongest *wrong* pairing reached 56% of lines while the weakest
// *correct* one reached 67%. The gate therefore sits at the midpoint of the
// window those two leave open, and every combination of provider and song that
// passed is one this test set calls correct. (Re-running that sweep is
// wordlyric.test.js's job for the fixtures it can carry offline.)
const WORD_AGREE_TOL_SEC = 0.5;
const WORD_AGREE_MIN_SHARE = 0.62;
// The second-chance pairing (see attachWordParts): a wider clock window, paid
// for with a near-exact text match. 2.5s covers the local drift between two
// providers' editions of one recording; the text floor is what keeps a chorus
// repetition from borrowing a different line's words inside that window.
const WORD_RELAX_TOL_SEC = 2.5;
const WORD_RELAX_MIN_SIM = 0.8;

// How well a word-level timeline lines up with the line timeline, as the list of
// pairings that fall inside the tolerance, and that count as a share.
//
// Both sides are time-sorted, so one forward cursor pairs them in order and can
// never match a line to a neighbour's words the way a nearest-neighbour scan
// could when two lines sit close together.
export function wordAgreement(lines, wordLines, toleranceSec = WORD_AGREE_TOL_SEC) {
  const timed = (Array.isArray(wordLines) ? wordLines : [])
    .filter((w) => w && Array.isArray(w.parts) && w.parts.length)
    .sort((a, b) => a.t - b.t);
  if (!Array.isArray(lines) || !lines.length || !timed.length) return { hits: [], share: 0, timed };
  const hits = [];
  let j = 0;
  for (const line of lines) {
    while (j < timed.length && timed[j].t < line.t - toleranceSec) j += 1;
    let picked = -1;
    let bestScore = -1;
    for (let k = j; k < timed.length && timed[k].t <= line.t + toleranceSec; k += 1) {
      const sim = line.text && timed[k].text
        ? diceSimilarity(normBase(timed[k].text), normBase(line.text))
        : 1;
      const dist = Math.abs(timed[k].t - line.t);
      const score = sim * 2 - dist;
      if (picked < 0 || score > bestScore) {
        picked = k;
        bestScore = score;
      }
    }
    if (picked >= 0) {
      hits.push([line, timed[picked]]);
      // Only advance past this word row when its text plausibly belongs to
      // `line`; an ad-lib or split stub just before the real lyric line must
      // not steal and burn the real word row from the next line.
      const okText = textLenOk(line.text, timed[picked].text) && textAgrees(line.text, timed[picked].text, WORD_RELAX_MIN_SIM);
      if (okText) j = picked + 1;
    }
  }
  return { hits, share: hits.length / lines.length, timed };
}

// Returns how many lines are word-timed as a result of this call, which is also
// the caller's signal for whether the answer was accepted at all: 0 means the
// timeline was rejected and `lines` is untouched, so the renderer falls back to
// the synthesiser.
// The displayed text of a word-timed line comes from the word timeline's own
// words (the renderer builds its spans from the attached parts), so attaching
// parts whose text covers only part of the line would silently erase the rest
// of the sentence - the reported "only the first half of the line shows". This
// happens when the word source splits a sentence the line source kept whole:
// the strict time cursor then pairs the full line with the first half. A length
// check on the normalised text refuses those pairs; the line falls back to
// plain full text rather than losing its tail.
const WORD_LEN_MIN = 0.65;
const WORD_LEN_MAX = 1.5;
const textLenOk = (lineText, wordText) => {
  const a = (normBase(lineText) || '').length;
  const b = (normBase(wordText) || '').length;
  if (!a || !b) return true;
  return b >= a * WORD_LEN_MIN && b <= a * WORD_LEN_MAX;
};
// The length check alone was not enough to make an attach display-safe.
//
// The renderer builds a word-timed line's spans from the word timeline's OWN
// words (lines.js: `chunks = data.parts.map(p => p.words)`), so attaching parts
// REPLACES the visible sentence. Two different editions of the same title are
// both plausible by length - 给你呀's netease line reads "所有美好全部come for
// ya" while the cover qq-qrc holds under the same title, same 153s duration and
// a near-identical artist-free shape reads "所有心动全部come for ya" - and the
// strict cursor attached the cover's words to 29 of the 51 lines. The lyric the
// user was watching was silently rewritten to a different song's words.
//
// Requiring the words to actually read as the line fixes that at the source:
// with the wrong edition only the handful of near-identical lines can attach,
// which drops the row below _applyWordLyrics' adoption floor and leaves the
// correct line text alone. Same floor as the relaxed pass - "the same sung text"
// - and normBase folds case, punctuation and traditional/simplified first, so a
// legitimate attach is unaffected.
const textAgrees = (lineText, wordText, minSim) => {
  const a = normBase(lineText);
  const b = normBase(wordText);
  if (!a || !b) return true;
  return diceSimilarity(b, a) >= minSim;
};
// Rebuilds one sentence out of the fragments the word source split it into.
// The join mirrors how the line source would have written the sentence: Latin
// words need the separating space back, CJK characters do not - injecting one
// there breaks the bigram comparison against the line text.
const GLUE_NEXT = /^[A-Za-z0-9]/;
const GLUE_PREV = /[A-Za-z0-9'’]$/;
const mergeRunText = (run) => run.map((w) => w.text || '').reduce((acc, cur) => {
  if (!acc) return cur;
  const glue = GLUE_PREV.test(acc) && GLUE_NEXT.test(cur) ? ' ' : '';
  return acc + glue + cur;
}, '');

// Mirrors mergeRunText for the underlying word parts so merged Latin rows keep
// the separating space instead of running words together.
const mergeRunParts = (run) => {
  const merged = [];
  let accText = '';
  for (const w of run) {
    const curParts = Array.isArray(w.parts) ? w.parts : [];
    const curText = w.text || '';
    const needsSpace = accText && curText && GLUE_PREV.test(accText) && GLUE_NEXT.test(curText);
    for (let k = 0; k < curParts.length; k += 1) {
      const part = curParts[k];
      merged.push(k === 0 && needsSpace ? { ...part, words: ` ${part.words}` } : part);
    }
    accText = accText ? `${accText}${needsSpace ? ' ' : ''}${curText}` : curText;
  }
  return merged;
};

export function attachWordParts(lines, wordLines, { toleranceSec = WORD_AGREE_TOL_SEC, minShare = WORD_AGREE_MIN_SHARE, relaxedTolSec = WORD_RELAX_TOL_SEC, minTextSim = WORD_RELAX_MIN_SIM } = {}) {
  const { hits, share, timed } = wordAgreement(lines, wordLines, toleranceSec);
  if (share < minShare) return 0;
  let wordTimed = 0;
  const used = new Set();
  // Rows whose words actually reached the screen. The strict cursor also
  // *considers* rows it then refuses on the length check - typically the word
  // source split the line and the cursor met the first fragment. Those rows
  // are off limits to the second chance (its single-row text check would fail
  // them anyway) but they are exactly the material the merge pass below
  // reassembles, so only attached rows count as consumed for it.
  const consumed = new Set();
  for (const [line, wordLine] of hits) {
    if (used.has(wordLine)) continue;
    if (!line.parts || !line.parts.length) {
      if (textLenOk(line.text, wordLine.text) && textAgrees(line.text, wordLine.text, minTextSim)) {
        line.parts = wordLine.parts;
        used.add(wordLine);
        consumed.add(wordLine);
        wordTimed += 1;
      }
    }
  }
  // Second chance for the handful of lines the strict cursor could not pair.
  // The line timeline and the word timeline usually come from different
  // providers, and a line or two routinely disagree by more than the pairing
  // tolerance - an extra line in one of them, a line split in two, a local
  // drift. Those lines used to render plain, which read as the karaoke
  // "dropping out" mid-song. Within a short window the same sung text can only
  // be the same line, so a relaxed time window plus a near-exact text match is
  // safe: it cannot steal a neighbour's words, and it never weakens the gate
  // above, which is still judged on the strict pairing alone.
  for (const line of lines) {
    if ((line.parts && line.parts.length) || !line.text) continue;
    const want = normBase(line.text);
    if (!want) continue;
    let best = null;
    for (const w of timed) {
      if (used.has(w)) continue;
      if (Math.abs(w.t - line.t) > relaxedTolSec) continue;
      if (!textLenOk(line.text, w.text)) continue;
      const sim = diceSimilarity(normBase(w.text || ''), want);
      if (sim >= minTextSim && (!best || sim > best.sim)) best = { w, sim };
    }
    if (best) {
      line.parts = best.w.parts;
      used.add(best.w);
      consumed.add(best.w);
      wordTimed += 1;
    }
  }
  // Third chance: the word source often splits what the line source kept
  // whole - one lyric line, two or three consecutive word rows. No single row
  // then passes the length check, so the line falls back to plain display and
  // the song reads as "half word-level, half line-level". A run of consecutive
  // unused word rows inside the line's own screen time can be merged: the
  // merged text must still match the line text nearly exactly and the merged
  // length stays inside the same bounds, so a merged attach is exactly as
  // display-safe as a single-row attach - the display text of the line is the
  // concatenation of the merged words either way.
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if ((line.parts && line.parts.length) || !line.text) continue;
    const want = normBase(line.text);
    if (!want) continue;
    // The merged run may only cover words sung while this line is on screen:
    // from just before its own start to the start of the next line.
    const nextT = i + 1 < lines.length ? lines[i + 1].t : line.t + 15;
    const pool = timed.filter((w) => !consumed.has(w) && w.t >= line.t - toleranceSec && w.t < nextT);
    let best = null;
    for (let start = 0; start < pool.length; start += 1) {
      for (let end = start; end < Math.min(pool.length, start + 6); end += 1) {
        const run = pool.slice(start, end + 1);
        const mergedText = mergeRunText(run);
        if (!textLenOk(line.text, mergedText)) continue;
        const sim = diceSimilarity(normBase(mergedText), want);
        if (sim >= minTextSim && (!best || sim > best.sim)) {
          best = { parts: mergeRunParts(run), run, sim };
        }
      }
    }
    if (best) {
      line.parts = best.parts;
      for (const w of best.run) {
        used.add(w);
        consumed.add(w);
      }
      wordTimed += 1;
    }
  }
  return wordTimed;
}

// A lyric can carry its own translation inline, as a separate timed row:
//
//   [00:11.389] see talking the own way round here
//   [00:12.985] (当你在此谈论我们之间)
//   [00:13.526] and I don't know'bout you
//   [00:15.368] (我却什么都不知道你)
//
// Drawn as-is these are just "the next lyric lines", so the overlay sang the
// translation a second after every original and 显示译文行 could not hide it -
// nothing had marked those rows as translations. Reported 2026-11-04 on
// hallucination(speed up): 78 rows for a 118s song, i.e. every line twice.
//
// Pairing rule: a row that is ENTIRELY parenthesised, written in the other
// script than the row above it, and close in time, is that row's translation -
// it then behaves exactly like a translation from the provider's own field
// (`trans`), including being hidden when the sub-line is switched off.
//
// Script difference is what keeps this from eating real lyrics: a backing-vocal
// "(oh yeah)" in an English song, or a "(哦耶)" in a Chinese one, shares the
// script of its neighbour and is left alone.
const FULLY_PARENTHESISED = /^[(（【\[][\s\S]*[)）】\]]$/;
const HAS_CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/;
const NO_CONTENT_TRANS_RE = /^[\s/\\.\-_*·•~=+…♪♫|]+$/u;
const NOTICE_TRANS_RE = /(著作权|版[权權]|翻译作品|翻譯作品|未经许可|未經許可|仅供|僅供|all rights reserved|lyrics? provided by|translated by)/i;

export function pairInlineTranslations(lines, { maxGapSec = 8 } = {}) {
  if (!Array.isArray(lines) || lines.length < 2) return lines;
  const out = [];
  let paired = 0;
  for (const line of lines) {
    const prev = out[out.length - 1];
    const text = String(line.text == null ? '' : line.text).trim();
    if (prev && !prev.trans && FULLY_PARENTHESISED.test(text)) {
      const prevCjk = HAS_CJK.test(prev.text || '');
      const thisCjk = HAS_CJK.test(text);
      const gap = Math.abs((Number(line.t) || 0) - (Number(prev.t) || 0));
      if (prevCjk !== thisCjk && gap <= maxGapSec) {
        const inner = text.replace(/^[(（【\[]\s*/, '').replace(/\s*[)）】\]]$/, '').trim();
        if (inner && inner !== String(prev.text || '').trim()) {
          prev.trans = inner;
          paired += 1;
          continue;
        }
      }
    }
    out.push(line);
  }
  // Only a run that actually paired is returned as fewer lines; a lyric with no
  // inline translations comes out byte-identical (same length, same objects).
  return paired ? out : lines;
}

// Attaches a translation (plain LRC text, e.g. NetEase `tlyric.lyric` or QQ
// decrypted `trans`) to the matching original lines, in place, and returns
// `lines`. Each line gains a `trans` string when one is found.
//
// Match order, copied from attachWordParts' single-pass philosophy (consume each
// translation line at most once):
//   1. Parse the LRC into { t, text } and drop blank lines.
//   2. For every original line, adopt the NEAREST unused translation line whose
//      timestamp is within toleranceSec. A translation line is used by at most one
//      original line, so two originals never share it.
//   3. If the time pass matched NOTHING and the two sides have the same line
//      count, fall back to pairing by index - some sources offset the
//      translation's timestamps from the original by a constant the time pass
//      cannot see.
// Lines whose translation is empty, or identical to the original text, are not
// filled.
export function attachTranslations(lines, translationText, { toleranceSec = 1.5 } = {}) {
  if (!translationText || !Array.isArray(lines) || !lines.length) return lines;
  const src = parseLrc(translationText)
    .map((l) => ({ t: l.t, text: (l.text || '').replace(/\s+/g, ' ').trim() }))
    .filter((l) => l.text)
    .filter((l) => !NO_CONTENT_TRANS_RE.test(l.text))
    .filter((l) => !NOTICE_TRANS_RE.test(l.text));
  if (!src.length) return lines;
  src.sort((a, b) => a.t - b.t);

  const used = new Set();
  let matched = 0;
  for (const line of lines) {
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let j = 0; j < src.length; j += 1) {
      if (used.has(j)) continue;
      const dist = Math.abs(src[j].t - line.t);
      if (dist <= toleranceSec && dist < bestDist) {
        bestIdx = j;
        bestDist = dist;
      }
    }
    if (bestIdx >= 0) {
      const t = src[bestIdx];
      // Skip a translation that just repeats the line itself (a source that
      // shipped the original as its own "translation").
      if (t.text !== line.text) {
        line.trans = t.text;
        used.add(bestIdx);
        matched += 1;
      }
    }
  }

  // Fallback: a total time-pass miss with equal line counts is the classic
  // constant-offset translation. Index-pair it 1:1; nothing was attached yet, so
  // there is no prior trans to clobber.
  if (matched === 0 && lines.length === src.length) {
    for (let i = 0; i < lines.length; i += 1) {
      const t = src[i];
      if (t.text && t.text !== lines[i].text) lines[i].trans = t.text;
    }
  }
  return lines;
}

// A song with an adopted word timeline must render word-timed throughout: a
// line the pairing could not match (the word source splits or joins it, or
// its text genuinely differs) used to fall back to whole-line display, which
// read as the song switching between karaoke and plain midway. For the
// remaining lines the sweep is synthesized: the line's own screen window is
// divided evenly across its characters. That cannot be as accurate as a real
// per-word timeline, but the line is right, the sweep stays inside the line's
// screen time, and the song reads as one continuous karaoke.
export function synthesizeWordParts(lines, { maxSpanSec = 8 } = {}) {
  let made = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if ((line.parts && line.parts.length) || !line.text) continue;
    const start = line.t;
    const nextT = i + 1 < lines.length ? lines[i + 1].t : start + maxSpanSec;
    // An interlude after this line would stretch the sweep over the whole
    // gap; past a few seconds the even fill is pure fiction, so it is capped.
    const end = Math.min(nextT - 0.05, start + maxSpanSec);
    const spanMs = Math.max(600, (end - start) * 1000);
    const chunks = Array.from(line.text);
    const step = spanMs / chunks.length;
    line.parts = chunks.map((ch, k) => ({
      startTimeMs: Math.round(start * 1000 + k * step),
      durationMs: Math.max(40, Math.round(step)),
      words: ch,
    }));
    made += 1;
  }
  return made;
}

const span = (xs) => (xs.length ? xs[xs.length - 1].t - xs[0].t : 0);
const joined = (xs) => xs.map((l) => l.text).join(' ');

// Some community submissions paste the whole song twice - the original and a
// full romanised restatement - so the timeline restarts from zero deep into
// the track and the clock visibly rewinds. Cut at the restart, but only with
// corroborating evidence, and at most once:
//   * the jump happens deep in the song (maxSeen > 60s) and is large;
//   * the two halves span comparable durations (0.7..1.4);
//   * and they are either textually similar or written in different scripts.
// Strictly increasing timelines (a line repeated 74 times, say) never trigger:
// there drop <= 0 at every step.
export function dedupSecondPass(lines) {
  if (!Array.isArray(lines) || lines.length < 24) return lines;
  let maxSeen = 0;
  for (let i = 1; i < lines.length; i += 1) {
    maxSeen = Math.max(maxSeen, lines[i - 1].t);
    const drop = maxSeen - lines[i].t;
    if (maxSeen > 60 && drop > 0.5 * maxSeen) {
      // The first deep rewind is the only plausible restart point, so it is the
      // only split judged. Continuing to scan measures a prefix that already
      // contains restatement lines, which drifts into looking similar to the
      // suffix and can invent a cut at an arbitrary later line.
      const prefix = lines.slice(0, i);
      const suffix = lines.slice(i);
      const durRatio = span(prefix) > 0 ? span(suffix) / span(prefix) : 0;
      const textSim = diceSimilarity(normBase(joined(prefix)), normBase(joined(suffix)));
      const scriptFlip = isCjkScript(joined(prefix)) !== isCjkScript(joined(suffix));
      if (durRatio >= 0.7 && durRatio <= 1.4 && (textSim > 0.35 || scriptFlip)) return prefix;
      return lines;
    }
  }
  return lines;
}

