// Cover colour for the lyric tint. Two routes, both keyed on title+artist so any
// player works: Apple's search API (image, sampled) with NetEase behind it, and
// 汽水's palette as a last resort.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createCoverColor, lyricPalette, paletteOf, pickItunesArt } from '../src/main/services/cover-color.js';

const qishuiBody = (tracks) => ({ result_groups: [{ id: 'tracks', data: tracks }] });
const trackOf = ({ name, duration, colors, bg }) => ({
  entity: {
    track: {
      name,
      duration,
      album: {
        cover_gradient_effect_color: (colors || []).map((rgb) => ({ rgb })),
        background_color: bg || '',
      },
    },
  },
});

// 16x16 RGBA: black sleeve with a magenta block - the shape that used to average
// to grey.
const magentaArt = () => {
  const rgba = new Uint8ClampedArray(16 * 16 * 4);
  for (let i = 0; i < 16 * 16; i += 1) {
    const y = Math.floor(i / 16);
    const inPatch = y >= 2 && y < 9;
    const [r, g, b] = inPatch ? [178, 32, 220] : [8, 8, 8];
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
};

test('paletteOf prefers the most chromatic stop, then the background', () => {
  assert.deepEqual(paletteOf({ album: { cover_gradient_effect_color: [{ rgb: '181b1a' }, { rgb: 'a21fd6' }] } }), [162, 31, 214]);
  assert.deepEqual(paletteOf({ album: { cover_gradient_effect_color: [{ rgb: '0f30a8' }, { rgb: '021868' }] } }), [15, 48, 168]);
  assert.deepEqual(paletteOf({ album: { background_color: '5e7ded' } }), [94, 125, 237]);
  assert.equal(paletteOf({ album: {} }), null);
});

test('pickItunesArt requires the track AND the artist to agree', () => {
  const results = [
    { trackName: 'After Hours', artistName: 'The Weeknd', artworkUrl100: 'https://a/100x100bb.jpg' },
    { trackName: 'After Hours (Live)', artistName: 'The Weeknd', artworkUrl100: 'https://b/100x100bb.jpg' },
  ];
  assert.equal(pickItunesArt(results, 'After Hours', 'The Weeknd'), 'https://a/100x100bb.jpg');
  assert.equal(pickItunesArt(results, 'After Hours', 'Somebody Else'), null);
  assert.equal(pickItunesArt(results, 'Different Song', 'The Weeknd'), null);
  // Separators differ between catalogues, the act does not.
  assert.equal(
    pickItunesArt([{ trackName: 'angel', artistName: 'kyleaux & Never Paco', artworkUrl100: 'https://c/100x100bb.jpg' }], 'angel', 'kyleaux, Never Paco'),
    'https://c/100x100bb.jpg',
  );
});

test('the cover image is sampled, not averaged', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('itunes.apple.com')) {
      return {
        ok: true,
        json: async () => ({ results: [{ trackName: 'Vengeance', artistName: 'iw', artworkUrl100: 'https://art/100x100bb.jpg' }] }),
      };
    }
    if (url.startsWith('https://art/')) {
      return { ok: true, arrayBuffer: async () => Buffer.from([9, 9, 9, 9]) };
    }
    throw new Error(`unexpected ${url}`);
  };
  const svc = createCoverColor({ fetchImpl, decodeImage: () => magentaArt() });
  const color = await svc.colorFor({ title: 'Vengeance', artist: 'iw', durationSec: 121 });
  assert.ok(color && color.fill);
  const [r, g, b] = color.fill;
  assert.ok(r > 120 && b > 120, `expected magenta, got ${r},${g},${b}`);
  assert.ok(g < r && g < b, `green must stay the minority channel: ${r},${g},${b}`);
  assert.ok(color.next && color.next.length === 3, 'the coming lines need a colour too');
});

test('without a decoder it falls back to the catalogue palette, and is cached', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return {
      ok: true,
      json: async () => qishuiBody([
        trackOf({ name: 'Other', duration: 200000, colors: ['ff0000'] }),
        trackOf({ name: 'Wings', duration: 129000, colors: ['0f30a8'] }),
      ]),
    };
  };
  const svc = createCoverColor({ fetchImpl });

  const first = await svc.colorFor({ title: 'Wings', artist: 'Someone', durationSec: 129 });
  assert.ok(first && first.fill && first.base && first.next);
  const [r, g, b] = first.fill;
  assert.ok(Math.max(r, g, b) >= 180, `too dark: ${r},${g},${b}`);
  assert.ok(b > r && b > g, `lost the hue: ${r},${g},${b}`);

  const afterFirst = calls.length;
  await svc.colorFor({ title: 'Wings', artist: 'Someone', durationSec: 129 });
  assert.equal(calls.length, afterFirst, 'the second ask must hit the cache');
});

test('a failed lookup resolves to null and is not retried immediately', async () => {
  let calls = 0;
  const svc = createCoverColor({
    fetchImpl: async () => { calls += 1; throw new Error('offline'); },
    decodeImage: null,
  });
  assert.equal(await svc.colorFor({ title: 'X', artist: 'Y', durationSec: 100 }), null);
  const after = calls;
  assert.equal(await svc.colorFor({ title: 'X', artist: 'Y', durationSec: 100 }), null);
  assert.equal(calls, after, 'a dead lookup must not be retried on every sample');
});

test('all three lyric colours keep the cover hue and step down in brightness', () => {
  const { fill, base, next } = lyricPalette([162, 31, 214]);
  const chroma = ([r, g, b]) => Math.max(r, g, b) - Math.min(r, g, b);
  assert.ok(chroma(fill) > 25, `fill lost the hue: ${fill}`);
  assert.ok(chroma(base) > 12, `unsung base must still look purple: ${base}`);
  assert.ok(chroma(next) > 12, `coming lines must still look purple: ${next}`);

  const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  assert.ok(lum(fill) > lum(base), 'the sung state must be the brightest');
  assert.ok(lum(base) > lum(next), 'the coming lines must sit below the current one');
});
