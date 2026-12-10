// Album-art colour extraction. The bug these lock down: sampling the cover as a
// single pixel returns its AVERAGE, so a red-and-black sleeve became brown and a
// photo became grey - and after the lightness clamp the "follow the cover" fill
// was indistinguishable from plain white. The feature looked broken because it
// effectively was.
import test from 'node:test';
import assert from 'node:assert/strict';

import { clampArtColor, pickArtColor, unsungForArt } from '../src/renderer/shared/art-color.js';

const px = (colors) => {
  const out = [];
  for (const [r, g, b, a = 255] of colors) out.push(r, g, b, a);
  return out;
};
const many = (color, n) => Array.from({ length: n }, () => color);

test('a grey cover offers no hue to follow', () => {
  assert.equal(pickArtColor(px(many([120, 120, 120], 64))), null);
  assert.equal(pickArtColor(px(many([8, 8, 8], 64))), null);
  assert.equal(pickArtColor(px(many([250, 250, 250], 64))), null);
});

test('a vivid patch beats the average of the whole cover', () => {
  // Mostly black with a blue accent: the average is a dark muddy grey-blue,
  // which is exactly what used to reach the screen.
  const cover = px([...many([10, 10, 10], 200), ...many([20, 60, 220], 56)]);
  const got = pickArtColor(cover);
  assert.ok(got, 'the blue patch must be found');
  const [r, g, b] = got;
  assert.ok(b > r + 40 && b > g + 40, `expected a blue, got ${r},${g},${b}`);
});

test('the picked colour is clamped into a readable, light band', () => {
  const pick = pickArtColor(px([...many([12, 12, 12], 100), ...many([220, 30, 40], 60)]));
  const [r, g, b] = clampArtColor(...pick);
  // Light enough to sit on a dark wallpaper as "lit" text...
  assert.ok(Math.max(r, g, b) >= 180, `too dark: ${r},${g},${b}`);
  // ...and still recognisably red rather than washed to grey.
  assert.ok(r > g + 12 && r > b + 12, `lost the hue: ${r},${g},${b}`);
});

test('the unsung base stays below the fill', () => {
  const [r, g, b] = unsungForArt(0.6);
  const max = Math.max(r, g, b);
  assert.ok(max < 200, `unsung base must not compete with a light fill: ${r},${g},${b}`);
});
