// The 2.0 settings panel promises things in its markup. These tests are the
// ones that would have caught what the markup promised and the script never
// delivered: eleven `data-action` buttons, five of which had no branch, a
// <dialog> nothing opened, a "reset this field" class nothing created, and a
// save path that rewrote all 53 fields to change one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MESSAGES } from '../src/renderer/shared/i18n.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(here, '..', 'src', rel), 'utf8');
const html = read('renderer/settings/settings.html');
const js = read('renderer/settings/settings.js');

const actionsInHtml = [...new Set([...html.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1]))];

test('every data-action button in the markup has a branch that handles it', () => {
  // This is the exact failure the user reported: 刷新 / 复制 / 原始日志 /
  // 重新播放向导 were clickable and silent.
  assert.ok(actionsInHtml.length >= 11, `only ${actionsInHtml.length} actions found`);
  const missing = actionsInHtml.filter((a) => !js.includes(`act === '${a}'`));
  assert.deepEqual(missing, [], `buttons wired to nothing: ${missing.join(', ')}`);
});

test('the raw log panel is actually written before it is shown', () => {
  // #raw-log shipped in the markup and was never filled: "原始日志" opened an
  // empty box.
  assert.ok(html.includes('id="raw-log"'), 'raw log element gone');
  assert.ok(/function toggleRawLog/.test(js), 'no toggleRawLog');
  assert.ok(/box\.textContent\s*=/.test(js), 'the raw log is never written');
});

test('the wizard can be opened, advanced and closed', () => {
  assert.ok(html.includes('id="wizard"'), 'wizard dialog missing');
  assert.ok(/function initWizard/.test(js), 'no wizard initialiser');
  assert.ok(/dlg\.showModal\(\)/.test(js), 'nothing opens the dialog');
  assert.ok(/STEPS\.length/.test(js), 'no steps');
  assert.ok(/id="wizard-next"/.test(html) && /nextBtn\?\.addEventListener/.test(js), 'next is not wired');
  assert.ok(/id="wizard-skip"/.test(html) && /skipBtn\?\.addEventListener/.test(js), 'skip is not wired');
  // First run deep-links #guide; it must land on the wizard, not the old strip.
  assert.ok(/location\.hash === '#guide'/.test(js), 'first run does not open the wizard');
});

test('a change sends only what changed', () => {
  const save = js.split('async function saveAll()')[1]?.split('\n}')[0] ?? '';
  assert.ok(save.length > 200, 'saveAll not found');
  assert.ok(/diffPatch\(full, lastSettings/.test(save), 'saveAll still sends the whole form');
  assert.ok(/if \(!Object\.keys\(patch\)\.length\)/.test(save), 'an unchanged form still posts');
});

test('a refused value rolls back its own row, not the panel', () => {
  const save = js.split('async function saveAll()')[1]?.split('\n}')[0] ?? '';
  assert.ok(/rollbackRejected\(rejected, next\)/.test(save), 'rejections are not rolled back');
  assert.ok(!/populate\(next\)/.test(save), 'the whole form still snaps back on one bad value');
  assert.ok(/function rollbackRejected/.test(js) && /classList\.add\('rejected'\)/.test(js), 'no visual mark');
});

test('Ctrl+Z can take a settings change back', () => {
  assert.ok(/const undoStack = \[\]/.test(js), 'no undo stack');
  assert.ok(/function recordUndo/.test(js), 'changes are not recorded');
  assert.ok(/function undoLast/.test(js), 'nothing to undo with');
  assert.ok(/toLowerCase\(\) !== 'z'/.test(js), 'no key handler');
});

test('every row can be reset to its shipped default', () => {
  // .field-reset was styled from the first 2.0 commit and never created. The
  // value has to come from defaults.cjs, not from the DOM: a <select> reports
  // its first option as defaultValue and a number input carries no value
  // attribute at all, so a DOM-based reset would write wrong numbers.
  assert.ok(/function initFieldReset/.test(js), 'no initFieldReset');
  assert.ok(/className = 'field-reset'/.test(js), 'the button is never created');
  assert.ok(/initFieldReset\(\);/.test(js), 'initFieldReset is never called');
  assert.ok(/shippedDefaults\?\.\[group\]\?\.\[key\]/.test(js), 'reset does not use the shipped defaults');
  assert.ok(/settingsApi\.defaults\(\)/.test(js), 'the defaults are never fetched');
});

test('the 2.0 chrome is translated, not just the old pages', () => {
  const en = MESSAGES.en;
  const required = [
    '歌词', '来源', '系统',
    '实时预览', '折叠预览', '展开预览',
    '搜索设置（Ctrl K）', '没有匹配的设置',
    '已保存', '正在保存…', '保存失败',
    '刷新', '复制', '原始日志',
    '先听见音乐', '可选：装浏览器扩展', '调成你喜欢的样子',
    '下一步', '跳过', '开始用',
  ];
  const missing = required.filter((k) => !en[k]);
  assert.deepEqual(missing, [], `untranslated 2.0 strings: ${missing.join(', ')}`);
  // Placeholders must survive translation in the same set.
  for (const [key, value] of Object.entries(en)) {
    const a = (key.match(/\{[a-z]+\}/g) || []).sort();
    const b = (value.match(/\{[a-z]+\}/g) || []).sort();
    assert.deepEqual(a, b, `placeholder mismatch for: ${key}`);
  }
});
