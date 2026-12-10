// Automatic, user-facing nudge for the NetEase CloudMusic lyric-sync fix.
//
// NetEase's desktop client registers an SMTC session but never pushes a
// playhead timeline, so lyrics can only be estimated. The one-click fixer
// (netease-fixer.js) installs BetterNCM + InfLink-rs to make NetEase push a
// real timeline. This module watches the SMTC samples and, once there is
// enough evidence the user is suffering the broken timeline, returns a
// 'prompt' so the caller can show a system notification that leads them to
// the fix; once the fix is applied it watches for the timeline to come back
// and returns 'verify' to confirm success.
//
// All side effects (filesystem) are routed through an injectable fsImpl so the
// logic is fully unit-testable. State is a tiny JSON file kept in app userData.

import fsp from 'node:fs/promises';

const SEVEN_DAYS_MS = 7 * 24 * 3600 * 1000;

// A fix that was applied but never took (user never restarted CloudMusic, the
// plugin's SMTC toggle is still off) must not leave the watch waiting in
// silence forever; after this long, tell the user once instead.
const PENDING_TIMEOUT_MS = 30 * 60 * 1000;

// Wrap node:fs/promises so a missing or unreadable state file reads as null,
// exactly like the injected test fs. writeFile passes through untouched.
function buildDefaultFs() {
  return {
    readFile: async (p) => {
      try {
        return await fsp.readFile(p, 'utf8');
      } catch {
        return null;
      }
    },
    writeFile: (p, text) => fsp.writeFile(p, text),
  };
}

function emptyState() {
  return { dismissed: false, lastPromptedAt: 0, fixPending: false, pendingSince: 0 };
}

export class NeteaseNudge {
  constructor({ statePath, now, fsImpl } = {}) {
    this.statePath = statePath || null;
    this.now = now || (() => Date.now());
    this.fsImpl = fsImpl || buildDefaultFs();
    // In-memory only: resets every launch, so a flaky gap does not keep the
    // user from being prompted again after a restart.
    this.missingRun = 0;
    // observe() runs on every SMTC tick (~0.25s); the parsed state is cached in
    // memory so the file stays the durable copy, not the hot path.
    this._cached = null;
    this._queue = Promise.resolve();
  }

  _serialized(fn) {
    const run = this._queue.then(fn, fn);
    this._queue = run.then(() => {}, () => {});
    return run;
  }

  async _readState() {
    if (this._cached) return { ...this._cached };
    if (!this.statePath) return emptyState();
    const raw = await this.fsImpl.readFile(this.statePath);
    let next;
    if (raw == null) {
      next = emptyState();
    } else {
      try {
        const parsed = JSON.parse(raw);
        next = {
          dismissed: !!parsed.dismissed,
          lastPromptedAt: Number(parsed.lastPromptedAt) || 0,
          fixPending: !!parsed.fixPending,
          pendingSince: Number(parsed.pendingSince) || 0,
        };
      } catch {
        // Corrupt JSON: treat the file as if it were absent.
        next = emptyState();
      }
    }
    this._cached = next;
    return { ...next };
  }

  async _writeState(state) {
    if (this.statePath) {
      await this.fsImpl.writeFile(this.statePath, JSON.stringify(state));
    }
    this._cached = { ...state };
  }

  // Observe one picked SMTC sample. Returns 'prompt' (ask the user to fix
  // now), 'verify' (the fix landed, the timeline is back), 'fix-stale' (the
  // fix was applied but the timeline never came back within the deadline) or
  // null (do nothing yet). Persists state when it changes a cooldown or the
  // fix-pending flag.
  observe(sample) {
    return this._serialized(() => this._observeInner(sample));
  }

  async _observeInner(sample) {
    // 1. Shape guard: empty, no title, or a browser-bridge sample (no timeline
    //    stamp field) carries its own real clock and is none of our business.
    if (!sample) return null;
    if (!sample.title) return null;
    if (!('timelineUpdatedMs' in sample)) return null;

    // 2. Only NetEase CloudMusic needs this; its aumid is "cloudmusic" in some
    //    casing, sometimes with ".exe".
    if (!String(sample.aumid || '').toLowerCase().includes('cloudmusic')) return null;

    // 3. Missing timeline: the ticks-0 epoch (-11644473600000), null, or <= 0.
    //    NaN (an unexpected non-number) is treated as missing too.
    const raw = sample.timelineUpdatedMs;
    const missing = raw == null || !Number.isFinite(Number(raw)) || Number(raw) <= 0;

    // 4. Count consecutive missing-while-Playing runs; anything else resets it.
    if (missing && sample.status === 'Playing') this.missingRun += 1;
    else this.missingRun = 0;

    const state = await this._readState();

    // 5. We asked for the fix: keep waiting while still missing; the moment the
    //    timeline returns, confirm and clear the flag. A fix that never takes
    //    (user never restarted CloudMusic, SMTC left off in the plugin) must
    //    not swallow the state forever: past the deadline, report 'fix-stale'
    //    once and release the flag so the 7-day prompt cycle can resume.
    if (state.fixPending) {
      if (missing) {
        if (this.now() - (Number(state.pendingSince) || 0) > PENDING_TIMEOUT_MS) {
          state.fixPending = false;
          state.pendingSince = 0;
          // Counts as having prompted: the user just got the stale notice, and
          // the regular prompt must not pile on top of it.
          state.lastPromptedAt = this.now();
          await this._writeState(state);
          return 'fix-stale';
        }
        return null;
      }
      state.fixPending = false;
      state.pendingSince = 0;
      await this._writeState(state);
      return 'verify';
    }

    // 6. Outside fixPending: prompt only after enough evidence and a cooldown
    //    longer than a week, so we never nag the same user repeatedly.
    if (
      this.missingRun >= 10 &&
      !state.dismissed &&
      this.now() - state.lastPromptedAt > SEVEN_DAYS_MS
    ) {
      state.lastPromptedAt = this.now();
      await this._writeState(state);
      return 'prompt';
    }

    return null;
  }

  // Called after the fix is applied: start watching for the timeline to return.
  markFixPending() {
    return this._serialized(async () => {
      const state = await this._readState();
      state.fixPending = true;
      state.pendingSince = this.now();
      await this._writeState(state);
    });
  }

  // User ticked "不再提示": never prompt again (verify still works).
  dismiss() {
    return this._serialized(async () => {
      const state = await this._readState();
      state.dismissed = true;
      await this._writeState(state);
    });
  }

  // Read the current state (for callers that want to reason about it).
  async getState() {
    return this._readState();
  }
}

export default NeteaseNudge;
