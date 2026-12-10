import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { canonicalTrackId } from '../../renderer/shared/track-identity.js';
import { parseLrc } from './lrc.js';

// A TIME_TAG matches the [mm:ss] / [mm:ss.xx] / [mm:ss:xx] forms parseLrc
// accepts. A META_TAG is the ID3-ish header parseLrc ignores.
const TIME_TAG = /\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/;
const META_TAG = /^\[(ti|ar|al|by|offset|re|ve|length):/i;

// User-supplied lyric for one recording: pasted text or a dropped .lrc, which
// must win over every network source for that recording.
//
// Stored as one JSON file per canonical track id, deliberately OUTSIDE
// config.json. This is user content, not a preference: it has to survive
// "restore defaults", it should be trivially backable up, and a person should
// be able to read it in a text editor. The file name is a hash of the very
// identity the resolver uses, so whose lyric it is can never be ambiguous.
export class LocalLyrics {
  constructor(dir) {
    this.dir = dir;
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      // Read-only profile: every call below degrades to "no override".
    }
  }

  _file(sample) {
    const id = canonicalTrackId(sample || {});
    if (!id) return null;
    const name = crypto.createHash('sha1').update(id).digest('hex');
    return path.join(this.dir, `${name}.json`);
  }

  // -> { lrc, title, artist, savedAt } or null. An unreadable or empty file
  // reads as "no override" rather than an error: the network path is the
  // fallback in both cases, and a corrupt file must not blank the screen.
  read(sample) {
    const file = this._file(sample);
    if (!file) return null;
    let entry = null;
    try {
      entry = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
    if (!entry || typeof entry.lrc !== 'string' || !countLines(entry.lrc)) return null;
    return entry;
  }

  status(sample) {
    const entry = this.read(sample);
    return {
      hasLocal: !!entry,
      trackKey: canonicalTrackId(sample || {}),
      title: (entry && entry.title) || (sample && sample.title) || '',
      artist: (entry && entry.artist) || (sample && sample.artist) || '',
      lines: entry ? countLines(entry.lrc) : 0,
      savedAt: (entry && entry.savedAt) || 0,
    };
  }

  // Accepts plain lyrics too. A user who pastes a lyric sheet without timing
  // still means "use these words"; distributing them evenly across the
  // recording is a guess, but it is a guess that shows the right words at the
  // right moments often enough to be useful, and it is strictly better than
  // refusing the paste. The normalised LRC is what gets stored, so nothing
  // downstream needs to know which form came in.
  set(sample, lrc) {
    const file = this._file(sample);
    if (!file) return { ok: false, error: 'no-track' };
    const text = normalizeLrc(lrc, Number(sample && sample.endTimeSec) || 0);
    const lineCount = countLines(text);
    if (!lineCount) return { ok: false, error: 'empty' };
    const entry = {
      lrc: text,
      title: (sample && sample.title) || '',
      artist: (sample && sample.artist) || '',
      savedAt: Date.now(),
    };
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(entry));
      fs.renameSync(tmp, file);
    } catch {
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      return { ok: false, error: 'write-failed' };
    }
    return {
      ok: true,
      status: {
        hasLocal: true,
        trackKey: canonicalTrackId(sample || {}),
        title: entry.title,
        artist: entry.artist,
        lines: lineCount,
        savedAt: entry.savedAt,
      },
    };
  }

  clear(sample) {
    const file = this._file(sample);
    if (!file) return { ok: false, error: 'no-track' };
    let removed = 0;
    try {
      fs.rmSync(file);
      removed = 1;
    } catch {
      // Nothing stored for this recording: clearing is still a success.
    }
    return { ok: true, removed, status: this.status(sample) };
  }

  // The payload the orchestrator emits when an override exists. Shaped exactly
  // like a line-level provider answer, so the word-level upgrade, the karaoke
  // fill, the offset and the renderer's identity stamp all work unchanged.
  payloadFor(sample) {
    const entry = this.read(sample);
    if (!entry) return null;
    return {
      source: 'local',
      trackName: entry.title || (sample && sample.title) || '',
      artistName: entry.artist || (sample && sample.artist) || '',
      syncedLyrics: entry.lrc,
    };
  }
}

function countLines(text) {
  return parseLrc(text).length;
}

// Already-timed text is kept verbatim (only newlines are normalised) so what
// the user pasted is what the overlay follows. Only an untimed lyric sheet is
// given a timeline.
export function normalizeLrc(text, durationSec) {
  const src = String(text || '').replace(/\r/g, '');
  const physical = src.split('\n');
  if (physical.some((line) => TIME_TAG.test(line))) return src;
  const lines = physical
    .map((line) => line.trim())
    .filter((line) => line && !META_TAG.test(line));
  if (!lines.length) return '';
  // One step before the first line and one after the last, so an evenly
  // distributed sheet neither starts at 0:00 nor overruns the outro.
  const span = durationSec > 5 ? durationSec : lines.length * 4;
  const step = span / (lines.length + 1);
  return lines
    .map((line, i) => `${stamp(step * (i + 1))}${line}`)
    .join('\n');
}

function stamp(seconds) {
  const centis = Math.round(Math.max(0, seconds) * 100);
  const totalSec = Math.floor(centis / 100);
  const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const ss = String(totalSec % 60).padStart(2, '0');
  const cs = String(centis % 100).padStart(2, '0');
  return `[${mm}:${ss}.${cs}]`;
}
