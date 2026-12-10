import fs from 'node:fs';

// A bounded record of the decisions that are otherwise invisible.
//
// The overlay is a transparent, frameless, unfocusable window: when a lyric
// fails to follow the music there is no console, no devtools and no error
// dialog to look at afterwards, and "the lyrics didn't change" is all the
// report contains. This file is what makes the next occurrence answerable:
// which source the picker chose, which recording the lyric pipeline resolved,
// and every time the renderer asked for a verdict it did not have.
//
// Deliberately tiny. Only transitions are written - the same kind twice in a
// row is dropped by the caller's `key` - and the file is trimmed to its last
// maxLines lines, so a long session costs a few kB and never grows without
// bound.
export const DEFAULT_MAX_LINES = 400;
export const DEFAULT_TRIM_AT = 600;

export class StateLog {
  constructor(file, { now = () => Date.now(), maxLines = DEFAULT_MAX_LINES, trimAt = DEFAULT_TRIM_AT } = {}) {
    this.file = file;
    this.now = now;
    this.maxLines = maxLines;
    this.trimAt = trimAt;
    this.count = 0;
    // One entry per caller-supplied key. Callers use a handful of fixed keys,
    // so this stays a few entries.
    this.last = new Map();
    // Writes are queued instead of issued synchronously: an append used to block
    // the main process for the duration of a disk write, on the same thread that
    // serves every sample and IPC message. Chaining also keeps the append and
    // the occasional trim from interleaving.
    this.chain = Promise.resolve();
    // The last `maxLines` entries, kept in memory. read() used to re-read and
    // re-parse the whole file, and the settings panel asked for it every ten
    // seconds just to redraw its activity list - a synchronous disk read on the
    // thread that decodes every media sample. The ring is filled once from the
    // file (so the previous session's tail survives a restart) and appended to
    // afterwards.
    this.ring = [];
    this.loaded = false;
    // Hook for the "something happened" push. Called with the entry that was
    // accepted, never for a deduped repeat.
    this.onWrite = null;
    this.onTrim = null;
  }

  _ensureLoaded() {
    if (this.loaded) return;
    this.loaded = true;
    let text = '';
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch {
      return; // first run: nothing on disk yet
    }
    const out = [];
    for (const line of text.split('\n')) {
      if (!line) continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        // A torn last line from a crash is skipped, not fatal.
      }
    }
    this.count = out.length;
    this.ring = out.slice(-this.maxLines);
  }

  _enqueue(task) {
    this.chain = this.chain.then(task, task).catch(() => {});
    return this.chain;
  }

  // Returns true when the entry was accepted for writing. A diagnostic must
  // never be the reason the app fails, so every filesystem error is swallowed.
  write(kind, data, { key } = {}) {
    // Compared without the timestamp, or a value that never changes would be
    // "different" on every sample and the log would be a trace again.
    let payload;
    try {
      payload = JSON.stringify(data);
    } catch {
      return false;
    }
    const dedupeKey = key || kind;
    if (this.last.get(dedupeKey) === payload) return false;
    this.last.set(dedupeKey, payload);
    const entry = { t: this.now(), kind, ...data };
    this._ensureLoaded();
    this.ring.push(entry);
    if (this.ring.length > this.maxLines) this.ring.splice(0, this.ring.length - this.maxLines);
    const line = `${JSON.stringify(entry)}\n`;
    this._enqueue(async () => {
      await fs.promises.appendFile(this.file, line);
      this.count += 1;
      if (this.count > this.trimAt) await this._trimAsync();
    });
    // Fired after the entry is in the ring (so a listener that calls read()
    // sees it) but before the write lands - the push is about what happened,
    // not about the file.
    if (this.onWrite) {
      try { this.onWrite(entry); } catch { /* a listener must never break logging */ }
    }
    return true;
  }

  async _trimAsync() {
    try {
      const text = await fs.promises.readFile(this.file, 'utf8');
      const kept = text.split('\n').filter(Boolean).slice(-this.maxLines);
      await fs.promises.writeFile(this.file, kept.length ? `${kept.join('\n')}\n` : '');
      this.count = kept.length;
      // The ring and the file are kept in the same order and the ring never
      // exceeds maxLines, so one slice is enough to resync.
      this._ensureLoaded();
      this.ring = this.ring.slice(-this.maxLines);
      if (this.onTrim) {
        try { this.onTrim(); } catch { /* same rule as onWrite */ }
      }
    } catch {
      // A failed trim only costs disk space; the next one retries.
    }
  }

  // For diagnostics and tests: every entry written so far that is still in the
  // file, oldest first. Served from memory; the file is read at most once.
  read() {
    this._ensureLoaded();
    return this.ring.slice();
  }
}
