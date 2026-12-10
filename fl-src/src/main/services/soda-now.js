// What 汽水音乐 is playing right now, read from its own queue cache.
//
// The desktop client exposes nothing: no local port, no pipe, and its media
// session carries no id (`mediaId` stayed empty for every 汽水 sample). Its id
// is on disk though. `%APPDATA%\SodaMusic\LunaStorage\QueueCache` is a 4-byte
// "LUNA" magic followed by a plain gzip stream:
//
//   LUNA | gzip -> { "u_<uid>:feed": { lastPlayedKey: "track-<19 digits>" }, ... }
//
// `lastPlayedKey` follows the player within about a second, which is fast
// enough to be the source of truth for "which recording is this" - and the id
// unlocks `music.douyin.com/qishui/share/track?track_id=<id>`, where the krc
// for uploads that the search index cannot see does live.
//
// One caveat decides which key to read: the map holds one entry per feed
// (":feed", ":feedMode:feedMode_fresh", ...) and each has its own
// `lastPlayedKey`. Only the feed being played from stays current, so the
// newest `savedAt` wins - see parseSodaQueue.
//
// Everything here fails soft: the file is another program's private cache, so a
// format change must degrade to "no id", never to a crash or a log flood.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { artistSimilarity, diceSimilarity, normTitle } from './textnorm.js';
import { qishuiBareTitle } from './wordlyric.js';

const QUEUE_REL = path.join('SodaMusic', 'LunaStorage', 'QueueCache');
const LUNA_MAGIC = 'LUNA';
// track-7678172305827366948 -> 7678172305827366948
const TRACK_KEY = /^track-(\d{10,24})$/;

function decodeSodaQueue(buf) {
  if (!buf || buf.length < 8) return null;
  if (buf.subarray(0, 4).toString('latin1') !== LUNA_MAGIC) return null;
  try {
    const json = JSON.parse(zlib.gunzipSync(buf.subarray(4)).toString('utf8'));
    return json && typeof json === 'object' ? json : null;
  } catch {
    return null;
  }
}

function titlesMatch(wantRaw, gotRaw) {
  const want = normTitle(wantRaw || '');
  const got = normTitle(gotRaw || '');
  if (!want || !got) return false;
  if (want === got) return true;
  const wantBare = normTitle(qishuiBareTitle(wantRaw || ''));
  const gotBare = normTitle(qishuiBareTitle(gotRaw || ''));
  if (wantBare && gotBare && wantBare === gotBare) return true;
  return diceSimilarity(got, want) >= 0.9;
}

// Searches all feed `playables` in newest-feed-first order for a recording
// matching `hint` ({ title, artist, durationSec }). QueueCache flushes
// `lastPlayedKey` ~1.2s after SMTC announces a track switch, while the upcoming
// track is already sitting in `playables` with its exact 19-digit id, artists
// and millisecond duration. Matching here eliminates the stale-id window on
// track switches AND lets manual search resolve Qishui tracks offline.
export function findSodaTrackInJson(json, hint) {
  if (!json || typeof json !== 'object' || !hint || !hint.title) return '';
  const wantArtist = String(hint.artist || '').trim();
  const wantDurSec = Number(hint.durationSec) > 0 ? Number(hint.durationSec) : 0;
  const feeds = [];
  for (const key of Object.keys(json)) {
    if (!/(:feed|:feedMode:[^:]+)$/.test(key)) continue;
    const feed = json[key];
    if (feed && typeof feed === 'object') {
      feeds.push({ feed, savedAt: Number(feed.savedAt) || 0 });
    }
  }
  feeds.sort((a, b) => b.savedAt - a.savedAt);

  let best = null;
  for (let fi = 0; fi < feeds.length; fi += 1) {
    const { feed } = feeds[fi];
    const playables = Array.isArray(feed.playables) ? feed.playables : [];
    for (const item of playables) {
      const track = item && item.track;
      const idMatch = TRACK_KEY.exec(String(item?.key || ''))
        || (track?.id && /^\d{10,24}$/.test(String(track.id)) ? [null, String(track.id)] : null);
      if (!idMatch || !track || !track.name) continue;
      if (!titlesMatch(hint.title, track.name)) continue;
      const durSec = Number(track.duration) > 0 ? Number(track.duration) / 1000 : 0;
      const durErr = wantDurSec > 0 && durSec > 0 ? Math.abs(durSec - wantDurSec) : 0;
      if (wantDurSec > 0 && durSec > 0 && durErr > 5) continue;
      const artists = Array.isArray(track.artists)
        ? track.artists.map((a) => a?.name).filter(Boolean).join(', ')
        : '';
      const artSim = wantArtist && artists ? artistSimilarity(artists, wantArtist) : 0.8;
      if (wantArtist && artists && artSim < 0.3 && durErr > 1.5) continue;
      const isCurrentKey = item.key === feed.lastPlayedKey ? 50 : 0;
      const score = isCurrentKey + artSim * 100 - durErr * 15 - fi * 2;
      if (!best || score > best.score) best = { id: idMatch[1], score };
    }
  }
  return best ? best.id : '';
}

// Pure, so the format can be tested without a 汽水 install.
export function parseSodaQueue(buf, hint = null) {
  const json = decodeSodaQueue(buf);
  if (!json) return '';
  if (hint && hint.title) {
    const byTrack = findSodaTrackInJson(json, hint);
    if (byTrack) return byTrack;
  }
  // Keys are namespaced per account ("u_<uid>:feed") and per feed mode
  // (":feedMode:feedMode_fresh"). There is no single "current track" field:
  // each feed carries its own `lastPlayedKey`, and only the feed the user is
  // actually playing from keeps it current. Reading the first `:feed` key - the
  // main recommendation feed - was therefore a coin flip that could stay wrong
  // for as long as that feed went unwritten: on 2026-11-23 it froze at the track
  // playing 25 minutes earlier and every song afterwards was handed that id.
  //
  // `savedAt` (epoch ms) says when the feed was last written, so the newest one
  // is the feed in use. Feeds without a usable key are skipped rather than
  // allowed to blank out a stale-but-correct answer.
  let bestId = '';
  let bestSavedAt = -1;
  for (const key of Object.keys(json)) {
    if (!/(:feed|:feedMode:[^:]+)$/.test(key)) continue;
    const feed = json[key];
    if (!feed || typeof feed !== 'object') continue;
    const m = TRACK_KEY.exec(String(feed.lastPlayedKey || ''));
    if (!m) continue;
    const savedAt = Number(feed.savedAt) || 0;
    if (savedAt > bestSavedAt) {
      bestSavedAt = savedAt;
      bestId = m[1];
    }
  }
  return bestId;
}

export function createSodaNow({ appDataDir = '', log = () => {} } = {}) {
  const queuePath = appDataDir ? path.join(appDataDir, QUEUE_REL) : '';
  let cached = '';
  let cachedJson = null;
  let cachedMtime = -1;
  let cachedSize = -1;
  let warned = false;
  const refresh = () => {
    if (!queuePath) return false;
    try {
      const st = fs.statSync(queuePath);
      if (st.mtimeMs === cachedMtime && st.size === cachedSize) return !!cachedJson;
      const buf = fs.readFileSync(queuePath);
      const json = decodeSodaQueue(buf);
      const next = json ? parseSodaQueue(buf) : '';
      // Only advance the stat cache when parse succeeded, so a mid-write
      // truncated read retries on the next tick instead of locking empty.
      if (json) {
        cachedMtime = st.mtimeMs;
        cachedSize = st.size;
        cachedJson = json;
        if (next) cached = next;
      }
      return !!cachedJson;
    } catch {
      if (!warned) {
        warned = true;
        log('汽水 queue cache unreadable:', queuePath);
      }
      return false;
    }
  };
  return {
    // Re-reads only when the file changed; the sampler calls this up to four
    // times a second. When `hint` ({ title, artist, durationSec }) is supplied,
    // resolves the exact track id from `playables` even before `lastPlayedKey`
    // flushes (~1.2s lag on track change).
    trackId(hint = null) {
      if (!refresh()) return '';
      if (hint && hint.title && cachedJson) {
        const matched = findSodaTrackInJson(cachedJson, hint);
        if (matched) return matched;
      }
      return cached;
    },
    // Strict lookup by title/artist/duration only (never returns a stale
    // `lastPlayedKey` for an unrelated song). Used by manual search and retry.
    findTrackId(hint) {
      if (!hint || !hint.title || !refresh() || !cachedJson) return '';
      return findSodaTrackInJson(cachedJson, hint);
    },
  };
}
