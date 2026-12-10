// The 2.0 redesign rebuilt the settings page from scratch. These are the
// anchors that make "nothing was lost" a fact instead of a hope: the exact set
// of control names, the ids other code and old deep links depend on, and the
// rule that a row which cannot have an effect is not presented as adjustable.
//
// The lists below are the pre-2.0 inventory, captured before the rewrite. They
// are compared as SETS, so a removal, a rename and a duplicate all fail.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(here, '..', 'src', rel), 'utf8');
const html = read('renderer/settings/settings.html');

const NAMES = [
  'alignH', 'alignV', 'autoHideFullscreen', 'autoStart', 'colorCurrent', 'colorFill', 'colorNext',
  'demoMode', 'enabled', 'fillColorFromArt', 'fillFeatherPx', 'fontFamily', 'fontSizePx', 'fontWeight',
  'glowColor', 'glowEnabled', 'glowRadiusPx', 'hideOnPause', 'hotkeyOffsetMinus', 'hotkeyOffsetPlus',
  'hotkeyOpenSettings', 'hotkeyToggleDemo', 'hotkeyToggleLock', 'hotkeyToggleVisible', 'kugou',
  'language', 'lineProgress', 'lineSpacingPx', 'locked', 'lrclib', 'maxWidthPct', 'netease',
  'pillColor', 'pillEnabled', 'pillOpacity', 'pillPaddingX', 'pillRadiusPx', 'preferredApps', 'qishui',
  'qq', 'rememberPerApp', 'showMetaCard', 'showMetaOnTrackChange', 'showNotices', 'showTranslation',
  'startHidden', 'strokeColor', 'strokeEnabled', 'strokeWidthPx', 'textOpacity', 'transitionMs',
  'translationScale', 'visibleLines',
];

// Ids referenced by settings.js, the tray and documented deep links. New ids may
// be added; none of these may disappear. step-play / step-extension left with the
// onboarding strip in 2.5.0: they were captions, and no code ever read them.
const IDS = [
  'bg-aura', 'board-hint', 'current-global-math', 'custom', 'info-cache-dir', 'info-config-path',
  'info-platform', 'info-version', 'last-verdict', 'local-lrc-apply', 'local-lrc-clear',
  'local-lrc-drop', 'local-lrc-input', 'local-lrc-status', 'lyric-search-btn', 'lyric-search-results',
  'now-card', 'now-sub', 'now-title', 'pill-extension', 'pill-playing', 'preset-grid', 'preview-frame',
  'save-state', 'search-artist', 'search-title', 'song-offset-container', 'source-board',
  'sources-console', 'stat-bytes', 'stat-negative', 'stat-positive',
  'tab-appearance', 'tab-behavior', 'tab-cache', 'tab-guide', 'tab-karaoke', 'tab-offsets',
  'tab-sources', 'translation-preview', 'verdict-line',
];

const namesIn = (src) => [...new Set([...src.matchAll(/name="([^"]+)"/g)].map((m) => m[1]))];
const idsIn = (src) => [...new Set([...src.matchAll(/id="([^"]+)"/g)].map((m) => m[1]))];

test('every pre-2.0 control still exists, with no duplicates', () => {
  const found = namesIn(html);
  const missing = NAMES.filter((n) => !found.includes(n));
  assert.deepEqual(missing, [], `controls lost in the rewrite: ${missing.join(', ')}`);
  const dupes = found.filter((n, i) => found.indexOf(n) !== i);
  assert.deepEqual(dupes, [], `duplicate control names: ${dupes.join(', ')}`);
});

test('every id other code depends on still exists', () => {
  const found = idsIn(html);
  const missing = IDS.filter((i) => !found.includes(i));
  assert.deepEqual(missing, [], `ids lost in the rewrite: ${missing.join(', ')}`);
  assert.ok(found.includes('tab-appearance') && found.includes('tab-lyrics'), 'four pages expected');
});

test('the four pages each have a nav entry and a panel', () => {
  const tabs = [...html.matchAll(/class="nav-item" data-tab="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tabs, ['appearance', 'lyrics', 'sources', 'system']);
  for (const tab of tabs) {
    assert.ok(html.includes(`id="tab-${tab}"`), `no panel for ${tab}`);
  }
});

test('no section is left holding only a heading', () => {
  // Replaces the old card check: 2.0 uses sections, not cards.
  const chunks = html.split('<section class="section').slice(1);
  assert.ok(chunks.length >= 16, `only ${chunks.length} sections - did the rewrite collapse?`);
  const empty = [];
  for (const chunk of chunks) {
    const body = chunk.split('</section>')[0]
      .replace(/<div class="section-head">[\s\S]*?<\/div>/, '')
      .replace(/\s/g, '');
    if (body.length < 40) empty.push(chunk.replace(/\s+/g, ' ').slice(0, 70));
  }
  assert.deepEqual(empty, [], 'a section has a header but nothing under it');
});

test('the dependency map is exact, not just "some markers"', () => {
  const rows = [...html.matchAll(/data-needs(-off)?="([^"]+)"/g)].map((m) => [m[1] ? 'off' : 'on', m[2]]);
  const count = (kind, sw) => rows.filter(([k, s]) => k === kind && s === sw).length;
  // Fallback colour pickers stay adjustable while fillColorFromArt is on (used
  // whenever a recording has no cover art), and startHidden stays adjustable
  // independently of autoStart.
  assert.equal(count('off', 'fillColorFromArt'), 0, 'fallback colour pickers stay adjustable');
  assert.equal(count('on', 'strokeEnabled'), 2, 'stroke colour + width');
  assert.equal(count('on', 'glowEnabled'), 2, 'glow colour + radius');
  assert.equal(count('on', 'pillEnabled'), 4, 'pill colour/opacity/radius/padding');
  assert.equal(count('on', 'showTranslation'), 1, 'translation scale');
  assert.equal(count('on', 'autoStart'), 0, 'start hidden stays adjustable');
  assert.equal(count('off', 'showMetaCard'), 1, 'meta on track change');
  assert.equal(count('on', 'enabled'), 2, 'karaoke feather + line progress');
  assert.equal(rows.length, 12, `expected 12 markers, found ${rows.length}`);
});

test('the preview is part of the shell, not of one page', () => {
  // It used to appear only on the appearance/karaoke tabs via CSS. 2.0 keeps it
  // mounted for every page, so the stylesheet must not hide it by page.
  const css = read('renderer/settings/settings.css');
  assert.ok(!/body\.wants-preview/.test(css), 'the old per-tab preview gate is back');
  assert.ok(html.includes('id="preview-rail"'), 'no preview rail');
  assert.ok(/body\.preview-collapsed/.test(css), 'collapsed state must exist');
});

// ---------------------------------------------------------------------------
// Regressions found by looking at the rendered page, not by reading the code.
// ---------------------------------------------------------------------------

const js = read('renderer/settings/settings.js');
const css = read('renderer/settings/settings.css');

test('the page title shows the label, not the decorative glyph', () => {
  // activateTab() used to do `title.textContent = btn.textContent`, and the
  // button contains an aria-hidden glyph, so the top bar read "Aa外观" /
  // "≡来源" / "⚙系统" in every screenshot.
  for (const tab of ['appearance', 'lyrics', 'sources', 'system']) {
    const btn = html.match(new RegExp(`data-tab="${tab}"[\\s\\S]*?</button>`));
    assert.ok(btn, `no nav button for ${tab}`);
    assert.ok(/<span class="nav-label">[^<]+<\/span>/.test(btn[0]), `${tab} has no .nav-label span`);
  }
  assert.ok(/querySelector\('\.nav-label'\)/.test(js), 'activateTab stopped reading .nav-label');
  assert.ok(!/title\.textContent = btn\.textContent/.test(js), 'the glyph-leaking read is back');
});

test('panel visibility is class-driven, not a hard-coded list of four names', () => {
  // The stylesheet used to spell out body[data-tab="x"] #tab-x four times. That
  // works only while the tab list never changes, and the sections never carry
  // the .active class the rest of the file talks about.
  assert.ok(/section\.tab\.active\s*\{\s*display:\s*block/.test(css), 'no section.tab.active rule');
  assert.ok(!/body\[data-tab=/.test(css), 'the per-name panel list is back');
  assert.ok(/classList\.toggle\('active', t\.dataset\.tab === tab\)/.test(js), 'sections are not toggled');
});

test('the narrow layout keeps the preview toggle reachable when collapsed', () => {
  // At <=940px the rail docks to the bottom and is the ONLY owner of the
  // expand/collapse button. Hiding it when collapsed strands the user: the
  // preview can be closed and never reopened without resizing the window.
  const dock = css.split('@media (max-width: 940px)')[1]?.split('@media')[0] ?? '';
  assert.ok(dock.length > 100, 'dock media query missing');
  const collapsedRules = dock.split('body.preview-collapsed .preview-rail')[1]?.split('}')[0] ?? '';
  assert.ok(!/display:\s*none/.test(collapsedRules), 'collapsed dock hides its own toggle');
  assert.ok(/grid-template-rows:[^;]*40px/.test(dock), 'collapsed dock must keep a strip');
});

test('the preview frame has a shape, not the whole rail height', () => {
  // A stage that fills the rail top-to-bottom read as a dead iframe in every
  // screenshot ("why is there a black rectangle").
  assert.ok(/\.preview-stage\s*\{[\s\S]*?aspect-ratio:\s*16\s*\/\s*10/.test(css), 'no frame aspect ratio');
});

test('the preview rail can be reopened after collapsing it', () => {
  // The rail's only button used to run classList.add(), so one click closed the
  // preview for good: the button that could undo it does not exist in the 2.0
  // markup, and the collapsed state is persisted.
  const block = js.split("collapse?.addEventListener('click'")[1]?.split('});')[0] ?? '';
  assert.ok(block.length > 20, 'collapse handler missing');
  assert.ok(/classList\.toggle\('preview-collapsed'\)/.test(block), 'the rail can only be closed');
  assert.ok(!/classList\.add\('preview-collapsed'\)/.test(block), 'the one-way close is back');
});

test('every visual state the stylesheet defines is actually set by the panel', () => {
  // The save indicator had a saving/saved/error look in CSS from the first 2.0
  // commit while nothing ever wrote data-state: the dot sat grey next to a
  // static "改动立即生效", so the panel never confirmed a write.
  const states = [...new Set([...css.matchAll(/\[data-state="([^"]+)"\]/g)].map((m) => m[1]))];
  assert.ok(states.includes('saving') && states.includes('saved'), 'save states missing');
  const dead = states.filter((s) => !js.includes(`'${s}'`) && !js.includes(`"${s}"`));
  assert.deepEqual(dead, [], `states styled but never set: ${dead.join(', ')}`);
  assert.ok(/function setSaveState/.test(js), 'no setSaveState');
  assert.ok(/setSaveState\('saving'\)/.test(js), 'saveAll never announces the write');
});
