import { attachTranslations, attachWordParts, dedupSecondPass, pairInlineTranslations, parseLrc, parseWordLyric, stripCredits, synthesizeWordParts } from './lrc.js';
import { MIN_TITLE_SIM, looksInstrumental, pickBestMatch, scoreCandidate } from './match.js';
import { artistSimilarity, bareTitle, diceSimilarity, normArtist, normTitle, sameEdition } from './textnorm.js';
import { canonicalTrackId, isSameRecording, PLAUSIBLE_DURATION_SEC } from '../../renderer/shared/track-identity.js';

const DEBOUNCE_TICKS = 2;
// A failed lookup is retried with exponential backoff instead of being locked
// out for a fixed minute. A single 429 used to park the track for 60s while the
// overlay still said "loading", which is indistinguishable from a freeze.
const BASE_RETRY_MS = 2000;
const MAX_RETRY_MS = 30000;
// Retries run at 2s, 4s, 8s... so the third failure lands about six seconds
// after the line started. Before that, silence is the better answer.
const NETWORK_NOTICE_AFTER_FAILURES = 3;
// How long the no-match path waits for the word-only round before saying
// "暂无歌词". The round itself is allowed 11s; nobody wants to sit on a blank
// panel for that. A late answer still replaces what we said.
const NO_MATCH_WAIT_MS = 4000;
const MAX_FAILURE_RECORDS = 64;
// Recordings that answered "no word-level lyrics anywhere". Bounded, and per
// app run: the point is to stop re-asking three services on every replay of a
// song that has none, not to remember a negative forever.
const MAX_WORD_MISSES = 256;
// When the word-level lookup fails (a timeout, a 5xx) it is retried once after
// this long instead of leaving the song line-level for its whole play. Only a
// genuine "no provider has it" is remembered as a miss.
//
// Back to 15s, deliberately. Lowering it to 5s was aimed at one slow song and
// ignored who is on the other end: api.qishui.com starts timing out for minutes
// once it is asked too often, so a eager retry makes the next lookup worse, not
// better. The slow-provider case is handled where it belongs now - the second
// chance in _tryWordOnly waits for the round that is already in flight - and this
// timer is only the last resort after a round that genuinely failed.
const WORD_RETRY_MS = 15000;
// The no-match path gets one longer round before it gives up: see the second
// chance in _tryWordOnly. 15s covers qishui's slow tracks without holding a
// verdict that has nothing to show for much longer than that.
const WORD_SECOND_CHANCE_MS = 15000;
// Word-only adoption gates. A recording the line-level sources have never
// heard of (douyin-native tracks) can still have a word timeline - but a wrong
// song's lyric on screen is worse than none, so the timeline must span
// something like the recording's length AND its text must plausibly belong to
// the requested title/artist before it is allowed to stand alone.
const WORD_ONLY_TITLE_SIM = 0.34;
const WORD_ONLY_ARTIST_SIM = 0.5;
const WORD_ONLY_LONG_LINE_COUNT = 12;
// How far a row's search-hit duration may drift from the recording before the
// hit cannot be this recording (mirrors rankHits' last-resort bound). A
// neighbour track by the same artist shares the artist name - only the
// duration separates its page's lyric from the right one.
const WORD_ONLY_HIT_DUR_TOLERANCE = 5;
// A hit whose artist is KNOWN and completely different is a same-title cover,
// not this recording, even when the title and duration agree exactly: 想你的夜
// has a second, unrelated song by 李堂胜 within 0.5s of 关喆's runtime, and it
// used to win on "longest timeline" alone. crossLanguage (artistSim >= 0.9) is
// unaffected; providers that ship no artist stay on the old permissive path.
const WORD_ONLY_ARTIST_FLOOR = 0.3;
// Bumped when the word-only payload shape changes in a way that invalidates
// cached payloads. Schema 1 rows were anonymous {source, text}; schema 2 rows
// carry their search-hit identity, and a schema-1 payload can neither be
// re-validated nor trusted (the text gate mis-adopted a neighbour's lyric).
// Schema 3 adds the cross-script requirement to the crossLanguage escape: a
// schema-2 payload may already hold a same-script sibling's words (EA7-Shake a
// leg showing EA7-Diamonds), so those entries are dropped and re-judged rather
// than served for the rest of their 30-day TTL.
// Schema 4 adds the page-identity rule for 汽水: a by-id answer used to be
// stamped with the identity of the recording that ASKED for it, so a stale id
// produced a row the identity gate could never reject - one Japanese song's krc
// was adopted for a dozen unrelated tracks in a row. Rows cached under schema 3
// carry that self-referential identity and cannot be told apart from real ones,
// so they are dropped and re-judged rather than served for the rest of their TTL.
const WORD_ONLY_SCHEMA = 4;
// Bumped when the way a line-level payload's word rows are JUDGED changes enough
// that rows cached under the old rules must be re-derived instead of reused.
// Schema 1 is "rows were attached on timing alone": 给你呀's cover timeline
// (same title, same 153s, different words) paired with the netease lines and the
// renderer then drew the cover's words in place of the real lyric. Rows written
// before the text gate cannot be told apart from good ones, so the schema
// mismatch makes the payload read as wordless and the providers get asked again.
//
// Shares the payload's `wordSchema` key with WORD_ONLY_SCHEMA, so the two values
// must differ - and every reader that sees a payload must branch on `wordOnly`
// first (see _normalizeCachedWords / _cachedHasWords).
const WORD_ENRICH_SCHEMA = 5;
// How many extra provider rounds a recording may get when the first one came
// back with rows that do not describe it. Each round is a full search across
// every enabled word provider, so the budget is deliberately tiny.
const WORD_ALT_QUERY_LIMIT = 2;
// How far a translation line may sit from the original line it belongs to.
// Translations are timed on the same clock as their own lyric, so a real pair is
// within a few hundred ms; 1.5s tolerates a provider that re-times one side
// while staying far too tight to pair a neighbouring line (a lyric line is
// almost always 2s or more away from the next one).
const TRANSLATION_TOLERANCE_SEC = 1.5;
// Providers answer instrumentals with canned notes instead of lyrics - netease
// line-level "纯音乐，请欣赏", kugou "DJ音乐，请欣赏" (both seen live on
// EA7-Shake a leg). A payload made only of such lines is not a lyric: it must
// not end the search before the word providers have answered, and the panel
// must label it when it does end up on screen.
const PLACEHOLDER_RE = /纯音乐|请欣赏|没有填词|没有歌词|无歌词|伴奏|instrumental/i;
// Same bound policy as wordMisses: enough for a long listening session.
const MAX_IDENTITY_RESULTS = 128;

// Kept for callers that predate canonicalTrackId; the identity is now the same
// one the overlay uses, so the two can no longer disagree about what a "new
// track" is.
export function sampleIdentity(sample) {
  return canonicalTrackId(sample);
}

/**
 * Minimum share of lines a word timeline must pair with before it is adopted.
 *
 * The per-line gates inside attachWordParts only decide whether ONE line's
 * characters align; they say nothing about the timeline as a whole. That left
 * the door open to this exact failure (Akuma no Ko, 2026-09-19): a QRC from a
 * different recording paired 2 of 35 lines — short filler lines agree by
 * luck — and the other 33 were then synthesised with even sweeps from a wrong
 * timeline, so the karaoke was visibly broken for the whole song while the
 * verdict row happily said "adopted".
 *
 * 0.3 is comfortably below what a correct timeline scores (a right-version QRC
 * pairs most lines) and well above what a wrong-version one reaches by accident.
 * The word-only path is unaffected: with no line-level lyric underneath there
 * is nothing to compute a share against, and _adoptWordOnly keeps its own gates.
 */
const WORD_ADOPT_MIN_SHARE = 0.3;

// Majority-script test for word-timeline adoption. The crossLanguage escape
// admits a hit whose TITLE is untranslated text ("Idol" for アイドル) - and
// that door does not distinguish "translated title, original lyrics" from a
// genuinely translated EDITION. YOASOBI's own English-version page passes
// every identity gate (same artist, same 213s) while carrying English words.
// The recording title the player reported says which script the words should
// be in; a timeline in the other script is a different edition, preferred
// last. No letters at all (numbers, punctuation-only) is no signal.
const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;
const LATIN_RE = /[A-Za-z]/;
function cjkDominant(s) {
  let cjk = 0;
  let latin = 0;
  for (const ch of String(s || '')) {
    if (CJK_RE.test(ch)) cjk += 1;
    else if (LATIN_RE.test(ch)) latin += 1;
  }
  if (!cjk && !latin) return undefined;
  return cjk > latin;
}

// The title as a provider SEARCH string, with the annotation parentheses a
// media session hands over removed.
//
// normTitle already folds these away for COMPARISON, which is why the wrong
// answer here looked like a matching bug rather than a query bug: 给你呀's
// reported title is "给你呀（又名：for ya）", and the providers were searched
// with that whole string. QQ then answered with five covers (江易泽/尹星乔,
// 陆卡斯/苏以晴, 翟小七 …) whose titles all match the alias text, while the
// original - indexed under the bare "给你呀" - never came back at all. Searching
// the folded title finds it with its own artist attached.
//
// Used only for the fallback rounds; the first round keeps the reported title so
// an edition marker the provider really indexes by ("(Live)", "(Remix)") is
// still searched for verbatim.
const bareSearchTitle = bareTitle;

// Below this a reported duration is a bad reading, not a short song.
//
// A browser page owns several media elements and the content script can pick
// the wrong one: Spotify plays the song through a hidden <video> while its
// "canvas" artwork loops are separate <video> elements of 6-8s, and a canvas
// reading reached the resolver as the song's duration (diag 2026-09-19:
// 最偉大的作品 reported as 8s, Legends Never Die as 7.4s, against real lengths
// of 244s/211s). Everything duration-aware downstream trusts that pin:
// scoreCandidate subtracts 2 points per second of error, acceptable()'s
// low-artistSim escape demands a durationErr within 1-3s, rankHits sinks every
// real hit below zero and the word-only last resort wants |err| <= 5s. The real
// lyric lost every one of those comparisons and the song was declared
// "no-match" - with candidates sitting right there in the same answer.
//
// No music recording is shorter than 30s, so a smaller duration is dropped
// (query without a pin - title/artist still gate everything) rather than
// trusted. The playhead is NOT touched here: a wrong position self-corrects
// on the next sample, a wrong duration pin decides the whole search.
// The floor itself lives in track-identity.js (PLAUSIBLE_DURATION_SEC): the
// same number governs whether two duration readings can be one recording.
export const MIN_TRUSTED_DURATION_SEC = PLAUSIBLE_DURATION_SEC;

export function trustedDurationSec(sample) {
  const dur = Number(sample && sample.endTimeSec) || 0;
  return dur >= MIN_TRUSTED_DURATION_SEC ? dur : 0;
}

// A player that knows its own catalogue id (汽水) hands it over in mediaId; the
// id is a run of digits and nothing else in a sample has that shape.
function sodaTrackIdOf(sample) {
  const id = String((sample && sample.mediaId) || '');
  return /^\d{15,24}$/.test(id) ? id : '';
}

function isNativeWordSource(sample, wordSource) {
  if (!sample || !wordSource) return false;
  const app = String(sample.aumid || sample.source || '');
  const key = String(wordSource).split('-')[0];
  if (key === 'qishui' && (/汽水|soda/i.test(app) || !!sodaTrackIdOf(sample))) return true;
  if (key === 'netease' && /cloudmusic|netease|网易云/i.test(app)) return true;
  if (key === 'qq' && /qqmusic|qq音乐/i.test(app)) return true;
  if (key === 'kugou' && /kugou|酷狗/i.test(app)) return true;
  return false;
}

export class Orchestrator {
  constructor({ cache, client, wordLyrics = null, onLyrics, onNoLyrics, log = () => {}, now = () => Date.now(), wordRetryMs = WORD_RETRY_MS, providerRank = null, onDiag = null, localLyrics = null }) {
    this.cache = cache;
    this.client = client;
    // User-supplied per-recording overrides (a pasted .lrc). Optional: without
    // it the app behaves exactly as before, which is what every test that
    // builds an Orchestrator without one relies on.
    this.localLyrics = localLyrics;
    // Word-level ("karaoke") provider chain. Optional: without it the overlay
    // keeps the synthesised fill, which is the behaviour every previous build
    // had.
    this.wordLyrics = wordLyrics;
    this.wordRetryMs = wordRetryMs;
    this.onLyrics = onLyrics;
    this.onNoLyrics = onNoLyrics;
    this.log = log;
    this.now = now;
    // Maps a word-source name ("qishui-krc") to the user's priority order.
    // Optional: without it every provider competes purely on coverage.
    this.providerRank = providerRank;
    // Machine-readable diagnostics (search / word / suppress events). Optional:
    // without it the plain-text log lines below still carry the same facts.
    this.onDiag = onDiag;

    // The identity the debounce is currently counting towards.
    this.pendingId = '';
    this.pendingTicks = 0;
    // The recording whose lyric has been resolved (and is on screen unless the
    // overlay dropped it).
    this.activeSample = null;
    this.activeId = '';

    this.failures = new Map();
    this.failAt = new Map();
    this.wordMisses = new Set();
    this.wordRetried = new Set();
    this.wordRetryTimers = new Map();
    // Cache keys that already spent their fallback provider rounds (see
    // _retryWordWithAlternates). Once per key, like wordRetried: the point is to
    // let a recording whose reported title/artist does not match how the
    // providers index it still find its timeline, not to poll forever.
    this.wordAlternates = new Set();
    this.resolvingIdentities = new Map();

    this.inflight = new Map();
    // In-flight word lookup per cache key. Sibling to this.inflight, which
    // single-flights the line search; see _wordLookup() for why the word leg
    // needs the same guard.
    this.wordInflight = new Map();
    // The usability gate of the round currently holding `key`, parallel to
    // wordInflight. The gate is created WITH the round (not at the call site
    // that happens to need an answer) so every joiner of the single-flight
    // feeds the same predicate - see _wordGate() and _wordLookup().
    this.wordGates = new Map();
    // Cache keys whose answer the user chose by hand (manual search) or
    // supplied outright (local .lrc). A resolve that was already in flight when
    // that happened must not land afterwards and put the old lyric back on
    // screen, so _resolve() returns early for these keys. Bounded FIFO: the
    // guard only has to outlive the resolve that races the choice.
    this.manualKeys = new Set();
    this.resolveGeneration = 0;

    // Answers remembered per canonical recording, not per cache key.
    // cache.keyFor() folds album, duration and media id into the key, so ONE
    // playing song can arrive under several keys within a minute: the browser
    // extension reports a media id and an exact duration, Windows SMTC reports
    // neither. Each variant used to search on its own, the losers' "no-match"
    // landed after the winner's lyric and blanked the screen, and the two
    // variants then flip-flopped between the positive and the negative cache
    // entry for the whole song. Bounded and per app run, like wordMisses.
    this.identityResults = new Map();

    // Last payload handed to the overlay, so a renderer that lost it (a reload,
    // a window recreation) can ask for it again instead of waiting for the next
    // track change - which never comes if the user keeps one song on repeat.
    this.lastLyrics = null;
    this.lastNone = null;
  }

  _diag(kind, data) {
    if (typeof this.onDiag === 'function') this.onDiag(kind, data);
  }

  onPicked(sample) {
    if (!sample || !sample.title) {
      this.activeSample = null;
      this.activeId = '';
      this.resolveGeneration += 1;
      // Playback stopped: nothing is going to consume a line or word answer now.
      if (this.client && typeof this.client.cancel === 'function') this.client.cancel();
      if (this.wordLyrics && typeof this.wordLyrics.cancel === 'function') this.wordLyrics.cancel();
      this.pendingId = '';
      this.pendingTicks = 0;
      this.lastLyrics = null;
      this.lastLyricsId = '';
      this.lastNone = { id: '', reason: 'no-playback', title: '', artist: '' };
      this.lastNoneId = '';
      this.onNoLyrics(this.lastNone);
      return;
    }

    const id = canonicalTrackId(sample);
    if (id === this.pendingId) this.pendingTicks += 1;
    else {
      this.pendingId = id;
      this.pendingTicks = 1;
    }

    // Two ticks exist to swallow identity flicker, not to make a real track
    // change wait. The media session reports a stale title for one tick on every
    // change, and resolving that would fire a search for a song nobody is
    // playing. A sample that says Playing AND carries a playhead is not flicker,
    // so it resolves on the first tick - worth 0.8s on every track change, since
    // the SMTC tick is 810ms.
    const moving = String(sample.status || '').toLowerCase() === 'playing'
      && Number(sample.positionSec) > 0;
    if (this.pendingTicks < (moving ? 1 : DEBOUNCE_TICKS)) return;
    // Already resolved for this exact recording: the overlay still has it. The
    // overlay clears only on a real change, and it decides "changed" with the
    // same isSameRecording() this call uses, so the two cannot disagree.
    if (this.activeSample && isSameRecording(this.activeSample, sample)) return;
    if (this._coolingDown(id)) return;

    this.activeSample = sample;
    this.activeId = id;
    // Whatever the previous recording's word lookup is still doing is now
    // noise. Nothing downstream would use it (every answer is judged against
    // the generation it was asked for), so aborting is purely about not
    // spending the user's bandwidth and the catalogues' patience on a track
    // they already skipped.
    if (this.client && typeof this.client.cancel === 'function') this.client.cancel();
    if (this.wordLyrics && typeof this.wordLyrics.cancel === 'function') this.wordLyrics.cancel();
    const generation = ++this.resolveGeneration;
    void this._resolve(sample, generation, id, { trigger: 'picked' });
  }

  // Answers for the recording that is playing *now*.
  //
  // The renderer calls this whenever what it has on screen is not what the rest
  // of the app believes is playing: a lyric message lost in flight, a change the
  // debounce never let through, a source that went quiet mid-switch, a window
  // that was recreated. It is the only path that can repair a divergence like
  // that - every other path here pushes on a genuine change, so a divergence
  // used to survive until the user changed the track by hand.
  //
  // A verdict that already exists for this recording is re-sent rather than
  // recomputed, so a renderer that merely lost a message costs nothing. Asking
  // does not bypass the failure backoff: a recording that failed a moment ago
  // answers 'cooling', because the request has already re-armed the lookup and
  // the retry is coming.
  reconcile(sample) {
    const id = canonicalTrackId(sample);
    if (!id) return 'nothing';
    if (this.lastLyrics && this.lastLyricsId === id) {
      this.onLyrics(this.lastLyrics);
      return 'lyrics';
    }
    if (this.lastNone && this.lastNoneId === id) {
      this.onNoLyrics(this.lastNone);
      return 'none';
    }
    // No live verdict for this recording, but another cache-key variant of it
    // may have been resolved earlier this run - re-sending that beats a second
    // network search and cannot race one either.
    const idHit = this._identityHit(id, sample);
    if (idHit) {
      const generation = ++this.resolveGeneration;
      // Written back under the asking variant's key so the next run of this
      // key resolves from disk instead of relying on run-scoped memory.
      this.cache.setPositive(this.cache.keyFor(sample), idHit);
      this._emit(sample, idHit);
      void this._upgradeWordLyrics(sample, idHit, generation);
      return 'lyrics';
    }
    if (this._coolingDown(id)) {
      this.pendingId = id;
      return 'cooling';
    }
    // Already resolving this recording: let the run in progress answer.
    //
    // The renderer asks again every second while it has nothing on screen, and
    // every answer used to bump the generation, which supersedes - and discards
    // - the work that was one response away from finishing. The field trace was
    // three generations and three full catalogue searches for one song, and the
    // words arrived at the speed of the slowest of them. That is the "lyrics take
    // five seconds" report: not a slow network, a pipeline interrupting itself.
    if ((this.resolvingIdentities && (this.resolvingIdentities.get(id) || 0) > 0)
      || (this.resolveDepth > 0 && this.resolveIdentity === id)) {
      return 'resolving';
    }
    this.pendingId = id;
    this.activeSample = sample;
    this.activeId = id;
    const generation = ++this.resolveGeneration;
    void this._resolve(sample, generation, id, { trigger: 'reconcile' });
    return 'resolving';
  }

  // The sources panel's toggles changed. Whatever is on screen was resolved
  // under the previous provider set - most likely out of a cache written when
  // a now-disabled source answered - so re-resolving the playing recording
  // with the caches bypassed is what makes the flip take effect on the song
  // the user is actually hearing. The fresh answer rewrites the cache entry,
  // so songs resolved under the old set heal on this pass too.
  refresh(sample) {
    const id = canonicalTrackId(sample);
    if (!id) return 'nothing';
    this.identityResults.delete(id);
    const key = this.cache.keyFor(sample);
    this.inflight.delete(key);
    this.wordMisses.delete(key);
    this.wordRetried.delete(key);
    this.wordAlternates.delete(key);
    this.wordInflight.delete(key);
    this.wordGates.delete(key);
    const pendingTimer = this.wordRetryTimers.get(key);
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      this.wordRetryTimers.delete(key);
    }
    if (this.client && typeof this.client.cancel === 'function') this.client.cancel();
    if (this.wordLyrics && typeof this.wordLyrics.cancel === 'function') this.wordLyrics.cancel();
    // An explicit re-resolve outranks an earlier hand-picked answer: that is
    // the whole meaning of the action, and it is how a local override is
    // dropped back to the providers when the user clears it.
    this.manualKeys.delete(key);
    const generation = ++this.resolveGeneration;
    this.activeSample = sample;
    this.activeId = id;
    void this._resolve(sample, generation, id, { bypassCache: true, trigger: 'refresh' });
    return 'resolving';
  }

  // A lyric the user picked by hand: a row of the manual search, or a local
  // .lrc that was turned into the same payload shape. Written under this
  // recording's key and emitted at once, and the key is remembered so a
  // resolve already in flight for this song cannot land after the choice and
  // put the old lyric back on screen.
  adopt(sample, payload) {
    if (!sample || !sample.title) return { ok: false, error: 'no-track' };
    if (!payload || typeof payload !== 'object') return { ok: false, error: 'no-payload' };
    const identity = canonicalTrackId(sample);
    const key = this.cache.keyFor(sample);
    this.inflight.delete(key);
    this.wordInflight.delete(key);
    this.wordMisses.delete(key);
    // A word retry armed by the resolve this choice replaces is now pointless:
    // its payload is the one the user rejected. Clearing the timer here keeps
    // it from waking up to re-fetch, and the manualKeys guard below stops it
    // from writing even if it already fired.
    const timer = this.wordRetryTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      this.wordRetryTimers.delete(key);
    }
    this._rememberManualKey(key);
    this.resolveGeneration += 1;
    this.activeSample = sample;
    this.activeId = identity;
    this.cache.setPositive(key, payload);
    this._rememberIdentity(identity, sample, 'positive', { payload });
    this._emit(sample, payload);
    return { ok: true, key };
  }

  // Turns one row of a manual search into the payload shape the rest of this
  // file already understands: a line-level provider answer, or a word-only
  // payload whose single candidate is the row the user chose. WORD_ONLY_SCHEMA
  // is stamped here rather than by the search service so the payload's contract
  // stays owned by the code that validates it.
  adoptRow(sample, row) {
    if (!row || typeof row !== 'object') return { ok: false, error: 'no-row' };
    const title = (sample && sample.title) || '';
    const artist = (sample && sample.artist) || '';
    if (row.kind === 'word') {
      if (!row.hit || typeof row.hit.text !== 'string' || !row.hit.text.trim()) {
        return { ok: false, error: 'no-body' };
      }
      return this.adopt(sample, {
        wordOnly: true,
        wordSchema: WORD_ONLY_SCHEMA,
        source: `${row.source}·word-only`,
        wordSource: row.source,
        // Always 0: the payload carries exactly the one row the user picked,
        // and _parseWordOnlyRow reads it back by index.
        wordRowIndex: 0,
        trackName: row.trackName || title,
        artistName: row.artistName || artist,
        wordCandidates: [row.hit],
      });
    }
    if (typeof row.syncedLyrics !== 'string' || !row.syncedLyrics.trim()) {
      return { ok: false, error: 'no-body' };
    }
    return this.adopt(sample, {
      source: row.source || 'lrclib',
      lrclibId: row.id || '',
      trackName: row.trackName || title,
      artistName: row.artistName || artist,
      syncedLyrics: row.syncedLyrics,
      ...(row.translation ? { translation: row.translation } : {}),
    });
  }

  _rememberManualKey(key) {
    this.manualKeys.delete(key);
    this.manualKeys.add(key);
    while (this.manualKeys.size > MAX_IDENTITY_RESULTS) {
      this.manualKeys.delete(this.manualKeys.values().next().value);
    }
  }

  _coolingDown(id) {
    const failures = this.failures.get(id) || 0;
    if (!failures) return false;
    const backoff = Math.min(MAX_RETRY_MS, BASE_RETRY_MS * 2 ** (failures - 1));
    return this.now() - (this.failAt.get(id) || 0) < backoff;
  }

  // True when this resolve still speaks for the recording being followed. A
  // plain generation check drops the answer of a resolve that a reconcile for
  // the SAME recording (arriving under another cache-key variant) superseded -
  // which is the other half of the flip-flop: the found lyric was thrown away
  // as stale and the variant's "no-match" answered instead.
  _stillRelevant(sample, generation) {
    if (generation === this.resolveGeneration) return true;
    return !!(this.activeSample && isSameRecording(this.activeSample, sample));
  }

  // The positive answer already found for this recording under another cache
  // key, if any. Matched on song TEXT alone: the whole point of this memory is
  // that keyFor() folds album/duration/mediaId into the key, so one playing
  // song arrives under several keys - and a captured duration that flaps past
  // the 8s isSameRecording tolerance (a late mediaSession update, a coarse
  // SMTC timeline) made every flap a cache miss AND an identity miss, which
  // re-searched the same song every couple of seconds and re-emitted it,
  // rebuilding the overlay's karaoke mid-line. A different cut sharing the
  // title reuses the first cut's words here; that is the right trade - a
  // slightly wrong edition beats re-searching the song on every tick.
  _identityHit(identity, sample) {
    const hit = this.identityResults.get(identity);
    if (!hit || hit.kind !== 'positive') return null;
    if (canonicalTrackId(hit.sample) !== identity) return null;
    // Same title and artist is not the same timeline. `canonicalTrackId` folds
    // only title+artist on purpose (a flapping duration must not read as a
    // track change), but reusing an answer across two different cuts does real
    // damage: 雨爱 resolved once while the player still reported 194s (a 3:14
    // edit), then the real 261.6s album version came up and was handed the old
    // timeline - the lyrics ran 67 seconds behind for the whole song. The
    // duration check lives here, where an answer is REUSED, not where identity
    // is computed.
    if (!isSameRecording(hit.sample, sample)) return null;
    this.identityResults.delete(identity);
    this.identityResults.set(identity, hit);
    return hit.entry.payload;
  }

  _rememberIdentity(identity, sample, kind, entry) {
    if (this.identityResults.size >= MAX_IDENTITY_RESULTS && !this.identityResults.has(identity)) {
      this.identityResults.delete(this.identityResults.keys().next().value);
    }
    this.identityResults.set(identity, { sample, kind, entry });
  }

  _recordFailure(id) {
    const failures = (this.failures.get(id) || 0) + 1;
    if (this.failures.size >= MAX_FAILURE_RECORDS && !this.failures.has(id)) {
      const oldest = this.failures.keys().next().value;
      this.failures.delete(oldest);
      this.failAt.delete(oldest);
    }
    this.failures.set(id, failures);
    this.failAt.set(id, this.now());
    return failures;
  }

  // Wraps the resolve so "a resolve for this recording is running" is a fact the
  // rest of the class can read. `inflight` alone was not enough: it tracks the
  // SEARCH REQUEST and is cleared as soon as that request settles, while the
  // resolve itself keeps working (matching, the word round, the word-only
  // fallback) for several more seconds. The renderer asks for a replay every
  // second while it has nothing on screen, so every one of those seconds landed
  // in that gap and started a whole new resolve - three generations, three
  // catalogue searches, for one song.
  async _resolve(sample, generation, identity, opts = {}) {
    this.resolveDepth = (this.resolveDepth || 0) + 1;
    this.resolveIdentity = identity;
    this.resolvingIdentities.set(identity, (this.resolvingIdentities.get(identity) || 0) + 1);
    try {
      return await this._resolveInner(sample, generation, identity, opts);
    } finally {
      this.resolveDepth -= 1;
      const left = (this.resolvingIdentities.get(identity) || 1) - 1;
      if (left <= 0) this.resolvingIdentities.delete(identity);
      else this.resolvingIdentities.set(identity, left);
      if (this.resolveDepth === 0) {
        this.resolveIdentity = '';
      } else if (this.resolveIdentity === identity && !this.resolvingIdentities.has(identity)) {
        const nextId = this.resolvingIdentities.keys().next().value;
        this.resolveIdentity = nextId || '';
      }
    }
  }

  async _resolveInner(sample, generation, identity, { bypassCache = false, trigger = '' } = {}) {
    const key = this.cache.keyFor(sample);
    // A local .lrc the user supplied for this recording wins over every network
    // source, on every resolve - including a bypassCache resolve, which is how
    // saving one takes effect immediately. It is checked before the cache read
    // so no stale entry can shadow it, and it deliberately does NOT write the
    // network cache: clearing the override has to fall back to the providers,
    // not to a copy of itself.
    if (this.localLyrics) {
      const local = this.localLyrics.payloadFor(sample);
      if (local) {
        this.activeSample = sample;
        this.activeId = identity;
        this.wordMisses.delete(key);
        // The override owns this key until the user clears it (refresh() drops
        // the guard), so a search that started before it was saved cannot land
        // on top of it.
        this._rememberManualKey(key);
        // Deliberately NOT handed to _upgradeWordLyrics. Two reasons, both
        // learned the hard way: that method writes its enriched payload into
        // the cache, and a cached copy of the override would be served back
        // after the user cleared it - the network cache must never hold user
        // content. And a provider timeline paired against someone else's lyric
        // sheet is a guess about *their* line breaks. A user who wants karaoke
        // in their own file can paste enhanced LRC: parseLrc reads its
        // <mm:ss.xx> spans and lines.js uses them verbatim.
        this._emit(sample, local);
        return;
      }
    }
    // A lyric the user picked by hand stands until the recording changes or
    // they re-resolve (refresh() drops the guard). This is what stops the
    // search that was already running when they chose from overwriting them.
    if (this.manualKeys.has(key)) return;
    // What started this resolve, with the fields the cache key folds in - this
    // is how a duration/mediaId/album flap between samples is caught.
    this.log('resolve:', identity, key.slice(0, 8), `gen ${generation}`, `dur ${sample.endTimeSec}`,
      `media ${sample.mediaId ? 'yes' : 'no'}`, `album ${sample.album ? 'yes' : 'no'}`,
      bypassCache ? 'bypass' : '', trigger ? `via ${trigger}` : '',
      `activeDur ${this.activeSample ? this.activeSample.endTimeSec : ''}`);
    let hit = bypassCache ? null : this.cache.get(key);
    // A word-only payload adopted before provider rows carried their search-hit
    // identity cannot be re-validated - the anonymous-row era mis-adopted a
    // neighbour page's lyric once already (Gloom played, Rolling in the Deep
    // sung). Drop it: the full resolve below re-asks the providers and the new
    // gates write a fresh payload, or an honest negative, over this key.
    if (hit && hit.kind === 'positive' && hit.entry.payload
      && hit.entry.payload.wordOnly
      && hit.entry.payload.wordSchema !== WORD_ONLY_SCHEMA) {
      this.log('stale word-only cache entry, re-resolving:', key.slice(0, 8));
      hit = null;
    }
    if (hit && hit.kind === 'positive') {
      if (generation === this.resolveGeneration) {
        // Another variant of this recording may already carry word-level
        // answers that this cache entry lacks. Showing the richer one spares
        // the screen a wordless reload followed by a second reload a second
        // later - the karaoke fill was reset twice per cycle that way.
        const richer = this._normalizeCachedWords(this._identityHit(identity, sample));
        const cached = this._normalizeCachedWords(hit.entry.payload);
        const cachedHasWords = Array.isArray(cached.wordCandidates) && cached.wordCandidates.length > 0;
        const payload = !cachedHasWords && richer && Array.isArray(richer.wordCandidates) && richer.wordCandidates.length
          ? richer
          : cached;
        if (payload !== cached) this.cache.setPositive(key, payload);
        this._rememberIdentity(identity, sample, 'positive', { payload });
        this._emit(sample, payload);
        // A cached payload already carries whatever word-level answers were
        // found last time, so a replay starts word-accurate with no request.
        // A payload cached before that feature existed (or one whose providers
        // all came up empty) is upgraded in the background, exactly like a
        // fresh resolve.
        void this._upgradeWordLyrics(sample, payload, generation);
      }
      return;
    }
    if (hit && hit.kind === 'negative') {
      // A negative written under this variant's key must not override a
      // positive answer that another variant of the same recording already
      // found - and the positive is written back over the stale negative so
      // the next run of this key resolves instantly too.
      const reused = this._identityHit(identity, sample);
      if (reused) {
        if (generation === this.resolveGeneration) {
          this.cache.setPositive(key, reused);
          this._emit(sample, reused);
          void this._upgradeWordLyrics(sample, reused, generation);
        }
        return;
      }
      // A negative means "no LINE-level match" - which is exactly the state
      // the word-only path exists for. Negatives written before that path
      // existed (or before a gate fix) used to suppress the only lyric a
      // douyin-native recording has for their whole 6h TTL. One word-only
      // attempt per run; if it fails the negative stands.
      if (generation === this.resolveGeneration) {
        // wordOnly gate: with no line-level lyric to pair against, "usable"
        // is whatever _adoptWordOnly would adopt - the exact same decision
        // the adoption will make when the round returns.
        const words = this.wordLyrics && !this.wordMisses.has(key)
          ? this._wordLookup(sample, key, this._wordGate(sample, { wordOnly: true }))
          : null;
        if (await this._tryWordOnly(sample, generation, key, words)) return;
      }
      if (generation === this.resolveGeneration) this._none(sample, hit.entry.reason);
      return;
    }

    // No answer on disk for this key - but maybe another variant of the same
    // recording was already resolved this run.
    const remembered = bypassCache ? null : this._identityHit(identity, sample);
    if (remembered) {
      if (generation === this.resolveGeneration) {
        this.cache.setPositive(key, remembered);
        this._emit(sample, remembered);
        void this._upgradeWordLyrics(sample, remembered, generation);
      }
      return;
    }

    let request = this.inflight.get(key);
    if (!request) {
      const startedAt = this.now();
      request = Promise.resolve().then(() => this.client.search({ title: sample.title, artist: sample.artist, durationSec: trustedDurationSec(sample) }))
        .then((rows) => {
          this.log('lyrics search', `${sample.title} — ${sample.artist || ''}`, `${this.now() - startedAt}ms`, `${rows.length} candidates`);
          this._diag('search', { title: sample.title, artist: sample.artist || '', ms: this.now() - startedAt, candidates: rows.length, ok: true });
          return rows;
        });
      this.inflight.set(key, request);
    }

    // The word-level lookup needs only title/artist, both known here, and it is
    // the slowest leg of the chain. Start it now, in parallel with the line
    // search, instead of only after a line-level payload exists: the fill then
    // lands one provider round-trip after the words do, not two.
    const wordsPromise = this.wordLyrics && !this.wordMisses.has(key)
      ? this._wordLookup(sample, key, this._wordGate(sample))
      : null;

    let rows;
    try {
      rows = await request;
    } catch (err) {
      if (this.inflight.get(key) === request) this.inflight.delete(key);
      if (!this._stillRelevant(sample, generation)) return;
      // A failed search while this recording's lyric is already on screen must
      // not restart the resolution loop. Nulling activeSample here made the
      // next sample pass the same-recording guard, re-fetch, and reload the
      // overlay - losing the karaoke fill - every time a provider hiccuped.
      // The screen keeps the good lyric; the next track change re-arms all.
      if (this.lastLyrics && this.lastLyricsId === identity) {
        this.log('lyrics search failed (lyric kept on screen):', sample.title, err && err.message);
        this._diag('search', { title: sample.title, artist: sample.artist || '', ok: false, keptOnScreen: true, error: (err && err.message) || String(err) });
        return;
      }
      const failures = this._recordFailure(identity);
      const backoff = Math.min(MAX_RETRY_MS, BASE_RETRY_MS * 2 ** (failures - 1));
      this.log('lyrics search failed:', err && err.message, `retry in ${Math.round(backoff / 1000)}s`);
      this._diag('search', { title: sample.title, artist: sample.artist || '', ok: false, error: (err && err.message) || String(err), retrySec: Math.round(backoff / 1000) });
      // Cleared so the next sample re-enters the lookup path; the backoff - not
      // a null active key - is what stops a hammering retry.
      this.activeSample = null;
      this.activeId = '';
      // One timeout is not news. Announcing "network unavailable" on the first
      // failure put a large, alarming line on screen for a hiccup that the very
      // next retry (2s later) usually clears - and it also blanked whatever was
      // there. Stay quiet for the first two attempts; if the third one fails as
      // well, the situation is real and worth saying out loud.
      if (failures >= NETWORK_NOTICE_AFTER_FAILURES) this._none(sample, 'network');
      else this.log('lyrics search failed (retrying quietly):', sample.title);
      return;
    }
    if (this.inflight.get(key) === request) this.inflight.delete(key);

    if (!this._stillRelevant(sample, generation)) return;
    // Checked again after the await, not only at the top of this method: the
    // user can adopt a lyric (or paste one) while this search is on the wire,
    // and the generation check above cannot catch it - the adopted sample IS
    // this recording, so _stillRelevant says "yes, still relevant". Letting the
    // answer through here would replace their choice with the search result
    // they just rejected.
    if (this.manualKeys.has(key)) return;
    this.failures.delete(identity);
    this.failAt.delete(identity);

    const best = pickBestMatch(rows, {
      title: sample.title,
      artist: sample.artist,
      album: sample.album,
      // A canvas-loop reading (8s for a 244s song) must not pin the search -
      // see trustedDurationSec.
      durationSec: trustedDurationSec(sample),
    });
    if (!best) {
      // Say WHY the catalogue was rejected. A gate that silently drops a
      // candidate is indistinguishable from "the source has nothing", and that
      // is how a fix turns into a hit-rate regression nobody can see: after the
      // edition gate landed, two tracks a day went to no-match and the log said
      // nothing. Only the count is recorded, once, on the path that was going to
      // report a failure anyway.
      const editionDropped = (rows || []).filter((c) => c && typeof c.trackName === 'string'
        && !sameEdition(sample.title, c.trackName));
      if (editionDropped.length) {
        this._diag('gate', {
          stage: 'edition',
          title: sample.title,
          dropped: editionDropped.length,
          candidates: editionDropped.slice(0, 3).map((c) => c.trackName),
        });
      }
      // And record what the search DID return. "明明有歌词" reports are
      // unanswerable without this: the catalogue answered, the gate refused, and
      // the log used to say only "no-match". Three candidates with their numbers
      // are enough to tell "right song, empty lyric body" (the provider has the
      // entry but no words) from "wrong artist" from "duration off".
      if ((rows || []).length) {
        this._diag('gate', {
          stage: 'no-accept',
          title: sample.title,
          top: (rows || []).slice(0, 3).map((c) => {
            const sc = scoreCandidate(c, {
              title: sample.title,
              artist: sample.artist,
              album: sample.album,
              durationSec: trustedDurationSec(sample),
            });
            return {
              t: c.trackName,
              a: c.artistName,
              d: c.duration,
              lines: sc.syncedLines,
              titleSim: Number(sc.titleSim.toFixed(2)),
              artistSim: Number(sc.artistSim.toFixed(2)),
              durErr: Number(sc.durationErr.toFixed(1)),
              score: Math.round(sc.score),
            };
          }),
        });
      }
      // Another variant of this recording may have already resolved while this
      // search was in flight; its answer wins over a speculative negative.
      const reused = this._identityHit(identity, sample);
      if (reused) {
        this.cache.setPositive(key, reused);
        this._emit(sample, reused);
        void this._upgradeWordLyrics(sample, reused, generation);
        return;
      }
      // Before writing the negative: the word providers were asked in parallel
      // with the line search, and for a recording the line-level sources have
      // never heard of their answer is the ONLY lyric that exists. Waiting for
      // it costs at most one provider round and only on the no-match path.
      // Waiting for a word-only answer is worth a round, not an eternity: the
      // round itself can idle to its 11s ceiling when the providers are slow,
      // and every one of those seconds is a blank panel with no explanation.
      // Give it NO_MATCH_WAIT_MS, then say "nothing yet" and let a late answer
      // replace it if one ever lands.
      const settled = await Promise.race([
        this._tryWordOnly(sample, generation, key, wordsPromise, { lineRows: rows }),
        delay(NO_MATCH_WAIT_MS).then(() => 'timeout'),
      ]);
      if (settled === true) return;
      // Track may have switched while awaiting NO_MATCH_WAIT_MS or word-only:
      // never write a negative or blank out the newly-switched song's lyrics.
      if (!this._stillRelevant(sample, generation)) return;
      if (this.manualKeys.has(key)) return;
      // No lyric at all - but that is not the same as "we could not find one".
      // If the catalogue flagged the recording instrumental, or the release is
      // an instrumental edition, say so instead of implying the lookup failed.
      const instrumental = looksInstrumental(sample, rows);
      // A word round we stopped waiting for is not evidence that the recording
      // has no lyric, so it does not earn the "未找到匹配的歌词" line - which
      // reads as "we looked and it does not exist". 暂无歌词 says only what is
      // true at this moment.
      const reason = instrumental ? 'instrumental' : (settled === 'timeout' ? 'empty' : 'no-match');
      if (settled !== 'timeout') {
        this.cache.setNegative(key, reason);
        this._rememberIdentity(identity, sample, 'negative', { reason });
      }
      this._none(sample, reason);
      return;
    }
    const payload = {
      source: best.candidate.source || 'lrclib',
      lrclibId: best.candidate.id,
      trackName: best.candidate.trackName,
      artistName: best.candidate.artistName,
      syncedLyrics: best.candidate.syncedLyrics,
      // Carried only when the candidate has one, so a source that ships no
      // translation produces the exact payload shape it always did.
      ...(best.candidate.translation ? { translation: best.candidate.translation } : {}),
    };
    // A canned note or a couple of lines for a full-length recording is not a
    // lyric (EA7-Shake a leg: netease answered its 纯音乐 placeholder, it was
    // accepted as the match, and that blocked the word-only path forever while
    // kugou held real candidates). The word providers were asked in parallel
    // with the line search - their answer gets first claim on the song. If
    // they have nothing either, the thin payload still shows (an instrumental
    // SHOULD say 纯音乐 rather than a false 无歌词), flagged so the panel can
    // label it as the placeholder it is.
    const thin = this._weakLinePayload(sample, payload);
    if (thin) {
      this.log('thin line match:', sample.title, payload.source, `(${thin})`);
      this._diag('word', { stage: 'thin', title: sample.title, reason: thin, source: payload.source });
      if (thin === 'placeholder') {
        payload.placeholder = true;
        // Do NOT write the placeholder to cache/identityResults before the word
        // round settles: caching early caused reconcile() to pick up the canned
        // "纯音乐" note mid-lookup and launch a duplicate word upgrade against it.
        const settling = this._tryWordOnly(sample, generation, key, wordsPromise, { strict: true, lineRows: rows });
        settling.then((adopted) => {
          if (adopted || !this._stillRelevant(sample, generation) || this.manualKeys.has(key)) return;
          this.cache.setPositive(key, payload);
          this._rememberIdentity(identity, sample, 'positive', { payload });
          this._emit(sample, payload);
        }).catch(() => {});
        return;
      }
      this.cache.setPositive(key, payload);
      this._rememberIdentity(identity, sample, 'positive', { payload });
      const settling = this._tryWordOnly(sample, generation, key, wordsPromise, { strict: false, lineRows: rows });
      // On screen NOW. This used to await the word round first, so a slow
      // provider meant up to seven seconds of nothing while a usable answer sat
      // in hand: Wisdom reached first paint at 7.8s, 7.0s of which was this
      // await, and August at 6.1s. A placeholder that a real chart replaces two
      // seconds later is better than a blank screen for seven.
      this._emit(sample, payload);
      // The word providers still get their claim on the song: if one holds a
      // real chart, adopting it emits a second verdict that replaces this one.
      settling.catch(() => {});
      return;
    }
    this.cache.setPositive(key, payload);
    this._rememberIdentity(identity, sample, 'positive', { payload });
    this._emit(sample, payload);
    // Deliberately not awaited: the line-level lyric is on screen now, and the
    // word-level one only sharpens the fill when it arrives. The lookup itself
    // was already started above, in parallel with the line search.
    void this._upgradeWordLyrics(sample, payload, generation, wordsPromise, rows);
  }

  // Returns why a line-level match is too thin to end the search on, or null
  // for a real lyric: "placeholder" when every line is a canned instrumental
  // note, "sparse" when a full-length recording "matched" only a line or two.
  // The lines are parsed exactly the way _emit will parse them, so what is
  // judged here is what would actually reach the screen.
  _weakLinePayload(sample, payload) {
    const lines = stripCredits(dedupSecondPass(parseLrc(payload.syncedLyrics)));
    if (!lines.length) return null;
    if (lines.length <= 3 && lines.every((l) => PLACEHOLDER_RE.test(l.text || ''))) return 'placeholder';
    const endSec = Number(sample.endTimeSec) || 0;
    if (lines.length <= 1 || (endSec >= 90 && lines.length <= 3)) return 'sparse';
    return null;
  }

  // Asks every word-level provider for this recording and re-emits the same
  // lines with their word timings attached.
  //
  // Two payloads rather than one because the providers are a second round trip:
  // waiting for them inline would delay every lyric by a whole provider search,
  // which is the opposite of what a lyrics overlay should do. The renderer
  // re-derives the active line from the clock on every frame, so the second
  // payload updates the fill in place instead of dragging the view back to the
  // top of the song.
  async _upgradeWordLyrics(sample, payload, generation, wordsPromise = null, lineRows = null) {
    const service = this.wordLyrics;
    if (!service || !payload || payload.placeholder) return;
    // Rows written under the old judging rules are not "already answered": they
    // may be a different edition's timeline, and only a fresh round can tell.
    // A word-only payload is a different shape and counts as settled on its own
    // schema - it has no line-level file to attach to, so re-asking would only
    // re-derive the same adoption.
    const settled = payload.wordOnly
      ? payload.wordSchema === WORD_ONLY_SCHEMA
      : payload.wordSchema === WORD_ENRICH_SCHEMA;
    if (Array.isArray(payload.wordCandidates) && payload.wordCandidates.length && settled) return;
    const key = this.cache.keyFor(sample);
    if (this.wordMisses.has(key)) return;

    const result = wordsPromise || this._wordLookup(sample, key);
    // Hand the round's gate the lines THIS payload will show, synchronously
    // before the first await: a provider answer can only be processed in a
    // later task, so the gate never judges "usable?" against an empty state
    // when a line-level payload already exists. This is what keeps the gate's
    // early return and _applyWordLyrics' real adoption on one decision - both
    // pair against the same lines, derived the same way _emit derives them.
    // (Rounds that have no payload yet - the word-only attempts - keep their
    // gate unfed and fall through to their wordOnly/keep-waiting behaviour.)
    const roundGate = this.wordGates.get(key);
    if (roundGate) roundGate.setLines(stripCredits(dedupSecondPass(parseLrc(payload.syncedLyrics))));
    const { rows: found, failed, elapsedMs, statuses, truncated } = await result;
    // Checked AFTER the await, not before it: the caller's payload is a
    // snapshot taken when ITS resolve began, so sibling resolves of the same
    // recording each hold their own wordless object and all of them would pass
    // a pre-await check together. The first continuation to get here is the one
    // that writes the enrichment; the rest must stop instead of pushing a
    // byte-identical payload at the overlay again.
    if (this._cachedHasWords(key)) return;
    // The same race as in _resolve: a hand-picked lyric owns this key, and the
    // payload held here is a snapshot of the resolve that ran BEFORE the user
    // chose. Enriching it and emitting would put the rejected words back.
    if (this.manualKeys.has(key)) return;
    this._diag('word', { stage: 'answer', title: sample.title, sources: found.map((r) => r.source), ms: elapsedMs, statuses: statuses || [] });
    if (!found.length) {
      // A provider that errored or timed out says nothing about the catalogue;
      // retrying once is how a transient hiccup at song start stops costing the
      // user the whole song's karaoke. Only a clean "nobody has it" is final.
      // Only truncation - a source still in flight - is transient here. A round
      // in which every source answered (even by throwing) is decided, so it
      // keeps the original "remember after the second failure" behaviour and a
      // broken network still cannot become endless background traffic.
      // Before any of that: a clean empty round may still be a QUERY problem
      // (the reported title/artist is not how the providers index this
      // recording), so the fallback round gets its chance first. It reports
      // its own miss when it also comes up empty.
      if (failed) {
        const altStarted = this._retryWordWithAlternates(sample, payload, generation, key, { answered: false, lineRows });
        if (!altStarted) this._retryWordLater(sample, payload, generation, key, truncated);
      } else if (!this._retryWordWithAlternates(sample, payload, generation, key, { answered: false, lineRows })) this._rememberWordMiss(key);
      return;
    }
    // The track changed while the providers were answering: the answers belong
    // to a recording that is no longer playing, so they are dropped rather than
    // written to the cache under the new track's key.
    if (!this._stillRelevant(sample, generation)) {
      this._diag('word', { stage: 'stale', title: sample.title, rows: found.length, gen: generation });
      return;
    }

    const enriched = { ...payload, wordCandidates: found, wordSchema: WORD_ENRICH_SCHEMA };
    if (truncated) {
      // The grace window cut this round short, so `found` may be missing the
      // provider that would have paired. Ask the screen first - _emit returns
      // what it actually applied - and only let these rows become this key's
      // final answer when they really paired. Re-running _applyWordLyrics to
      // learn the same thing would emit its adopt/no-pair diag events twice, so
      // the return value is the single source of truth.
      const applied = this._emit(sample, enriched);
      const paired = !!(applied && applied.wordSource);
      if (paired) {
        this.cache.setPositive(key, enriched);
        this._rememberIdentity(canonicalTrackId(sample), sample, 'positive', { payload: enriched });
      } else {
        // Nothing paired AND the round was incomplete: caching these rows would
        // make _cachedHasWords() true, which short-circuits every later resolve
        // (and even the forced retry), and the recording would keep no karaoke
        // for the whole cache TTL. Leave the key uncached and probe once more
        // with a full round. The ORIGINAL payload is passed - not `enriched` -
        // or the guard at the top of this method would early-return the retry.
        this._retryWordLater(sample, payload, generation, key, true);
      }
      this.log('word lyrics:', sample.title, found.map((row) => row.source).join(', '), `${elapsedMs}ms`);
      return;
    }
    // Rows that arrive but do not pair are still this key's answer from these
    // providers, so they are cached exactly as before - the replay must not
    // re-ask for them. What is new is what happens next: these rows describe the
    // TITLE, not the recording, whenever every one of them failed the text gate.
    // 忘不掉的你 is the live case - the reported artist is "h3R3" while kugou
    // indexes that track under "h3R3刘清云", so the round returned three other
    // songs with the same title and none of them could attach. Caching that as
    // final pins the recording to a wordless lyric for the cache's whole TTL, so
    // the fallback spellings get their round first (see _retryWordWithAlternates).
    const applied = this._emit(sample, enriched);
    const paired = !!(applied && applied.wordSource);
    this.cache.setPositive(key, enriched);
    // The identity answer must become the enriched one, or every later reuse
    // of it (cache misses on another variant's key, reconciles) re-served the
    // wordless base, re-asked every provider and reloaded the screen twice.
    this._rememberIdentity(canonicalTrackId(sample), sample, 'positive', { payload: enriched });
    this.log('word lyrics:', sample.title, found.map((row) => row.source).join(', '), `${elapsedMs}ms`);
    if (!paired) {
      if (!this._retryWordWithAlternates(sample, payload, generation, key, { answered: true, lineRows })) {
        this._rememberWordMiss(key);
      }
    }
  }

  // Second (and last) word-level attempt with the recording spelled the way the
  // providers index it.
  //
  // Two live recordings needed this, and they failed for opposite halves of the
  // same reason - a reported name that is not a searchable name:
  //
  //   给你呀（又名：for ya）/ 蒋小呢 - the alias decoration is inside the
  //     title, so searching with it returns five covers whose titles match the
  //     alias text while the original (indexed as the bare "给你呀") is absent.
  //   忘不掉的你 / h3R3 - kugou holds the real word timeline under the
  //     performer's full name "h3R3刘清云" and answers the bare artist name with
  //     three unrelated songs that share the title.
  //
  // The alternate spelling comes from the LINE-level search, which already knows
  // it (lrclib returns "h3R3 刘清云" for the same recording). It is harvested
  // here instead of being stored in the payload because a cached payload was
  // written before this code existed and still has to self-heal.
  //
  // Returns true when a round was started; the round records its own miss when
  // it fails, so a caller that gets true must not record one itself.
  //
  // `answered` says whether the round that failed had actually returned rows.
  // Rows with nothing usable in them are evidence that the NAME was the problem
  // (the providers hold timelines for this title); an empty round is only
  // evidence of that when the reported title carried annotation parentheses the
  // providers do not index - otherwise the next round would search with the very
  // same words and spend a whole provider round to learn nothing.
  // The alternate spellings used to run one after another: the first had to
  // finish (or time out) before the second was even sent, so a recording whose
  // real spelling was the SECOND one paid for both rounds. Field case
  // 2026-11-04 (Whatever Happens — Lenis): alternate #1 answered at 08:16:21.8,
  // #2 at 08:16:24.0, lyric on screen at +16.4s.
  //
  // They are alternatives for the same recording, not a ranking, so they are
  // sent together and the first one that passes the caller's gate wins. The
  // others keep running - their provider rounds are already paid for - but can
  // no longer emit: `done` closes the door the moment one is accepted.
  _raceAlternates(sample, queries, accept, diagExtra = {}) {
    return new Promise((resolve) => {
      if (!queries.length) {
        resolve(null);
        return;
      }
      let pending = queries.length;
      let done = false;
      for (const query of queries) {
        this._askWordLyrics(sample, null, query).then((answer) => {
          const rows = (answer && answer.rows) || [];
          this._diag('word', {
            stage: 'answer-alt',
            title: sample.title,
            query: `${query.title} | ${query.artist || '(any)'}`,
            rows: rows.length,
            ...diagExtra,
          });
          if (!done && rows.length) {
            const hit = accept(rows, query);
            if (hit) {
              done = true;
              resolve({ query, rows, hit });
              return;
            }
          }
          pending -= 1;
          if (pending === 0) resolve(null);
        }).catch(() => {
          pending -= 1;
          if (pending === 0) resolve(null);
        });
      }
    });
  }

  _retryWordWithAlternates(sample, payload, generation, key, { answered = true, lineRows = null } = {}) {
    if (!this.wordLyrics) return false;
    if (this.wordAlternates.has(key)) return false;
    if (!answered) {
      const raw = String(sample.title == null ? '' : sample.title).trim();
      if (bareSearchTitle(sample.title) === raw) return false;
    }
    this._rememberBounded(this.wordAlternates, key);
    const before = this._alternateWordQueries(sample, lineRows);
    void (async () => {
      const queries = await before;
      // No usability gate on the round: it exists because the fast answer was
      // unusable, so each query must wait for every provider before concluding.
      const won = await this._raceAlternates(sample, queries, (rows) => {
        if (!this._stillRelevant(sample, generation)) return null;
        const enriched = { ...payload, wordCandidates: rows, wordSchema: WORD_ENRICH_SCHEMA };
        // Judged before emitting: an attempt with no usable word rows must not
        // repaint the line-level lyric on its way to being rejected.
        const preview = this._applyWordLyrics(
          stripCredits(dedupSecondPass(parseLrc(payload.syncedLyrics))), enriched, sample);
        return preview && preview.wordSource ? enriched : null;
      });
      if (won) {
        if (!this._stillRelevant(sample, generation) || this.manualKeys.has(key)) return;
        this._emit(sample, won.hit);
        this.cache.setPositive(key, won.hit);
        this._rememberIdentity(canonicalTrackId(sample), sample, 'positive', { payload: won.hit });
        this.log('word lyrics (alt query):', sample.title, `${won.query.title} | ${won.query.artist || '(any)'}`, won.rows.map((r) => r.source).join(', '));
        return;
      }
      if (!this._stillRelevant(sample, generation)) return;
      // Rounds that found nothing are only remembered as misses when the FIRST
      // round had nothing either. A first round that DID answer with rows leaves
      // them in the cache, and that cached payload is what stops the next replay
      // from asking - recording a miss on top would only add state the caller
      // never asked for (and would outlive the payload it describes).
      if (!answered) this._rememberWordMiss(key);
    })().catch(() => {});
    return true;
  }

  // The fallback queries for one recording, most specific first. Capped at
  // WORD_ALT_QUERY_LIMIT: each one is a full search across every word provider.
  _alternateWordQueries(sample, prefetchedRows = null) {
    return (async () => {
      const durationSec = trustedDurationSec(sample);
      const raw = String(sample.title == null ? '' : sample.title).trim();
      const bare = bareSearchTitle(sample.title);
      const wantArtist = normArtist(sample.artist || '');
      const out = [];
      const seen = new Set();
      const push = (title, artist) => {
        if (!title || out.length >= WORD_ALT_QUERY_LIMIT) return;
        const id = `${title}|${normArtist(artist || '')}`;
        if (seen.has(id)) return;
        seen.add(id);
        out.push({ title, artist: artist || '', durationSec });
      };
      // 1. If the title carried annotation parentheses, try the bare title with
      //    the reported artist FIRST - that directly fixes tracks like
      //    "ANGEL（Hl Original Music）" without waiting on a fresh line search.
      if (bare && bare !== raw) push(bare, sample.artist);
      // 2. How the line-level search spells the performer. Reuse rows already
      //    fetched in _resolveInner whenever provided to avoid a duplicate search.
      let rows = Array.isArray(prefetchedRows) ? prefetchedRows : null;
      if (rows === null) {
        try {
          if (this.client && typeof this.client.search === 'function') {
            rows = await this.client.search({ title: sample.title, artist: sample.artist, durationSec: trustedDurationSec(sample) });
          }
        } catch {
          rows = [];
        }
      }
      for (const row of Array.isArray(rows) ? rows : []) {
        const artist = row && row.artistName;
        if (!artist) continue;
        if (normArtist(artist) === wantArtist) continue;
        push(bare, artist);
      }
      // 3. Fallback to bare title + reported artist if not added yet.
      push(bare, sample.artist);
      return out;
    })();
  }

  // Judges every provider's word timeline on its own and returns the best one
  // that can stand alone as a lyric, for recordings the line-level sources
  // have never heard of. The gates mirror what a line-level match would have
  // passed: the timeline must span something like the recording's length, and
  // the row must plausibly belong to this recording.
  _adoptWordOnly(sample, rows, { strict = false } = {}) {
    const wantTitle = normTitle(sample.title || '');
    const wantArtist = normArtist(sample.artist || '');
    // Same floor as the line-level match: a bogus duration rejects every
    // identity-pinned row (|hit - end| would exceed any tolerance) and skips
    // the timeline-span gates, both wrong directions at once.
    const endSec = trustedDurationSec(sample);
    // The script the recording's own title is written in (undefined = no
    // signal). Timelines written in the other script are collected as last
    // resorts only - see cjkDominant above.
    const sampleCjk = cjkDominant(sample.title || '');
    const cands = [];
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      const row = rows[rowIndex];
      if (!row || typeof row.text !== 'string') continue;
      const parsed = stripCredits(dedupSecondPass(parseWordLyric(row.text)));
      if (parsed.length < 2) continue;
      // Density sanity, and the only check here that survives an untrusted
      // duration. Below PLAUSIBLE_DURATION_SEC endSec collapses to 0 and every
      // timeline gate further down is skipped by design ("unknown duration is
      // not a mismatch"), so an 11-second playback happily adopted a 72-row
      // chart and then had 48 rows' timing invented for it. A chart cannot run
      // faster than ~1.6 lines per second, so a row count the recording cannot
      // physically hold is another recording's chart - or a duration the player
      // mis-reported, in which case flashing 72 lines in 11s is not the better
      // failure either.
      const rawEndSec = Number(sample.endTimeSec) || 0;
      if (rawEndSec > 0 && parsed.length > Math.max(16, rawEndSec * 1.6)) continue;
      const firstT = parsed[0].t;
      const lastT = parsed[parsed.length - 1].t;
      // Identity is judged BEFORE the timeline, because the timeline gates need
      // to know whether this row's own search hit has already pinned the
      // recording. Rows used to be anonymous {source, text}: two concurrent
      // downloads complete in either order, and the neighbour page's lyric
      // won on a text technicality - Gloomsurge's qishui page ships Rolling
      // in the Deep, whose "love" shares one bigram with "gloom" while the
      // real Gloom lyric shares none, so the text gate rejected the right row
      // and adopted the wrong one. Rows now carry the search hit they came
      // from, so the gate asks "does this hit match THIS recording" - the
      // same evidence a line-level candidate must show - and a matching hit
      // cannot be undone by a lyric that never names its own title.
      let textOk;
      let hitPinned = false;
      if (typeof row.trackName === 'string' && row.trackName) {
        // A word chart is bound to one performance: the live krc is not the
        // studio recording's timing. normTitle strips the edition tail, so the
        // similarity below cannot see the difference - check it here, the same
        // way the line-level path does.
        if (!sameEdition(sample.title, row.trackName)) continue;
        const hitTitleSim = diceSimilarity(normTitle(row.trackName), wantTitle);
        const hitArtistSim = wantArtist
          ? artistSimilarity(row.artistName || '', sample.artist || '')
          : 0;
        const hitDuration = Number(row.duration) || 0;
        const hitDurErr = hitDuration > 0 && endSec > 0
          ? Math.abs(hitDuration - endSec)
          : 0;
        // Mirror rankHits' cross-language escape: an artist-exact,
        // duration-pinned hit with a share-nothing title is still this
        // recording (translated titles hand out incomparable text). Only when
        // the titles are actually written in different scripts - two Latin
        // titles are different songs, not each other's translation. See the
        // same guard in match.js; without it every same-length track on a
        // compilation adopted its neighbour's words.
        const hitScript = cjkDominant(row.trackName);
        // Off under `strict` (the line-level answer already claimed this
        // recording is instrumental): the escape accepts an artist+duration
        // match whose titles share nothing, which is how "We Never (若如初见)"
        // — same artist, 1.8s longer, an English song that names 若如初见 only
        // as an alias — became the chart for 若如初见（纯享版）. Overturning a
        // "nothing to sing" claim needs the chart to carry the same title.
        const crossLanguage = !strict && hitTitleSim <= 0.25 && hitArtistSim >= 0.9
          && hitDuration > 0 && hitDurErr <= 3
          && sampleCjk !== undefined && hitScript !== undefined && hitScript !== sampleCjk;
        // Same-title cover gate: when the hit names its artist and that
        // artist is essentially somebody else, an exact title + duration is
        // not evidence - it is the coincidence two unrelated 想你的夜 share.
        // crossLanguage already demands the artist match, so it is immune.
        const artistKnown = typeof row.artistName === 'string' && !!row.artistName;
        const artistMismatch = artistKnown && !crossLanguage
          && hitArtistSim < WORD_ONLY_ARTIST_FLOOR;
        // A short title matched without an artist is not evidence, it is a coin
        // flip. SLICK / 维妮 (2026-11-14): QQ answered with "SLICK (Explicit)"
        // by VictoryQ - same normalized title, 96s against 95.9s, artist field
        // empty - and the 77-line chart was adopted word-only, so the whole
        // song sang at another recording's pace. With the artist named the same
        // row is rejected, which is what makes this a missing-field problem
        // rather than a threshold problem: there is simply nothing left to
        // check when the only remaining signal is a five-letter title.
        const shortTitle = wantTitle.length <= 6 && /^[\x00-\x7f]*$/.test(wantTitle);
        const needsArtist = !artistKnown && shortTitle;
        textOk = !artistMismatch && !needsArtist
          && ((hitTitleSim >= MIN_TITLE_SIM
              && hitDurErr <= WORD_ONLY_HIT_DUR_TOLERANCE)
            || crossLanguage);
        // Pinned by title AND duration, not by title alone: it is the duration
        // that separates this recording's chart from another edition's, which
        // is what the partial-chart rule below trades on.
        hitPinned = !needsArtist && hitDuration > 0 && hitDurErr <= WORD_ONLY_HIT_DUR_TOLERANCE
          && (hitTitleSim >= MIN_TITLE_SIM || crossLanguage);
      } else {
        // Anonymous rows (test stubs, providers that never set the hit):
        // fall back to the old text gate. A 12+ line timeline used to pass
        // on ANY shared bigram - the hole the wrong adoption slipped through.
        // Same short-title rule: with no hit to name the recording, a five
        // letter title appearing somewhere in the body proves nothing.
        let titleSim = 0;
        let artistSim = 0;
        for (const line of parsed) {
          titleSim = Math.max(titleSim, diceSimilarity(normTitle(line.text || ''), wantTitle));
          if (wantArtist) artistSim = Math.max(artistSim, diceSimilarity(normArtist(line.text || ''), wantArtist));
        }
        const shortTitle = wantTitle.length <= 6 && /^[\x00-\x7f]*$/.test(wantTitle);
        textOk = !shortTitle && (titleSim >= WORD_ONLY_TITLE_SIM
          || artistSim >= WORD_ONLY_ARTIST_SIM
          || (parsed.length >= WORD_ONLY_LONG_LINE_COUNT && titleSim > 0));
      }
      if (!textOk) continue;
      // The timeline must plausibly belong to THIS recording's length. Two
      // shapes pass: the last sung word lands near the recording's end, or the
      // timeline starts in the first quarter and runs past the midpoint -
      // several qishui tracks carry long intros AND long instrumental outros
      // (Falling Again: vocals 31s-179s of a 264s recording), so absolute
      // seconds misjudge both ends; fractions of the runtime are the anchor.
      // It must also STOP inside the recording: a longer song's krc passes
      // "coversSong" alone, and sung words cannot outlive the recording.
      const nearEnd = Math.abs(lastT - endSec) <= Math.max(20, endSec * 0.15);
      const coversSong = firstT <= endSec * 0.25 && lastT >= endSec * 0.5;
      const overshoot = endSec > 0 && lastT > endSec + Math.max(20, endSec * 0.15);
      if (endSec > 0 && lastT > 0) {
        if (overshoot) continue;
        if (!nearEnd && !coversSong) {
          // A PARTIAL or LONG-INTRO chart: when the row is already pinned by
          // title + artist + exact duration (hitPinned), allow vocals that
          // start late (e.g., 99s-133s in a 204s Phonk/Slowed track) or stop
          // early instead of dropping real lyrics as "instrumental".
          if (!(hitPinned && firstT < endSec)) continue;
        }
      }
      // Kept, not chosen here: script preference runs after the scan, so a
      // LONGER translated edition (YOASOBI's English "Idol", 92 lines) can no
      // longer beat the shorter original-language timeline (76 Japanese lines)
      // on length alone.
      cands.push({
        lines: parsed,
        rowIndex,
        hitPinned,
        scriptConsistent: cjkDominant(parsed.map((l) => l.text || '').join(' ')) === sampleCjk,
      });
    }
    if (!cands.length) return null;
    // The winner: among timelines in the recording's own script if any exist,
    // else every candidate - a mismatched script still beats no lyric. Within
    // the pool, a pinned timeline from the active player's own catalogue wins
    // (its audio master matches the playhead); otherwise higher priority wins
    // when line counts are comparable.
    const consistent = cands.filter((c) => c.scriptConsistent);
    const pool = consistent.length ? consistent : cands;
    let best = pool[0];
    for (const c of pool.slice(1)) {
      const bestSrc = rows[best.rowIndex].source;
      const candSrc = rows[c.rowIndex].source;
      const bestNative = best.hitPinned && isNativeWordSource(sample, bestSrc);
      const candNative = c.hitPinned && isNativeWordSource(sample, candSrc);
      const ratio = Math.min(c.lines.length, best.lines.length) / Math.max(1, c.lines.length, best.lines.length);
      if (candNative !== bestNative && ratio >= 0.5) {
        if (candNative) best = c;
        continue;
      }
      const bestRank = this._rankOf(bestSrc);
      const candRank = this._rankOf(candSrc);
      if (ratio >= 0.75 && candRank !== bestRank) {
        if (candRank < bestRank) best = c;
      } else if (c.lines.length > best.lines.length || (c.lines.length === best.lines.length && candRank < bestRank)) {
        best = c;
      }
    }
    return {
      lines: best.lines,
      payload: {
        wordOnly: true,
        wordSchema: WORD_ONLY_SCHEMA,
        source: `${rows[best.rowIndex].source}·word-only`,
        wordSource: rows[best.rowIndex].source,
        // Two rows may share one source name - kugou answered a canned
        // 纯音乐 note AND the real 17-line krc for Falling Again, both
        // "kugou-krc". Record which row won so the replay path re-finds
        // THIS row instead of the first one carrying the name: the note
        // used to reach the screen in the real timeline's place.
        wordRowIndex: best.rowIndex,
        trackName: sample.title || '',
        artistName: sample.artist || '',
        wordCandidates: rows,
      },
    };
  }

  // Consumes the in-flight word lookup on the no-match path. Returns true when
  // the caller must stop (a word-only lyric was adopted, or the resolve went
  // stale while the providers answered); false means "still a no-match" and
  // the negative cache write proceeds.
  async _tryWordOnly(sample, generation, key, wordsPromise, { strict = false, lineRows = null } = {}) {
    const service = this.wordLyrics;
    if (!service || !wordsPromise) return false;
    const { rows, failed, elapsedMs, statuses, truncated } = await wordsPromise;
    // The track moved on while the providers answered: neither adopt the
    // answer nor let the caller write a negative for the dead generation.
    if (!this._stillRelevant(sample, generation)) return true;
    // Same sibling race as _upgradeWordLyrics: a concurrent resolve of this
    // recording may have stored the word-only answer while this one awaited the
    // shared lookup. Reporting "stop" keeps the caller from writing a negative
    // over the positive the sibling just cached.
    if (this._cachedHasWords(key)) return true;
    // A hand-picked lyric owns this key. "Stop" rather than "keep looking":
    // returning false here would let the caller write a negative cache entry
    // over the choice the user just made.
    if (this.manualKeys.has(key)) return true;
    // Same visibility as the upgrade path: without this event a word-only
    // rejection (or an empty answer) was indistinguishable from "never asked".
    this._diag('word', { stage: 'answer', title: sample.title, sources: rows.map((r) => r.source), ms: elapsedMs, statuses: statuses || [] });
    // Second chance on the give-up path. `truncated` with no rows means the
    // round ended at the 8s ceiling while at least one provider was still
    // working - not that the catalogue is empty. qishui sits in exactly that
    // state on douyin-native tracks ("Me Manda Foto do Pal": pending at 8002ms,
    // answers a few seconds later), and the answer was being thrown away while
    // the screen stayed blank. There is nothing else to wait for here, so wait
    // once more, longer, and use it if it comes.
    let answered = rows;
    if (!answered.length && truncated) {
      // Second chance, but NOT on the critical path: the verdict has nothing to
      // show either way, so the user should not be held for another 15s before
      // being told so. Ask in the background and adopt if it lands; the negative
      // written by the caller is overwritten by _storeWordOnly if this hits.
      void this._askWordLyrics(sample, null, null, { hardCapMs: WORD_SECOND_CHANCE_MS })
        .then((second) => {
          if (!second || !second.rows.length) return;
          if (!this._stillRelevant(sample, generation)) return;
          const late = this._adoptWordOnly(sample, second.rows, { strict });
          if (!late) return;
          this._diag('word', {
            stage: 'second-chance',
            title: sample.title,
            sources: second.rows.map((r) => r.source),
            ms: second.elapsedMs,
          });
          this._storeWordOnly(sample, late);
        })
        .catch(() => {});
    }
    const adopted = answered.length ? this._adoptWordOnly(sample, answered, { strict }) : null;
    if (adopted) {
      this._storeWordOnly(sample, adopted);
      return true;
    }
    if (answered.length) {
      this._diag('word', { stage: 'reject', title: sample.title, rows: answered.length, strict });
    }
    // As in _upgradeWordLyrics: only an unsettled source makes this round
    // transient. An all-sources-answered round keeps the original miss policy -
    // except that a clean empty/rejected round first gets the fallback spellings
    // (see _retryWordWithAlternates). A douyin-native recording is exactly the
    // case where the reported title is a marketing string the providers do not
    // index, and the word-only path is its only source of lyrics.
    // Decouple alternate-spelling rescue (e.g. stripping "（Hl Original Music）")
    // from single-source failure: a failed/skipped provider must not prevent
    // retrying with the bare title.
    const altStarted = this._retryWordOnlyWithAlternates(sample, generation, key, rows.length > 0, { strict, lineRows });
    if (!altStarted) {
      if (failed) this._retryWordOnlyLater(sample, generation, key, truncated, { strict });
      else this._rememberWordMiss(key);
    }
    return false;
  }

  // The word-only twin of _retryWordWithAlternates: there is no line-level
  // payload to attach to, so the fallback round's rows are judged by
  // _adoptWordOnly and stored outright when one of them passes.
  _retryWordOnlyWithAlternates(sample, generation, key, answered = true, { strict = false, lineRows = null } = {}) {
    if (!this.wordLyrics) return false;
    if (this.wordAlternates.has(key)) return false;
    if (!answered) {
      const raw = String(sample.title == null ? '' : sample.title).trim();
      if (bareSearchTitle(sample.title) === raw) return false;
    }
    this._rememberBounded(this.wordAlternates, key);
    const before = this._alternateWordQueries(sample, lineRows);
    void (async () => {
      const queries = await before;
      const won = await this._raceAlternates(sample, queries, (rows) => {
        if (!this._stillRelevant(sample, generation)) return null;
        return this._adoptWordOnly(sample, rows, { strict }) || null;
      }, { wordOnly: true });
      if (won) {
        if (!this._stillRelevant(sample, generation)) return;
        this.log('word-only lyrics (alt query):', sample.title, `${won.query.title} | ${won.query.artist || '(any)'}`);
        this._storeWordOnly(sample, won.hit);
        return;
      }
      if (!this._stillRelevant(sample, generation)) return;
      // Same policy as _retryWordWithAlternates: only a primary round that
      // answered nothing is worth remembering as a miss. When it did answer, the
      // caller's own negative cache write is what keeps the next resolve quiet.
      if (!answered) this._rememberWordMiss(key);
    })().catch(() => {});
    return true;
  }

  _storeWordOnly(sample, adopted) {
    const key = this.cache.keyFor(sample);
    // A retry timer can fire long after the user picked something else; the
    // adopted answer must not land then. See _rememberManualKey.
    if (this.manualKeys.has(key)) return;
    this.cache.setPositive(key, adopted.payload);
    // The identity answer must become the word-only one, or every later
    // variant of the same recording re-serves the negative and re-asks every
    // provider (same lesson as the enriched payload in _upgradeWordLyrics).
    this._rememberIdentity(canonicalTrackId(sample), sample, 'positive', { payload: adopted.payload });
    this.log('word-only lyrics:', adopted.payload.wordSource, `${adopted.lines.length} lines`);
    this._diag('word', { stage: 'word-only', source: adopted.payload.wordSource, lines: adopted.lines.length });
    this._emit(sample, adopted.payload);
  }

  // `transient` says the round that got here was cut short (a provider still in
  // flight) or threw - neither says anything about the catalogue. A second
  // transient failure must therefore NOT be remembered as "no word lyrics"; the
  // retry budget is simply spent and the next natural resolve asks again.
  _retryWordOnlyLater(sample, generation, key, transient = false, { strict = false } = {}) {
    if (this.wordRetryTimers.has(key)) return;
    if (this.wordRetried.has(key)) {
      if (!transient) this._rememberWordMiss(key);
      return;
    }
    this._rememberBounded(this.wordRetried, key);
    const timer = setTimeout(() => {
      this.wordRetryTimers.delete(key);
      if (!this._stillRelevant(sample, generation)) return;
      void (async () => {
        // Fresh round, fresh word-only gate: the retry must be judged by the
        // same adoption the first attempt would have been.
        const { rows, truncated } = await this._wordLookup(sample, key, this._wordGate(sample, { wordOnly: true }));
        // Re-check relevance after the async lookup: a track switch during the
        // lookup must never emit the previous song's lyrics onto the overlay.
        if (!this._stillRelevant(sample, generation)) return;
        const adopted = rows.length ? this._adoptWordOnly(sample, rows, { strict }) : null;
        if (adopted) this._storeWordOnly(sample, adopted);
        // A truncated round may still have left an adoptable row in flight, so
        // it can never be the final word on the recording.
        else if (!truncated) this._rememberWordMiss(this.cache.keyFor(sample));
      })().catch(() => {});
    }, this.wordRetryMs);
    if (typeof timer.unref === 'function') timer.unref();
    this.wordRetryTimers.set(key, timer);
  }

  // Single-flight for the word-level leg, keyed like the line search.
  //
  // A track change polls the orchestrator several times before the line search
  // answers (Streets: generations 258-261 inside 7.4s, umbrella: 15-18 inside
  // 8s), and every one of those resolves started its OWN word lookup at the old
  // call site. Four parallel rounds came back with four different candidate
  // sets - the providers answer at different speeds, so on one round qishui
  // replied and on the next it timed out and qq won - and each round then
  // adopted its own row independently, wrote the cache, and pushed a payload
  // to the overlay. That is why umbrella visibly flipped between a 67-line
  // qishui lyric and a 57-line qq one 5ms apart, and why four "word lyrics:"
  // lines landed for a single Street resolve.
  //
  // The line search has had this guard from the start (this.inflight); the
  // word leg, added later, simply never got one. Sharing one promise means one
  // provider round, one adopted row, one payload - the later siblings await the
  // same answer and re-derive the same result from it.
  _wordLookup(sample, key, gate = null) {
    let pending = this.wordInflight.get(key);
    if (!pending) {
      // The first caller owns the round's gate. A joiner that arrives with its
      // own gate drops it: two predicates judging one round would let the
      // second one close the window on answers the first was still waiting
      // for. Lines set later through _upgradeWordLyrics land on THIS gate via
      // the wordGates map, so every joiner still influences the same round.
      const roundGate = gate || this._wordGate(sample);
      this.wordGates.set(key, roundGate);
      pending = this._askWordLyrics(sample, roundGate);
      // Dropped once it settles so a deliberate retry (_retryWordLater,
      // _retryWordOnlyLater) still gets a fresh round; the outcome itself is
      // remembered through the payload cache and wordMisses, not here.
      const settle = () => {
        if (this.wordInflight.get(key) === pending) this.wordInflight.delete(key);
        if (this.wordGates.get(key) === roundGate) this.wordGates.delete(key);
      };
      pending.then(settle, settle);
      this.wordInflight.set(key, pending);
    }
    return pending;
  }

  // True when the cache already holds a word-enriched payload for this key, so
  // a sibling resolve that started before that write can stop instead of
  // repeating it. Tolerant of the stub caches the unit tests inject.
  _cachedHasWords(key) {
    if (typeof this.cache.get !== 'function') return false;
    let hit = null;
    try {
      hit = this.cache.get(key);
    } catch {
      return false;
    }
    if (!hit || hit.kind !== 'positive' || !hit.entry || !hit.entry.payload) return false;
    const payload = hit.entry.payload;
    // A word-only payload written before the rows carried their hit identity is
    // deliberately invalid - _resolve drops it and re-asks the providers (see
    // the schema guard there). It must not count as "already answered" here
    // either, or the fresh adoption that follows would be suppressed and the
    // screen would stay blank on exactly the recordings that need the re-ask.
    // A word-only payload's rows ARE the lyric, so it answers to its own schema
    // and never to the enrichment one (the two share the payload's `wordSchema`
    // key, which is why the two constants must stay distinct numbers).
    if (payload.wordOnly) {
      return payload.wordSchema === WORD_ONLY_SCHEMA
        && Array.isArray(payload.wordCandidates) && payload.wordCandidates.length > 0;
    }
    // Line-level rows are only "words already answered" once they were judged by
    // the current rules; see _normalizeCachedWords.
    if (payload.wordSchema !== WORD_ENRICH_SCHEMA) return false;
    return Array.isArray(payload.wordCandidates) && payload.wordCandidates.length > 0;
  }

  // A cached line-level payload whose rows predate the current judging rules is
  // returned WITHOUT them. Two reasons, and the second one is the important one:
  //
  //   1. It reads as wordless, so _upgradeWordLyrics asks the providers again
  //      and the recording gets its karaoke back under the new rules.
  //   2. Rows that were never re-judged must not reach _emit at all. Attaching
  //      them is what put a cover's words on screen for 给你呀; leaving them in
  //      the payload would keep doing it on every replay of a song whose cache
  //      is older than the fix.
  //
  // Reused rather than inlined at the one call site so the manual-pick path and
  // the identity-reuse path cannot drift from it.
  _normalizeCachedWords(payload) {
    if (!payload || !Array.isArray(payload.wordCandidates) || !payload.wordCandidates.length) return payload;
    // Its rows are the lyric itself, judged by _adoptWordOnly's own gates - they
    // are not an attachment to a line-level file and must survive untouched.
    if (payload.wordOnly) return payload;
    if (payload.wordSchema === WORD_ENRICH_SCHEMA) return payload;
    const { wordCandidates, ...rest } = payload;
    return rest;
  }

  // One word-level provider round, never throws. Returns the service's own
  // status object ({ rows, failed, elapsedMs }); a service that predates
  // allWithStatus (tests, stubs) is adapted to the same shape.
  async _askWordLyrics(sample, gate = null, queryOverride = null, { hardCapMs = 0 } = {}) {
    const service = this.wordLyrics;
    // durationSec feeds the providers' ranking window (+/-3s) and their
    // last-resort bound (<=5s): an 8s canvas reading emptied all four word
    // providers for a song all four demonstrably have.
    // queryOverride is the fallback round's spelling of the same recording - see
    // _retryWordWithAlternates; only the search terms differ, never the clock.
    // trackId rides along when the player exposes one (汽水 does, via its queue
    // cache): a numeric id turns the 汽水 round into a direct share-page fetch
    // instead of a text search that cannot find uploads.
    const query = queryOverride
      || { title: sample.title, artist: sample.artist, durationSec: trustedDurationSec(sample), trackId: sodaTrackIdOf(sample) };
    try {
      if (typeof service.allWithStatus === 'function') {
        // The gate rides on the query as a whole object ({ isUsable, subscribe
        // }): the service both asks it per answer AND registers its re-judge
        // pass for answers that arrived before the gate's lines did. It treats
        // a thrown or absent predicate as "keep the window open", so a caller
        // that predates gates (stubs, the manual search panel) keeps its
        // pre-gate behaviour.
        return await service.allWithStatus({ ...query, isUsable: gate, ...(hardCapMs ? { hardCapMs } : {}) });
      }
      return { rows: await service.all(query), failed: false, elapsedMs: 0 };
    } catch (err) {
      this.log('word lyrics search failed:', (err && err.message) || String(err));
      this._diag('word', { stage: 'fail', error: (err && err.message) || String(err) });
      return { rows: [], failed: true, elapsedMs: 0 };
    }
  }

  // Schedules a single retry of the word-level lookup for a lookup that failed
  // (as opposed to answered "no"). A second failure is remembered as a miss so
  // a broken network cannot turn into endless background traffic - but only a
  // CLEAN second failure: `transient` marks a round that was cut short (a
  // provider still in flight) or threw, and such a round must never become a
  // remembered miss, or the karaoke would be lost with no further probe.
  _retryWordLater(sample, payload, generation, key, transient = false) {
    if (this.wordRetryTimers.has(key)) return;
    if (this.wordRetried.has(key)) {
      if (!transient) this._rememberWordMiss(key);
      return;
    }
    this._rememberBounded(this.wordRetried, key);
    const timer = setTimeout(() => {
      this.wordRetryTimers.delete(key);
      if (!this._stillRelevant(sample, generation)) return;
      void this._upgradeWordLyrics(sample, payload, generation);
    }, this.wordRetryMs);
    if (typeof timer.unref === 'function') timer.unref();
    this.wordRetryTimers.set(key, timer);
  }

  _rememberBounded(set, key, max = MAX_WORD_MISSES) {
    if (set.size >= max && !set.has(key)) {
      set.delete(set.keys().next().value);
    }
    set.add(key);
  }

  _rememberWordMiss(key) {
    this._rememberBounded(this.wordMisses, key, MAX_WORD_MISSES);
  }

  _emit(sample, payload) {
    // Credits are dropped before anything measures the lines: they are never
    // sung, and their length is what dragged the font down at the start of the
    // song. See stripCredits() for the measurements. They are dropped before the
    // word-level answer is considered too, so the agreement check in
    // attachWordParts() counts real lyric lines and not credit rows.
    const applied = this._applyWordLyrics(stripCredits(dedupSecondPass(parseLrc(payload.syncedLyrics))), payload, sample);
    // Two places an official translation can come from, in priority order: the
    // row that won the word-level pairing, then the line-level candidate itself
    // (NetEase's tv=-1 field). Attached HERE, on the way to the renderer, rather
    // than stored in the payload: the cache then holds exactly what the provider
    // answered, and the pairing tolerance stays tunable without invalidating
    // 30-day entries. attachTranslations only adds `trans` to lines it actually
    // paired, so an unmatched song is byte-identical to before.
    const translation = applied.translation || payload.translation;
    const lines = pairInlineTranslations(
      translation
        ? attachTranslations(applied.lines, translation, { toleranceSec: TRANSLATION_TOLERANCE_SEC })
        : applied.lines,
    );
    lines.sort((a, b) => a.t - b.t);
    if (!lines.length) {
      this.cache.setNegative(this.cache.keyFor(sample), 'empty');
      this._none(sample, 'empty');
      return applied;
    }
    this.lastNone = null;
    this.lastNoneId = '';
    // The identity travels with the payload. The renderer cannot recompute it:
    // `title`/`artist` here are the names the *matched* lyric carries, which are
    // not the names the sample reported whenever the match normalised them. One
    // stamp from the side that made the decision is what lets the renderer tell
    // "the words on screen are for the recording being played" from "they are
    // not" - see reconcile().
    const id = canonicalTrackId(sample);
    this.lastLyrics = {
      id,
      lines,
      title: payload.trackName || sample.title,
      artist: payload.artistName || sample.artist,
      source: applied.source || payload.source || 'lrclib',
      // _applyWordLyrics computed these all along, but they never travelled
      // with the payload - the sources panel read an always-empty field and
      // permanently reported "no word source" no matter which provider won.
      wordSource: applied.wordSource || '',
      wordMatched: applied.wordMatched || 0,
      wordOnly: !!(applied.wordOnly || payload.wordOnly),
      placeholder: !!payload.placeholder,
    };
    this.lastLyricsId = id;
    this.onLyrics(this.lastLyrics);
    // Returned so the caller (_upgradeWordLyrics) can tell a real pairing from a
    // near-miss WITHOUT re-running _applyWordLyrics and duplicating its diag
    // events. Every pre-existing caller ignored the value, so this is additive.
    return applied;
  }

  // Re-derives the word-only lines from the stored candidates. The adopted row
  // is recorded by index (_adoptWordOnly), because a provider may answer twice
  // under one source name and a lookup by name picked the canned note over the
  // real timeline (Falling Again showed "纯音乐，请欣赏" instead of its 17
  // lines this way). Payloads cached before the index existed fall back to the
  // longest parsed timeline under the stored name - the same row the adoption
  // gates scored best.
  _parseWordOnlyRow(payload, rows) {
    const index = Number.isInteger(payload.wordRowIndex) ? payload.wordRowIndex : -1;
    const exact = index >= 0 && rows[index] && rows[index].source === payload.wordSource
      ? rows[index]
      : null;
    if (exact && typeof exact.text === 'string') {
      // The ROW travels back with the lines, not just the lines: it is the only
      // thing that knows whether this answer also carried an official
      // translation, and _emit needs that to decide what to attach.
      return { lines: stripCredits(dedupSecondPass(parseWordLyric(exact.text))), row: exact };
    }
    let best = null;
    for (const row of rows) {
      if (!row || row.source !== payload.wordSource || typeof row.text !== 'string') continue;
      const parsed = stripCredits(dedupSecondPass(parseWordLyric(row.text)));
      if (!best || parsed.length > best.lines.length) best = { lines: parsed, row };
    }
    return best || { lines: [], row: null };
  }

  // Scores every provider row against these lines and returns the winner -
  // { matched, lines, source, row } - or null when nothing pairs. This is THE
  // pairing decision, shared by two consumers that must never disagree: the
  // live adoption in _applyWordLyrics (which turns it into the enriched
  // payload) and the round gate's isUsable (which decides whether a provider
  // answer may close the grace window early). Extracted rather than duplicated
  // because "the gate said usable but adoption rejected it" is exactly the
  // Animals-shaped hole this whole round of fixes exists to close.
  _bestPairing(lines, rows) {
    if (!Array.isArray(rows) || !rows.length || !Array.isArray(lines) || !lines.length) return null;
    // Same ordering _applyWordLyrics uses; attachWordParts walks a forward
    // cursor in time order, so the copy is sorted rather than the caller's
    // array (the gate has no right to mutate the payload's lines).
    const sorted = [...lines].sort((a, b) => a.t - b.t);
    let best = null;
    for (const row of rows) {
      if (!row || typeof row.text !== 'string') continue;
      const parsed = parseWordLyric(row.text);
      if (!parsed.length) continue;
      const candidate = sorted.map((line) => ({ ...line }));
      const matched = attachWordParts(candidate, parsed);
      if (matched > 0 && (!best || matched > best.matched
        || (matched === best.matched && this._rankOf(row.source) < this._rankOf(best.source)))) {
        best = { matched, lines: candidate, source: row.source, row };
      }
    }
    return best;
  }

  // Builds the usability gate for one word-level round. The service calls
  // gate.isUsable(rows) every time a provider answers, and only a YES arms the
  // grace window - so an answer nobody can adopt (Streets: six timelines, none
  // pairing) keeps the window open for the provider that holds the usable one
  // instead of cutting it off. Two modes:
  //   line-level (default) - usable means "pairs with the displayed lines".
  //     Until _upgradeWordLyrics feeds the gate those lines the answer is NO:
  //     an unjudgeable answer must not end the round, and unjudged rounds
  //     simply run to everyoneDone - the exact pre-gate, full-wait behaviour
  //     that 1.0 shipped. Early return stays strictly an optimisation on top.
  //   wordOnly - there are no lines to pair against; usable is whatever
  //     _adoptWordOnly would adopt, the same gates the real adoption passes.
  // A predicate that throws is the service's problem to swallow (it reads a
  // throw as "keep waiting"); this factory only has to stay honest.
  _wordGate(sample, { wordOnly = false } = {}) {
    const orchestrator = this;
    const gate = {
      wordOnly: !!wordOnly,
      lines: null,
      listeners: [],
      // The service registers its re-judge pass through this. It fires on
      // setLines: the moment the judgment input exists, every answer that was
      // held back only for lack of it gets a second look (see rejudge in
      // allWithStatus). A subscriber that throws must not break the round.
      subscribe(fn) {
        if (typeof fn === 'function') gate.listeners.push(fn);
      },
      setLines(next) {
        if (!Array.isArray(next) || !next.length) return;
        gate.lines = next;
        for (const fn of gate.listeners) {
          try {
            fn();
          } catch {
            // The service's re-judge pass already swallows predicate errors;
            // this belt-and-braces catch keeps a broken listener from
            // reaching into _upgradeWordLyrics' synchronous path.
          }
        }
      },
      isUsable(rows) {
        if (gate.wordOnly) return !!orchestrator._adoptWordOnly(sample, rows || []);
        if (gate.lines && gate.lines.length) return !!orchestrator._bestPairing(gate.lines, rows || []);
        // No lines yet - the line search has not answered. One round serves
        // both futures: the line-level upgrade AND the word-only attempt
        // (_tryWordOnly reuses it when no line match exists). In that second
        // future "usable" was always _adoptWordOnly's decision, so fall back
        // to it instead of holding the window shut with no lines to judge
        // by. A row that passes these gates but not line-pairing is still
        // handled by the truncated path (emit -> no-pair -> one clean retry),
        // so this fallback can end a round early but can never finalise a
        // loss. Junk (a far-away single line) fails these gates too, so the
        // Animals shape - a fast non-pairing row cutting a slow pairing one -
        // stays closed.
        return !!orchestrator._adoptWordOnly(sample, rows || []);
      },
    };
    return gate;
  }

  // Picks the word-level answer whose timeline agrees with the lines about to be
  // shown, and returns those lines with parts attached.
  //
  // Each stored answer is judged on its own rather than merged with the others:
  // merging two timelines and then pairing them with one forward cursor would
  // let a line pair with the wrong provider's words. attachWordParts() reports
  // how many lines it accepted and rejects an answer outright when too few
  // agree, so a provider that answered for a different recording simply loses -
  // which is the entire point of keeping more than one provider.
  // The winner's name and coverage travel with the result so the sources panel
  // can show the user what was actually used instead of a silent guess.
  // `sample` is optional for test compatibility, but the takeover below needs
  // it: without the recording's identity there is no way to judge whether a
  // word timeline may replace the lines outright, so callers that omit it get
  // exactly the old wordless no-pair behaviour.
  _applyWordLyrics(lines, payload, sample = null) {
    // Sorted here once: the merge pass and the synthesis below both read the
    // next line's start as the window edge, which only means anything in time
    // order. (_emit sorts again; that pass becomes a no-op.)
    lines.sort((a, b) => a.t - b.t);
    const rows = Array.isArray(payload.wordCandidates) ? payload.wordCandidates : [];
    // A word-only payload has no line-level lyric underneath it: the word
    // timeline IS the lyric. This is the replay path (cache hits, reconciles);
    // the live adoption and its gates ran in _adoptWordOnly.
    if (!lines.length && payload.wordOnly && rows.length) {
      const found = this._parseWordOnlyRow(payload, rows);
      const parsed = found.lines;
      parsed.sort((a, b) => a.t - b.t);
      if (parsed.length) {
        const paired = parsed.filter((l) => l.parts && l.parts.length).length;
        const synthesized = synthesizeWordParts(parsed);
        return {
          lines: parsed,
          wordSource: payload.wordSource || '',
          wordMatched: paired + synthesized,
          translation: translationOf(found.row),
        };
      }
    }
    if (!rows.length) return { lines, wordSource: '', wordMatched: 0, translation: '' };
    const best = this._bestPairing(lines, rows);
    // Native-catalogue override: when playing inside 汽水音乐 (or another player
    // with its own word source) and the line-level file came from a different
    // catalogue whose master offset disagrees (e.g. Made For The Game: NetEase/
    // QQ audio is +760ms behind Qishui's audio, so QQ paired only 16/33 lines
    // and left 17 lines synthesised at a 760ms lag), prefer the player's own
    // identity-pinned word timeline directly.
    if (sample && rows.length) {
      const nativeRows = rows.filter((r) => r && isNativeWordSource(sample, r.source));
      if (nativeRows.length && (!best || !isNativeWordSource(sample, best.source) || best.matched / lines.length < 0.82)) {
        const nativeTakeover = this._adoptWordOnly(sample, nativeRows);
        if (nativeTakeover && nativeTakeover.lines.length >= Math.min(lines.length * 0.6, 8)) {
          const parsed = nativeTakeover.lines;
          parsed.sort((a, b) => a.t - b.t);
          const paired = parsed.filter((l) => l.parts && l.parts.length).length;
          const synthesized = synthesizeWordParts(parsed);
          const wonRow = Number.isInteger(nativeTakeover.payload.wordRowIndex)
            ? nativeRows[nativeTakeover.payload.wordRowIndex] || null
            : null;
          this.log('word-level native takeover:', nativeTakeover.payload.wordSource, `${parsed.length} lines`);
          this._diag('word', {
            stage: 'takeover',
            source: nativeTakeover.payload.wordSource,
            lines: parsed.length,
            lineMatched: best ? best.matched : 0,
          });
          return {
            lines: parsed,
            wordSource: nativeTakeover.payload.wordSource,
            wordMatched: paired + synthesized,
            translation: wonRow ? translationOf(wonRow) : '',
            source: nativeTakeover.payload.source,
            wordOnly: true,
          };
        }
      }
    }
    // Coverage floor: a timeline that pairs almost nothing is evidence of a
    // wrong recording, not a sparse one, and adopting it poisons every
    // synthesised line. Reported as no-pair with the numbers attached, so the
    // diag log still shows why the karaoke did not happen.
    if (!best || best.matched / lines.length < WORD_ADOPT_MIN_SHARE) {
      // Every row was parsed and scored, and none of them paired with the lines
      // about to be shown. Without this event the outcome was indistinguishable
      // from "no word candidate at all": Streets (lrclib 32 lines, six word
      // candidates downloaded, 0 paired) left no trace in diag.ndjson, so the
      // panel could report a line-level match with no karaoke and nobody could
      // tell whether the providers had answered. Same reasoning as the reject
      // event in _tryWordOnly - a silent branch is a blind spot.
      this._diag('word', {
        stage: 'no-pair',
        rows: rows.length,
        lines: lines.length,
        matched: best ? best.matched : 0,
        reason: best ? 'coverage' : 'no-pair',
      });
      // Takeover: a line-level match whose word pairing fails the floor means
      // the LINE file and the WORD timelines disagree about this recording.
      // Both observed shapes have the same remedy. The Great Work of Great
      // Works: lrclib's 73 lines carry a ~55s-shifted timeline (first line at
      // 69s) while the QRC providers hold the true 13.96s one - texts agree,
      // clocks do not, so pairing is impossible AND the plain lines would
      // display out of sync anyway. Idol: lrclib's line TEXT itself is
      // corrupted ("相壊す ぐわんぐわんな...") while the QRC text is correct -
      // pairing is impossible and the plain lines are garbage on screen. In
      // both, the identity-gated word timeline (the same gates that let
      // _adoptWordOnly serve recordings with no line-level match at all) is
      // the better lyric: it replaces the broken file instead of decorating
      // it. The identity gate is what keeps this from adopting a neighbour
      // page's timeline, and A2-style anonymous single-line junk rows still
      // fall through to the wordless return below.
      if (sample && rows.length) {
        const takeover = this._adoptWordOnly(sample, rows);
        if (takeover) {
          const parsed = takeover.lines;
          parsed.sort((a, b) => a.t - b.t);
          const paired = parsed.filter((l) => l.parts && l.parts.length).length;
          const synthesized = synthesizeWordParts(parsed);
          const wonRow = Number.isInteger(takeover.payload.wordRowIndex)
            ? rows[takeover.payload.wordRowIndex] || null
            : null;
          this.log('word-level takeover:', takeover.payload.wordSource, `${parsed.length} lines` + (best ? ` (line pairing ${best.matched}/${lines.length})` : ''));
          this._diag('word', {
            stage: 'takeover',
            source: takeover.payload.wordSource,
            lines: parsed.length,
            lineMatched: best ? best.matched : 0,
          });
          return {
            lines: parsed,
            wordSource: takeover.payload.wordSource,
            wordMatched: paired + synthesized,
            translation: wonRow ? translationOf(wonRow) : '',
            // The word timeline IS the lyric now: the sources panel must say
            // so instead of crediting the line-level source whose file was
            // just replaced.
            source: takeover.payload.source,
            wordOnly: true,
          };
        }
      }
      return { lines, wordSource: '', wordMatched: 0, translation: '' };
    }
    // The word timeline was adopted, so the whole song renders word-timed:
    // lines the pairing could not match get an even sweep inside their own
    // screen time instead of falling back to whole-line display. Mixed
    // word-timed and plain lines read as the karaoke breaking down midway.
    const synthesized = synthesizeWordParts(best.lines);
    this.log('word-level fill:', best.source, `${best.matched}/${lines.length} lines` + (synthesized ? ` (+${synthesized} synthesized)` : ''));
    this._diag('word', { stage: 'adopt', source: best.source, matched: best.matched, total: lines.length, synthesized });
    return {
      lines: best.lines,
      wordSource: best.source,
      wordMatched: best.matched + synthesized,
      // The row that won the pairing is also the authority on the translation:
      // a timeline that agreed with the displayed lines is the one whose
      // per-line translation belongs to those same lines. Mixing in another
      // provider's translation would mis-pair the moment its timing differs.
      translation: translationOf(best.row),
    };
  }

  // Lower rank = asked earlier = preferred when two provider timelines match
  // equally well. Unknown or unranked sources sort last; with no rank function
  // (tests) every provider competes purely on coverage.
  _rankOf(source) {
    if (typeof this.providerRank !== 'function') return 0;
    const r = this.providerRank(source);
    return Number.isFinite(r) ? r : Number.POSITIVE_INFINITY;
  }

  _none(sample, reason) {
    const id = canonicalTrackId(sample);
    // A late-losing resolve for the same recording must not blank the lyric
    // that is already on screen. The same song reaches the orchestrator under
    // several cache keys (extension vs SMTC - see identityResults), and the
    // loser's "no-match" used to clear the winner's lyric, after which the two
    // variants flip-flopped for the whole song. A genuine track change carries
    // a different id and clears here exactly as before.
    if (this.lastLyrics && this.lastLyricsId === id) {
      this.log('no-lyrics suppressed:', sample.title, reason, '- lyrics already on screen');
      this._diag('suppress', { title: sample.title, reason });
      return;
    }
    this.lastLyrics = null;
    this.lastLyricsId = '';
    this.lastNone = { id, reason, title: sample.title, artist: sample.artist };
    this.lastNoneId = id;
    this.onNoLyrics(this.lastNone);
  }
}

// The official per-line translation a provider shipped alongside a row, or ''.
// NetEase (yrc and the tv=-1 field) and QQ (decrypted `trans`) are the two that
// publish one; everything else answers nothing here and the bilingual layer
// simply stays hidden.
function translationOf(row) {
  return row && typeof row.translation === 'string' ? row.translation : '';
}


function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
