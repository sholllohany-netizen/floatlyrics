// Tests for search latency, hit-rate, QQ revival, placeholder caching, and manual search UX.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { qqProvider, WordLyricsService } from '../src/main/services/wordlyric.js';
import { LrclibClient } from '../src/main/services/lrclib.js';
import { Orchestrator } from '../src/main/services/orchestrator.js';
import { LyricSearch } from '../src/main/services/lyric-search.js';
import { artistSimilarity } from '../src/renderer/shared/textnorm.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

test('qqProvider queries smartbox_new and batches detail + lyric in one musicu POST', async () => {
  const seen = [];
  const ctx = {
    title: '晴天',
    artist: '周杰伦',
    durationSec: 269,
    refused: new Set(),
    getJson: async (url) => {
      seen.push({ method: 'GET', url });
      return {
        data: {
          song: {
            itemlist: [{ id: '97773', name: '晴天', singer: '周杰伦' }],
          },
        },
      };
    },
    postJson: async (url, body) => {
      seen.push({ method: 'POST', url, keys: Object.keys(body) });
      return {
        detail: {
          code: 0,
          data: { track_info: { name: '晴天', interval: 269, singer: [{ name: '周杰伦' }] } },
        },
        lyric: {
          code: 0,
          data: { crypt: 0, lyric: '[0,1000]故事(0,500)的小黄花(500,500)', trans: '' },
        },
      };
    },
  };
  const rows = await qqProvider(ctx);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, 'qq-qrc');
  assert.equal(rows[0].duration, 269);
  assert.equal(rows[0].artistName, '周杰伦');
  assert.ok(seen[0].url.includes('smartbox_new.fcg'));
  assert.ok(seen[1].keys.includes('detail') && seen[1].keys.includes('lyric'));
});

test('WordLyricsService uses short grace when top-priority provider answers usable', async () => {
  const fastTop = async () => [{ source: 'qishui-krc', text: '[0,1000](0,1000,0)hi' }];
  const slowOther = async () => { await delay(1200); return [{ source: 'kugou-krc', text: '[0,1000]<0,1000,0>hi' }]; };
  const svc = new WordLyricsService({
    providers: [fastTop, slowOther],
    graceMs: 1200,
    hardCapMs: 5000,
  });
  const t0 = Date.now();
  const out = await svc.allWithStatus({ title: 'Song', artist: 'A', durationSec: 180 });
  const elapsed = Date.now() - t0;
  assert.equal(out.rows.length, 1);
  assert.ok(elapsed < 700, `expected early settle from #1 provider, took ${elapsed}ms`);
});

test('LrclibClient.cancel aborts in-flight search without penalizing health', async () => {
  const client = new LrclibClient({
    fetchImpl: (_url, opts) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    }),
    fallback: { search: async () => [] },
  });
  const p = client.search({ title: 'Song', artist: 'Artist', durationSec: 180 });
  await delay(20);
  client.cancel();
  const rows = await p;
  assert.deepEqual(rows, []);
  assert.equal(client.health.snapshot().lrclib?.fails || 0, 0);
});

test('LrclibClient runs bareTitle retry even when raw query returned unusable covers', async () => {
  const asked = [];
  const client = new LrclibClient({
    fetchImpl: async (url) => {
      asked.push(decodeURIComponent(url));
      if (url.includes(encodeURIComponent('ANGEL（Hl Original Music）'))) {
        return {
          ok: true,
          status: 200,
          json: async () => [{
            id: 1, trackName: 'Dancing (Hl Original Music)', artistName: 'Wrong Artist',
            duration: 190, syncedLyrics: '[00:01.00]wrong',
          }],
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => [{
          id: 2, trackName: 'ANGEL', artistName: 'Elowenr',
          duration: 100, syncedLyrics: '[00:01.00]real lyric',
        }],
      };
    },
    fallback: { search: async () => [] },
  });
  const rows = await client.search({ title: 'ANGEL（Hl Original Music）', artist: 'Elowenr', durationSec: 100 });
  assert.ok(rows.some((r) => r.trackName === 'ANGEL' && r.artistName === 'Elowenr'));
  assert.ok(asked.some((u) => u.includes('track_name=ANGEL&')));
});

test('Orchestrator adopts hitPinned long-intro word-only lyrics (Fractured 2 case)', () => {
  const orch = new Orchestrator({ cache: {}, client: {} });
  const krc = [
    '[99000,4000](99000,4000,0)Now the sky is breaking open wide',
    '[105000,4000](105000,4000,0)A tidal wave of sound',
    '[110000,4000](110000,4000,0)Deep inside',
    '[115000,4000](115000,4000,0)You are the melody',
    '[120000,4000](120000,4000,0)The beat is my hammer',
    '[125000,4000](125000,4000,0)Every drop I feel the fall',
    '[130000,3000](130000,3000,0)Your memory still divides me',
  ].join('\n');
  const sample = { title: 'Fractured 2 (Slowed)', artist: 'YaKio', album: '', endTimeSec: 204.521, mediaId: '' };
  const got = orch._adoptWordOnly(sample, [{
    source: 'qishui-krc',
    trackName: 'Fractured 2 (Slowed)',
    artistName: 'YaKio',
    duration: 204.522,
    text: krc,
  }], { strict: true });
  assert.ok(got, 'hitPinned long-intro track must be adopted instead of falling back to instrumental');
  assert.equal(got.lines.length, 7);
});

test('Orchestrator does not cache placeholder before word-only settles', async () => {
  const cached = [];
  const emitted = [];
  let resolveWord;
  const wordPromise = new Promise((r) => { resolveWord = r; });
  const cache = {
    keyFor: () => 'k-ph',
    get: () => null,
    setPositive: (k, p) => cached.push({ k, p }),
    setNegative: () => {},
  };
  const client = {
    search: async () => [{
      id: 'netease:1', source: 'netease', trackName: 'Track', artistName: 'Art',
      duration: 180, syncedLyrics: '[00:05.00]纯音乐，请欣赏',
    }],
  };
  const wordLyrics = { allWithStatus: () => wordPromise };
  const orch = new Orchestrator({ cache, client, wordLyrics, onLyrics: (p) => emitted.push(p), onNoLyrics: () => {} });
  const sample = { title: 'Track', artist: 'Art', album: '', endTimeSec: 180, positionSec: 2, status: 'Playing' };
  orch.onPicked(sample);
  await delay(30);
  assert.equal(cached.length, 0, 'placeholder must not be cached while word round is still pending');
  assert.equal(emitted.length, 0, 'placeholder must not emit before word round finishes');

  resolveWord({ rows: [], failed: false, elapsedMs: 100, statuses: [], truncated: false });
  await delay(30);
  assert.equal(cached.length, 1, 'placeholder is cached once word round confirms no lyrics');
  assert.equal(cached[0].p.placeholder, true);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].placeholder, true);
});

test('Orchestrator still runs bareTitle alternate word search even when a provider failed', async () => {
  const altQueries = [];
  const orch = new Orchestrator({
    cache: { keyFor: () => 'k-alt', get: () => null, setPositive: () => {}, setNegative: () => {} },
    client: { search: async () => [] },
    wordLyrics: { allWithStatus: async () => ({ rows: [], failed: false, elapsedMs: 0, statuses: [] }) },
    onLyrics: () => {},
    onNoLyrics: () => {},
  });
  orch.resolveGeneration = 1;
  orch._askWordLyrics = async (_sample, _gate, q) => {
    if (q) altQueries.push(q);
    return { rows: [], failed: false, elapsedMs: 10, statuses: [] };
  };
  const sample = { title: 'ANGEL（Hl Original Music）', artist: 'Elowenr', album: '', endTimeSec: 100 };
  await orch._tryWordOnly(
    sample, 1, 'k-alt',
    Promise.resolve({ rows: [], failed: true, elapsedMs: 500, statuses: [], truncated: false }),
    { lineRows: [] },
  );
  await delay(30);
  assert.ok(altQueries.some((q) => q.title === 'ANGEL' && q.artist === 'Elowenr'));
});

test('artistSimilarity handles collaborator order swaps and unparenthesised feat credits', () => {
  assert.ok(artistSimilarity('周杰伦 / 费玉清', '费玉清, 周杰伦') >= 0.95);
  assert.ok(artistSimilarity('The Weeknd feat. Daft Punk', 'Daft Punk, The Weeknd') >= 0.9);
  assert.ok(artistSimilarity('周杰伦', '林俊杰') < 0.3);
});

test('LyricSearch passes durationSec, returns preview text, and adopt returns updated rows', async () => {
  let seenLineArgs = null;
  const search = new LyricSearch({
    client: {
      search: async (args) => {
        seenLineArgs = args;
        return [{
          id: 'lrc:1', source: 'lrclib', trackName: '晴天', artistName: '周杰伦',
          duration: 269, syncedLyrics: '[00:01.00]故事的小黄花\n[00:05.00]从出生那年就飘着',
        }];
      },
    },
    wordLyrics: { allWithStatus: async () => ({ rows: [] }) },
  });
  const res = await search.search({ title: '晴天', artist: '周杰伦' }, { current: { title: '晴天', artist: '周杰伦', endTimeSec: 269 } });
  assert.equal(seenLineArgs.durationSec, 269);
  assert.equal(seenLineArgs.isolated, true);
  assert.equal(res.rows.length, 1);
  assert.equal(res.rows[0].preview, '故事的小黄花');
  const adopted = search.adopt(res.searchId, 0);
  assert.equal(adopted.ok, true);
  assert.equal(adopted.rows[0].adopted, true);
});

test('package.json trims electronLanguages to zh-CN and en-US', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'));
  assert.deepEqual(pkg.build.electronLanguages, ['zh-CN', 'en-US']);
});
