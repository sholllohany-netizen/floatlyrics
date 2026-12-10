// Text normalisation and similarity for lyrics matching.
// Pure functions: the whole file is unit-testable without network or Electron.
//
// This lives under renderer/shared because both sides need it: the main process
// matches candidates with it, and the overlay needs the same normalisation to
// decide whether two samples describe the same recording. The app:// handler
// only serves src/renderer, so this is the only directory both can import from.
// src/main/services/textnorm.js re-exports this file.

const PUNCT = /[\p{P}\p{S}]/gu;

export function stripDiacritics(s) {
  return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
}

// Shared base: case, accents, punctuation and whitespace folded away so that
// "Beyoncé" and "beyonce" compare equal - and traditional and simplified CJK
// compare equal too, because media sessions hand over either form (the same
// song arrives as 孫燕姿 from one service and 孙燕姿 from another, and both
// must find the same lyrics). Folding is for matching only.
import { foldT2S } from './t2s.js';

export function normBase(s) {
  return foldT2S(stripDiacritics(s))
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(PUNCT, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// The spelling to SEARCH with, as opposed to the one to compare with.
//
// Catalogues index one script and players report the other. Measured
// 2026-11-03 against LRCLIB: `Mojito` + `周杰倫` (what YouTube Music reports)
// returns 200 with an empty list, the same query with `周杰伦` returns 20 rows
// including the 185s original. Matching already folded the two together, so a
// correct answer was being thrown away before the search even started.
export function foldQuery(s) {
  return foldT2S(String(s == null ? '' : s)).trim();
}

// Titles carry marketing noise that the same recording does not: featured
// artists, remix/remaster/live tails, bracketed editions. Stripping it lets
// "Hypnotize" match "Hypnotize (2014 Remaster)" instead of losing on similarity.
// Parenthesised segments in ANY script are annotation, not identity - media
// sessions report movie-theme songs as "光年之外 (電影 《Passengers》 中文主題曲)",
// and leaving that tail in tanks the similarity against the plain song title
// no matter how exactly the artist matches. Stripped when anything remains
// after stripping: the parens were the whole string, they are the title.
const FEAT_PAREN = /\((feat\.?|featuring|ft\.?|with)[^)]*\)/gi;
const BRACKET_TAG = /\[[^\]]*\]/g;
const NOISE_PAREN = /\((?:[^)]*\b(?:remaster(?:ed)?|remix|live|version|edit|mono|stereo|deluxe|bonus|cover)\b[^)]*|\s*\d{4}\s*)\)/gi;
// `sped up` was in this list from the start while a plain `slowed` was not, so
// the two halves of one douyin/TikTok edit family behaved differently: "Song -
// Sped Up" matched "Song" and "Song - Slowed" did not. That is what "PULSE -
// Slowed" (UdieNnx) hit: normTitle kept "pulse slowed", so every candidate the
// providers actually hold under the plain name "PULSE" scored 0.5333 - just
// under the 0.55 title gate - and the recording was remembered as no-match.
// Parenthesised "(Slowed)" was already stripped by PAREN_SEG, which made the
// dash form the odd one out.
const TAIL_SUFFIX = /(?:^|[\s-–—(])(\d{4}\s*)?(remix|remaster(?:ed)?|mono|stereo|version|edit|live(?:\s+at\s+.+)?|sped\s+up|slowed(?:\s+down)?(?:\s*\+\s*reverb)?|accelerated)(\s+\d{4})?$/gi;
const PAREN_SEG = /\s*[（(【\[][^（()）【\]\]]*[）)】\]]/g;

export function normTitle(s) {
  let t = String(s || '');
  t = t.replace(FEAT_PAREN, ' ').replace(BRACKET_TAG, ' ').replace(NOISE_PAREN, ' ');
  const bare = t.replace(PAREN_SEG, ' ');
  if (bare.trim()) t = bare;
  // Suffixes are peeled repeatedly: "Song - Remastered 2011 - Live" loses both.
  for (let i = 0; i < 3; i += 1) {
    const next = t.replace(TAIL_SUFFIX, '');
    if (next === t) break;
    t = next;
  }
  return normBase(t);
}

export function normArtist(s) {
  return normBase(String(s || '').replace(FEAT_PAREN, ' '));
}

const ARTIST_SPLIT_RE = /\s*(?:,|\/|、|;|\s+(?:&|feat\.?|ft\.?|featuring|with|×|x)\s+)\s*/i;

// Multi-artist aware similarity: handles collaborator order swaps ("A, B" vs
// "B / A") and unparenthesised "feat." credits without letting a single shared
// word inside an unrelated full name pass.
export function artistSimilarity(a, b) {
  const na = normArtist(a);
  const nb = normArtist(b);
  if (!na || !nb) return 0;
  const base = diceSimilarity(na, nb);
  if (base >= 0.99) return base;
  const split = (raw) => String(raw || '')
    .replace(FEAT_PAREN, ', ')
    .split(ARTIST_SPLIT_RE)
    .map((tok) => normArtist(tok))
    .filter(Boolean);
  const ta = split(a);
  const tb = split(b);
  if (ta.length <= 1 && tb.length <= 1) return base;
  const [small, big] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  if (!small.length || !big.length) return base;
  let sum = 0;
  for (const sTok of small) {
    let best = 0;
    for (const bTok of big) {
      const sim = diceSimilarity(sTok, bTok);
      if (sim > best) best = sim;
    }
    sum += best;
  }
  const avg = sum / small.length;
  const tokenScore = small.length === big.length ? avg : avg * (avg >= 0.85 ? 0.92 : 0.85);
  return Math.max(base, tokenScore);
}

// Editions that change the PERFORMANCE: different words, different phrasing,
// different structure. These are the only ones worth vetoing.
//
// normTitle folds edition tails away on purpose (so "Hypnotize" can find
// "Hypnotize (2014 Remaster)"), which is right for scoring but wrong for
// identity: a live take has different words in different places, and scoring
// cannot see it because both sides normalise to the same title. That is how the
// studio "After Hours" played a concert's lyric for two weeks.
//
// What is deliberately NOT here - and this list started out wrong, which cost
// real matches:
//   sped up / slowed / nightcore / reverb - the SAME vocals at a different
//     tempo. "Strange (Sped Up)" and "Strange" are the same words; the timing
//     difference is what the duration gate and the word pairing already handle.
//     Vetoing them turned two playing tracks into "no lyrics" for no gain.
//   remix - almost always the same vocal over a different arrangement; its
//     timing is also handled by the pairing, and users explicitly look for it.
//   remaster / mono / stereo / edit - the same take, different mastering.
const PERFORMANCE_EDITIONS = [
  ['live', /\blive\b|现场版|現場版|演唱会版/],
  ['acoustic', /\bacoustic\b/],
  // Nothing to sing. A Chinese catalogue marks the same thing with 纯享版 /
  // 纯音乐 / 伴奏, and those were invisible here: 若如初见（纯享版）and We Never
  // (若如初见) both came out as plain recordings, so the vocal English version
  // was adopted for the instrumental and sang over it.
  ['instrumental', /\binstrumental\b|纯享版|純享版|纯音乐|純音樂|伴奏|无人声|無人聲|消音|演奏版|off[ -]?vocal/],
  ['karaoke', /\bkaraoke\b/],
  ['cover', /\bcover\b/],
  ['demo', /\bdemo\b/],
  ['rerecorded', /\bre-?recorded\b/],
  ['taylorsversion', /taylor'?s\s+version/],
];

// A sorted, '+' joined set, or '' for a plain recording. Runs on normBase, which
// has already folded width, case, diacritics and punctuation, so "Song - LIVE"
// and "Song (live)" both come out as 'live'.
export function editionsOf(title) {
  const s = normBase(String(title || ''));
  const found = [];
  for (const [name, re] of PERFORMANCE_EDITIONS) if (re.test(s)) found.push(name);
  return found.sort().join('+');
}

// True when both titles describe the same kind of performance. Used as a hard
// gate before scoring: an edition mismatch is not a similarity question.
export function sameEdition(a, b) {
  return editionsOf(a) === editionsOf(b);
}

// Character-bigram Dice coefficient: cheap, language-agnostic and forgiving of
// small edits, which is what a community-submitted track title needs.
export function diceSimilarity(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  if (!x.length || !y.length) return 0;
  if (x === y) return 1;
  const grams = (s) => {
    const m = new Map();
    for (let i = 0; i < s.length - 1; i += 1) {
      const g = s.slice(i, i + 2);
      m.set(g, (m.get(g) || 0) + 1);
    }
    return m;
  };
  const ga = grams(x);
  const gb = grams(y);
  if (!ga.size || !gb.size) return 0;
  let inter = 0;
  for (const [g, n] of ga) {
    const other = gb.get(g);
    if (other) inter += Math.min(n, other);
  }
  // Multiset Dice: normalise by total bigram counts, not distinct counts, or
  // repetitive text ("line 1 line 2 ...") would score above 1.
  return (2 * inter) / (x.length - 1 + (y.length - 1));
}

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;

// True when a third or more of the non-space characters are CJK/kana/hangul.
// Used to spot "original + romanised restatement" double-pass entries, where
// the two halves are written in different scripts.
export function isCjkScript(text) {
  let cjk = 0;
  let total = 0;
  for (const ch of String(text || '')) {
    if (/\s/.test(ch)) continue;
    total += 1;
    if (CJK.test(ch)) cjk += 1;
  }
  return total > 0 && cjk / total >= 0.3;
}
