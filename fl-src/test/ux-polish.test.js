// UX polish regressions (1.8.3).
//
// Three things the user asked for, each of which is easy to silently undo:
//   1. waiting must not print a promise ("loading") that can turn into a lie;
//      only the status dot breathes.
//   2. the settings page must read like a product, not a manual. Deleted copy
//      grew back twice already, so the budget is asserted, not eyeballed.
//   3. the tray must say which track it is following.
// Plus the bug found while trimming: a card whose body was deleted but whose
// header was left behind, rendering as an empty pill.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(here, '..', 'src', rel), 'utf8');

const overlayCss = read('renderer/overlay/overlay.css');
const overlayJs = read('renderer/overlay/overlay.js');
const trayJs = read('main/tray.js');
const settingsHtml = read('renderer/settings/settings.html');
const settingsCss = read('renderer/settings/settings.css');
const settingsJs = read('renderer/settings/settings.js');

test('the waiting state is a breathing dot, not a loading sentence', () => {
  assert.match(
    overlayCss,
    /#status-dot\.looking\s*\{[^}]*animation:\s*dot-breathe/,
    'status dot must animate while waiting',
  );
  assert.match(overlayCss, /@keyframes\s+dot-breathe/, 'the keyframes must exist');
  assert.match(overlayJs, /function setLooking\(/, 'overlay must own the looking state');
});

test('both lyric callbacks clear the breathing state', () => {
  // A dot that keeps breathing after the answer arrives reads as "still stuck".
  const onLyrics = overlayJs.slice(overlayJs.indexOf('onLyrics'));
  const onNoLyrics = overlayJs.slice(overlayJs.indexOf('onNoLyrics'));
  assert.ok(
    onLyrics.indexOf('setLooking(false)') > -1 &&
      onLyrics.indexOf('setLooking(false)') < onLyrics.indexOf('setPlaceholder'),
    'onLyrics must stop the dot before writing lyrics',
  );
  assert.ok(
    onNoLyrics.indexOf('setLooking(false)') > -1 &&
      onNoLyrics.indexOf('setLooking(false)') < 400,
    'onNoLyrics must stop the dot immediately',
  );
});

test('the tray shows the current track and keeps the tooltip in sync', () => {
  assert.match(trayJs, /state\.now\s*\?/, 'menu must be conditional on a track');
  assert.match(trayJs, /enabled:\s*false/, 'the track row is a label, not a button');
  assert.match(trayJs, /setToolTip\(state\.now\)/, 'tooltip must show the track');
});

test('every setting row owns a control', () => {
  // 2.0 replaced cards with sections; this replaces the old empty-card check.
  // A row with a title and nothing to operate is the same bug in new clothes.
  // Rows are delimited by where the next row starts, not by a naive split on
  // '<div' - the label block is itself a div, and splitting there reports every
  // row as empty.
  const starts = [...settingsHtml.matchAll(/<div [^>]*\bclass="setting[^"]*"[^>]*>/g)].map((m) => m.index);
  assert.ok(starts.length >= 45, `only ${starts.length} rows found`);
  const orphans = [];
  starts.forEach((start, i) => {
    const end = i + 1 < starts.length ? starts[i + 1] : settingsHtml.indexOf('</section>', start);
    const row = settingsHtml.slice(start, end);
    const title = /class="setting-title">([^<]+)</.exec(row);
    const hasControl = /<(input|select|textarea|button)\b/.test(row);
    // 关于 rows are read-only by design: they display a value (<strong>/<code>)
    // and own no control. A row with neither is the failure this guards.
    const readOnly = /<(strong|code)\b/.test(row);
    if (title && !hasControl && !readOnly) orphans.push(title[1]);
  });
  assert.deepEqual(orphans, [], `rows with no control: ${orphans.join(', ')}`);
});
test('the settings page stays short', () => {
  // Every `desc` is a sentence the user has to read before touching a control.
  // Field feedback: "恨不得把所有功能都详细说下去" — the budget is the guard.
  const descs = [...settingsHtml.matchAll(/<(?:p|span|div)[^>]*class="desc"[^>]*>([\s\S]*?)<\/(?:p|span|div)>/g)]
    .map((m) => m[1].replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const chars = descs.reduce((n, t) => n + t.length, 0);
  assert.ok(chars < 1200, `settings copy grew to ${chars} chars across ${descs.length} lines`);
  const longest = descs.reduce((a, b) => (b.length > a.length ? b : a), '');
  assert.ok(longest.length <= 90, `one explanation is ${longest.length} chars: ${longest}`);
});

test('a canned instrumental note is drawn as 纯音乐, never as a lyric line', () => {
  // Field: 若如初见（纯享版）. The source's only line is
  // "此歌曲为没有填词的纯音乐，请您欣赏"; printed as a lyric it read like a song
  // whose first line is that sentence. The branch must come before the normal
  // line handling and must leave the reason as 'instrumental'.
  const body = overlayJs.slice(overlayJs.indexOf('api.onLyrics('));
  const branch = body.indexOf('if (p.placeholder)');
  assert.ok(branch > -1, 'the placeholder payload needs its own branch');
  assert.ok(branch < body.indexOf('cancelNoPlaybackClear()'), 'branch first, before the lyric path');
  const block = body.slice(branch, branch + 900);
  assert.match(block, /reason: 'instrumental'/, 'the meta card reads the reason');
  assert.match(block, /setLines\(\[\]\)/, 'the previous song must be cleared');
  assert.match(block, /setPlaceholder\('纯音乐'\)/, 'the panel says 纯音乐');
});

test('every dependency marker points at a real switch', () => {
  // A row is only dimmed by a marker whose switch exists; a typo here would
  // silently leave the row looking adjustable while doing nothing.
  const names = new Set([...settingsHtml.matchAll(/name="([^"]+)"/g)].map((m) => m[1]));
  const marks = [...settingsHtml.matchAll(/data-needs(?:-off)?="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(marks.length >= 12, `only ${marks.length} dependent rows marked`);
  for (const name of marks) assert.ok(names.has(name), `data-needs="${name}" has no control`);
});

test('an inapplicable row is dimmed and not clickable', () => {
  assert.match(settingsCss, /\.setting\[data-unmet\]\s*\{[^}]*opacity/, 'dimmed');
  assert.match(settingsJs, /function syncDependencies\(/, 'the sync function exists');
  const calls = settingsJs.match(/syncDependencies\(\);/g) || [];
  assert.ok(calls.length >= 2, 'must run on change and after populate');
});

test('the first paint agrees with the defaults file', () => {
  // The rows ship dimmed in the markup so there is no frame of "everything is
  // adjustable" before the script runs. That hardcoded state must match
  // defaults.cjs, or the page lies until the first save.
  const require = createRequire(import.meta.url);
  const d = require('../src/renderer/shared/defaults.cjs');
  const rows = [...settingsHtml.matchAll(/<div ([^>]*data-needs="([^"]+)"[^>]*)>/g)];
  assert.ok(rows.length >= 7, 'dependent rows disappeared');
  for (const [, attrs, sw] of rows) {
    const group = ['appearance', 'behavior', 'karaoke'].find((g) => d[g] && sw in d[g]);
    if (!group) continue;
    const wantsOff = d[group][sw] === false;
    const isOff = attrs.includes('data-unmet');
    assert.equal(isOff, wantsOff, `${sw}: markup says ${isOff ? 'off' : 'on'}, defaults say ${d[group][sw]}`);
  }
});

test('every control still has a name and the page has not lost one', () => {
  const names = [...settingsHtml.matchAll(/name="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(names.length, 53, 'settings controls changed count');
  assert.equal(new Set(names).size, 53, 'duplicate control name');
});
