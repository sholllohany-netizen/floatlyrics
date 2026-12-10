import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { normArtist, normBase, normTitle } from './textnorm.js';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
// Hard ceiling on live entries. 30 days of TTL is a time bound, not a size
// bound: at ~17KB an entry (measured on a real 594-entry cache) 1500 entries is
// ~25MB, and stats() has to walk every one of them.
const MAX_ENTRIES = 1500;
// Bumped whenever the matching rules change in a way that can invalidate an
// earlier verdict. Without it a wrong lyric lives out its 30-day TTL: an
// edition-mismatched "After Hours - Live" was served for two weeks because the
// key described the recording, never the rules that accepted it.
const MATCH_POLICY = 'p2';

// Disk + LRU cache for resolved lyrics.
//
// Positive entries live 30 days (a recording's timeline does not change);
// negative entries only 6 hours, so a track that LRCLIB gains overnight starts
// showing up the same day instead of after a month.
export class LyricCache {
  constructor(dir, {
    positiveMs = 30 * DAY,
    negativeMs = 6 * HOUR,
    lruSize = 50,
    now = () => Date.now(),
  } = {}) {
    this.dir = dir;
    this.positiveMs = positiveMs;
    this.negativeMs = negativeMs;
    this.lruSize = lruSize;
    this.now = now;
    this.mem = new Map();
    fs.mkdirSync(dir, { recursive: true });
  }

  keyFor({ title, artist, album, endTimeSec, mediaId }) {
    const duration = Number.isFinite(Number(endTimeSec)) && Number(endTimeSec) > 0 ? Math.round(Number(endTimeSec)) : '';
    const identity = typeof mediaId === 'string' ? mediaId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 128) : '';
    const raw = [normTitle(title), normArtist(artist), normBase(album || ''), duration, identity, MATCH_POLICY].join('|');
    return crypto.createHash('sha1').update(raw).digest('hex');
  }

  _file(key) {
    return path.join(this.dir, `${key}.json`);
  }

  _fresh(entry) {
    if (!entry || typeof entry.savedAt !== 'number') return false;
    const ttl = entry.kind === 'positive' ? this.positiveMs : this.negativeMs;
    return this.now() - entry.savedAt < ttl;
  }

  // -> { kind, entry } or null. Expired entries are evicted on sight.
  get(key) {
    if (this.mem.has(key)) {
      const entry = this.mem.get(key);
      this.mem.delete(key);
      this.mem.set(key, entry);
      if (this._fresh(entry)) return { kind: entry.kind, entry };
      this.mem.delete(key);
    }
    let entry = null;
    try {
      entry = JSON.parse(fs.readFileSync(this._file(key), 'utf8'));
    } catch {
      return null;
    }
    if (!this._fresh(entry)) {
      try {
        fs.rmSync(this._file(key));
      } catch {
        // already gone
      }
      return null;
    }
    this._remember(key, entry);
    return { kind: entry.kind, entry };
  }

  setPositive(key, payload) {
    this._write(key, { savedAt: this.now(), kind: 'positive', payload });
  }

  setNegative(key, reason) {
    this._write(key, { savedAt: this.now(), kind: 'negative', reason });
  }

  // The same key usually lives in memory and on disk, so removals are counted
  // per key rather than per place.
  clearNegative() {
    this._stats = null;
    const removed = new Set();
    for (const [key, entry] of [...this.mem]) {
      if (entry.kind === 'negative') {
        this.mem.delete(key);
        removed.add(key);
      }
    }
    let names = [];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return removed.size;
    }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      try {
        const entry = JSON.parse(fs.readFileSync(path.join(this.dir, name), 'utf8'));
        if (entry && entry.kind === 'negative') {
          fs.rmSync(path.join(this.dir, name));
          removed.add(name.slice(0, -'.json'.length));
        }
      } catch {
        // unreadable file: leave it alone
      }
    }
    return removed.size;
  }

  // Expired entries are otherwise only evicted when the same key is looked up
  // again - and the key includes the media id, so a track played once may never
  // be looked up again and its file would sit on disk forever. Called once at
  // startup, where the cost is paid before the first lyric request.
  sweep() {
    this._stats = null;
    let removed = 0;
    let names;
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return 0;
    }
    const fresh = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const file = path.join(this.dir, name);
      let entry = null;
      try {
        entry = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        entry = null;
      }
      // An unreadable or malformed file can never produce a hit, so it goes too.
      if (entry && this._fresh(entry)) {
        fresh.push({ file, savedAt: Number(entry.savedAt) || 0 });
        continue;
      }
      try {
        fs.rmSync(file);
        removed += 1;
      } catch {
        // Locked or already gone: leave it for the next start.
      }
    }
    // TTL alone has no ceiling: a heavy listener accumulates thousands of live
    // entries, and every one of them is a file that stats() has to read. Oldest
    // first, because a 30-day hit is worth less than yesterday's.
    if (fresh.length > MAX_ENTRIES) {
      fresh.sort((a, b) => a.savedAt - b.savedAt);
      for (const old of fresh.slice(0, fresh.length - MAX_ENTRIES)) {
        try {
          fs.rmSync(old.file);
          removed += 1;
        } catch {
          // left for the next start
        }
      }
    }
    // Drop what the in-memory LRU still holds that the sweep just invalidated.
    for (const [key, entry] of [...this.mem]) {
      if (!this._fresh(entry)) this.mem.delete(key);
    }
    return removed;
  }

  // Every call here reads, stats and JSON-parses every file in the directory,
  // which measured 320-380ms on a 594-entry cache - and the settings panel asked
  // for it every 4 seconds while it was open. The answer only changes when this
  // class writes or clears something, so it is memoised and invalidated at those
  // points; the TTL is a backstop for changes made by another process.
  stats({ maxAgeMs = 30000 } = {}) {
    const at = this.now();
    if (this._stats && at - this._stats.at < maxAgeMs) return this._stats.value;
    let positive = 0;
    let negative = 0;
    let bytes = 0;
    let names = [];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return { positive: 0, negative: 0, bytes: 0 };
    }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const file = path.join(this.dir, name);
      try {
        bytes += fs.statSync(file).size;
        const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (entry && entry.kind === 'negative') negative += 1;
        else positive += 1;
      } catch {
        // unreadable file: it still occupies bytes, but counts as nothing
      }
    }
    const value = { positive, negative, bytes };
    this._stats = { at, value };
    return value;
  }

  clearAll() {
    this._stats = null;
    this.mem.clear();
    let removed = 0;
    let names = [];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return 0;
    }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      try {
        fs.rmSync(path.join(this.dir, name));
        removed += 1;
      } catch {
        // Locked or already gone: continue clearing remaining entries.
      }
    }
    return removed;
  }

  _write(key, entry) {
    const target = this._file(key);
    const raw = JSON.stringify(entry);
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(tmp, raw);
      fs.renameSync(tmp, target);
    } catch {
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      // Windows antivirus scanners occasionally lock freshly written .tmp files
      // during rename; fall back to a direct write so the entry is not lost.
      try { fs.writeFileSync(target, raw); } catch { /* full or locked disk */ }
    }
    this._stats = null;
    this._remember(key, entry);
  }

  _remember(key, entry) {
    this.mem.delete(key);
    this.mem.set(key, entry);
    while (this.mem.size > this.lruSize) {
      this.mem.delete(this.mem.keys().next().value);
    }
  }
}

