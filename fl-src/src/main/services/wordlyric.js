// Word-level ("karaoke") lyric providers.
//
// The line-level sources (LRCLIB, NetEase /song/lyric) only say when a line
// starts, so the renderer has to synthesise a word timeline from it - an even
// spread across the line, which is what makes the fill look like it is
// averaging instead of following the singer. A real word timeline fixes that,
// and only three services publish one:
//
//   NetEase  `yrc` on /song/lyric/v1    (word times absolute)
//   QQ Music QRC on musicu.fcg          (word times absolute, encrypted QRC)
//   Kugou    KRC on lyrics.kugou.com    (word times relative to the line start)
//   Qishui   krc on the web share page  (word times absolute, JSON, no auth)
//
// They are asked in parallel, and every answer that lands within the grace
// window is returned (WORD_ANSWER_GRACE_MS - once the first one answers, the
// slowest is no longer waited for). The choice between them is made downstream
// by attachWordParts() in lrc.js, because only that layer holds the line
// timeline the answer has to agree with. A provider that answers for a
// different recording is therefore harmless: it simply loses.
//
// Coverage is per song, not per service, which is the whole reason for keeping
// more than one: several catalogues carry a recording the others have dropped
// (Jay Chou's originals are gone from NetEase but present on QQ and Kugou),
// and a song with no word-level data anywhere still falls back to the
// synthesiser exactly as before.
import zlib from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { decryptQrc } from './qrc.js';
import { createSourceHealth } from './source-health.js';
import { COVERISH, MIN_TITLE_SIM } from './match.js';
import { bareTitle, foldQuery } from './textnorm.js';
import { artistSimilarity, diceSimilarity, normArtist, normTitle } from './textnorm.js';

const USER_AGENT = 'FloatLyrics/2.5.3 (personal non-commercial desktop lyrics)';
// Two of the three endpoints are ordinary web APIs and reject the library UA.
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const REQUEST_TIMEOUT_MS = 7000;
// After the first provider answers, stop waiting for the rest. kugou's lyric
// host times out at the full 7s in most resolves, and waiting for it never adds
// a row nobody else had - measured over 189 real resolves, kugou was the only
// answering provider zero times, while it was the slowest link in 62. A grace
// window keeps every source's own budget intact; it only stops the resolve from
// being held hostage by the slowest one.
const WORD_ANSWER_GRACE_MS = 2200;
// When the user's #1 preferred provider already returned a verified usable
// timeline, give already-nearly-done siblings only a brief tail before settling.
const TOP_PRIORITY_GRACE_MS = 350;
// Absolute ceiling on one round, measured from its own start. "Wait for every
// provider" is only bounded in theory: REQUEST_TIMEOUT_MS is a PER-REQUEST
// limit and one provider may issue up to CANDIDATES_PER_PROVIDER x 2 requests,
// so a single slow catalogue can legitimately take tens of seconds. The
// complaint that started all of this was a ten-second load, so a round that
// decides to wait for a straggler must still end near the baseline worst case
// (kugou's ~7.4s) rather than at the sum of everybody's timeouts.
const WORD_ANSWER_HARD_CAP_MS = 11000;
// Per host, not global: the three providers are different services and there is
// no reason for a slow Kugou reply to delay QQ.
const HOST_MIN_INTERVAL_MS = 220;
// Asking more than a couple of hits per provider buys nothing - the original is
// either near the top or absent - and every extra hit is another request.
const CANDIDATES_PER_PROVIDER = 2;

const QQ_LYRIC_PARAMS = {
  format: 'json',
  crypt: 1,
  ct: 19,
  cv: 1873,
  interval: 0,
  lrc_t: 0,
  qrc: 1,
  qrc_t: 0,
  roma: 1,
  roma_t: 0,
  trans: 1,
  trans_t: 0,
  type: -1,
};

// Kugou's KRC stream is base64 -> 4-byte "krc1" magic -> XOR -> zlib. The XOR
// key is fixed and public. Order matters: inflating before the XOR fails with
// "incorrect header check", which is how it was confirmed.
const KRC_KEY = new Uint8Array([
  0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47, 0x51, 0x36, 0x31, 0x2d, 0xce, 0xd2, 0x6e, 0x69,
]);

export function decryptKrc(base64) {
  const data = Buffer.from(String(base64 || ''), 'base64');
  if (data.length <= 4) return '';
  const body = data.subarray(0, 4).toString('latin1') === 'krc1' ? data.subarray(4) : data;
  const plain = Buffer.alloc(body.length);
  for (let i = 0; i < body.length; i += 1) plain[i] = body[i] ^ KRC_KEY[i % KRC_KEY.length];
  return zlib.inflateSync(plain).toString('utf8').replace(/^\uFEFF/, '');
}

// QRC arrives inside a small XML envelope with the whole lyric in one attribute.
export function extractQrcContent(text) {
  const s = String(text || '');
  const key = 'LyricContent="';
  const at = s.indexOf(key);
  if (at === -1) return s.replace(/^\uFEFF/, '');
  const start = at + key.length;
  const end = s.indexOf('"', start);
  return (end > start ? s.slice(start, end) : s.slice(start))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/^\uFEFF/, '');
}

export function decodeQqLyric(data) {
  const raw = typeof data?.lyric === 'string' ? data.lyric : '';
  if (!raw) return '';
  let plain = raw;
  if (Number(data?.crypt) === 1) {
    try {
      plain = decryptQrc(raw);
    } catch {
      return '';
    }
  }
  const content = extractQrcContent(plain);
  // A decryptor that returned without throwing can still have produced noise,
  // and noise parses to zero lines - which would look exactly like "this
  // recording has no word-level lyrics". Every real QRC body carries at least
  // one bracketed line, so anything without one is treated as a failure.
  return content.includes('[') ? content : '';
}

// QQ ships its translation (when present) in the same envelope as the lyric but
// under a separate `trans` field. It is encrypted with the very same scheme as
// `lyric` (the response carries `crypt: 1`), so it must be unwrapped the same
// way; verified live on The Weeknd's "Blinding Lights" / "One Of The Girls",
// where `data.trans` decrypts to plain LRC (`[mm:ss.xx]译文`), not word-tagged
// QRC. Returns the pure LRC text, or '' when the recording has no translation.
export function decodeQqTranslation(data) {
  const raw = typeof data?.trans === 'string' ? data.trans : '';
  if (!raw) return '';
  let plain = raw;
  if (Number(data?.crypt) === 1) {
    try {
      plain = decryptQrc(raw);
    } catch {
      return '';
    }
  }
  const content = extractQrcContent(plain);
  // Only accept it if it actually carried timestamped lines, so a failed decrypt
  // is read as "this recording has no translation" rather than a wall of noise.
  return content.includes('[') ? content : '';
}

// Orders a provider's search hits so the original recording is asked for first.
// Built on the same primitives the line-level matcher uses, minus the parts that
// need a lyric body, plus a heavier cover penalty - a cover's word timings
// describe a different performance. A translated reported title (YouTube Music
// hands out English titles for CJK songs) is handled the same way the line
// matcher handles it: an artist-exact, duration-pinned hit with a share-nothing
// title is kept, but capped below any real title match.
const CROSS_LANGUAGE_MAX_TITLE_SIM = 0.25;
const CROSS_LANGUAGE_MIN_ARTIST_SIM = 0.9;
export function rankHits(query, hits) {
  const wantTitle = normTitle(query.title);
  const wantArtist = normArtist(query.artist);
  const wantDuration = Number(query.durationSec) || 0;
  const scored = [];
  for (const hit of hits || []) {
    if (!hit || !hit.trackName) continue;
    const titleSim = diceSimilarity(normTitle(hit.trackName), wantTitle);
    const artistSim = wantArtist ? artistSimilarity(hit.artistName, query.artist) : 0;
    let score = 220 * titleSim + 150 * artistSim;
    const got = Number(hit.duration) || 0;
    let dErr = Number.POSITIVE_INFINITY;
    if (wantDuration > 0 && got > 0) {
      dErr = Math.abs(got - wantDuration);
      if (dErr <= 3) score += 300 - 40 * dErr;
      else if (dErr <= 10) score += 120 - 8 * (dErr - 3);
      else score -= 2 * dErr;
    }
    const coverish = COVERISH.test(`${hit.trackName || ''} ${hit.artistName || ''}`);
    const crossLanguage = titleSim <= CROSS_LANGUAGE_MAX_TITLE_SIM
      && artistSim >= CROSS_LANGUAGE_MIN_ARTIST_SIM
      && dErr <= 3
      && !coverish;
    if (titleSim < MIN_TITLE_SIM && !crossLanguage) continue;
    if (coverish) score -= 220;
    if (crossLanguage) score = Math.min(score, 400);
    if (score > 0) scored.push({ ...hit, score });
  }
  // Last resort: when NOTHING passes the gates above, keep the search engine's
  // own first hit (both durations within 5s) as a bottom-ranked candidate.
  // Cross-script titles make this necessary - "Mayonaka no Door~stay with me /
  // Miki Matsubara" shares no comparable text with 真夜中のドア〜stay with me /
  // 松原みき, yet the recording is right and QQ holds its QRC. It is safe to
  // fetch: the alignment gate in attachWordParts() still decides adoption, and
  // a timeline that disagrees with the line lyric the user is watching is
  // rejected there no matter how it was found.
  if (!scored.length && hits && hits.length && wantDuration > 0) {
    const hit = hits[0];
    const got = Number(hit.duration) || 0;
    if (got > 0 && Math.abs(got - wantDuration) <= 5) scored.push({ ...hit, score: 1 });
  }
  return scored.sort((a, b) => b.score - a.score);
}

// --- providers --------------------------------------------------------------
// Each returns [{ source, text }]. An empty array is a normal answer meaning
// "this catalogue has no word-level lyrics for that recording".
// Exported individually so each one can be exercised against a stub transport
// without reaching the network.

export async function neteaseProvider(ctx) {
  const query = [ctx.title, ctx.artist].filter(Boolean).join(' ');
  const search = await ctx.getJson(
    `https://music.163.com/api/cloudsearch/pc?type=1&limit=8&offset=0&s=${encodeURIComponent(query)}`,
  );
  const songs = Array.isArray(search?.result?.songs) ? search.result.songs : [];
  const ranked = rankHits(
    ctx,
    songs.map((song) => ({
      trackName: song?.name,
      artistName: (song?.ar || []).map((a) => a?.name).filter(Boolean).join(', '),
      duration: Number(song?.dt) > 0 ? Number(song.dt) / 1000 : 0,
      song,
    })),
  );
  const out = [];
  let firstError;
  await Promise.all(ranked.slice(0, CANDIDATES_PER_PROVIDER).map(async (hit) => {
    try {
      const id = Number(hit.song?.id);
      if (!Number.isFinite(id)) return;
      // `yrc` is served by v1 only. v1's own `lrc` field is the same word-mixed
      // text (credits as JSON rows, sung lines with word markers), so it must
      // never be used as the line-level source - the classic /song/lyric endpoint
      // stays the one that supplies plain LRC for matching.
      const data = await ctx.getJson(
        `https://music.163.com/api/song/lyric/v1?id=${id}&lv=-1&kv=-1&tv=-1&rv=-1&yv=-1&ytv=-1&yrv=-1`,
      );
      const text = typeof data?.yrc?.lyric === 'string' ? data.yrc.lyric : '';
      // The row carries the hit it came from: the adopter must be able to
      // tell which search answer produced which timeline. Two concurrent
      // downloads complete in either order, and one catalogue page may serve
      // another song's lyric entirely (Gloomsurge's page ships Rolling in the
      // Deep) - without this, "qishui-krc" is an anonymous guess.
      if (text) {
        // NetEase's v1 response also carries an official translation under
        // `tlyric.lyric`, already in plain LRC (`[mm:ss.xx]译文`). It is only
        // attached when it actually holds lines, so a song without one ships
        // nothing extra (verified: the field exists but is empty for many C-pop
        // recordings, and non-empty for e.g. Coldplay / Ed Sheeran).
        const tl = typeof data?.tlyric?.lyric === 'string' ? data.tlyric.lyric : '';
        out.push({
          source: 'netease-yrc',
          text,
          trackName: hit.trackName || '',
          artistName: hit.artistName || '',
          duration: hit.duration || 0,
          ...(tl ? { translation: tl, translationSource: 'netease' } : {}),
        });
      }
    } catch (err) {
      // One broken candidate must not discard the other candidate's answer.
      firstError ??= err;
    }
  }));
  // Only a provider where EVERY candidate failed counts as a failed provider;
  // this keeps the "provider failure" signal alive for allWithStatus.
  if (!out.length && firstError) throw firstError;
  return out;
}

export async function qqProvider(ctx) {
  // c.y.qq.com/soso/fcgi-bin/client_search_cp now routinely returns 500 or
  // hangs until timeout. smartbox_new.fcg answers in ~300ms without login, and
  // u.y.qq.com/cgi-bin/musicu.fcg batches song detail (duration) + encrypted
  // QRC lyric + translation in a single ~310ms POST.
  const hdrs = { Referer: 'https://y.qq.com/', 'User-Agent': BROWSER_UA };
  const fetchSmartbox = async (q) => {
    if (!q) return [];
    const res = await ctx.getJson(
      `https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?format=json&key=${encodeURIComponent(q)}`,
      hdrs,
    );
    return Array.isArray(res?.data?.song?.itemlist) ? res.data.song.itemlist : [];
  };
  const fullQuery = [ctx.title, ctx.artist].filter(Boolean).join(' ');
  let list = await fetchSmartbox(fullQuery);
  if (!list.length) {
    const bare = bareTitle(ctx.title);
    const bareQuery = [bare, ctx.artist].filter(Boolean).join(' ');
    if (bareQuery && bareQuery !== fullQuery) list = await fetchSmartbox(bareQuery);
  }
  if (!list.length && ctx.artist) {
    // Smartbox can miss when a song is indexed under a different artist alias;
    // one title-only probe still stays strictly gated by rankHits + detail duration.
    const titleOnly = bareTitle(ctx.title);
    if (titleOnly && titleOnly !== fullQuery) list = await fetchSmartbox(titleOnly);
  }
  const ranked = rankHits(
    ctx,
    list.map((item) => ({
      trackName: item?.name,
      artistName: item?.singer || '',
      duration: 0,
      item,
    })),
  );
  const out = [];
  let firstError;
  await Promise.all(ranked.slice(0, CANDIDATES_PER_PROVIDER).map(async (hit) => {
    try {
      const songId = Number(hit.item?.id);
      if (!Number.isFinite(songId) || songId <= 0) return;
      const res = await ctx.postJson(
        'https://u.y.qq.com/cgi-bin/musicu.fcg',
        {
          comm: { ct: '19', cv: '1859', uin: '0' },
          detail: { module: 'music.pf_song_detail_svr', method: 'get_song_detail_yqq', param: { song_id: songId, song_type: 0 } },
          lyric: { method: 'GetPlayLyricInfo', module: 'music.musichallSong.PlayLyricInfo', param: { ...QQ_LYRIC_PARAMS, songID: songId } },
        },
        hdrs,
      );
      const lyricData = res?.lyric?.data || res?.req?.data;
      const text = decodeQqLyric(lyricData);
      if (text) {
        const ti = res?.detail?.data?.track_info;
        const detailSingers = Array.isArray(ti?.singer) ? ti.singer.map((s) => s?.name).filter(Boolean).join(', ') : '';
        const translation = decodeQqTranslation(lyricData);
        out.push({
          source: 'qq-qrc',
          text,
          trackName: ti?.name || hit.trackName || '',
          artistName: detailSingers || hit.artistName || '',
          duration: Number(ti?.interval) || hit.duration || 0,
          ...(translation ? { translation, translationSource: 'qq' } : {}),
        });
      }
    } catch (err) {
      firstError ??= err;
    }
  }));
  if (!out.length && firstError) throw firstError;
  return out;
}

export async function kugouProvider(ctx) {
  const query = [ctx.title, ctx.artist].filter(Boolean).join(' ');
  const search = await ctx.getJson(
    `https://mobiles.kugou.com/api/v3/search/song?format=json&keyword=${encodeURIComponent(query)}&page=1&pagesize=8&showtype=1`,
  );
  const list = Array.isArray(search?.data?.info) ? search.data.info : [];
  const ranked = rankHits(
    ctx,
    list.map((item) => ({
      trackName: item?.songname,
      artistName: item?.singername,
      duration: Number(item?.duration) || 0,
      item,
    })),
  );
  const out = [];
  let firstError;
  // Each candidate is an independent two-step chain (krcs search -> download);
  // the chains run concurrently and the per-host pacing inside _request keeps
  // the actual requests spaced.
  await Promise.all(ranked.slice(0, CANDIDATES_PER_PROVIDER).map(async (hit) => {
    try {
      const item = hit.item || {};
      if (!item.hash) return;
      const cand = await ctx.getJson(
        `https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=${encodeURIComponent(item.songname || '')}` +
          `&hash=${item.hash}&duration=${Math.round((Number(item.duration) || 0) * 1000)}&album_audio_id=${item.album_audio_id ?? ''}`,
      );
      const best = (Array.isArray(cand?.candidates) ? cand.candidates : []).find((c) => c && c.id && c.accesskey);
      if (!best) return;
      const dl = await ctx.getJson(
        `https://lyrics.kugou.com/download?ver=1&client=pc&id=${best.id}&accesskey=${encodeURIComponent(best.accesskey)}&fmt=krc&charset=utf8`,
      );
      if (Number(dl?.status) !== 200 || !dl.content) return;
      let text = '';
      try {
        text = decryptKrc(dl.content);
      } catch {
        return;
      }
      if (text) {
        out.push({
          source: 'kugou-krc',
          text,
          trackName: hit.trackName || '',
          artistName: hit.artistName || '',
          duration: hit.duration || 0,
        });
      }
    } catch (err) {
      firstError ??= err;
    }
  }));
  if (!out.length && firstError) throw firstError;
  return out;
}

// --- Qishui (汽水音乐) -------------------------------------------------------
//
// ByteDance's catalogue is a useful fourth voice: it carries douyin-native
// releases the other three never had, and its share page publishes the FULL
// word-level KRC timeline of any track in the open - no login, no signature,
// a plain GET verified live (a GET that answers 200 with an empty body means
// the request was refused; that shape is treated as "no answer", not a crash).
//
// The chain is search -> track_id -> share page:
//   1. `api.qishui.com/luna/pc/search/all?q=` - the PC client's own search.
//     It wants the client's User-Agent and a plausible device fingerprint in
//     the query string, but no auth at all (X-Helios/X-Medusa from older
//     captures are session-bound and now answer 200-with-empty-body; leaving
//     them out entirely works).
//   2. `music.douyin.com/qishui/share/track?track_id=` - SSR HTML with the
//     lyric embedded as `{"lyrics":{"lyricType":"krc","sentences":[...]}}`,
//     words carrying absolute startMs/endMs.
// The sentences JSON is converted to NetEase-yrc-shaped text so the downstream
// parser (parseWordLyric) handles it with zero changes - marker before word,
// absolute times, which is exactly what both formats are.

const LUNA_UA = 'LunaPC/3.5.2(412998333)';
// Any stable-looking device fingerprint is accepted; these match the shape the
// PC client sends (18-digit ids) and have been serving fine without a session.
const QISHUI_DEVICE_ID = '3753066532709850';
const QISHUI_IID = '3753066532713946';

export function qishuiSearchUrl(query) {
  const params = new URLSearchParams({
    aid: '386088',
    app_name: 'luna_pc',
    region: 'cn',
    geo_region: 'cn',
    os_region: 'cn',
    sim_region: '',
    device_id: QISHUI_DEVICE_ID,
    cdid: '',
    iid: QISHUI_IID,
    version_name: '3.5.2',
    version_code: '30050200',
    channel: 'official',
    build_mode: 'master',
    network_carrier: '',
    ac: 'wifi',
    tz_name: 'Asia/Shanghai',
    resolution: '',
    device_platform: 'windows',
    device_type: 'Windows',
    os_version: 'Windows 10',
    fp: QISHUI_DEVICE_ID,
    q: query,
    cursor: '0',
    search_id: randomUUID(),
    search_method: 'input',
  });
  return `https://api.qishui.com/luna/pc/search/all?${params.toString()}`;
}

// Pulls the embedded lyric object out of the share page. There is no DOM here,
// so the JSON is located by its key and extracted with a brace counter - a
// regex can never bracket-match, and the page also embeds unrelated JSON.
export function extractQishuiLyrics(html) {
  const s = String(html || '');
  const key = '"lyrics":{';
  const at = s.indexOf(key);
  if (at === -1) return null;
  const start = at + key.length - 1;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let p = start; p < s.length; p += 1) {
    const c = s[p];
    if (esc) { esc = false; continue; }
    if (c === '\\') { esc = true; continue; }
    if (c === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(s.slice(start, p + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function qishuiJsonToWordText(lyrics) {
  const sentences = Array.isArray(lyrics?.sentences) ? lyrics.sentences : [];
  const lines = [];
  for (const sentence of sentences) {
    const raw = Array.isArray(sentence?.words) && sentence.words.length
      ? sentence.words
      : (sentence?.text
        ? [{ text: sentence.text, startMs: sentence.startMs, endMs: sentence.endMs }]
        : []);
    const startMs = Number(sentence?.startMs);
    const marks = raw
      .map((w) => ({ text: String(w?.text ?? ''), startMs: Number(w?.startMs), endMs: Number(w?.endMs) }))
      .filter((w) => w.text !== '' && Number.isFinite(w.startMs));
    if (!Number.isFinite(startMs) || !marks.length) continue;
    const body = marks.map((w) => {
      const dur = Number.isFinite(w.endMs) && w.endMs > w.startMs
        ? Math.round(w.endMs - w.startMs)
        : 200;
      return `(${Math.max(0, Math.round(w.startMs))},${Math.max(1, dur)},0)${w.text}`;
    }).join('');
    const lastEnd = marks[marks.length - 1].endMs;
    const lineDur = Number.isFinite(lastEnd) && lastEnd > startMs
      ? Math.round(lastEnd - startMs)
      : Math.max(200, marks.reduce((sum, w) => sum + 200, 0));
    lines.push(`[${Math.max(0, Math.round(startMs))},${Math.max(1, lineDur)}]${body}`);
  }
  return lines.join('\n');
}

// The decoration tail a catalogue does not index by: " - Slowed + Reverb",
// " - Nightcore", " - 伴奏". Bare title only strips bracketed tails, and this
// app meets dash-suffixed ones constantly (phonk edits, sped-up uploads).
const EDITION_TAIL_LATIN = /\s*[-–—]\s*[^-–—]*\b(?:slowed|reverb|sped\s*up|speed\s*up|nightcore|remix|remixed|edit|mix|version|instrumental|acoustic|cover)\b[^-–—]*$/i;
const EDITION_TAIL_CJK = /\s*[-–—]\s*[^-–—]*(?:伴奏|纯享|翻唱|高燃|氛围|慢速|加速|降调|升调|女声版|男声版|抖音版)[^-–—]*$/;

export function qishuiBareTitle(title) {
  const raw = String(title == null ? '' : title).trim();
  if (!raw) return '';
  const stripped = raw.replace(EDITION_TAIL_CJK, '').replace(EDITION_TAIL_LATIN, '').trim();
  const bare = bareTitle(stripped) || stripped;
  return bare || raw;
}

function qishuiRowMatchesQuery(row, title, durationSec) {
  if (!row || !row.trackName || !title) return false;
  const want = normTitle(title);
  const got = normTitle(row.trackName);
  if (!want || !got) return false;
  const wantBare = normTitle(qishuiBareTitle(title));
  const gotBare = normTitle(qishuiBareTitle(row.trackName));
  const titleOk = got === want
    || (wantBare && gotBare && gotBare === wantBare)
    || diceSimilarity(got, want) >= MIN_TITLE_SIM;
  if (!titleOk) return false;
  const wantDur = Number(durationSec) || 0;
  const gotDur = Number(row.duration) || 0;
  if (wantDur >= 30 && gotDur > 0 && Math.abs(gotDur - wantDur) > 5) return false;
  return true;
}

export async function qishuiProvider(ctx) {
  const artist = String(ctx.artist || '').trim();
  const title = String(ctx.title || '').trim();
  const durationSec = Number(ctx.durationSec) || 0;
  const startedAt = Date.now();
  // An id beats every query. 汽水's search index simply does not contain
  // user-uploaded recordings (and returns empty_search outside mainland IPs),
  // while the share page serves their krc to anyone who knows the id.
  let knownId = String(ctx.trackId || '').trim();
  if (!/^\d{15,24}$/.test(knownId) && typeof ctx.resolveTrackId === 'function') {
    try {
      knownId = String((await ctx.resolveTrackId({ title, artist, durationSec, staleId: '' })) || '').trim();
    } catch { /* ignore */ }
  }
  let staleByIdRows = [];
  if (/^\d{15,24}$/.test(knownId)) {
    try {
      const { rows } = await qishuiLyricRows(ctx, [{
        trackId: knownId, trackName: title, artistName: artist, duration: durationSec,
      }]);
      if (rows.length && rows.some((r) => qishuiRowMatchesQuery(r, title, durationSec))) {
        return rows;
      }
      staleByIdRows = rows;
      // QueueCache can lag a track switch by ~1s: if the initial id served the
      // previous song's page, ask the resolver once more for the updated id.
      if (typeof ctx.resolveTrackId === 'function') {
        const freshId = String((await ctx.resolveTrackId({ title, artist, durationSec, staleId: knownId })) || '').trim();
        if (/^\d{15,24}$/.test(freshId) && freshId !== knownId) {
          const retry = await qishuiLyricRows(ctx, [{
            trackId: freshId, trackName: title, artistName: artist, duration: durationSec,
          }]);
          if (retry.rows.length) return retry.rows;
        }
      }
    } catch { /* fall through to the text search */ }
  }
  // Three queries, in ascending order of how much they give up:
  //   1. the reported title + artist - right when the catalogue indexes the
  //      edition verbatim;
  //   2. the title with its decoration tail removed + artist. This is the one
  //      that matters on remix uploads: "Stay Alone - Slowed + Reverb DVRST"
  //      returns six other tracks and no album, while "Stay Alone DVRST" puts
  //      the album in top_results, which is the only way to the lyric;
  //   3. artist alone - the douyin-native upload case (see below).
  const bare = qishuiBareTitle(title);
  const queries = [];
  const seen = new Set();
  for (const q of [
    [title, artist].filter(Boolean).join(' '),
    bare && bare !== title ? [bare, artist].filter(Boolean).join(' ') : '',
    artist,
  ]) {
    const key = q.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    queries.push(q);
  }

  let first = [];
  for (const query of queries) {
    const rows = await qishuiSearchPass(ctx, query);
    if (rows.length) return rows;
    if (!first.length) first = rows;
    // Each pass now costs up to three requests (search + album page + lyric),
    // so stop as soon as the round's budget is spent.
    if (Date.now() - startedAt > 7000) break;
  }
  if (first.length) return first;
  return typeof ctx.resolveTrackId === 'function' ? [] : staleByIdRows;
}

// One search + share-page pass for a given query string.
async function qishuiSearchPass(ctx, query) {
  if (!query) return [];
  // getText, not getJson: the search endpoint answers 200 with an EMPTY body
  // when it refuses a request (rate limit / fingerprint dislike), and JSON
  //.parse would turn that routine shape into a thrown "provider failed".
  const raw = await ctx.getText(qishuiSearchUrl(query), { 'User-Agent': LUNA_UA });
  // A refusal is 200 with an empty (or non-JSON) body. It must stay "no answer,
  // not a failure" for the failed flag, but it must not stay INVISIBLE either:
  // the sources panel can only tell a dead fingerprint from an empty catalogue
  // if the refusal is recorded here.
  if (!String(raw || '').trim()) {
    ctx.refused?.add('qishui');
    return [];
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    ctx.refused?.add('qishui');
    return [];
  }
  const group = (Array.isArray(data?.result_groups) ? data.result_groups : [])
    .find((g) => g?.id === 'tracks');
  const list = Array.isArray(group?.data) ? group.data : [];
  const ranked = rankHits(
    ctx,
    list.map((item) => {
      const track = item?.entity?.track || item?.track || {};
      return {
        trackName: track?.name,
        artistName: (track?.artists || []).map((a) => a?.name).filter(Boolean).join(', '),
        duration: Number(track?.duration) > 0 ? Number(track.duration) / 1000 : 0,
        item: track,
      };
    }),
  );
  const out = await qishuiLyricRows(ctx, ranked.slice(0, CANDIDATES_PER_PROVIDER));
  if (out.rows.length || out.error) return finish(out);
  // Text search did not surface a track. 汽水 still may have the ALBUM - see
  // qishuiAlbumFallback.
  const viaAlbum = await qishuiAlbumFallback(ctx, data);
  if (viaAlbum.length) return viaAlbum;
  return finish(out);
}

// The share page for one track id is the only place 汽水 publishes its krc.
export async function qishuiLyricRows(ctx, hits) {
  const rows = [];
  let error = null;
  await Promise.all((hits || []).map(async (hit) => {
    try {
      const trackId = String(hit.trackId ?? hit.item?.id ?? '');
      if (!/^\d+$/.test(trackId)) return;
      const html = await ctx.getText(
        `https://music.douyin.com/qishui/share/track?track_id=${trackId}`,
        { 'User-Agent': BROWSER_UA },
      );
      const lyrics = extractQishuiLyrics(html);
      if (!lyrics) return;
      const text = qishuiJsonToWordText(lyrics);
      if (!text) return;
      // Identity comes from the PAGE, never from the hit. A hit is what we
      // asked for; only the page says what it actually served. These differ
      // whenever the id was stale - and 汽水's queue cache hands out stale ids
      // routinely (see soda-now.js), so stamping the sample's own title/artist
      // onto an arbitrary page's lyric makes every downstream gate compare the
      // recording to itself and pass. That is how one Japanese song's krc was
      // adopted for every track played afterwards.
      const page = qishuiPageIdentity(html);
      rows.push({
        source: 'qishui-krc',
        text,
        trackName: page?.trackName || hit.trackName || '',
        artistName: page?.artistName || hit.artistName || '',
        duration: page?.durationSec || hit.duration || 0,
      });
    } catch (err) {
      error ??= err;
    }
  }));
  return { rows, error };
}

// ---------------------------------------------------------------------------
// Album fallback
// ---------------------------------------------------------------------------
// Field case (2026-11-14): "Stay Alone - Slowed + Reverb" by DVRST plays in 汽水
// and its own player shows lyrics, but /search never lists the track in its
// six-item `tracks` group - for any spelling, including the exact title, and
// including the artist. Text search simply does not index it.
//
// Its `top_results` group DOES carry the album ("Stay Alone" / DVRST), and the
// album share page embeds the complete track list in a `_ROUTER_DATA` blob,
// ids included. So the way in is: album hit -> album page -> pick the track by
// title AND duration -> lyric by id. Duration is required here: that album has
// both the 190s original and the 219s "Slowed + Reverb" cut, and only the
// second one carries the lyric.
//
// Cost: two extra requests, and only on the path where text search returned
// nothing.

// `_ROUTER_DATA = {...};` sits inline in the HTML. Brace-counting is safer than
// a regex: the value contains nested objects and </script>-looking strings.
export function qishuiRouterData(html) {
  const src = String(html || '');
  const at = src.indexOf('_ROUTER_DATA');
  if (at < 0) return null;
  const start = src.indexOf('{', at);
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < src.length; i += 1) {
    const ch = src[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(src.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

// What the share page says it is: the recording's own name, artist and length,
// read from the same `_ROUTER_DATA` blob the album path uses.
//
// This exists because a share page is fetched BY ID, and an id can be wrong.
// Nothing in the response is tied to the request that produced it, so without
// this the caller has no way to tell "this is the recording I asked for" from
// "this is whatever that id happens to be" - and the word-only identity gate
// downstream would then be handed the requested identity twice, i.e. a
// tautology that always passes.
export function qishuiPageIdentity(html) {
  const page = qishuiRouterData(html)?.loaderData?.track_page;
  const audio = page && page.audioWithLyricsOption;
  if (!audio || typeof audio !== 'object') return null;
  const durationSec = Number(audio.duration) > 0 ? Number(audio.duration) : 0;
  return {
    trackId: String(audio.track_id || ''),
    trackName: String(audio.trackName || ''),
    artistName: String(audio.artistName || ''),
    durationSec,
  };
}

// The album entity that best names this recording, from top_results first (the
// exact album sits there even when the track does not) and albums second.
export function qishuiPickAlbum(data, ctx) {
  const wantTitle = normTitle(ctx.title || '');
  const wantArtist = normArtist(ctx.artist || '');
  const groups = Array.isArray(data?.result_groups) ? data.result_groups : [];
  const seen = new Set();
  let best = null;
  for (const id of ['top_results', 'albums']) {
    const group = groups.find((g) => g?.id === id);
    for (const item of group?.data || []) {
      const album = item?.entity?.album;
      if (!album || !album.id || seen.has(String(album.id))) continue;
      seen.add(String(album.id));
      const titleSim = diceSimilarity(normTitle(album.name || ''), wantTitle);
      const artistSim = wantArtist
        ? diceSimilarity(normArtist((album.artists || []).map((a) => a?.name).filter(Boolean).join(', ')), wantArtist)
        : 1;
      if (titleSim < 0.85) continue;
      if (artistSim < 0.5) continue;
      const score = titleSim * 2 + artistSim;
      if (!best || score > best.score) best = { id: String(album.id), name: album.name, score };
    }
  }
  return best;
}

export function qishuiAlbumTracks(html) {
  const data = qishuiRouterData(html);
  const page = data?.loaderData?.album_page || {};
  const list = Array.isArray(page.trackList) ? page.trackList : [];
  const albumArtist = (page.album?.artists || []).map((a) => a?.name).filter(Boolean).join(', ');
  return list
    .filter((t) => t && t.id && t.name)
    .map((t) => ({
      id: String(t.id),
      name: t.name,
      artistName: (t.artists || []).map((a) => a?.name).filter(Boolean).join(', ') || albumArtist,
      // The album page reports milliseconds, like the search endpoint.
      duration: Number(t.duration) > 0 ? Number(t.duration) / 1000 : 0,
    }));
}

// Title must be essentially identical, and the running time must agree when
// both sides know it. Dropping the duration check here is how you end up
// serving the 190s original's timing to the 219s slowed cut.
export function qishuiPickAlbumTrack(tracks, ctx) {
  const wantTitle = normTitle(ctx.title || '');
  const wantDur = Number(ctx.durationSec) || 0;
  const scored = [];
  for (const track of tracks || []) {
    const titleSim = diceSimilarity(normTitle(track.name || ''), wantTitle);
    if (titleSim < 0.9) continue;
    const durErr = wantDur > 0 && track.duration > 0 ? Math.abs(track.duration - wantDur) : 0;
    if (wantDur > 0 && track.duration > 0 && durErr > 3) continue;
    scored.push({ track, score: titleSim * 2 - durErr * 0.2 });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.track || null;
}

async function qishuiAlbumFallback(ctx, data) {
  const album = qishuiPickAlbum(data, ctx);
  if (!album) return [];
  try {
    const html = await ctx.getText(
      `https://music.douyin.com/qishui/share/album?album_id=${album.id}`,
      { 'User-Agent': BROWSER_UA },
    );
    const hit = qishuiPickAlbumTrack(qishuiAlbumTracks(html), ctx);
    if (!hit) return [];
    const { rows } = await qishuiLyricRows(ctx, [{
      trackId: hit.id,
      trackName: hit.name,
      artistName: hit.artistName,
      duration: hit.duration,
    }]);
    return rows;
  } catch {
    return [];
  }
}

function finish({ rows, error }) {
  if (!rows.length && error) throw error;
  return rows;
}

export const DEFAULT_PROVIDERS = [neteaseProvider, qqProvider, kugouProvider, qishuiProvider];

// Settings key for each provider, so the sources panel can toggle them by name
// without this module knowing about the settings schema.
export const PROVIDER_KEYS = new Map([
  [neteaseProvider, 'netease'],
  [qqProvider, 'qq'],
  [kugouProvider, 'kugou'],
  [qishuiProvider, 'qishui'],
]);

export class WordLyricsService {
  constructor({
    fetchImpl = globalThis.fetch,
    timeoutMs = REQUEST_TIMEOUT_MS,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log = () => {},
    providers = DEFAULT_PROVIDERS,
    now = () => Date.now(),
    graceMs = WORD_ANSWER_GRACE_MS,
    hardCapMs = WORD_ANSWER_HARD_CAP_MS,
    // The hard cap deliberately does NOT ride on `sleep`. `sleep` is the window
    // clock a test hand-drives (and which the request pacer also uses), so a
    // test that resolves it instantly or releases it by hand would collapse the
    // cap to zero as well and the round would return before any provider had a
    // chance to answer. `capTimer` is its own hook, defaulting to a real timer.
    capTimer = null,
    health = null,
    resolveTrackId = null,
  } = {}) {
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.sleep = sleep;
    this.log = log;
    this.providers = providers;
    this.now = now;
    this.graceMs = graceMs;
    this.hardCapMs = hardCapMs;
    this.capTimer = capTimer || ((ms) => new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      if (timer && typeof timer.unref === 'function') timer.unref();
    }));
    this.lastByHost = new Map();
    // Per-source breaker + latency: see source-health.js. Injected so the panel
    // reads one snapshot spanning both the line and word pipelines.
    this.health = health || createSourceHealth();
    this.resolveTrackId = typeof resolveTrackId === 'function' ? resolveTrackId : null;
  }

  // Every provider that answers, in provider order.
  //
  // A provider that throws is not an error here: no word-level lyrics is a
  // normal state, and the line-level lyric is already on screen by the time
  // this runs, so a failure only means the fill stays synthesised.
  async all(query) {
    return (await this.allWithStatus(query)).rows;
  }

  // Same answer plus whether any provider failed. The distinction matters to
  // the caller: "this catalogue has nothing" is final, but a timeout or a 5xx
  // is transient - treating it as a permanent miss is how a song ended up
  // line-level for its whole play because one request hiccuped at its start.
  async allWithStatus({ title, artist, durationSec, trackId = '', isUsable = null, hardCapMs = null, isolated = false }) {
    if (!title) return { rows: [], failed: false, elapsedMs: 0, statuses: [], truncated: false };
    const roundSignal = isolated ? null : this._roundSignal();
    const ctx = {
      // Search with the spelling the catalogues index (see foldQuery): YouTube
      // Music reports 周杰倫 while QQ/酷狗/汽水 index 周杰伦, and the raw query
      // came back with covers only.
      title: foldQuery(title),
      artist: foldQuery(artist),
      durationSec,
      // The catalogue id the player itself knows (汽水). When present, the 汽水
      // provider fetches the share page directly and skips text search.
      trackId: String(trackId || ''),
      resolveTrackId: this.resolveTrackId,
      // Providers record routine non-answers here (qishui's 200-with-empty-body
      // refusal). "Refused" means the fingerprint/UA was disliked - the sources
      // panel must be able to tell that apart from an empty catalogue.
      refused: new Set(),
      getJson: (url, headers) => this._request(url, { headers, roundSignal, isolated }),
      getText: (url, headers) => this._request(url, { headers, raw: true, roundSignal, isolated }),
      postJson: (url, body, headers) => this._request(url, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...headers }, roundSignal, isolated }),
    };
    // `isUsable` is the caller's gate for "is this answer worth closing the
    // window on?", and it must be treated as untrusted: a predicate that throws
    // is read as "not usable" (keep waiting) rather than allowed to break the
    // round. The default keeps the pre-gate behaviour - arm on any answer that
    // has rows - which is what callers that pass nothing still want: the manual
    // search panel (lyric-search.js) asks on purpose, wants the fast path, and
    // applies its own ranking/display gates afterwards.
    //
    // The gate may also arrive as an object ({ isUsable, subscribe }) - a gate
    // whose judgment input lands LATE. A word provider can answer before the
    // line-level lyric it must pair against even exists; at that moment the
    // orchestrator's gate can only say "not usable YET", and without a second
    // look that answer would never arm the window no matter how usable it
    // turned out to be. `subscribe` registers a re-judge pass: the orchestrator
    // calls it when the lines arrive, and the pass re-runs the predicate over
    // every already-settled answer, arming the window if one of them now
    // qualifies. Function gates (tests, the manual panel) keep the simple path.
    const usable = typeof isUsable === 'function' ? isUsable
      : (isUsable && typeof isUsable.isUsable === 'function' ? isUsable.isUsable : () => true);
    const subscribe = isUsable && typeof isUsable.subscribe === 'function' ? isUsable.subscribe : null;
    const safeUsable = (rows) => {
      try {
        return !!usable(rows);
      } catch (err) {
        this.log('word lyrics: isUsable threw —', (err && err.message) || String(err));
        return false;
      }
    };
    const startedAt = this.now();
    const count = this.providers.length;
    let failed = false;
    // Providers skipped because their breaker is open. A round that never asked
    // is not evidence the catalogue is empty, so it must not be cached as one.
    let skipped = 0;
    // If EVERY source looks down, the problem is the network, not the sources:/n    // skipping them all would guarantee a silent, empty round for a whole
    // minute. In that state, try anyway.
    const allOpen = this.providers.every((provider) => this.health.wouldSkip(PROVIDER_KEYS.get(provider) || provider.name));
    // One slot per provider, filled up front: the array the caller gets back
    // always holds a row for every provider, in provider order, and never a
    // hole - even when this returns before the slow providers are done. A row
    // still marked 'pending' means "we do not know", which the caller must not
    // read as the catalogue being empty ('empty' means the catalogue is known
    // to have nothing, and that distinction is load-bearing downstream).
    const statuses = this.providers.map((provider) => ({
      provider: PROVIDER_KEYS.get(provider) || provider.name || 'provider',
      status: 'pending',
      candidates: 0,
      ms: 0,
    }));
    const t0s = new Array(count).fill(startedAt);
    const done = new Array(count).fill(false);
    const rowsPer = new Array(count);
    // Armed by the first provider that actually answers with rows. Until then it
    // never resolves, so when nobody answers the race below simply waits for
    // every provider - exactly the behaviour this module had before the grace
    // window existed. Once armed it adds WORD_ANSWER_GRACE_MS on top of that
    // first answer.
    let armGrace = () => {};
    let topPriorityUsable = false;
    const grace = new Promise((resolve) => { armGrace = resolve; });
    const markUsable = (index) => {
      if (index === 0) topPriorityUsable = true;
      armGrace();
    };

    const runOne = async (provider, index) => {
      const key = statuses[index].provider;
      // Breaker open: this source failed its last few rounds, and asking again
      // costs a full timeout while the others keep the answer waiting. Skip it,
      // but say so - `skipped` becomes `failed` below, so the caller retries
      // later instead of remembering a miss.
      if (!allOpen && this.health.isOpen(key)) {
        rowsPer[index] = [];
        done[index] = true;
        skipped += 1;
        statuses[index] = { provider: key, status: 'skipped', candidates: 0, ms: 0 };
        return [];
      }
      t0s[index] = this.now();
      try {
        const rows = await this._one(provider, ctx);
        rowsPer[index] = rows;
        done[index] = true;
        // Three different meanings, and the breaker must not conflate them:
        //   ok      -> a usable answer (clears the streak, records latency)
        //   refused -> rate limited / rejected (a real failure)
        //   empty   -> answered, this song is not in that catalogue (neutral:
        //              not a failure, and not a latency sample either - it
        //              returns fast and would drag the average down)
        const outcome = rows.length ? 'ok' : ctx.refused.has(statuses[index].provider) ? 'refused' : 'empty';
        statuses[index] = {
          provider: statuses[index].provider,
          status: outcome,
          candidates: rows.length,
          ms: this.now() - t0s[index],
        };
        // Arm only on an answer the caller can actually USE. An answer nobody
        // can adopt (a timeline that pairs with nothing, a chart of another
        // recording) must not close the window on the provider that holds the
        // usable one - that is exactly how "Animals" lost its karaoke by 568ms.
        this.health.record(key, { outcome, ms: statuses[index].ms });
        if (rows.length && safeUsable(rows)) markUsable(index);
        return rows;
      } catch (err) {
        rowsPer[index] = [];
        done[index] = true;
        const cancelled = !!(roundSignal && roundSignal.aborted)
          || err === 'superseded'
          || (err && err.name === 'AbortError' && roundSignal && roundSignal.aborted)
          || (err && typeof err.message === 'string' && err.message.endsWith(' cancelled'));
        if (cancelled) {
          statuses[index] = { provider: statuses[index].provider, status: 'cancelled', candidates: 0, ms: this.now() - t0s[index] };
          return [];
        }
        failed = true;
        statuses[index] = { provider: statuses[index].provider, status: 'failed', candidates: 0, ms: this.now() - t0s[index] };
        this.health.noteFail(key);
        this.log('word lyrics:', provider.name || 'provider', 'failed —', (err && err.message) || String(err));
        return [];
      }
    };

    // Re-judge every settled answer against the gate as it stands NOW. Fired
    // by the gate when its judgment input arrives (see `subscribe` above):
    // an answer judged "not usable yet" at arrival time - because the lines it
    // must pair against did not exist yet - gets its second look here, and a
    // usable one arms the window exactly as if it had arrived late. Arming is
    // a one-way resolve, so a re-judge can only ever END a round earlier, and
    // only on an answer the caller said it can use.
    const rejudge = () => {
      for (let i = 0; i < count; i += 1) {
        if (done[i] && Array.isArray(rowsPer[i]) && rowsPer[i].length && safeUsable(rowsPer[i])) {
          markUsable(i);
          return;
        }
      }
    };
    if (subscribe) {
      try {
        subscribe(rejudge);
      } catch (err) {
        this.log('word lyrics: gate subscribe threw —', (err && err.message) || String(err));
      }
    }

    const everyoneDone = Promise.all(this.providers.map((provider, index) => runOne(provider, index)));
    // Grace is measured from the moment the FIRST usable answer lands. It is no
    // longer a fixed 3s: if every source still in flight is one that historically
    // has nothing for these tracks, waiting the full window buys nothing. The
    // shortening is deliberately conservative - one unknown or one productive
    // straggler and the full window stays, because that straggler is exactly the
    // answer worth having.
    const graceTimeout = grace.then(() => {
      const ms = topPriorityUsable
        ? Math.min(TOP_PRIORITY_GRACE_MS, this.graceMs)
        : this._graceFor(statuses, done, t0s);
      return this.sleep(ms);
    });
    // A per-call ceiling: the no-match path has nothing else to wait for, so it
    // can afford to let a slow provider (qishui routinely needs >8s on douyin
    // tracks) finish instead of discarding an answer that is already on its way.
    const hardCap = this.capTimer(hardCapMs || this.hardCapMs);
    // Three racers, not two. Whoever lands first:
    //   'all'   - every provider finished, so the candidate set is complete;
    //   'grace' - a USABLE answer arrived and the others have had graceMs;
    //   'cap'   - the absolute ceiling. This is the only thing that ends a round
    //             in which no usable answer ever arrives (the grace window never
    //             arms then) while providers keep timing out.
    // The providers still in flight are never aborted - nothing here touches
    // their requests - they are simply no longer waited for.
    const settledBy = await Promise.race([
      everyoneDone.then(() => 'all'),
      graceTimeout.then(() => 'grace'),
      hardCap.then(() => 'cap'),
    ]);
    // 'grace' and 'cap' both mean "at least one provider had not settled when we
    // returned", which is what `truncated` has always meant.
    const settledByGrace = settledBy !== 'all';
    if (settledByGrace) {
      // We returned early. A provider that has not settled is not 'empty' (we
      // do not know) and is not a clean miss, so the answer can never be final.
      //
      // `failed` is deliberately OVER-reported here. The caller does not read it
      // as "this recording has no word lyrics"; it reads it as "retry instead
      // of remembering a miss" (orchestrator.js:662, the zero-row branch, and
      // :840, the rows-present-but-rejected branch). A straggler still
      // answering when the grace window closed is exactly the case a second
      // round can rescue, and that retry is capped at one by `wordRetried`, so
      // the extra probe is bounded and can never cost the karaoke.
      failed = true;
    }
    // A fresh snapshot, one object per provider, in order. The in-flight
    // providers keep writing their real outcome into `statuses` after this
    // returns; handing out that very array would let a late answer rewrite the
    // panel's view of a result it has already published.
    const snapshot = statuses.map((status, index) => (done[index]
      ? { ...status }
      : { provider: status.provider, status: 'pending', candidates: 0, ms: this.now() - t0s[index] }));
    const rows = [];
    for (const list of rowsPer) if (Array.isArray(list)) rows.push(...list);
    // `truncated` is the narrow, honest signal the cache decision needs:
    // true iff at least one provider was still in flight when we returned, so
    // this round's `rows` may be an incomplete answer. It is deliberately
    // weaker than `failed` (which also covers real throws and is over-reported
    // on purpose) - the caller uses `truncated` to decide whether a round that
    // failed to pair may be treated as final. `failed` is unchanged.
    // A skipped provider means this round never really asked: never let that be
    // remembered as "no lyric for this recording".
    if (skipped > 0 && rows.length === 0) failed = true;
    return { rows, failed, elapsedMs: this.now() - startedAt, statuses: snapshot, truncated: settledByGrace };
  }

  async _one(provider, ctx) {
    const rows = await provider(ctx);
    const out = Array.isArray(rows) ? rows.filter((row) => row && row.text) : [];
    this.log('word lyrics:', provider.name || 'provider', out.length ? `${out.length} answer(s)` : 'none');
    return out;
  }

  // How long to keep waiting after the first USABLE answer, given what is still
  // in flight.
  //
  // The invariant this protects: shortening the window can never turn a hit into
  // a miss, because the window only opens once something adoptable is already in
  // hand. What it can do is skip a straggler that would have produced a better
  // timeline - so it only applies when every remaining source is a known
  // under-producer (fewer than half its answered rounds ever contained this
  // song). One unknown source, or one that usually delivers, keeps the full
  // window: those are exactly the answers worth waiting for.
  _graceFor(statuses, done, t0s) {
    const now = this.now();
    let need = 0;
    for (let i = 0; i < done.length; i += 1) {
      if (done[i]) continue;
      const key = (statuses[i] && statuses[i].provider) || '';
      const rate = this.health.successRate(key);
      const ewma = this.health.latency(key);
      if (rate === null || !Number.isFinite(ewma) || rate >= 0.5) return this.graceMs;
      // Time this one is still expected to need, minus what it has already had.
      need = Math.max(need, ewma - (now - t0s[i]));
    }
    return Math.max(600, Math.min(this.graceMs, need + 400));
  }

  async _request(url, { method = 'GET', body, headers, raw = false, roundSignal = null, isolated = false } = {}) {
    const host = new URL(url).host;
    // The round's own controller: a track change aborts everything still in
    // flight for the previous recording. Manual searches pass `isolated: true`
    // so a background track switch cannot cancel an explicit user search.
    const signals = [AbortSignal.timeout(this.timeoutMs)];
    if (!isolated) signals.push(roundSignal || this._roundSignal());
    const signal = signals.length === 1 ? signals[0] : AbortSignal.any(signals);
    // Reserve the next per-host slot synchronously so concurrent callers space
    // out cleanly instead of waking together on the same timestamp.
    const now = this.now();
    const prev = this.lastByHost.get(host) || 0;
    const scheduled = Math.max(now, prev + HOST_MIN_INTERVAL_MS);
    this.lastByHost.set(host, scheduled);
    const wait = scheduled - now;
    if (wait > 0) await this.sleep(wait);
    // The pacer sleep is not abortable, so a request whose recording is gone may
    // still be waiting here when it is cancelled. Do not fire it.
    if (signal.aborted) throw new Error(`${host} cancelled`);
    const res = await this.fetchImpl(url, {
      method,
      body,
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...headers },
      signal,
    });
    if (!res.ok) throw new Error(`${host} ${res.status}`);
    return raw ? res.text() : res.json();
  }

  // One controller per round. `cancel()` is called by the orchestrator when the
  // recording changes; the next request lazily opens a fresh round.
  _roundSignal() {
    if (!this._round || this._round.signal.aborted) this._round = new AbortController();
    return this._round.signal;
  }

  // Abort every request belonging to the current round. Safe to call when no
  // round is open, and safe to call twice.
  cancel() {
    if (this._round && !this._round.signal.aborted) this._round.abort('superseded');
    this._round = null;
  }
}
