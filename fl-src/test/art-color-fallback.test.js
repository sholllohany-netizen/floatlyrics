// Cover colour, when the cover has no colour left.
//
// "跟随封面没反应" for every song was not a missing cover: iTunes answered, the
// JPEG downloaded, and pickArtColor still returned null. Two causes:
//   1. the image was decoded at 16x16, which averages a sleeve into grey, and
//      pixels below 12% saturation were skipped outright;
//   2. when every pixel was skipped there was no fallback, so the lookup
//      answered "none" and the overlay quietly kept the user's fixed colour.
import test from 'node:test';
import assert from 'node:assert/strict';

import { pickArtColor, clampArtColor } from '../src/renderer/shared/art-color.js';

const px = (rgba) => Uint8ClampedArray.from(rgba.flat());

test('a vivid cover still wins', () => {
  const blue = px(Array.from({ length: 64 }, () => [20, 70, 255, 255]));
  const grey = px(Array.from({ length: 64 }, () => [128, 128, 128, 255]));
  const got = pickArtColor(px([...blue, ...grey]));
  assert.ok(got, 'a saturated colour must be found');
  assert.ok(got[2] > got[0], 'the blue channel should dominate');
});

test('a washed-out cover still yields its tint instead of null', () => {
  // 2% saturation: too grey for the vivid buckets, still blue enough to follow.
  const faded = px(Array.from({ length: 256 }, () => [124, 128, 136, 255]));
  const got = pickArtColor(faded);
  assert.ok(got, 'a desaturated sleeve must not read as "no colour"');
  assert.ok(got[2] >= got[0], 'the blue side of the tint survives');
});

test('a purely neutral grey still answers null', () => {
  const grey = px(Array.from({ length: 256 }, () => [128, 128, 128, 255]));
  assert.equal(pickArtColor(grey), null, 'no hue to follow is still no colour');
});

test('a fully transparent image still returns null', () => {
  const clear = px(Array.from({ length: 64 }, () => [10, 10, 10, 0]));
  assert.equal(pickArtColor(clear), null);
});

test('the sampled colour is clamped into the readable band', () => {
  const [r, g, b] = clampArtColor(20, 70, 255);
  const max = Math.max(r, g, b);
  assert.ok(max > 150, 'a dark blue must be lifted so it reads on a dark card');
});

// The default iTunes storefront is not the Chinese catalogue: searching
// "我不难过 孙燕姿" there returns a cover version by two other singers, whose
// artist is rejected. The TW storefront has the real one in traditional script,
// which normBase folds back - so the fold is what makes the match possible.
import { pickItunesArt } from '../src/main/services/cover-color.js';

test('a traditional-script hit matches its simplified query', () => {
  const hit = pickItunesArt(
    [{ trackName: '我不難過', artistName: '孫燕姿', artworkUrl100: 'https://x/a.jpg' }],
    '我不难过',
    '孙燕姿',
  );
  assert.equal(hit, 'https://x/a.jpg');
});

test('a different artist is refused when one is named', () => {
  const hit = pickItunesArt(
    [{ trackName: '我不难过 (Live)', artistName: 'Nana Ou-Yang & XIN LIU', artworkUrl100: 'https://x/b.jpg' }],
    '我不难过',
    '孙燕姿',
  );
  assert.equal(hit, null, 'a cover version is not this recording');
});

test('with no artist to compare, an exact title is enough', () => {
  const hit = pickItunesArt(
    [{ trackName: '我不难过 (Live)', artistName: 'Nana Ou-Yang & XIN LIU', artworkUrl100: 'https://x/c.jpg' }],
    '我不难过',
    '',
  );
  assert.equal(hit, 'https://x/c.jpg', 'title-only is the last resort, not the first');
});
