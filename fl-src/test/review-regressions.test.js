// Regression tests for the post-2.5.2 review:
//   1. Karaoke sweeps across each word's own sung duration instead of stretching
//      across intra-line pauses to the next word's start.
//   2. Centered feather mask in overlay.css stays 0px at fill-x=0 and centres
//      the ramp on fill-x during playback; overlay avoids HTCAPTION drag traps.
//   3. Soda QueueCache matches tracks from `playables` even when `lastPlayedKey`
//      lags a track switch, and qishuiProvider refreshes stale trackIds.
//   4. Orchestrator prefers the active player's native word timeline when a
//      foreign line-level catalogue carries a shifted master offset.
//   5. wordAgreement + attachWordParts do not poison a real word row when an
//      adjacent ad-lib stub sits inside the tolerance window.
//   6. Settings allows clearing hotkeys (Backspace/Delete -> '') and keeps
//      fallback colour pickers + startHidden + showMetaOnTrackChange operable.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { Karaoke } from '../src/renderer/overlay/karaoke.js';
import { parseSodaQueue, findSodaTrackInJson } from '../src/main/services/soda-now.js';
import { qishuiProvider } from '../src/main/services/wordlyric.js';
import { Orchestrator } from '../src/main/services/orchestrator.js';
import { attachWordParts } from '../src/main/services/lrc.js';
import { pickSession } from '../src/main/services/session-picker.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const readSrc = (rel) => fs.readFileSync(path.join(here, '..', 'src', rel), 'utf8');

const packSoda = (obj) => Buffer.concat([
  Buffer.from('LUNA', 'latin1'),
  zlib.gzipSync(Buffer.from(JSON.stringify(obj), 'utf8')),
]);

test('Karaoke sweeps over each word duration instead of lagging across intra-line pauses', () => {
  const k = new Karaoke();
  // Word 1 sung 1.00s..1.40s, followed by a 0.60s pause before Word 2 at 2.00s..2.50s.
  k.loadFromParts([
    { words: '路', startTimeMs: 1000, durationMs: 400 },
    { words: '任', startTimeMs: 2000, durationMs: 500 },
  ]);
  const kids = [
    { offsetLeft: 0, offsetWidth: 20 },
    { offsetLeft: 20, offsetWidth: 20 },
  ];
  assert.equal(k.measure({ children: kids }, [[0, 1], [1, 2]]), true);
  // Halfway through Word 1's actual 400ms sung span (1.20s) -> 50% of 20px = 10px.
  assert.ok(Math.abs(k.xAt(1.2) - 10) < 0.01, `expected 10px at 1.2s, got ${k.xAt(1.2)}`);
  // At 1.40s Word 1 is completely sung -> must reach 20px instead of sitting at 40%.
  assert.equal(k.xAt(1.4), 20);
  // During the pause (1.70s) it holds cleanly at Word 1's right edge.
  assert.equal(k.xAt(1.7), 20);
});

test('overlay.css centres feather ramp and avoids -webkit-app-region:drag mouse swallowing', () => {
  const css = readSrc('renderer/overlay/overlay.css');
  const js = readSrc('renderer/overlay/overlay.js');
  assert.doesNotMatch(css, /-webkit-app-region:\s*drag/, 'HTCAPTION drag regions swallow hover, wheel, and contextmenu on Windows');
  assert.match(css, /body\.unlocked #hover-actions\s*\{/, 'unlocked overlay must reveal hover actions');
  assert.match(css, /var\(--feather\)\s*\*\s*0\.5/, 'feather mask must centre on --fill-x');
  assert.match(js, /setPointerCapture/, 'unlocked card must support pointer-based window dragging');
});

test('parseSodaQueue resolves current track from playables when lastPlayedKey lags', () => {
  const raw = {
    'u_1:feed': {
      savedAt: 1700000000000,
      lastPlayedKey: 'track-1111111111111111111',
      playables: [
        {
          key: 'track-1111111111111111111',
          track: { id: '1111111111111111111', name: 'Previous Song', duration: 180000, artists: [{ name: 'Old Artist' }] },
        },
        {
          key: 'track-2222222222222222222',
          track: { id: '2222222222222222222', name: 'Made For The Game', duration: 179310, artists: [{ name: 'Cartoon' }, { name: 'JESSEE' }] },
        },
      ],
    },
  };
  const buf = packSoda(raw);
  assert.equal(parseSodaQueue(buf), '1111111111111111111');
  assert.equal(
    parseSodaQueue(buf, { title: 'Made For The Game', artist: 'Cartoon, JESSEE', durationSec: 179.31 }),
    '2222222222222222222',
  );
  assert.equal(findSodaTrackInJson(raw, { title: 'Nonexistent Song', artist: 'Nobody', durationSec: 200 }), '');
});

test('qishuiProvider rejects stale trackId and retries via resolveTrackId', async () => {
  const makeShareHtml = (id, name, artist, dur) => {
    const data = {
      loaderData: {
        track_page: {
          audioWithLyricsOption: {
            track_id: id,
            trackName: name,
            artistName: artist,
            duration: dur,
            lyrics: { sentences: [{ startMs: 1000, words: [{ text: 'real words', startMs: 1000, endMs: 2000 }] }] },
          },
        },
      },
    };
    return `<html><script>window._ROUTER_DATA = ${JSON.stringify(data)};</script></html>`;
  };

  const staleId = '1111111111111111111';
  const freshId = '2222222222222222222';
  const askedUrls = [];
  const rows = await qishuiProvider({
    title: 'New Track',
    artist: 'Real Singer',
    durationSec: 175,
    trackId: staleId,
    resolveTrackId: async ({ staleId: seenStale }) => (seenStale === staleId ? freshId : ''),
    refused: new Set(),
    getText: async (url) => {
      askedUrls.push(url);
      if (url.includes(staleId)) return makeShareHtml(staleId, 'Old Track', 'Other Singer', 210);
      if (url.includes(freshId)) return makeShareHtml(freshId, 'New Track', 'Real Singer', 175);
      return '{"extra":{"empty_search":1}}';
    },
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].trackName, 'New Track');
  assert.equal(askedUrls.length, 2);
});

test('Orchestrator prefers native Qishui word timeline over shifted foreign partial pairing', () => {
  const orch = new Orchestrator({
    cache: {},
    client: {},
    providerRank: (src) => ['qishui', 'qq', 'netease'].indexOf(src.split('-')[0]),
  });
  // 10 NetEase lines shifted +0.76s relative to Qishui audio; QQ matches 5/10 (+0.76s),
  // while Qishui KRC has all 10 lines at exact Qishui audio timestamps.
  const neLines = Array.from({ length: 10 }, (_, i) => ({
    t: 10.76 + i * 5,
    text: `lyric line number ${i} here`,
  }));
  const qqText = Array.from({ length: 5 }, (_, i) => {
    const ms = Math.round((10.76 + i * 5) * 1000);
    return `[${ms},2000]lyric (${ms},1000)line number ${i} here(${ms + 1000},1000)`;
  }).join('\n');
  const qsText = Array.from({ length: 10 }, (_, i) => {
    const ms = (10 + i * 5) * 1000;
    return `[${ms},2000](${ms},2000,0)lyric line number ${i} here`;
  }).join('\n');

  const sample = {
    aumid: '汽水音乐',
    mediaId: '7696078286631487494',
    title: 'Made For The Game',
    artist: 'Cartoon',
    endTimeSec: 62,
  };
  const payload = {
    source: 'netease',
    wordCandidates: [
      { source: 'qishui-krc', trackName: 'Made For The Game', artistName: 'Cartoon', duration: 62, text: qsText },
      { source: 'qq-qrc', trackName: 'Made For The Game', artistName: 'Cartoon', duration: 62, text: qqText },
    ],
  };
  const applied = orch._applyWordLyrics(neLines, payload, sample);
  assert.equal(applied.wordSource, 'qishui-krc');
  assert.equal(applied.wordOnly, true);
  assert.equal(applied.lines.length, 10);
  assert.equal(applied.lines[0].t, 10);
});

test('attachWordParts does not let an ad-lib line poison the next real word row', () => {
  const lines = [
    { t: 1.0, text: 'opening line one' },
    { t: 5.0, text: 'opening line two' },
    { t: 10.0, text: 'yeah' },
    { t: 10.2, text: 'real chorus sentence here' },
  ];
  const wordLines = [
    { t: 1.0, text: 'opening line one', parts: [{ words: 'opening line one', startTimeMs: 1000, durationMs: 1000 }] },
    { t: 5.0, text: 'opening line two', parts: [{ words: 'opening line two', startTimeMs: 5000, durationMs: 1000 }] },
    { t: 10.25, text: 'real chorus sentence here', parts: [{ words: 'real chorus sentence here', startTimeMs: 10250, durationMs: 1500 }] },
  ];
  const matched = attachWordParts(lines, wordLines, { minShare: 0.5 });
  assert.equal(matched, 3);
  assert.equal(lines[2].parts, undefined);
  assert.ok(Array.isArray(lines[3].parts) && lines[3].parts.length === 1);
});

test('settings supports clearing hotkeys with Backspace/Delete and keeps field-reset enabled', () => {
  const js = readSrc('renderer/settings/settings.js');
  assert.match(js, /e\.key === 'Backspace' \|\| e\.key === 'Delete'/, 'hotkey input must clear on Backspace/Delete');
  assert.doesNotMatch(js, /if \(group === 'hotkeys' && String\(value\)\.trim\(\) === ''\) continue;/, 'empty hotkey must be saved to unbind');
  assert.match(js, /button:not\(\.field-reset\)/, 'syncDependencies must not disable per-row reset button');
});

test('pickSession keeps event-driven playing music app over paused or stuck browser tabs after 30s', () => {
  const now = 1_800_000_000_000;
  // 汽水音乐 stamps positionSec once at track start (~0.08s) and does not push
  // periodic TimelineProperties updates during normal playback.
  const sodaPlaying = {
    aumid: '汽水音乐',
    mediaId: '7696078286631487494',
    title: '怎么会忘记你',
    artist: '拜德盖Viigho, 果妹',
    status: 'Playing',
    positionSec: 0.087,
    endTimeSec: 254.8,
    timelineUpdatedMs: now - 45_000,
  };
  const pausedChrome = {
    aumid: 'Chrome',
    title: '抖音视频 - 抖音',
    artist: '抖音',
    status: 'Paused',
    positionSec: 18.4,
    endTimeSec: 60,
    timelineUpdatedMs: now - 500,
  };
  const stuckChrome = {
    aumid: 'Chrome',
    title: 'Background Tab',
    artist: 'Web',
    status: 'Playing',
    positionSec: 0,
    endTimeSec: 120,
    timelineUpdatedMs: now - 400,
  };
  const pref = ['chrome.exe', 'msedge.exe'];
  assert.equal(
    pickSession({ sessions: [pausedChrome, sodaPlaying] }, { preferredApps: pref, now }),
    sodaPlaying,
    'paused preferred browser must never hijack an actively playing 汽水音乐 session after 30s',
  );
  assert.equal(
    pickSession({ sessions: [stuckChrome, sodaPlaying] }, { preferredApps: pref, now }),
    sodaPlaying,
    'browser pinned at 0s must not outrank 汽水音乐 mid-song',
  );
});

test('overlay window re-asserts screen-saver topmost on show, blur, and foreground app switch', () => {
  const overlayWin = readSrc('main/overlay-window.js');
  const mainIdx = readSrc('main/index.js');
  assert.match(overlayWin, /export function ensureTopmost\(\)/, 'overlay-window must export ensureTopmost');
  assert.match(overlayWin, /win\.on\('blur',\s*\(\)\s*=>\s*raiseOverlay\(win\)\)/, 'overlay must re-assert topmost on blur');
  assert.match(mainIdx, /ensureTopmost\(\)/, 'applyForeground must re-assert topmost when switching foreground windows');
  assert.match(mainIdx, /app\.on\('second-instance',[\s\S]*?openSettingsPanel\(\)/, 're-launching an already-running instance must surface settings panel');
});

test('every JS/CJS source file in src passes node --check syntax validation', () => {
  const srcRoot = path.join(here, '..', 'src');
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(c?js|mjs)$/.test(entry.name)) files.push(full);
    }
  };
  walk(srcRoot);
  assert.ok(files.length >= 35, `expected >=35 JS files, found ${files.length}`);
  for (const file of files) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  }
});
