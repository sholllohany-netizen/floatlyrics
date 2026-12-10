import {
  MONO_ART_PALETTE,
  hasOpaquePixels,
  lyricPalette,
  pickArtColor,
  rgbToHsl,
} from '../../renderer/shared/art-color.js';
import { qishuiBareTitle, qishuiRouterData, qishuiSearchUrl } from './wordlyric.js';
import { normBase } from '../../renderer/shared/textnorm.js';

export { lyricPalette };

const LUNA_UA = 'LunaPC/3.5.2(412998333)';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Windows' media session is supposed to carry the cover. It does not, for 汽水:
// the Thumbnail reference exists and its stream is 0 bytes, so `artData` arrives
// empty and "fill follows the cover" quietly did nothing.
//
// It also carries no cover for plenty of other players, so asking the PLAYER is
// the wrong shape of solution. This asks catalogues instead, keyed on mediaId
// (when 汽水's queue cache supplies it) or title and artist so it works whatever
// is playing, desktop app or browser tab:
//
//   0. 汽水 share page by mediaId: exact track, real sleeve + official palette.
//   1. Apple's search API: ~200-400ms, international + TW catalogues.
//   2. NetEase cloudsearch/pc: ~200-350ms, CJK / phonk / remix catalogue.
//   3. QQ smartbox_new + musicu detail: ~230ms, CJK catalogue.
//   4. Kugou search + playInfo: ~300ms fallback.
//   5. 汽水 text search + palette fallback.
//
// The image is then SAMPLED rather than averaged (pickArtColor), which is the
// only way a black sleeve with neon piping yields the neon instead of the black.
const TTL_MS = 6 * 60 * 60 * 1000;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
// Nothing about a lyric tint is worth making the user watch a colour arrive for.
const DEADLINE_MS = 4500;
// How long Apple gets on its own before the fallbacks start beside it.
const APPLE_GRACE_MS = 450;
// A cover is decoration: 2.5s is already generous for a thumbnail, and a
// per-request ceiling of 6s meant ONE dead image host ate the whole budget.
const IMAGE_TIMEOUT_MS = 2500;

const delayMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const clonePalette = (p) => ({
  fill: [...p.fill],
  base: [...p.base],
  next: [...p.next],
});

const hexTriple = (value) => {
  const raw = value && typeof value === 'object' ? value.rgb : value;
  const m = /^#?([0-9a-f]{6})$/i.exec(String(raw || '').trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

// normBase folds traditional into simplified, diacritics and punctuation - a
// QQ search for 潛伏期 returns 潜伏期, and without the fold that is a "miss".
const norm = (s) => normBase(String(s || '')).replace(/[\s\-_()[\]（）【】]/g, '');

const titlesAgree = (wantTitle, gotTitle) => {
  const want = norm(wantTitle);
  const got = norm(gotTitle);
  if (!want || !got) return false;
  if (got === want || got.startsWith(want) || want.startsWith(got)) return true;
  const wantBare = norm(qishuiBareTitle(wantTitle));
  const gotBare = norm(qishuiBareTitle(gotTitle));
  if (!wantBare || !gotBare) return false;
  return gotBare === wantBare || gotBare.startsWith(wantBare) || wantBare.startsWith(gotBare);
};

// The rendered sleeve URL for a 汽水 album entity. Observed on a share page as
//   {base}{uri}~{template}-crop-center:720:720.jpg
// `urls` already ends in a slash, so the object uri is appended directly.
// 720px is plenty for pickArtColor's 64x64 grid and keeps the download small.
export function qishuiCoverUrl(album) {
  const cover = album && album.url_cover;
  if (!cover || typeof cover.uri !== 'string' || !cover.uri) return '';
  const base = Array.isArray(cover.urls) && cover.urls[0] ? String(cover.urls[0]) : '';
  if (!base) return '';
  const template = typeof cover.template_prefix === 'string' ? cover.template_prefix : '';
  return `${base}${cover.uri}${template ? `~${template}-crop-center:720:720.jpg` : ''}`;
}

// Picks the most chromatic stop from the catalogue palette. Stops are ordered by
// prominence, not by appeal: a black sleeve with neon piping lists its darks
// first, which is how a magenta cover produced a grey lamp.
export function paletteOf(track) {
  const album = track?.album || {};
  const stops = Array.isArray(album.cover_gradient_effect_color) ? album.cover_gradient_effect_color : [];
  let best = null;
  for (const stop of stops) {
    const rgb = hexTriple(stop?.rgb);
    if (!rgb) continue;
    const [h, s, l] = rgbToHsl(...rgb);
    const chroma = s * (1 - Math.min(1, Math.abs(l - 0.5) * 1.4));
    if (!best || chroma > best.chroma) best = { rgb, chroma };
  }
  if (best) return best.rgb;
  return hexTriple(album.background_color) || hexTriple(track?.background_color) || null;
}

// Artist credits disagree across catalogues in the separator, not in the names:
// 汽水 reports "kyleaux, Never Paco", Apple the same act as "kyleaux & Never
// Paco", Kugou as "-Prey、Artem". Compare the NAMES instead.
const artistTokens = (s) => String(s || '')
  .split(/[,&/、]|\band\b|\bfeat\.?\b|\bft\.?\b/iu)
  .map((t) => normBase(t).replace(/[\s\-_()[\]（）【】]/g, ''))
  .filter(Boolean);

const artistsAgree = (a, b) => {
  const left = artistTokens(a);
  const right = artistTokens(b);
  if (!left.length || !right.length) return true;
  return left.some((x) => right.some((y) => x === y || x.includes(y) || y.includes(x)));
};

// Apple's search results -> the artwork URL for this exact recording, or null.
// Track and artist must both agree: a search for "After Hours" happily returns
// the live album, and a wrong cover is worse than no cover.
export function pickItunesArt(results, title, artist) {
  const wantTitle = norm(title);
  if (!wantTitle) return null;
  for (const hit of Array.isArray(results) ? results : []) {
    const gotTitle = norm(hit?.trackName);
    if (!gotTitle || !hit?.artworkUrl100) continue;
    if (gotTitle !== wantTitle && !gotTitle.startsWith(wantTitle)) continue;
    if (!artistsAgree(artist, hit?.artistName)) continue;
    return String(hit.artworkUrl100);
  }
  return null;
}

export function createCoverColor({
  fetchImpl = globalThis.fetch,
  decodeImage = null,
  timeoutMs = IMAGE_TIMEOUT_MS,
  now = () => Date.now(),
  log = () => {},
  // Called with { key, trace } when nothing was found. Without it a miss and a
  // colour the overlay never applied are indistinguishable from outside, and
  // "跟随封面没反应" stays a report rather than a diagnosis.
  onMiss = null,
} = {}) {
  const cache = new Map();
  // Hosts that timed out recently; expires after 5 minutes so a transient blip
  // does not permanently disable cover colours for the rest of the session.
  const DEAD_HOST_TTL_MS = 5 * 60 * 1000;
  const deadHosts = new Map();
  const hostOf = (url) => {
    try { return new URL(url).host; } catch { return ''; }
  };
  const isDeadHost = (host) => {
    if (!host) return false;
    const exp = deadHosts.get(host);
    if (!exp) return false;
    if (now() >= exp) {
      deadHosts.delete(host);
      return false;
    }
    return true;
  };

  const fetchImage = async (url) => {
    const host = hostOf(url);
    if (isDeadHost(host)) return null;
    try {
      const res = await fetchImpl(url, {
        headers: { 'User-Agent': BROWSER_UA },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return null;
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      if (host && err && err.name === 'TimeoutError') {
        deadHosts.set(host, now() + DEAD_HOST_TTL_MS);
        log('cover host unreachable, cooling down for 5m:', host);
      }
      throw err;
    }
  };

  const remember = (key, entry) => {
    cache.set(key, entry);
    if (cache.size > 256) cache.delete(cache.keys().next().value);
  };

  const fetchJson = async (url, headers, reqTimeoutMs = timeoutMs) => {
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(reqTimeoutMs) });
    if (!res.ok) throw new Error(`http ${res.status}`);
    return res.json();
  };

  const postJson = async (url, body, headers, reqTimeoutMs = timeoutMs) => {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(reqTimeoutMs),
    });
    if (!res.ok) throw new Error(`http ${res.status}`);
    return res.json();
  };

  // Route 0: 汽水 share page by mediaId (from SodaMusic QueueCache).
  // Exact recording — covers douyin-native uploads absent from every other
  // catalogue, and carries both the sleeve URL and official gradient palette.
  async function qishuiShareColor(track, onMono) {
    const tid = String(track?.mediaId || '').trim();
    if (!/^\d{15,24}$/.test(tid)) return null;
    const res = await fetchImpl(`https://music.douyin.com/qishui/share/track?track_id=${tid}`, {
      headers: { 'User-Agent': BROWSER_UA },
      signal: AbortSignal.timeout(Math.max(timeoutMs, 3500)),
    });
    if (!res || !res.ok || typeof res.text !== 'function') return null;
    const html = await res.text();
    const audio = qishuiRouterData(html)?.loaderData?.track_page?.audioWithLyricsOption;
    if (!audio || typeof audio !== 'object') return null;
    // QueueCache can lag a track change by ~1s; reject a stale page outright so
    // the previous song's sleeve never colours the new song.
    if (track.title && audio.trackName && !titlesAgree(track.title, audio.trackName)) return null;
    const coverUrl = (typeof audio.coverURL === 'string' && audio.coverURL)
      || qishuiCoverUrl(audio.trackInfo?.album);
    if (coverUrl && decodeImage) {
      const c = await colorFromUrl(coverUrl, onMono).catch(() => null);
      if (c) return c;
    }
    const rgb = paletteOf(audio.trackInfo || { album: audio.trackInfo?.album });
    return rgb ? lyricPalette(rgb) : null;
  }

  async function itunesArt(track) {
    const title = String(track.title || '').trim();
    if (!title) return '';
    const artist = String(track.artist || '').trim();
    const bare = qishuiBareTitle(title);
    const attempts = [{ title, q: [title, artist].filter(Boolean).join(' ') }];
    if (bare && bare !== title) {
      attempts.push({ title: bare, q: [bare, artist].filter(Boolean).join(' ') });
    }
    for (const attempt of attempts) {
      const q = encodeURIComponent(attempt.q);
      const urls = [
        `https://itunes.apple.com/search?term=${q}&entity=song&limit=6`,
        `https://itunes.apple.com/search?term=${q}&entity=song&limit=6&country=tw&lang=zh_tw`,
      ];
      for (const url of urls) {
        const data = await fetchJson(url, { 'User-Agent': 'FloatLyrics' }).catch(() => null);
        if (!data) continue;
        const strict = pickItunesArt(data?.results, attempt.title, artist);
        if (strict) return strict;
        // Only fall back to title-only on the full title, never on a stripped
        // short bare title that could match an unrelated song.
        if (attempt.title === title) {
          const loose = pickItunesArt(data?.results, attempt.title, '');
          if (loose) return loose;
        }
      }
    }
    return '';
  }

  // NetEase cloudsearch/pc: ~200ms search, ~200ms 100x100 HTTPS thumbnail.
  // Carries CJK, phonk, slowed/sped-up and indie tracks that Apple misses.
  async function neteaseArt(track) {
    const title = String(track.title || '').trim();
    if (!title) return '';
    const artist = String(track.artist || '').trim();
    const bare = qishuiBareTitle(title);
    const queries = [[title, artist].filter(Boolean).join(' ')];
    if (bare && bare !== title) queries.push([bare, artist].filter(Boolean).join(' '));
    for (const q of queries) {
      const data = await fetchJson(
        `https://music.163.com/api/cloudsearch/pc?type=1&limit=5&s=${encodeURIComponent(q)}`,
        { Referer: 'https://music.163.com/', 'User-Agent': BROWSER_UA },
      ).catch(() => null);
      const songs = Array.isArray(data?.result?.songs) ? data.result.songs : [];
      if (!songs.length) continue;
      for (const strict of [true, false]) {
        for (const s of songs) {
          const pic = s?.al?.picUrl;
          if (!pic) continue;
          if (!titlesAgree(title, s?.name)) continue;
          const sArt = (Array.isArray(s.ar) ? s.ar : []).map((a) => a?.name).filter(Boolean).join(', ');
          if (strict && artist && !artistsAgree(artist, sArt)) continue;
          const httpsPic = String(pic).replace(/^http:\/\//i, 'https://');
          return httpsPic.includes('?') ? httpsPic : `${httpsPic}?param=100y100`;
        }
      }
    }
    return '';
  }

  // QQ Music via smartbox_new.fcg (~60ms) + musicu detail (~150ms).
  // Replaces c.y.qq.com/soso/fcgi-bin/client_search_cp which hangs/500s.
  async function qqArt(track) {
    const title = String(track.title || '').trim();
    if (!title) return '';
    const artist = String(track.artist || '').trim();
    const bare = qishuiBareTitle(title);
    const hdrs = { Referer: 'https://y.qq.com/', 'User-Agent': BROWSER_UA };
    const queries = [[title, artist].filter(Boolean).join(' ')];
    if (bare && bare !== title) queries.push([bare, artist].filter(Boolean).join(' '));
    for (const q of queries) {
      const data = await fetchJson(
        `https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?format=json&key=${encodeURIComponent(q)}`,
        hdrs,
      ).catch(() => null);
      if (!data) continue;
      // Album hits already carry a direct thumbnail URL with no second hop.
      for (const a of Array.isArray(data?.data?.album?.itemlist) ? data.data.album.itemlist : []) {
        if (!a?.pic) continue;
        if (titlesAgree(title, a.name) && (!artist || artistsAgree(artist, a.singer))) {
          return String(a.pic).replace(/^http:\/\//i, 'https://');
        }
      }
      const songs = Array.isArray(data?.data?.song?.itemlist) ? data.data.song.itemlist : [];
      const hit = songs.find((s) => titlesAgree(title, s?.name) && (!artist || artistsAgree(artist, s?.singer)))
        || songs.find((s) => titlesAgree(title, s?.name));
      const songId = Number(hit?.id);
      if (Number.isFinite(songId) && songId > 0) {
        const detail = await postJson(
          'https://u.y.qq.com/cgi-bin/musicu.fcg',
          {
            comm: { ct: '19', cv: '1859', uin: '0' },
            detail: { module: 'music.pf_song_detail_svr', method: 'get_song_detail_yqq', param: { song_id: songId, song_type: 0 } },
          },
          hdrs,
        ).catch(() => null);
        const mid = detail?.detail?.data?.track_info?.album?.mid;
        if (mid) return `https://y.gtimg.cn/music/photo_new/T002R300x300M000${mid}.jpg`;
      }
    }
    return '';
  }

  // Kugou fallback: ~250ms search + playInfo album_img.
  async function kugouArt(track) {
    const title = String(track.title || '').trim();
    if (!title) return '';
    const artist = String(track.artist || '').trim();
    const bare = qishuiBareTitle(title);
    const q = [bare || title, artist].filter(Boolean).join(' ');
    const data = await fetchJson(
      `https://mobiles.kugou.com/api/v3/search/song?format=json&keyword=${encodeURIComponent(q)}&page=1&pagesize=5&showtype=1`,
      { 'User-Agent': BROWSER_UA },
    ).catch(() => null);
    const list = Array.isArray(data?.data?.info) ? data.data.info : [];
    const hit = list.find((s) => titlesAgree(title, s?.songname) && (!artist || artistsAgree(artist, s?.singername)));
    if (!hit?.hash) return '';
    const info = await fetchJson(
      `https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=${encodeURIComponent(hit.hash)}`,
      { 'User-Agent': BROWSER_UA },
    ).catch(() => null);
    const tpl = info?.album_img || info?.imgUrl || '';
    if (!tpl) return '';
    return String(tpl).replace('{size}', '240').replace(/^http:\/\//i, 'https://');
  }

  async function colorFromUrl(url, onMono = null) {
    if (!url || !decodeImage) return null;
    const buf = await fetchImage(url);
    if (!buf || !buf.length || buf.length > MAX_IMAGE_BYTES) return null;
    // decodeImage hands back RGBA, so the platform's byte order stays out of
    // this module - which is also what keeps it unit-testable without a DOM.
    const rgba = decodeImage(buf);
    if (!rgba || rgba.length < 16 * 16 * 4) return null;
    const rgb = pickArtColor(rgba);
    if (rgb) return lyricPalette(rgb);
    // Valid decoded cover with zero saturation (true B&W / monochrome artwork):
    // record so we can serve a clean neutral silver-white theme if no other
    // route finds a chromatic edition of the cover.
    if (onMono && hasOpaquePixels(rgba)) onMono();
    return null;
  }

  // First non-null of a set of independent lookups; null when all of them fail.
  const firstColour = (promises) => new Promise((resolve) => {
    let pending = promises.length;
    if (!pending) resolve(null);
    for (const promise of promises) {
      Promise.resolve(promise).then((value) => {
        if (value) resolve(value);
        else if (--pending === 0) resolve(null);
      }, () => {
        if (--pending === 0) resolve(null);
      });
    }
  });

  function durationOf(track) {
    const d = Number(track?.durationSec) || Number(track?.endTimeSec) || 0;
    return d > 0 ? d : 0;
  }

  function pickQishuiTrack(list, track) {
    const want = norm(track.title);
    const trackDur = durationOf(track);
    let best = null;
    for (const item of list) {
      const t = item?.entity?.track || item?.track || {};
      if (!t?.name) continue;
      const got = norm(t.name);
      if (want && got !== want && !got.startsWith(want) && !want.startsWith(got)) continue;
      const dur = Number(t.duration) > 0 ? Number(t.duration) / 1000 : 0;
      const err = trackDur > 0 && dur > 0 ? Math.abs(dur - trackDur) : 0;
      if (!best || err < best.err) best = { track: t, err };
    }
    return best ? best.track : null;
  }

  async function fetchQishuiTracks(track) {
    const title = String(track.title || '').trim();
    const artist = String(track.artist || '').trim();
    if (!title) return [];
    const data = await fetchJson(qishuiSearchUrl([title, artist].filter(Boolean).join(' ')), { 'User-Agent': LUNA_UA });
    return (data?.result_groups || []).find((g) => g?.id === 'tracks')?.data || [];
  }

  async function qishuiArt(track, tracksPromise) {
    const list = await (tracksPromise || fetchQishuiTracks(track));
    const best = pickQishuiTrack(list, track);
    return qishuiCoverUrl(best?.album);
  }

  async function colorFromPalette(track, tracksPromise) {
    const list = await (tracksPromise || fetchQishuiTracks(track));
    const best = pickQishuiTrack(list, track);
    const rgb = best ? paletteOf(best) : null;
    return rgb ? lyricPalette(rgb) : null;
  }

  // { fill: [r,g,b], base: [r,g,b], next: [r,g,b] } or null. Never throws.
  async function colorFor(track = {}) {
    const key = `${norm(track.title)}|${norm(track.artist)}`;
    if (!key || key === '|') return null;
    const mediaId = String(track?.mediaId || '').trim();
    const hit = cache.get(key);
    if (hit && now() - hit.at < TTL_MS) {
      // A negative cache entry from before 汽水's QueueCache updated its trackId
      // must not block a fresh retry once the real mediaId arrives.
      if (hit.value || !mediaId || mediaId === hit.mediaId) return hit.value;
    }

    const startedAt = now();
    const trace = [];
    let sawMonochromeCover = false;
    const markMono = () => { sawMonochromeCover = true; };
    log('cover lookup:', track.title);
    let value = null;
    const deadline = new Promise((resolve) => {
      setTimeout(() => resolve(null), DEADLINE_MS).unref?.();
    });
    const lookup = (async () => {
      const hasQishuiId = /^\d{15,24}$/.test(mediaId);
      const shareJob = hasQishuiId
        ? qishuiShareColor(track, markMono).then((c) => { trace.push(c ? 'share:ok' : 'share:null'); return c; })
          .catch(() => { trace.push('share:err'); return null; })
        : null;
      const appleJob = (async () => {
        const apple = await itunesArt(track).catch((err) => {
          trace.push('apple:err');
          log('cover search failed:', track.title, (err && err.message) || String(err));
          return '';
        });
        trace.push(apple ? 'apple:url' : 'apple:nourl');
        if (!apple) return null;
        const c = await colorFromUrl(apple, markMono).catch(() => null);
        trace.push(c ? 'apple:ok' : 'apple:null');
        return c;
      })();

      const fastJobs = shareJob ? [shareJob, appleJob] : [appleJob];
      const early = await Promise.race([
        firstColour(fastJobs),
        delayMs(APPLE_GRACE_MS).then(() => null),
      ]);
      if (early) return early;

      const qishuiTracks = fetchQishuiTracks(track);
      const jobs = [
        ...fastJobs,
        neteaseArt(track).then((url) => { trace.push(url ? 'ne:url' : 'ne:nourl'); return colorFromUrl(url, markMono); })
          .then((c) => { trace.push(c ? 'ne:ok' : 'ne:null'); return c; }, () => { trace.push('ne:err'); return null; }),
        qqArt(track).then((url) => { trace.push(url ? 'qq:url' : 'qq:nourl'); return colorFromUrl(url, markMono); })
          .then((c) => { trace.push(c ? 'qq:ok' : 'qq:null'); return c; }, () => { trace.push('qq:err'); return null; }),
        kugouArt(track).then((url) => { trace.push(url ? 'kg:url' : 'kg:nourl'); return colorFromUrl(url, markMono); })
          .then((c) => { trace.push(c ? 'kg:ok' : 'kg:null'); return c; }, () => { trace.push('kg:err'); return null; }),
        qishuiArt(track, qishuiTracks).then((url) => { trace.push(url ? 'qishui:url' : 'qishui:nourl'); return colorFromUrl(url, markMono); })
          .then((c) => { trace.push(c ? 'qishui:ok' : 'qishui:null'); return c; }, () => { trace.push('qishui:err'); return null; }),
        colorFromPalette(track, qishuiTracks).then((c) => { trace.push(c ? 'palette:ok' : 'palette:null'); return c; })
          .catch(() => { trace.push('palette:err'); return null; }),
      ];
      return firstColour(jobs);
    })();
    value = await Promise.race([lookup, deadline]);
    if (!value && sawMonochromeCover) {
      value = clonePalette(MONO_ART_PALETTE);
      trace.push('mono:ok');
    }
    if (!value) {
      try { onMiss && onMiss({ key, trace: trace.join(',') }); } catch { /* diagnostics only */ }
      remember(key, { at: now() - TTL_MS + 60000, value: null, mediaId });
      log('cover colour: none for', track.title);
      return null;
    }
    remember(key, { at: now(), value, mediaId });
    log('cover colour:', track.title, `rgb(${value.fill.join(',')})`, `${now() - startedAt}ms`);
    return value;
  }

  return { colorFor, cache };
}
