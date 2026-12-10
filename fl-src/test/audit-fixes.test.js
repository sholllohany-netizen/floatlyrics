// Regression tests covering bugs and hardening fixes from the full codebase audit.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { sanitizeSettings } from '../src/main/util/validate.js';
import { choosePicked } from '../src/main/services/source-preference.js';
import { pickSession } from '../src/main/services/session-picker.js';
import { computeAutoHide } from '../src/main/services/visibility-policy.js';
import { parseWordLyric, wordAgreement, attachWordParts } from '../src/main/services/lrc.js';
import { isCjkBody, pickBestMatch, looksInstrumental } from '../src/main/services/match.js';
import { normalizeLrc } from '../src/main/services/local-lyrics.js';
import { qishuiRouterData, extractQrcContent } from '../src/main/services/wordlyric.js';
import { foldT2S } from '../src/renderer/shared/t2s.js';
import { partCharRanges } from '../src/renderer/overlay/lines.js';
import { PRESETS } from '../src/renderer/shared/presets.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const readSrc = (rel) => fs.readFileSync(path.join(here, '..', 'src', rel), 'utf8');

test('validate.js rejects empty/null/boolean/array coercions for numbers', () => {
  for (const bad of ['', '   ', null, false, true, []]) {
    const res = sanitizeSettings({
      appearance: { fontSizePx: bad, strokeWidthPx: bad },
      offsets: { globalMs: bad },
    });
    assert.equal(res.clean.appearance, undefined, `unexpected clean appearance for ${JSON.stringify(bad)}`);
    assert.equal(res.clean.offsets, undefined, `unexpected clean offsets for ${JSON.stringify(bad)}`);
    assert.ok(res.rejected.includes('appearance.fontSizePx'));
    assert.ok(res.rejected.includes('appearance.strokeWidthPx'));
    assert.ok(res.rejected.includes('offsets.globalMs'));
  }
});

test('validate.js blocks prototype-pollution keys in offsets.perSong', () => {
  const perSong = JSON.parse('{"__proto__": 100, "constructor": 200, "prototype": 300, "song|artist": 500}');
  const res = sanitizeSettings({ offsets: { perSong } });
  assert.equal(res.clean.offsets.perSong['song|artist'], 500);
  assert.equal(Object.prototype.hasOwnProperty.call(res.clean.offsets.perSong, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(res.clean.offsets.perSong, 'constructor'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(res.clean.offsets.perSong, 'prototype'), false);
  assert.ok(res.rejected.includes('offsets.perSong'));
});

test('validate.js accepts punctuation Electron hotkeys and rejects malformed ones', () => {
  const ok = sanitizeSettings({
    hotkeys: {
      toggleLock: 'Ctrl+Alt+[',
      toggleVisible: 'Ctrl+Shift+/',
      offsetPlus: 'Alt+=',
    },
  });
  assert.deepEqual(ok.rejected, []);
  assert.equal(ok.clean.hotkeys.toggleLock, 'Ctrl+Alt+[');
  assert.equal(ok.clean.hotkeys.toggleVisible, 'Ctrl+Shift+/');
  assert.equal(ok.clean.hotkeys.offsetPlus, 'Alt+=');

  const bad = sanitizeSettings({
    hotkeys: {
      toggleLock: '++',
      toggleVisible: 'Ctrl++L',
    },
  });
  assert.ok(bad.rejected.includes('hotkeys.toggleLock'));
  assert.ok(bad.rejected.includes('hotkeys.toggleVisible'));
});

test('source-preference expires stale extension when SMTC is absent', () => {
  const browser = { title: 'Song', artist: 'Artist', status: 'Playing', positionSec: 12, endTimeSec: 180 };
  const expired = choosePicked({ browser, browserAgeMs: 20000, smtc: null, vouchMs: 12000 });
  assert.equal(expired.sample, null);
  assert.equal(expired.reason, 'extension-expired');

  const live = choosePicked({ browser, browserAgeMs: 1000, smtc: null, vouchMs: 12000 });
  assert.equal(live.sample, browser);
  assert.equal(live.reason, 'extension-only');
});

test('source-preference prevents paused browser tab from hijacking playing SMTC', () => {
  const browser = { title: 'Old Video', artist: 'YouTube', status: 'Paused', positionSec: 40, endTimeSec: 200 };
  const smtc = { title: 'Real Song', artist: 'Singer', status: 'Playing', positionSec: 15, endTimeSec: 210 };
  const picked = choosePicked({ browser, browserAgeMs: 500, smtc, previousId: '' });
  assert.equal(picked.sample, smtc);
  assert.equal(picked.reason, 'smtc-playing');
});

test('source-preference falls back to SMTC on same track when extension goes quiet', () => {
  const browser = { title: 'Same', artist: 'Art', status: 'Playing', positionSec: 10, endTimeSec: 180 };
  const smtc = { title: 'Same', artist: 'Art', status: 'Playing', positionSec: 12, endTimeSec: 180 };
  const picked = choosePicked({ browser, browserAgeMs: 5000, smtc, freshMs: 2500 });
  assert.equal(picked.sample, smtc);
  assert.equal(picked.reason, 'extension-quiet');
});

test('session-picker does not let a paused browser tab beat a playing timeline-less player', () => {
  const envelope = {
    sessions: [
      { aumid: 'Chrome', title: 'Paused Tab', artist: 'YT', status: 'Paused', positionSec: 60, endTimeSec: 300 },
      { aumid: 'cloudmusic.exe', title: 'Playing Song', artist: 'NetEase', status: 'Playing', positionSec: 0, endTimeSec: 0 },
    ],
  };
  const picked = pickSession(envelope, { preferredApps: ['chrome.exe'] });
  assert.equal(picked.aumid, 'cloudmusic.exe');
});

test('visibility-policy honors hideOnPause on explorer while ignoring explorer for fullscreen', () => {
  const onDesktopPaused = computeAutoHide({
    autoHideFullscreen: true,
    hideOnPause: true,
    foreground: { process: 'explorer.exe', fullscreen: true },
    status: 'Paused',
  });
  assert.equal(onDesktopPaused.hide, true);
  assert.equal(onDesktopPaused.reason, 'pause');

  const onDesktopPlaying = computeAutoHide({
    autoHideFullscreen: true,
    hideOnPause: true,
    foreground: { process: 'explorer.exe', fullscreen: true },
    status: 'Playing',
  });
  assert.equal(onDesktopPlaying.hide, false);

  const onSelfPaused = computeAutoHide({
    autoHideFullscreen: true,
    hideOnPause: true,
    foreground: { process: 'FloatLyrics.exe', fullscreen: false },
    status: 'Paused',
  });
  assert.equal(onSelfPaused.hide, false);
});

test('lrc parseWordLyric handles QRC lines starting with literal parentheses', () => {
  const lines = parseWordLyric('[1000,2000](Oh)(1000,500) yeah(1500,500)');
  assert.equal(lines.length, 1);
  assert.equal(lines[0].text, '(Oh) yeah');
  assert.equal(lines[0].parts.length, 2);
  assert.equal(lines[0].parts[0].words, '(Oh)');
  assert.equal(lines[0].parts[1].words, ' yeah');
});

test('lrc wordAgreement advances cursor so one word line cannot pair twice', () => {
  const lines = [
    { t: 10.0, text: 'line one' },
    { t: 10.2, text: 'line two' },
  ];
  const wordLines = [
    { t: 10.1, text: 'line one', parts: [{ words: 'line one', startTimeMs: 10100, durationMs: 500 }] },
  ];
  const { hits } = wordAgreement(lines, wordLines, 0.5);
  assert.equal(hits.length, 1);
});

test('lrc attachWordParts preserves spaces when merging split Latin fragments', () => {
  const lines = [
    { t: 1.0, text: 'first line here' },
    { t: 5.0, text: 'second line here' },
    { t: 10.0, text: 'hello world today' },
  ];
  const wordLines = [
    { t: 1.0, text: 'first line here', parts: [{ words: 'first line here', startTimeMs: 1000, durationMs: 1000 }] },
    { t: 5.0, text: 'second line here', parts: [{ words: 'second line here', startTimeMs: 5000, durationMs: 1000 }] },
    { t: 10.0, text: 'hello', parts: [{ words: 'hello', startTimeMs: 10000, durationMs: 400 }] },
    { t: 10.6, text: 'world today', parts: [{ words: 'world today', startTimeMs: 10600, durationMs: 800 }] },
  ];
  const matched = attachWordParts(lines, wordLines, { minShare: 0.6 });
  assert.equal(matched, 3);
  assert.equal(lines[2].parts.map((p) => p.words).join(''), 'hello world today');
});

test('match isCjkBody strips LRC timestamps before judging script', () => {
  const shortCjk = {
    syncedLyrics: '[00:01.23]我\n[00:02.34]爱\n[00:03.45]你\n[00:04.56]呀',
  };
  assert.equal(isCjkBody(shortCjk), true);
});

test('match pickBestMatch falls back to acceptable plain candidate if CJK candidate is unacceptable', () => {
  const query = { title: '星光', artist: 'Real Singer', durationSec: 200 };
  const badCjk = {
    source: 'netease',
    trackName: '星光 (翻唱)',
    artistName: 'Totally Wrong Cover Artist',
    duration: 200,
    syncedLyrics: '[00:01.00]这是一段中文歌词\n[00:05.00]测试内容',
  };
  const goodPlain = {
    source: 'lrclib',
    trackName: '星光',
    artistName: 'Real Singer',
    duration: 200,
    syncedLyrics: '[00:01.00]Starlight shining bright\n[00:05.00]Through the night',
  };
  const picked = pickBestMatch([badCjk, goodPlain], query);
  assert.ok(picked);
  assert.equal(picked.candidate.source, 'lrclib');
});

test('match looksInstrumental ignores unrelated instrumental search rows', () => {
  const sample = { title: 'My Vocal Song', artist: 'Singer', album: 'Album' };
  const unrelated = [{ trackName: 'Completely Different Beat', instrumental: true }];
  assert.equal(looksInstrumental(sample, unrelated), false);
});

test('t2s foldT2S handles astral CJK code points without corrupting surrogates', () => {
  assert.equal(foldT2S('𡻕月'), '岁月');
  assert.equal(foldT2S('𰻞'), '𰻝');
});

test('local-lyrics normalizeLrc rounds minute rollover cleanly without [00:60.00]', () => {
  // 1 line across 119.998s -> step = 59.999s -> rounds to 60.00s -> [01:00.00]
  const out = normalizeLrc('Only line', 119.998);
  assert.equal(out, '[01:00.00]Only line');
});

test('wordlyric qishuiRouterData handles braces inside strings and extractQrcContent stops at closing quote', () => {
  const html = '<script>window._ROUTER_DATA = {"loaderData":{"title":"a { } \\"nested\\" } b","ok":true}};</script>';
  const data = qishuiRouterData(html);
  assert.equal(data?.loaderData?.ok, true);
  assert.equal(data?.loaderData?.title, 'a { } "nested" } b');

  const xml = '<LyricInfo LyricContent="[0,1000]hi &amp; bye" ExtraAttr="ignored" />';
  assert.equal(extractQrcContent(xml), '[0,1000]hi & bye');
});

test('lines partCharRanges distributes cleanly over astral/emoji code point counts', () => {
  const text = '🎵Hi';
  const chars = Array.from(text); // 3 code points (vs text.length === 4)
  const ranges = partCharRanges([
    { words: '🎵', startTimeMs: 0, durationMs: 300 },
    { words: 'Hi', startTimeMs: 300, durationMs: 600 },
  ], chars.length);
  assert.deepEqual(ranges, [[0, 1], [1, 3]]);
});

test('presets disable fillColorFromArt and keep sung/unsung contrast visible', () => {
  for (const preset of PRESETS) {
    assert.equal(preset.values.fillColorFromArt, false, `${preset.id} must disable fillColorFromArt`);
    assert.notEqual(
      String(preset.values.colorCurrent).toLowerCase(),
      String(preset.values.colorFill).toLowerCase(),
      `${preset.id} must not use identical current and fill colors`,
    );
  }
});

test('overlay.css omits backdrop-filter and allows meta peek when meta-off', () => {
  const css = readSrc('renderer/overlay/overlay.css');
  assert.ok(!/backdrop-filter/i.test(css), 'overlay.css must not use backdrop-filter');
  assert.match(css, /body\.meta-off:not\(\.meta-peeking\)\s+#meta-row/, 'meta-peeking must reveal #meta-row');
});
