import crypto from 'node:crypto';

import { artistSimilarity, diceSimilarity, normArtist, normTitle } from './textnorm.js';
import { dedupSecondPass, parseLrc, parseWordLyric, stripCredits } from './lrc.js';

// How many finished searches stay addressable. The panel may list, then adopt
// several rows in a row; keeping the last few result sets is enough for that
// without pinning lyric bodies in memory for a whole session.
const MAX_SEARCHES = 4;
// A generous cap: the panel scrolls, and a search that answered more rows than
// this is a search whose query was too vague to be worth ranking further.
const MAX_ROWS = 60;

// Manual lyric search across every source the app knows.
//
// Two-stage on purpose. search() fans out to the line-level client and to the
// word-level providers, keeps every lyric BODY here in the main process and
// answers the panel with metadata only - listing 40 candidates must cost 40
// short records, not 40 lyrics through IPC. adopt() then names one row by the
// search it came from plus its index, and only that row's body is turned into
// a payload.
//
// The rows are ranked by the same evidence pickBestMatch and rankHits use
// (title/artist similarity, then duration proximity), so the row a user
// expects to be first usually is - and the panel can show the whole field
// instead of a single blind guess.
export class LyricSearch {
  constructor({ client = null, wordLyrics = null, resolveTrackId = null, now = () => Date.now() } = {}) {
    this.client = client;
    this.wordLyrics = wordLyrics;
    this.resolveTrackId = typeof resolveTrackId === 'function' ? resolveTrackId : null;
    this.now = now;
    this.searches = new Map();
  }

  async search(input, { current = null } = {}) {
    const query = normalizeQuery(input);
    const searchId = crypto.randomUUID();
    const hint = currentHint(current);
    if (!query.title) {
      return { searchId, query, current: hint, rows: [], errors: ['empty-query'], error: '请先填写歌名' };
    }
    // The panel may carry a duration hint of its own, for searching a song that
    // is not the one playing. The playing song's own duration, which main passes
    // through `current`, always wins. A hint under 20 seconds is discarded
    // instead of trusted: a per-recording offset is measured in milliseconds, so
    // a caller could hand one over by mistake, and a wrong duration is worse than
    // none - it subtracts from every candidate's score and buries the right row.
    const panelHint = Number(input && input.durationSec) || 0;
    const wantDuration = Number(current && current.endTimeSec) || (panelHint >= 20 ? panelHint : 0);
    const errors = [];

    // Both legs run in parallel: the word providers are the slowest and are
    // also the only source for a douyin-native recording, which is exactly the
    // case a user reaches for the manual search over.
    const legs = [];
    if (this.client && typeof this.client.search === 'function') {
      legs.push(Promise.resolve()
        .then(() => this.client.search({ title: query.title, artist: query.artist, durationSec: wantDuration, isolated: true }))
        .then((list) => ({ kind: 'line', list: list || [] }))
        .catch((err) => {
          errors.push(`line:${(err && err.message) || err}`);
          return { kind: 'line', list: [] };
        }));
    }
    if (this.wordLyrics && typeof this.wordLyrics.allWithStatus === 'function') {
      legs.push(Promise.resolve()
        .then(async () => {
          let trackId = '';
          if (this.resolveTrackId) {
            try {
              trackId = String((await this.resolveTrackId({ title: query.title, artist: query.artist, durationSec: wantDuration })) || '');
            } catch { trackId = ''; }
          }
          return this.wordLyrics.allWithStatus({ title: query.title, artist: query.artist, durationSec: wantDuration, trackId, isolated: true });
        })
        .then((out) => ({ kind: 'word', list: (out && out.rows) || [] }))
        .catch((err) => {
          errors.push(`word:${(err && err.message) || err}`);
          return { kind: 'word', list: [] };
        }));
    }

    const settled = await Promise.all(legs);
    const rows = [];
    const seen = new Set();
    for (const leg of settled) {
      for (const entry of leg.list) {
        const row = leg.kind === 'line' ? lineRow(entry) : wordRow(entry);
        if (!row) continue;
        // The same recording can be answered by both legs (netease serves a
        // line-level sheet and word-level timing from one catalogue). Both
        // stay: they are genuinely different answers, and the panel labels
        // them apart so the user can pick either.
        const dedupe = `${row.kind}|${row.source}|${row.id}|${normTitle(row.trackName)}|${normArtist(row.artistName)}|${Math.round(row.duration)}`;
        if (seen.has(dedupe)) continue;
        seen.add(dedupe);
        rows.push(row);
      }
    }

    const wantTitle = normTitle(query.title);
    const wantArtist = normArtist(query.artist);
    for (const row of rows) {
      row.score = scoreRow(row, { wantTitle, wantArtist, rawArtist: query.artist, wantDuration });
      row.current = matchesCurrent(row, hint);
    }
    rows.sort((a, b) => b.score - a.score || a.source.localeCompare(b.source));
    const capped = rows.slice(0, MAX_ROWS);

    const record = { at: this.now(), query, current: hint, rows: capped, adoptedIndex: -1 };
    this.searches.set(searchId, record);
    while (this.searches.size > MAX_SEARCHES) {
      this.searches.delete(this.searches.keys().next().value);
    }
    // `error` is the first leg failure in a form the panel can print directly;
    // `errors` keeps the full list for a caller that wants to name the leg. It is
    // reported ONLY when the search came back with nothing at all: the panel
    // treats a non-empty `error` as fatal and stops before listing the rows, so a
    // single slow provider must not hide a perfectly good result set from the
    // other legs. Both legs answering returns '', which is falsy, so the panel's
    // `if (res.error)` idiom reads exactly as "no failure".
    return {
      searchId,
      query,
      current: hint,
      rows: listRows(record),
      errors,
      error: capped.length ? '' : (errors[0] || ''),
    };
  }

  // -> { ok, row } where row carries the lyric body, or { ok: false, error }.
  // A search id that was evicted answers 'stale-search' rather than adopting
  // the wrong field's row: the panel re-runs the search and the user picks
  // again, which is the honest failure.
  adopt(searchId, index) {
    const record = this.searches.get(String(searchId || ''));
    if (!record) return { ok: false, error: 'stale-search' };
    const at = Number(index);
    if (!Number.isInteger(at) || at < 0 || at >= record.rows.length) return { ok: false, error: 'no-row' };
    record.adoptedIndex = at;
    return { ok: true, row: record.rows[at], query: record.query, rows: listRows(record) };
  }

  // Re-reads a finished search's metadata, with the adopted marker applied.
  list(searchId) {
    const record = this.searches.get(String(searchId || ''));
    if (!record) return null;
    return { searchId: String(searchId), query: record.query, current: record.current, rows: listRows(record) };
  }
}

// Metadata only: no syncedLyrics, no word text. `score` is dropped too - it is
// an internal ranking number, and a panel that renders it invites the reader to
// argue with an ordering the app cannot explain.
function listRows(record) {
  return record.rows.map((row, index) => ({
    index,
    kind: row.kind,
    source: row.source,
    trackName: row.trackName || '',
    artistName: row.artistName || '',
    albumName: row.albumName || '',
    duration: Math.round(row.duration || 0),
    lineCount: row.lineCount || 0,
    wordCount: row.wordCount || 0,
    preview: row.preview || '',
    wordOnly: row.kind === 'word',
    current: !!row.current,
    adopted: index === record.adoptedIndex,
  }));
}

function previewOf(parsed) {
  for (const line of parsed || []) {
    const text = String(line && line.text || '').replace(/\s+/g, ' ').trim();
    if (text && text.length >= 2) return text.length > 48 ? `${text.slice(0, 48)}…` : text;
  }
  return '';
}

function lineRow(entry) {
  if (!entry || typeof entry.syncedLyrics !== 'string') return null;
  const parsed = stripCredits(dedupSecondPass(parseLrc(entry.syncedLyrics)));
  if (!parsed.length) return null;
  return {
    kind: 'line',
    source: entry.source || 'lrclib',
    id: entry.id != null ? String(entry.id) : '',
    trackName: entry.trackName || '',
    artistName: entry.artistName || '',
    albumName: entry.albumName || '',
    duration: Number(entry.duration) || 0,
    lineCount: parsed.length,
    wordCount: 0,
    preview: previewOf(parsed),
    syncedLyrics: entry.syncedLyrics,
    // A body, not metadata: it must not appear in listRows(). It rides along so
    // a row adopted by hand carries the same bilingual answer it would have got
    // from the automatic path.
    translation: typeof entry.translation === 'string' ? entry.translation : '',
  };
}

function wordRow(entry) {
  if (!entry || typeof entry.text !== 'string') return null;
  const parsed = stripCredits(dedupSecondPass(parseWordLyric(entry.text)));
  if (!parsed.length) return null;
  const withParts = parsed.filter((l) => l.parts && l.parts.length).length;
  return {
    kind: 'word',
    // The provider's own name ("qishui-krc"), so the word-only payload built
    // from this row carries the same source label every other path uses.
    source: entry.source || 'word',
    id: '',
    trackName: entry.trackName || '',
    artistName: entry.artistName || '',
    albumName: '',
    duration: Number(entry.duration) || 0,
    lineCount: parsed.length,
    wordCount: withParts,
    preview: previewOf(parsed),
    // The original provider row, kept whole: it is what the word-only payload
    // stores as its single candidate, and the identity gate in _adoptWordOnly
    // reads trackName/artistName/duration straight off it.
    hit: entry,
  };
}

function scoreRow(row, { wantTitle, wantArtist, rawArtist, wantDuration }) {
  const titleSim = diceSimilarity(normTitle(row.trackName), wantTitle);
  const artistSim = wantArtist ? artistSimilarity(row.artistName, rawArtist || wantArtist) : 0;
  let score = 220 * titleSim + 150 * artistSim;
  const got = Number(row.duration) || 0;
  if (wantDuration > 0 && got > 0) {
    const err = Math.abs(got - wantDuration);
    if (err <= 3) score += 300 - 40 * err;
    else if (err <= 10) score += 120 - 8 * (err - 3);
    else score -= 2 * err;
  }
  // A word timeline breaks ties towards the karaoke answer: identical metadata
  // with per-word timing is strictly more useful than without.
  if (row.kind === 'word') score += 20 * (row.lineCount ? row.wordCount / row.lineCount : 0);
  return score;
}

// The separator the app itself uses to label a song ("Title — Artist").
const SPLIT_RE = /\s+[-\u2013\u2014]\s+/;

function normalizeQuery(input) {
  // The panel's preferred form, and the only one that is never a guess: the
  // playing song's own fields, prefilled into the search box.
  if (input && typeof input === 'object') {
    return { title: String(input.title || '').trim(), artist: String(input.artist || '').trim() };
  }
  const raw = String(input || '').trim().replace(/\s+/g, ' ');
  const sep = raw.match(SPLIT_RE);
  if (sep && sep.index > 0) {
    const left = raw.slice(0, sep.index).trim();
    const right = raw.slice(sep.index + sep[0].length).trim();
    // "PULSE - Slowed" is a title plus an edition suffix, not a title plus an
    // artist. normTitle peels those suffixes, so when what remains after
    // peeling equals the left half, the right half is noise - and passing it as
    // an artist filters out every candidate the providers actually hold under
    // the plain name. A live probe of "PULSE - Slowed" and "PULSE" showed
    // exactly that: the same rows, but the artist form ranked them by a
    // meaningless similarity.
    if (right && normTitle(raw) === normTitle(left)) return { title: left, artist: '' };
    return { title: left, artist: right };
  }
  return { title: raw, artist: '' };
}

// What is on screen right now, so a row that matches it can say so. Kept in
// the search record because it is the state the search was run against.
function currentHint(current) {
  if (!current || !current.title) return null;
  return { source: current.source || '', title: current.title || '', artist: current.artist || '' };
}

function matchesCurrent(row, hint) {
  if (!hint) return false;
  const sameTitle = normTitle(row.trackName) === normTitle(hint.title);
  if (!sameTitle) return false;
  const sources = String(hint.source || '').split('·');
  const base = row.source.split('-')[0];
  return sources.some((s) => s && (s === row.source || s.startsWith(base) || row.source.startsWith(s.split('-')[0])));
}
