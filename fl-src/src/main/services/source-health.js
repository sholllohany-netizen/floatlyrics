// Per-source health, shared by every network leg of the lyric pipeline.
//
// The field data behind this: over 100 word-level rounds, qq failed 50 times and
// qq/kugou/qishui each needed 3.4-4.7s when they did answer. A failing provider
// was re-asked on every single track and each miss cost its full timeout - the
// round only ends when every provider settles, so one dead source held the
// result for five seconds while the others had already answered.
//
// The breaker is deliberately conservative about what counts as a failure:
//
//   ok       a usable answer          -> clears the streak, records latency
//   empty    answered, nothing for
//            this song                -> NEUTRAL: not a failure, not a sample
//   refused  rate limited / rejected  -> failure
//   failed   timeout, connect, 5xx,
//            unparseable body         -> failure
//
// "Nothing for this song" is how a healthy source behaves on a track it does not
// index. Counting it would disable a source for doing its job, and counting it as
// a latency sample would drag its average down (it returns fast) - which would
// then shorten the wait for it elsewhere. Both are wrong, so it is neutral.
//
// Cooldowns escalate 1 min -> 5 min -> 15 min and never reach "for the day": 25%
// of this user's tracks have no per-character lyrics at all, and a day-long ban
// would turn "this source is flaky" into "this song has no lyrics". During a
// cooldown the source is still probed once every 5 minutes, so a 90-second blip
// costs a couple of tracks rather than half an hour. And when three or more
// distinct sources fail inside a minute, the cause is the local network, not the
// sources: nothing is opened and no tier is escalated.
import fs from 'node:fs';

const DEFAULTS = {
  failureThreshold: 3,
  // Escalating cooldowns. Tier index is capped at the last entry.
  tiers: [60_000, 300_000, 900_000],
  // While cooling down, allow one probe this often, so recovery is noticed
  // quickly instead of at the end of the window.
  probeIntervalMs: 300_000,
  // Quiet period after which the escalation level drops back one step.
  decayMs: 900_000,
  // Network-wide outage guard.
  outageWindowMs: 60_000,
  outageSources: 3,
  namespace: '',
  file: null,
  now: () => Date.now(),
};

const FAILURE_OUTCOMES = new Set(['refused', 'failed']);

export function createSourceHealth(options = {}) {
  const cfg = { ...DEFAULTS, ...options };
  const prefix = cfg.namespace ? String(cfg.namespace) : '';
  const keyOf = (name) => (prefix ? prefix + String(name) : String(name));
  const sources = new Map();
  // Timestamps of recent failures, used only for the outage guard.
  let recentFailures = [];
  let saveTimer = null;

  const entry = (name) => {
    const key = keyOf(name);
    let e = sources.get(key);
    if (!e) {
      e = { fails: 0, tier: 0, openUntil: 0, probedAt: 0, lastFailAt: 0, ewma: 0, samples: 0, oks: 0, empties: 0, lastMs: 0 };
      sources.set(key, e);
    }
    return e;
  };

  const load = () => {
    if (!cfg.file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(cfg.file, 'utf8'));
      for (const [key, value] of Object.entries(raw || {})) {
        if (!value || typeof value !== 'object') continue;
        sources.set(key, {
          fails: 0, tier: 0, openUntil: 0, probedAt: 0, lastFailAt: 0,
          ewma: 0, samples: 0, oks: 0, empties: 0, lastMs: 0,
          ...value,
        });
      }
    } catch {
      // First run, or a torn file: memory-only is correct.
    }
  };

  const save = () => {
    if (!cfg.file || saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      writeNow();
    }, 5000);
    if (saveTimer.unref) saveTimer.unref();
  };

  const writeNow = () => {
    if (!cfg.file) return;
    try {
      const out = {};
      for (const [key, e] of sources) out[key] = { ...e };
      fs.writeFileSync(cfg.file, JSON.stringify(out));
    } catch {
      // Health data is an optimisation; never let it break playback.
    }
  };

  // True while several different sources are failing at once: that is the
  // network, not the sources.
  const outage = () => {
    const now = cfg.now();
    recentFailures = recentFailures.filter((f) => now - f.t <= cfg.outageWindowMs);
    return new Set(recentFailures.map((f) => f.name)).size >= cfg.outageSources;
  };

  const open = (e) => {
    const now = cfg.now();
    const tier = Math.min(e.tier, cfg.tiers.length - 1);
    e.openUntil = now + cfg.tiers[tier];
    e.tier = Math.min(e.tier + 1, cfg.tiers.length);
    e.fails = 0;
    e.probedAt = now;
    save();
  };

  load();

  return {
    // A usable answer: clears the streak, records latency.
    noteOk(name, ms) {
      if (!name) return;
      const e = entry(name);
      const now = cfg.now();
      if (e.tier > 0 && e.lastFailAt && now - e.lastFailAt >= cfg.decayMs) {
        e.tier -= 1;
        e.lastFailAt = now;
      }
      e.fails = 0;
      e.openUntil = 0;
      e.oks += 1;
      if (Number.isFinite(ms) && ms > 0) {
        e.lastMs = ms;
        e.samples += 1;
        // A slow-but-working source is still worth asking last, not never.
        e.ewma = e.samples === 1 ? ms : e.ewma * 0.7 + ms * 0.3;
      }
      save();
    },

    // Answered, but this song is not in that catalogue. Neutral on purpose.
    noteEmpty(name) {
      if (!name) return;
      entry(name).empties += 1;
      save();
    },

    // A source failed to answer (timeout, connection error, 5xx, rate limit).
    // `kind` is informational: everything except 'empty' counts.
    noteFail(name, kind) {
      if (!name) return;
      if (kind === 'empty') { this.noteEmpty(name); return; }
      const e = entry(name);
      const now = cfg.now();
      recentFailures = recentFailures.filter((f) => now - f.t <= cfg.outageWindowMs);
      recentFailures.push({ name: keyOf(name), t: now });
      e.fails += 1;
      e.lastFailAt = now;
      // Three failures in a row, and only when it is not a local outage.
      if (e.fails >= cfg.failureThreshold && !outage()) open(e);
      save();
    },

    // One call per attempt when the caller knows the whole outcome.
    record(name, { outcome = 'ok', ms } = {}) {
      if (outcome === 'empty') return this.noteEmpty(name);
      if (FAILURE_OUTCOMES.has(outcome)) return this.noteFail(name, outcome);
      return this.noteOk(name, ms);
    },

    // Pure read, no half-open transition: used to ask "is EVERY source down?",
    // which is a network problem rather than a source problem.
    wouldSkip(name) {
      const e = sources.get(keyOf(name));
      if (!e || !e.openUntil) return false;
      return cfg.now() < e.openUntil;
    },

    isOpen(name) {
      const e = sources.get(keyOf(name));
      if (!e || !e.openUntil) return false;
      const now = cfg.now();
      if (now >= e.openUntil) {
        // Window over: one clean attempt decides.
        e.openUntil = 0;
        e.fails = 0;
        return false;
      }
      // Half-open probe inside a long cooldown: let one request through every
      // probeIntervalMs, so a recovered source does not sit out the whole tier.
      if (now - e.probedAt >= cfg.probeIntervalMs) {
        e.probedAt = now;
        return false;
      }
      return true;
    },

    // Mean latency of a source, used to ask the fastest one first. Unknown
    // sources sort last rather than being penalised.
    latency(name) {
      const e = sources.get(keyOf(name));
      return e && e.ewma > 0 ? e.ewma : Number.POSITIVE_INFINITY;
    },

    // How often this source actually produced something, among the rounds that
    // got a real answer. Used to decide whether waiting for it is worth it.
    successRate(name) {
      const e = sources.get(keyOf(name));
      if (!e) return null;
      const answered = e.oks + e.empties;
      if (!answered) return null;
      return e.oks / answered;
    },

    samples(name) {
      const e = sources.get(keyOf(name));
      return e ? e.samples : 0;
    },

    rank(names) {
      return [...names].sort((a, b) => this.latency(a) - this.latency(b));
    },

    snapshot() {
      const now = cfg.now();
      const out = {};
      for (const [name, e] of sources) {
        out[name] = {
          fails: e.fails,
          tier: e.tier,
          open: !!e.openUntil && now < e.openUntil,
          cooldownLeftMs: e.openUntil ? Math.max(0, e.openUntil - now) : 0,
          ewma: Math.round(e.ewma),
          samples: e.samples,
          oks: e.oks,
          empties: e.empties,
          successRate: this.successRate(name.replace(prefix, '')) ?? null,
        };
      }
      return out;
    },

    // Exit hook and tests.
    flush() {
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
      writeNow();
    },
  };
}
