import { parseLrc } from './lrc.js';
import { artistSimilarity, diceSimilarity, isCjkScript, normArtist, normBase, normTitle, sameEdition } from './textnorm.js';

export const REJECT_THRESHOLD = 860;
export const MIN_TITLE_SIM = 0.55;
export const MIN_ARTIST_SIM = 0.30;
// The cross-language fallback (see pickBestMatch): the media session sometimes
// reports a *translated* title - YouTube Music serves English titles for CJK
// songs, so 我怀念的 arrives as "What I Miss" and no title comparison can ever
// succeed. What still identifies the recording is the artist (near-exact after
// normalisation, which now folds traditional into simplified) and the duration.
// Title sims above this are NOT cross-language: they are a real (failed or
// successful) title match and must go through the normal gate.
const CROSS_LANGUAGE_MAX_TITLE_SIM = 0.25;
const CROSS_LANGUAGE_MIN_ARTIST_SIM = 0.9;
const CROSS_LANGUAGE_MAX_DURATION_ERR = 3;
// Shared with the word-level provider ranking, which must not prefer a cover
// either: a cover's words are its own, so adopting them would time the fill to
// the wrong performance.
export const COVERISH = /\b(?:cover|karaoke|instrumental|piano|remix|live|dj|sped\s*up|slowed)\b|翻唱|原唱|钢琴|伴奏|改编|女声版|男声版/iu;

// How far ahead a NON-CJK body may be on score and still lose to a CJK body
// when the query title is CJK (see pickByScript() below).
//
// Why a band and not just an exact tie: scoreCandidate awards `300 - 40 * dErr`
// for a duration error within 3s, so one extra second of drift costs 40 points.
// A translation declaring a 1-3s different duration is therefore 40-120 points
// ahead of the CJK original while being the identical recording in every way
// the query can observe - an exact-tie-only rule loses to it immediately. The
// polluted LRCLIB entry for 队长 - 哪里都是你 proves the case is real: the same
// English body is uploaded under both 223s and 242s, so a 1-second gap is not
// hypothetical. 160 sits just above the 120-point gap the whole dErr <= 3
// tolerance band can produce, so the entire "indistinguishable" band is covered,
// while a non-CJK candidate that is genuinely 160+ points better - more than a
// 3s duration advantage plus a title/artist edge - still wins outright.
export const CJK_BODY_NEAR_TIE = 160;

export function scoreCandidate(cand, query) {
  const syncedLines = parseLrc(cand.syncedLyrics).length;
  let score = syncedLines > 0 ? 1000 : -1000;

  const candidateDuration = Number(cand.duration) || 0;
  const queryDuration = Number(query.durationSec) || 0;
  const hasDuration = candidateDuration > 0 && queryDuration > 0;
  const dErr = hasDuration ? Math.abs(candidateDuration - queryDuration) : 0;
  if (hasDuration) {
    if (dErr <= 3) score += 300 - 40 * dErr;
    else if (dErr <= 10) score += 120 - 8 * (dErr - 3);
    else score -= 2 * dErr;
  }

  const titleSim = diceSimilarity(normTitle(cand.trackName), normTitle(query.title));
  const artistSim = artistSimilarity(cand.artistName, query.artist);
  score += 220 * titleSim;
  score += 150 * artistSim;
  if (query.album && cand.albumName) score += 40 * diceSimilarity(normBase(query.album), normBase(cand.albumName));
  if (cand.instrumental) score -= 60;
  if (COVERISH.test(`${cand.trackName || ''} ${cand.artistName || ''}`)) score -= 110;

  return { score, syncedLines, durationErr: dErr, titleSim, artistSim };
}

function acceptable(best, query) {
  if (best.score <= REJECT_THRESHOLD || best.titleSim < MIN_TITLE_SIM) return false;
  const hasArtist = normArtist(query.artist).length > 0;
  if (!hasArtist) return true;

  // NetEase search often returns covers with exactly the same title. Do not let
  // a close duration alone replace the actual artist's lyrics.
  const coverish = best.candidate.source === 'netease'
    && COVERISH.test(`${best.candidate.trackName || ''} ${best.candidate.artistName || ''}`);
  if (coverish && best.artistSim < 0.6) return false;

  // Transliteration survives through a very tight duration pin, while loose
  // same-title matches still need recognisably the same artist. "Very tight"
  // is 1s once the candidate declares an explicit but unrelated performer: a
  // genuinely identical recording (even credited in another script) differs
  // by mastering at most, while a re-sung version over the same beat drifts
  // by seconds. Be lonely (real case): Cansy's instrumental beat (96.2s, no
  // timed lyric) adopted 常国庆's vocal over the same beat (98.4s, identical
  // title once the bracket suffix is stripped) through the old 3s window.
  // An anonymous credit cannot contradict anything, so it keeps the old window.
  if (best.artistSim >= MIN_ARTIST_SIM) return true;
  const candidateArtist = normArtist(best.candidate.artistName || '');
  const maxDrift = candidateArtist.length ? 1 : 3;
  return best.titleSim >= 0.92 && best.durationErr <= maxDrift && !coverish;
}

// LRC metadata tags ([ti:], [ar:], [al:], [by:], ...) are NOT part of the lyric
// body. They must be stripped before the script of the body is judged: a
// community translation of a Chinese song keeps the (Chinese) [ti:]/[ar:] tags
// while the entire timed body is English, so scoring the raw payload would
// wrongly mark the translation as CJK.
const LRC_META_LINE = /^\s*\[[a-zA-Z]+:[^\]]*\]\s*$/gm;
const LRC_TIME_TAG = /\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]|<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g;

// True when a candidate's timed lyric *body* is substantially CJK (>= 30% of
// non-space characters, see isCjkScript). Timestamps are stripped first so short
// CJK lines (e.g. `[00:12.34]我爱你`) are not diluted by ASCII bracket digits.
export function isCjkBody(candidate) {
  if (!candidate) return false;
  const text = String(candidate.syncedLyrics || '')
    .replace(LRC_META_LINE, ' ')
    .replace(LRC_TIME_TAG, ' ');
  return isCjkScript(text);
}

// A candidate whose title shares nothing with the query but whose artist is
// near-exact and whose duration pins the same recording: the reported title was
// merely translated. Only considered when nothing passes the normal gate, so a
// same-language match always wins, and a wrong-language decoy (an unrelated
// song literally titled "What I Miss") fails the artist test.
function crossLanguageRecording(scored, query) {
  const candidateDuration = Number(scored.candidate.duration) || 0;
  const queryDuration = Number(query.durationSec) || 0;
  return scored.syncedLines > 0
    && scored.titleSim <= CROSS_LANGUAGE_MAX_TITLE_SIM
    // The escape exists for ONE situation: the reported title was translated,
    // so its text shares nothing with the catalogue's. "Translated" means the
    // two titles are written in different scripts. Without this test the escape
    // also fires for a same-artist, same-length NEIGHBOUR: an album whose
    // tracks are all the same length (EA7-Shake a leg 264.077s vs EA7-Diamonds
    // 264.025s, same artist, title sim 0.240) had every sibling standing in for
    // every other, so a song with no lyric of its own played another track's
    // words. Two Latin titles are not each other's translation.
    && isCjkScript(query.title) !== isCjkScript(scored.candidate.trackName || '')
    && scored.artistSim >= CROSS_LANGUAGE_MIN_ARTIST_SIM
    // Both durations must be present: "unknown" is not "matching", and without
    // the pin the artist alone would nominate an arbitrary song.
    && candidateDuration > 0 && queryDuration > 0
    && scored.durationErr <= CROSS_LANGUAGE_MAX_DURATION_ERR
    && !COVERISH.test(`${scored.candidate.trackName || ''} ${scored.candidate.artistName || ''}`);
}

export function pickBestMatch(candidates, query) {
  // When the query title is written in CJK, a candidate whose lyric *body* is
  // CJK is preferred over one whose body is not. The preference decides only
  // between two candidates that the numeric score cannot separate - see
  // CJK_BODY_NEAR_TIE - and is applied by ranking each script separately, never
  // by inflating a score in scoreCandidate (whose numbers other callers and
  // tests rely on).
  //
  // The real case: LRCLIB holds a user-uploaded English *translation* of
  // 队长 - 哪里都是你 with the identical title and artist, so the score cannot
  // separate it from the Chinese original - and uploaders declare mismatched
  // durations (the identical English body sits in the cache at 223s AND 242s),
  // so the two do not even land on numerically equal scores. A strict ">"
  // comparison then let whichever came first win, and 12 of the 17 entries are
  // translations. No score-level signal encodes the body's script.
  const preferCjkBody = isCjkScript(query?.title);
  // Rank the two scripts independently. Each group keeps its own best, so the
  // result below is a function of the *candidates*, never of the order the
  // provider happened to list them in - a running-head scan cannot promise that,
  // because whichever script is seen first would set the comparison baseline.
  let cjk = null;
  let plain = null;
  let translated = null;
  for (const cand of candidates || []) {
    if (!cand) continue;
    // Hard gate, before any scoring: a live take is a different recording from
    // the studio one, however identical the folded titles look once normTitle has
    // stripped the tail, and however exact the artist is. Scoring cannot see
    // this - both sides normalise to the same title - so it has to be its own
    // test. See editionsOf() in textnorm.js.
    if (!sameEdition(query && query.title, cand.trackName)) continue;
    const scored = { candidate: cand, ...scoreCandidate(cand, query) };
    if (preferCjkBody && isCjkBody(cand)) {
      if (!cjk || scored.score > cjk.score) cjk = scored;
    } else if (!plain || scored.score > plain.score) {
      plain = scored;
    }
    if (crossLanguageRecording(scored, query) && (!translated || scored.score > translated.score)) translated = scored;
  }
  const okCjk = cjk && acceptable(cjk, query) ? cjk : null;
  const okPlain = plain && acceptable(plain, query) ? plain : null;
  const accepted = pickByScript(okCjk, okPlain);
  if (accepted) return accepted;
  // The fallback also has to beat the REJECT_THRESHOLD, which for a duration-
  // pinned candidate means it carries synced lines - an empty lyric body is
  // worth no more than no candidate.
  if (translated && translated.score > REJECT_THRESHOLD) return translated;
  return null;
}

// Decide between the best CJK-body candidate and the best non-CJK-body one.
// When the query is not CJK there is only one group, so the usual strict ">"
// applies. Otherwise the CJK body wins unless the other is genuinely further
// ahead than CJK_BODY_NEAR_TIE - and with neither group present the other one
// is returned as-is, which is what keeps the preference a preference and not a
// veto: an English body remains adoptable when no CJK body exists.
function pickByScript(cjk, plain) {
  if (!cjk) return plain;
  if (!plain) return cjk;
  return plain.score - cjk.score > CJK_BODY_NEAR_TIE ? plain : cjk;
}

// Whether a recording is almost certainly instrumental, so the panel can say
// "纯音乐，请欣赏" instead of "未找到匹配的歌词".
//
// Two honest signals, and nothing else:
//   1. the catalogue SAID so - LRCLIB carries an `instrumental` boolean, and it
//      is authoritative when present;
//   2. the title or album names an instrumental edition - "(Instrumental)",
//      "伴奏", "Off Vocal", "Karaoke Version" and friends. These are the
//      releases whose whole point is that there is no singer.
//
// The absence of lyrics is NOT a signal by itself: treating "no lyric found" as
// "instrumental" would relabel every genuine miss as a fact about the song.
const INSTRUMENTAL_HINT = /\b(?:instrumental|inst\.|off[ -]?vocal|backing[ -]?track|karaoke(?:[ -]?version)?|no[ -]?vocals?|piano[ -]?(?:version|only))\b|纯音乐|伴奏|无人声|消音|演奏版|卡拉\s?ok|卡拉\s?OK|去人声|instrumental version/iu;

export function looksInstrumental(sample, rows = []) {
  const wantTitle = normTitle(sample && sample.title);
  if (Array.isArray(rows) && rows.some((row) => {
    if (!row || row.instrumental !== true) return false;
    if (!row.trackName || !wantTitle) return true;
    return diceSimilarity(normTitle(row.trackName), wantTitle) >= 0.35;
  })) return true;
  const hay = `${(sample && sample.title) || ''} ${(sample && sample.album) || ''}`;
  return INSTRUMENTAL_HINT.test(hay);
}
