// Inline translations: netease publishes the original and its translation as two
// timed rows in the same file. Drawn as-is the overlay sings the translation as
// the next line, and 显示译文行 cannot hide it because nothing marked those rows
// as translations.
//
// Real shape (hallucination(speed up), 78 rows for a 118s song):
//   [00:11.389] see talking the own way round here
//   [00:12.985] (当你在此谈论我们之间)
import test from 'node:test';
import assert from 'node:assert/strict';

import { pairInlineTranslations, parseLrc } from '../src/main/services/lrc.js';

const raw = [
  '[00:00.000] 作词 : mixed matches/Slaypop/IMPKc',
  '[00:11.389] see talking the own way round here',
  '[00:12.985] (当你在此谈论我们之间)',
  '[00:13.526] and I don\'t know\'bout you',
  '[00:15.368] (我却什么都不知道你)',
  '[00:16.463] I still wanted to be here happy',
  '[00:18.100] （我也想在这里开心）',
].join('\n');

test('a parenthesised row in the other script becomes that line translation', () => {
  const lines = pairInlineTranslations(parseLrc(raw));
  const texts = lines.map((l) => l.text);
  // 7 rows in, 3 translations paired out: the credit row + 3 originals.
  assert.equal(texts.length, 4, `expected 4 lines, got ${texts.length}: ${texts.join(' | ')}`);
  assert.ok(!texts.some((t) => /^[（(]/.test(t)), 'no parenthesised row may survive as a lyric line');
  const withTrans = lines.filter((l) => l.trans);
  assert.equal(withTrans.length, 3, 'all three translations should be attached');
  assert.equal(withTrans[0].text, 'see talking the own way round here');
  assert.equal(withTrans[0].trans, '当你在此谈论我们之间');
  // Full-width brackets strip the same way.
  assert.equal(withTrans[2].trans, '我也想在这里开心');
});

test('a backing vocal in the same script is left alone', () => {
  const body = [
    '[00:01.000] hold on',
    '[00:02.000] (hold on)',
    '[00:03.000] 等一等',
    '[00:04.000] （等一等）',
  ].join('\n');
  const lines = pairInlineTranslations(parseLrc(body));
  assert.equal(lines.length, 4, 'same-script parentheses are lyrics, not translations');
  assert.ok(lines.every((l) => !l.trans));
});

test('a lyric with no inline translation is returned untouched', () => {
  const body = ['[00:01.000] one', '[00:02.000] two'].map((s) => s).join('\n');
  const lines = parseLrc(body);
  const out = pairInlineTranslations(lines);
  assert.equal(out, lines, 'same array back when nothing paired');
});
