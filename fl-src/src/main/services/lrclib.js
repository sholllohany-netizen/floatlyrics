import { createSourceHealth } from './source-health.js';
import { artistSimilarity, bareTitle, foldQuery, normArtist } from './textnorm.js';
import { rankHits } from './wordlyric.js';
// LRCLIB is the primary source. NetEase is started in parallel as a
// secondary provider so an empty or slow primary does not block normal tracks.
const USER_AGENT = 'FloatLyrics/2.5.3 (personal non-commercial desktop lyrics)';
// An exact lookup is an optimisation on top of the search: it may not become
// the slow path when LRCLIB is having a bad minute.
const EXACT_TIMEOUT_MS = 1200;
// An exact miss is sticky in practice: the same recording measured the same way
// will miss again. Ten minutes keeps the retry cheap without hiding a record
// that appears in the meantime.
const EXACT_MISS_TTL_MS = 10 * 60 * 1000;
// A decoration-stripped retry is a rescue, not a routine: past this point the
// round has already spent the user's patience.
const BARE_RETRY_BUDGET_MS = 4000;
// How long an in-flight exact lookup may still land after the searches answered
// before we stop preferring it.
const EXACT_TAIL_MS = 250;
const NEVER = new Promise(() => {});
// NetEase can return a same-title cover first. Give LRCLIB a short chance to
// answer in that case, but never hold a good LRCLIB match for a whole second.
const LRCLIB_AFTER_NETEASE_GRACE_MS = 1200;

class NeteaseFallback {
  constructor({ fetchImpl = globalThis.fetch, timeoutMs = 7000, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.sleep = sleep;
    this.lastRequestAt = 0;
  }

  async search({ title, artist, durationSec = 0, signal = null }) {
    if (!title) return [];
    await this._pace(signal);
    const query = [title, artist].filter(Boolean).join(' ');
    const search = await this._json(`https://music.163.com/api/cloudsearch/pc?type=1&limit=8&offset=0&s=${encodeURIComponent(query)}`, signal);
    const songs = Array.isArray(search?.result?.songs) ? search.result.songs : [];
    if (!songs.length) return [];
    // Rank search hits before fetching /api/song/lyric so we pull the top 2
    // best-matching tracks instead of blindly pacing through 5 random results.
    const mapped = songs.map((song) => ({
      trackName: song?.name || '',
      artistName: Array.isArray(song?.ar) ? song.ar.map((a) => a?.name).filter(Boolean).join(', ') : '',
      duration: Number(song?.dt) > 0 ? Number(song.dt) / 1000 : 0,
      song,
    }));
    const ranked = rankHits({ title, artist, durationSec }, mapped);
    const picks = ranked.length ? ranked.slice(0, 2).map((h) => h.song) : songs.slice(0, 2);
    const candidates = await Promise.all(picks.map(async (song) => {
      const id = Number(song?.id);
      if (!Number.isFinite(id)) return null;
      try {
        await this._pace(signal);
        const lyric = await this._json(`https://music.163.com/api/song/lyric?id=${id}&lv=-1&kv=-1&tv=-1`, signal);
        const syncedLyrics = typeof lyric?.lrc?.lyric === 'string' ? lyric.lrc.lyric : '';
        if (!syncedLyrics) return null;
        // The same response carries the official translation, and tv=-1 is
        // already asked for it: dropping it here is what left the bilingual
        // feature dead for every line-level NetEase match. It travels on the
        // candidate and is attached to the lines at emit time.
        const translation = typeof lyric?.tlyric?.lyric === 'string' ? lyric.tlyric.lyric : '';
        const artists = Array.isArray(song.ar) ? song.ar.map((a) => a?.name).filter(Boolean) : [];
        return { id: `netease:${id}`, trackName: song.name || title, artistName: artists.join(', '), albumName: song.al?.name || '', duration: Number(song.dt) > 0 ? Number(song.dt) / 1000 : 0, syncedLyrics, ...(translation ? { translation } : {}), source: 'netease' };
      } catch (err) {
        if (signal && signal.aborted) throw err;
        return null;
      }
    }));
    return candidates.filter(Boolean);
  }

  async _pace(signal) {
    const now = Date.now();
    const scheduled = Math.max(now, this.lastRequestAt + 100);
    this.lastRequestAt = scheduled;
    const wait = scheduled - now;
    if (wait > 0) await this.sleep(wait);
    if (signal && signal.aborted) throw Object.assign(new Error('NetEase cancelled'), { name: 'AbortError' });
  }

  async _json(url, roundSignal) {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const signal = roundSignal ? AbortSignal.any([timeout, roundSignal]) : timeout;
    const res = await this.fetchImpl(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal });
    if (!res.ok) throw new Error(`NetEase ${res.status}`);
    return res.json();
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hasSyncedRows(rows) {
  return Array.isArray(rows) && rows.some((row) => row && row.syncedLyrics);
}

// A synced row from the WRONG artist must not end the search.
//
// Measured 2026-11-03 (Mojito / 周杰倫 from YouTube Music): netease answered in
// ~2s with covers only - "Mojito (Live) 孙焱彬", "Mojito (钢琴版) 纪钧瀚" - and
// because any synced row used to count as an answer, the lookup returned those
// and threw away LRCLIB's 20 rows including the 185s original, which was still
// in flight. The 420ms grace was shorter than LRCLIB's own response time.
function hasUsableRows(rows, artist) {
  if (!Array.isArray(rows) || !rows.length) return false;
  const want = normArtist(artist || '');
  return rows.some((row) => {
    if (!row || !row.syncedLyrics) return false;
    if (!want) return true;
    const got = normArtist(row.artistName || '');
    if (!got) return true;
    return artistSimilarity(row.artistName || '', artist || '') >= 0.5;
  });
}

function mergeRows(...rowLists) {
  const rows = [];
  const seen = new Set();
  for (const list of rowLists) {
    for (const row of list || []) {
      const key = row && (row.id || `${row.trackName}|${row.artistName}|${row.duration}`);
      if (key && !seen.has(key)) {
        seen.add(key);
        rows.push(row);
      }
    }
  }
  return rows;
}

function mergeResults(results) {
  let error = null;
  for (const result of results) if (result?.error && !error) error = result.error;
  return { rows: mergeRows(...results.map((result) => result?.rows)), error };
}

export class LrclibClient {
  constructor({ baseUrl = 'https://lrclib.net', fetchImpl = globalThis.fetch, timeoutMs = 4500, lrclibTimeoutMs = 1600, minIntervalMs = 250, retryDelayMs = 400, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), fallback = new NeteaseFallback({ fetchImpl, timeoutMs, sleep }), health = null } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    // LRCLIB answers in 260-370ms from this machine (measured 2026-11-04, on
    // both /api/get and /api/search). Sharing the fallback's 4.5s ceiling meant
    // one slow LRCLIB response held the whole first paint for four seconds; its
    // own ceiling stays short, netease keeps the long one.
    this.lrclibTimeoutMs = lrclibTimeoutMs;
    this.minIntervalMs = minIntervalMs;
    this.retryDelayMs = retryDelayMs;
    this.sleep = sleep;
    this.fallback = fallback;
    // Toggled by the sources panel. Skipping a disabled provider answers with
    // an empty row set for it, exactly as if the catalogue had nothing.
    this.enabled = { lrclib: true, netease: true };
    // Breaker + latency per source: a source that keeps timing out must stop
    // costing its timeout on every track. See source-health.js. Injected so the
    // panel can read one snapshot that spans both the line and word pipelines.
    this.health = health || createSourceHealth();
    // Exact lookups that found nothing, keyed by recording. A miss will not
    // become a hit ten seconds later, and paying a round trip for it on every
    // track change is how an optimisation turns into a regression.
    this.exactMisses = new Map();
    // Ask order from the sources panel's priority list (index.js assigns the
    // line-level slice). The preferred source wins the race outright; the
    // other one gets the grace wait when IT answers first.
    this.priority = ['lrclib', 'netease'];
    this.lastRequestAt = 0;
    this._round = null;
  }

  _roundSignal() {
    if (!this._round || this._round.signal.aborted) this._round = new AbortController();
    return this._round.signal;
  }

  cancel() {
    if (this._round && !this._round.signal.aborted) this._round.abort('superseded');
    this._round = null;
  }

  async search({ title, artist, durationSec = 0, isolated = false }) {
    const startedAt = Date.now();
    const roundSignal = isolated ? null : this._roundSignal();
    // Search with the spelling the catalogues index, not the one the player
    // reports: YouTube Music says 周杰倫, LRCLIB holds 周杰伦 and answers the
    // former with an empty list (measured: 0 rows vs 20). Matching folds the
    // two anyway, so only the outbound query ever needed the other script.
    const qTitle = foldQuery(title);
    const qArtist = foldQuery(artist);
    // Exact lookup, STARTED but not awaited. /api/get matches on
    // title+artist+DURATION (within +/-2s) and is cached server-side for seven
    // days, so a hit answers in one round trip - but it was awaited before the
    // real search, which meant every track Apple-style "not in the exact index"
    // paid up to 1.2s of dead air before the search even started. Now it runs
    // alongside and either wins the race or is dropped.
    const exactKey = title && durationSec > 0
      ? `${title}|${artist || ''}|${Math.round(durationSec)}`
      : '';
    const missedAt = exactKey ? this.exactMisses.get(exactKey) : 0;
    const recentlyMissed = missedAt && Date.now() - missedAt < EXACT_MISS_TTL_MS;
    const wantExact = !!exactKey && !recentlyMissed
      && this.enabled.lrclib !== false && !this.health.isOpen('lrclib');
    const exactPromise = wantExact
      ? this._exact({ title: qTitle, artist: qArtist, durationSec, roundSignal }).then(({ hit, answered }) => {
        // Remember a real "nothing there"; a timeout must not blacklist the
        // recording for ten minutes.
        if (!hit && answered) {
          this.exactMisses.set(exactKey, Date.now());
          if (this.exactMisses.size > 200) this.exactMisses.delete(this.exactMisses.keys().next().value);
        }
        return hit ? [hit] : null;
      }, () => null)
      : Promise.resolve(null);
    const exactUrl = `${this.baseUrl}/api/search?track_name=${encodeURIComponent(qTitle || '')}&artist_name=${encodeURIComponent(qArtist || '')}`;
    // Do not queue complete song searches behind one another. When the user
    // skips quickly, an old lookup must never make the new song wait for its
    // retry/title-only fallback. The small request-start pacing remains in
    // _searchOnce to be polite to LRCLIB.
    // Same valve as the word round: both sources down means the network is down,
    // and skipping both would answer 'no lyrics' instantly for a minute.
    const bothOpen = this.health.wouldSkip('lrclib') && this.health.wouldSkip('netease');
    const lrclibJob = this.enabled.lrclib === false || (!bothOpen && this.health.isOpen('lrclib'))
      ? Promise.resolve({ provider: 'lrclib', rows: [], error: null })
      : this._result('lrclib', this._searchOnce(exactUrl, roundSignal), roundSignal);
    const neteaseJob = this.enabled.netease === false || !this.fallback || (!bothOpen && this.health.isOpen('netease'))
      ? Promise.resolve({ provider: 'netease', rows: [], error: null })
      : this._result('netease', this.fallback.search({ title: qTitle, artist: qArtist, durationSec, signal: roundSignal }), roundSignal);

    // The preferred source (user's priority order) wins the race outright;
    // the two branches below are role-symmetric versions of the original
    // lrclib-first logic, so the default order behaves exactly as before.
    const preferred = this.priority[0] === 'netease' ? 'netease' : 'lrclib';
    const preferredJob = preferred === 'netease' ? neteaseJob : lrclibJob;
    const otherJob = preferred === 'netease' ? lrclibJob : neteaseJob;

    // A miss must never win the race, so it resolves to a promise that never
    // settles: the exact hit is allowed to beat both searches, and nothing else.
    const exactJob = exactPromise.then((rows) => (rows ? { provider: 'lrclib', rows, error: null, exact: true } : NEVER));
    const first = await Promise.race([preferredJob, otherJob, exactJob]);
    if (roundSignal && roundSignal.aborted) return [];
    if (first.exact) return first.rows;
    let results = [first];
    const other = first.provider === preferred ? otherJob : preferredJob;
    // The searches answered first, but the exact record may still be in flight
    // and it is the better answer when it exists (a precise recording, not a
    // scored guess). A short tail is enough: if it has not landed by now it is
    // not going to be faster than what is already in hand.
    const exactTail = await Promise.race([exactPromise, delay(EXACT_TAIL_MS).then(() => null)]);
    if (roundSignal && roundSignal.aborted) return [];
    if (exactTail) return exactTail;

    if (first.provider === preferred && hasUsableRows(first.rows, artist)) {
      // The preferred source answered the exact query first: return immediately.
      // The downstream scorer still rejects title/artist mismatches before a
      // lyric can be shown.
      return first.rows;
    }

    if (first.provider !== preferred && hasUsableRows(first.rows, artist)) {
      // The non-preferred source answered first with synced rows - it is more
      // often a cover/remix. Briefly wait for the preferred source so the
      // matcher can compare both candidates.
      results.push(await Promise.race([
        other,
        delay(LRCLIB_AFTER_NETEASE_GRACE_MS).then(() => ({ provider: preferred, rows: [], error: null, timedOut: true })),
      ]));
    } else {
      // The preferred source had no result (or failed); wait for the parallel
      // fallback rather than performing a second title-only request prematurely.
      results.push(await other);
    }
    if (roundSignal && roundSignal.aborted) return [];

    const { rows, error } = mergeResults(results);
    if (hasUsableRows(rows, artist)) return rows;

    let found = rows;
    const lrclibAllowed = this.enabled.lrclib !== false && (bothOpen || !this.health.isOpen('lrclib'));
    if (qArtist && lrclibAllowed) {
      const titleUrl = `${this.baseUrl}/api/search?track_name=${encodeURIComponent(qTitle || '')}&artist_name=`;
      const titleRes = await this._result('lrclib', this._searchOnce(titleUrl, roundSignal), roundSignal);
      if (roundSignal && roundSignal.aborted) return [];
      if (titleRes.rows.length) {
        found = mergeRows(found, titleRes.rows);
        if (hasUsableRows(found, artist)) return found;
      } else if (titleRes.error && !found.length && error) {
        throw error;
      }
    }
    // Last text variant: the title without its decoration. "Vengeance (Sped Up)"
    // and "ANGEL（Hl Original Music）" often return unrelated hits matching only
    // the bracketed suffix (so found.length > 0 while hasUsableRows is false).
    // Retry with the bare title whenever nothing usable has landed yet.
    const bare = bareTitle(title);
    const qBare = foldQuery(bare);
    const lrclibStillAllowed = this.enabled.lrclib !== false && (bothOpen || !this.health.isOpen('lrclib'));
    const neteaseStillAllowed = this.enabled.netease !== false && !!this.fallback && (bothOpen || !this.health.isOpen('netease'));
    if (qBare && qBare !== qTitle && !hasUsableRows(found, artist)
      && Date.now() - startedAt < BARE_RETRY_BUDGET_MS) {
      const bareJobs = [];
      if (lrclibStillAllowed) {
        const bareUrl = `${this.baseUrl}/api/search?track_name=${encodeURIComponent(qBare)}&artist_name=${encodeURIComponent(qArtist || '')}`;
        bareJobs.push(this._result('lrclib', this._searchOnce(bareUrl, roundSignal), roundSignal));
      }
      if (neteaseStillAllowed) {
        bareJobs.push(this._result('netease', this.fallback.search({ title: qBare, artist: qArtist, durationSec, signal: roundSignal }), roundSignal));
      }
      if (bareJobs.length) {
        const bareRes = await Promise.all(bareJobs);
        if (roundSignal && roundSignal.aborted) return [];
        found = mergeRows(found, ...bareRes.map((r) => r.rows));
      }
    }
    if (!found.length && error) throw error;
    return found;
  }

  async _result(provider, promise, roundSignal = null) {
    const startedAt = Date.now();
    try {
      const rows = await promise;
      // Even "no rows" proves the source is up; only a throw counts against it.
      this.health.noteOk(provider, Date.now() - startedAt);
      return { provider, rows, error: null };
    } catch (error) {
      if (roundSignal && roundSignal.aborted) {
        return { provider, rows: [], error: null };
      }
      this.health.noteFail(provider);
      return { provider, rows: [], error };
    }
  }

  // The exact-match endpoint. LRCLIB only returns a record when the duration is
  // within two seconds, so the answer needs no scoring - and it is cached for
  // seven days on their side, which is why it is worth asking before the fuzzy
  // search rather than after it.
  async _exact({ title, artist, durationSec, roundSignal = null }) {
    const url = `${this.baseUrl}/api/get?track_name=${encodeURIComponent(title)}`
      + `&artist_name=${encodeURIComponent(artist || '')}`
      + `&duration=${encodeURIComponent(Math.round(durationSec))}`;
    const startedAt = Date.now();
    try {
      const timeout = AbortSignal.timeout(Math.min(this.lrclibTimeoutMs, EXACT_TIMEOUT_MS));
      const signal = roundSignal ? AbortSignal.any([timeout, roundSignal]) : timeout;
      const res = await this.fetchImpl(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        // Shorter than a search: this is an optimisation, and the search below
        // is still there to do the real work.
        signal,
      });
      if (res.status === 404) {
        this.health.noteOk('lrclib', Date.now() - startedAt);
        return { hit: null, answered: true };
      }
      if (!res.ok) throw new Error(`LRCLIB get ${res.status}`);
      const rec = await res.json();
      this.health.noteOk('lrclib', Date.now() - startedAt);
      if (!rec || typeof rec.syncedLyrics !== 'string' || !rec.syncedLyrics) return { hit: null, answered: true };
      return {
        answered: true,
        hit: {
          id: rec.id,
          source: 'lrclib',
          trackName: rec.trackName || rec.name || title,
          artistName: rec.artistName || artist || '',
          albumName: rec.albumName || '',
          duration: Number(rec.duration) > 0 ? Number(rec.duration) : durationSec,
          syncedLyrics: rec.syncedLyrics,
          // Authoritative when present: LRCLIB says whether the recording has a
          // singer at all. Dropping it here is why instrumental tracks fell back
          // to "no lyrics found" instead of saying so.
          instrumental: rec.instrumental === true,
        },
      };
    } catch (error) {
      // A 5xx or a timeout here must not block the fallbacks.
      if (!(roundSignal && roundSignal.aborted)) this.health.noteFail('lrclib');
      void error;
      return { hit: null, answered: false };
    }
  }
  async _searchOnce(url, roundSignal = null) {
    const now = Date.now();
    const scheduled = Math.max(now, this.lastRequestAt + this.minIntervalMs);
    this.lastRequestAt = scheduled;
    const wait = scheduled - now;
    if (wait > 0) await this.sleep(wait);
    if (roundSignal && roundSignal.aborted) throw Object.assign(new Error('LRCLIB cancelled'), { name: 'AbortError' });
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      this.lastRequestAt = Date.now();
      try {
        const timeout = AbortSignal.timeout(this.lrclibTimeoutMs);
        const signal = roundSignal ? AbortSignal.any([timeout, roundSignal]) : timeout;
        const res = await this.fetchImpl(url, { headers: { 'User-Agent': USER_AGENT }, signal });
        if (res.status === 429 || res.status >= 500) {
          lastErr = new Error(`LRCLIB ${res.status}`);
          if (attempt === 0 && !(roundSignal && roundSignal.aborted)) await this.sleep(this.retryDelayMs);
          continue;
        }
        if (!res.ok) throw new Error(`LRCLIB ${res.status}`);
        const rows = await res.json();
        return Array.isArray(rows) ? rows : [];
      } catch (err) {
        lastErr = err;
        if (roundSignal && roundSignal.aborted) throw err;
        if (attempt === 0) await this.sleep(this.retryDelayMs);
      }
    }
    throw lastErr || new Error('LRCLIB request failed');
  }
}

