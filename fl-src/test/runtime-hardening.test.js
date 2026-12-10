// Tests for the hardening pass: channel parity under the sandbox, cache stats
// memoisation, and aborting a superseded word-lyric round.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { LyricCache } from '../src/main/services/cache.js';
import { WordLyricsService, qishuiProvider } from '../src/main/services/wordlyric.js';
import { Orchestrator } from '../src/main/services/orchestrator.js';
import { canonicalTrackId } from '../src/renderer/shared/track-identity.js';

// Word-level rows ([startMs,durationMs]<offset,dur,0>text); a plain [mm:ss]
// line carries no word marks and parseWordLyric drops it.
const wordLrc = (count, fromSec, toSec) => {
  const step = (toSec - fromSec) / Math.max(1, count - 1);
  return Array.from({ length: count }, (_, i) => {
    const startMs = Math.round((fromSec + step * i) * 1000);
    return `[${startMs},2500]<0,2500,0>line ${i} of this recording`;
  }).join('\n');
};

const sampleOf = (title, artist, endTimeSec) => ({ title, artist, album: '', endTimeSec, mediaId: '' });

const require = createRequire(import.meta.url);
const SHARED = require('../src/renderer/shared/ipc-channels.cjs');

const inlineChannels = (file) => {
  const text = fs.readFileSync(file, 'utf8');
  const m = text.match(/const CH = \{([\s\S]*?)\n\};/);
  assert.ok(m, `inline channel block not found in ${file}`);
  // eslint-disable-next-line no-new-func
  return new Function(`return {${m[1]}};`)();
};

test('preloads inline exactly the shared channel table', () => {
  for (const file of ['src/preload/overlay.preload.cjs', 'src/preload/settings.preload.cjs']) {
    const inline = inlineChannels(file);
    assert.deepEqual(inline, SHARED, `${file} drifted from ipc-channels.cjs`);
    assert.ok(!fs.readFileSync(file, 'utf8').includes("require('../renderer/shared/ipc-channels.cjs')"),
      `${file} still requires the shared file, which a sandboxed preload cannot resolve`);
  }
});

test('cache stats is memoised and invalidated by a write', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fl-cache-'));
  let clock = 1_000_000;
  const cache = new LyricCache(dir, { now: () => clock });

  cache.setPositive('a', { lines: [] });
  cache.setNegative('b', 'no-match');
  assert.deepEqual(cache.stats(), { positive: 1, negative: 1, bytes: cache.stats().bytes });

  // A file appearing behind the cache's back must not be seen inside the TTL -
  // that is the whole point (the settings panel used to pay 320-380ms per poll).
  fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ savedAt: clock, kind: 'positive', payload: {} }));
  assert.equal(cache.stats().positive, 1);

  // ...but its own writes invalidate immediately.
  cache.setPositive('d', { lines: [] });
  assert.equal(cache.stats().positive, 3);

  // And the TTL is a backstop for outside changes.
  clock += 31_000;
  assert.equal(cache.stats().positive, 3);
  assert.equal(cache.stats().negative, 1);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

test('cache sweep drops the oldest entries beyond the ceiling', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fl-cache-cap-'));
  let clock = 1_000_000;
  const cache = new LyricCache(dir, { now: () => clock });
  for (let i = 0; i < 1505; i += 1) {
    cache.setPositive(`k${i}`, { lines: [] });
    clock += 1;
  }
  const removed = cache.sweep();
  const left = fs.readdirSync(dir).filter((n) => n.endsWith('.json')).length;
  assert.ok(removed >= 5, `expected the overflow to be removed, removed=${removed}`);
  assert.ok(left <= 1500, `expected at most 1500 entries, left=${left}`);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

test('a superseded word round aborts its in-flight request', async () => {
  const seen = [];
  const fetchImpl = (url, opts) => new Promise((resolve, reject) => {
    seen.push(url);
    const timer = setTimeout(() => resolve({ ok: true, json: async () => ({}) }), 5000);
    opts.signal.addEventListener('abort', () => {
      clearTimeout(timer);
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    });
  });
  const svc = new WordLyricsService({ fetchImpl, sleep: () => Promise.resolve() });

  const p = svc._request('https://example.test/one');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(seen.length, 1, 'the request must have started');
  svc.cancel();
  await assert.rejects(p, /abort/i);

  // The next round opens a fresh controller and is not poisoned by the abort.
  const ok = await svc._request('https://example.test/two');
  assert.deepEqual(ok, {});
});

test('a playing sample resolves on the first tick; a paused one still waits', () => {
  const mk = () => {
    const orch = new Orchestrator({ cache: {}, client: {}, onLyrics() {}, onNoLyrics() {} });
    orch.calls = 0;
    orch._resolve = async () => { orch.calls += 1; };
    return orch;
  };
  const base = { title: 'A', artist: 'B', endTimeSec: 180, positionSec: 5, status: 'Playing' };
  const fast = mk();
  fast.onPicked(base);
  assert.equal(fast.calls, 1, 'playing with a playhead must not wait for a second tick');

  const slow = mk();
  const paused = { ...base, status: 'Paused', positionSec: 0 };
  slow.onPicked(paused);
  assert.equal(slow.calls, 0, 'no playhead: keep the two-tick debounce');
  slow.onPicked(paused);
  assert.equal(slow.calls, 1, 'the second identical tick resolves');
});

test('reconcile does not restart a resolve that is already in flight', () => {
  const cache = { keyFor: () => 'k', get: () => null, setPositive() {}, setNegative() {} };
  const orch = new Orchestrator({ cache, client: {}, onLyrics() {}, onNoLyrics() {} });
  let calls = 0;
  orch._resolve = async () => { calls += 1; };
  const sample = { title: 'A', artist: 'B', endTimeSec: 180, positionSec: 3, status: 'Playing' };

  orch.resolveDepth = 1;
  orch.resolveIdentity = canonicalTrackId(sample);
  assert.equal(orch.reconcile(sample), 'resolving');
  assert.equal(calls, 0, 'a second request must not supersede the one already running');

  orch.resolveDepth = 0;
  orch.resolveIdentity = '';
  assert.equal(orch.reconcile(sample), 'resolving');
  assert.equal(calls, 1, 'with nothing in flight it does ask');
});

test('a truncated empty word round gets one longer second chance', async () => {
  // The field case: qishui was still "pending" when the 8s ceiling ended the
  // round, the answer arrived seconds later, and the verdict was already "no
  // lyrics" (Me Manda Foto do Pal - the lyric is in 汽水's own library).
  const ceilings = [];
  const wordLyrics = {
    allWithStatus: async ({ hardCapMs }) => {
      ceilings.push(hardCapMs || 0);
      // The FIRST round is the promise handed to _tryWordOnly below; this stub
      // only ever serves the second chance.
      return {
        rows: [{ source: 'qishui-krc', trackName: 'Song', artistName: 'A', duration: 100, text: wordLrc(8, 2, 90) }],
        failed: false,
        elapsedMs: 6000,
        statuses: [],
        truncated: false,
      };
    },
  };
  const orch = new Orchestrator({
    cache: { keyFor: () => 'k', get: () => null, setPositive() {}, setNegative() {} },
    client: {},
    onLyrics() {},
    onNoLyrics() {},
    wordLyrics,
  });
  const sample = sampleOf('Song', 'A', 100);
  const emitted = [];
  orch.onLyrics = (payload) => emitted.push(payload);
  const adopted = await orch._tryWordOnly(
    sample, 0, 'k',
    Promise.resolve({ rows: [], failed: true, elapsedMs: 8002, statuses: [], truncated: true }),
  );
  // The verdict is not held for the second round...
  assert.equal(adopted, false, 'the verdict must not wait 15 more seconds');
  // ...but the answer is still delivered when it lands.
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(ceilings.length, 1, 'exactly one extra round');
  assert.ok(ceilings[0] >= 15000, `the second round needs a longer ceiling, got ${ceilings[0]}`);
  assert.equal(emitted.length, 1, 'the late answer must still reach the screen');
  assert.equal(emitted[0].wordSource, 'qishui-krc');
});

test('qishui falls back to an artist-only search when the combined query misses', async () => {
  // "Let Me Know" by Herme4: absent from the top six of "Let Me Know Herme4",
  // first result for "Herme4". Six results per search means a shared title can
  // push the real track out of the window entirely.
  const seen = [];
  const ctx = {
    title: 'Let Me Know',
    artist: 'Herme4',
    durationSec: 129.3,
    refused: new Set(),
    getText: async (url) => {
      seen.push(new URL(url).searchParams.get('q'));
      return JSON.stringify({ result_groups: [{ id: 'tracks', data: [] }] });
    },
  };
  const rows = await qishuiProvider(ctx);
  assert.deepEqual(rows, []);
  assert.deepEqual(seen, ['Let Me Know Herme4', 'Herme4'],
    'the miss must be followed by exactly one artist-only query');
});

test('qishui does not retry by artist when there is no artist', async () => {
  const seen = [];
  const ctx = {
    title: 'Let Me Know',
    artist: '',
    durationSec: 129.3,
    refused: new Set(),
    getText: async (url) => {
      seen.push(new URL(url).searchParams.get('q'));
      return JSON.stringify({ result_groups: [{ id: 'tracks', data: [] }] });
    },
  };
  await qishuiProvider(ctx);
  assert.deepEqual(seen, ['Let Me Know'], 'no artist, no second query');
});
