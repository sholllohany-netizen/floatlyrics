import test from 'node:test';
import assert from 'node:assert/strict';
import { createCoverColor, lyricPalette } from '../src/main/services/cover-color.js';
import { MONO_ART_PALETTE, hasOpaquePixels } from '../src/renderer/shared/art-color.js';

const solidRgba = (r, g, b, a = 255, n = 16 * 16) => {
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i += 1) {
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = a;
  }
  return out;
};

const shareHtml = (audio) =>
  `<script>window._ROUTER_DATA = ${JSON.stringify({ loaderData: { track_page: { audioWithLyricsOption: audio } } })};</script>`;

test('qishui share page via mediaId resolves exact cover and rejects stale mismatched trackName', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('music.douyin.com/qishui/share/track?track_id=7381541506425063441')) {
      return {
        ok: true,
        text: async () => shareHtml({
          trackName: 'FALA SÉRIO',
          coverURL: 'https://p3-luna.douyinpic.com/img/cover.jpg',
          trackInfo: { album: { cover_gradient_effect_color: [{ rgb: '862286' }] } },
        }),
      };
    }
    if (url.includes('music.douyin.com/qishui/share/track?track_id=7381541506425069999')) {
      return {
        ok: true,
        text: async () => shareHtml({
          trackName: 'Completely Different Previous Song',
          coverURL: 'https://p3-luna.douyinpic.com/img/wrong.jpg',
          trackInfo: { album: { cover_gradient_effect_color: [{ rgb: 'ff0000' }] } },
        }),
      };
    }
    if (url === 'https://p3-luna.douyinpic.com/img/cover.jpg') {
      return { ok: true, arrayBuffer: async () => Buffer.from([1, 2, 3]) };
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  };

  const svc = createCoverColor({ fetchImpl, decodeImage: () => solidRgba(40, 180, 230) });

  const hit = await svc.colorFor({ title: 'FALA SÉRIO', artist: 'CEROU', mediaId: '7381541506425063441' });
  assert.ok(hit && hit.fill, 'exact share page should return a palette');
  assert.ok(hit.fill[2] > hit.fill[0], `expected cyan/blue fill, got ${hit.fill}`);

  const stale = await svc.colorFor({ title: 'New Track', artist: 'Artist', mediaId: '7381541506425069999' });
  assert.equal(stale, null, 'stale QueueCache trackId for a different song must be rejected');
});

test('NetEase cloudsearch/pc resolves HTTPS 100y100 thumbnail when Apple misses', async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    if (url.includes('music.163.com/api/cloudsearch/pc')) {
      return {
        ok: true,
        json: async () => ({
          result: {
            songs: [{
              name: 'Breath In',
              ar: [{ name: '木月' }],
              al: { picUrl: 'http://p2.music.126.net/abc/123.jpg' },
            }],
          },
        }),
      };
    }
    if (url === 'https://p2.music.126.net/abc/123.jpg?param=100y100') {
      return { ok: true, arrayBuffer: async () => Buffer.from([1, 2, 3, 4]) };
    }
    return { ok: true, json: async () => ({ results: [], data: {} }), text: async () => '{}' };
  };

  const svc = createCoverColor({ fetchImpl, decodeImage: () => solidRgba(230, 90, 60) });
  const color = await svc.colorFor({ title: 'Breath In（Showed）', artist: '木月' });
  assert.ok(color && color.fill);
  assert.ok(color.fill[0] > color.fill[2], `expected warm red fill, got ${color.fill}`);
  assert.ok(seen.includes('https://p2.music.126.net/abc/123.jpg?param=100y100'), 'must upgrade to HTTPS + ?param=100y100');
});

test('QQ smartbox_new + musicu detail resolves album mid cover when Apple and NetEase miss', async () => {
  const fetchImpl = async (url, opts) => {
    if (url.includes('smartbox_new.fcg')) {
      return {
        ok: true,
        json: async () => ({
          data: {
            album: { itemlist: [] },
            song: { itemlist: [{ id: '711456953', name: '白云', singer: 'Barbie' }] },
          },
        }),
      };
    }
    if (url.includes('u.y.qq.com/cgi-bin/musicu.fcg') && opts?.method === 'POST') {
      return {
        ok: true,
        json: async () => ({ detail: { data: { track_info: { album: { mid: '003S0Fco154iJW' } } } } }),
      };
    }
    if (url === 'https://y.gtimg.cn/music/photo_new/T002R300x300M000003S0Fco154iJW.jpg') {
      return { ok: true, arrayBuffer: async () => Buffer.from([1, 2, 3]) };
    }
    return { ok: true, json: async () => ({ results: [], result: { songs: [] }, data: {} }), text: async () => '{}' };
  };

  const svc = createCoverColor({ fetchImpl, decodeImage: () => solidRgba(40, 210, 120) });
  const color = await svc.colorFor({ title: '白云', artist: 'Barbie' });
  assert.ok(color && color.fill);
  assert.ok(color.fill[1] > color.fill[0] && color.fill[1] > color.fill[2], `expected green fill, got ${color.fill}`);
});

test('genuine monochrome cover yields MONO_ART_PALETTE instead of null, while transparent stays null', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('itunes.apple.com')) {
      return {
        ok: true,
        json: async () => ({ results: [{ trackName: 'Show Me How', artistName: '-Prey & artem', artworkUrl100: 'https://art/bw.jpg' }] }),
      };
    }
    if (url === 'https://art/bw.jpg') {
      return { ok: true, arrayBuffer: async () => Buffer.from([1, 2, 3]) };
    }
    return { ok: true, json: async () => ({ result: { songs: [] }, data: {} }), text: async () => '{}' };
  };

  const bwSvc = createCoverColor({ fetchImpl, decodeImage: () => solidRgba(40, 40, 40, 255) });
  const bwColor = await bwSvc.colorFor({ title: 'show me how', artist: 'Artem, -Prey' });
  assert.deepEqual(bwColor.fill, [...MONO_ART_PALETTE.fill]);
  assert.deepEqual(bwColor.base, [...MONO_ART_PALETTE.base]);
  assert.deepEqual(bwColor.next, [...MONO_ART_PALETTE.next]);

  const blankSvc = createCoverColor({ fetchImpl, decodeImage: () => solidRgba(0, 0, 0, 0) });
  const blankColor = await blankSvc.colorFor({ title: 'show me how', artist: 'Artem, -Prey' });
  assert.equal(blankColor, null);
  assert.equal(hasOpaquePixels(solidRgba(0, 0, 0, 0)), false);
  assert.equal(hasOpaquePixels(solidRgba(40, 40, 40, 255)), true);
});

test('negative cache retries once a new mediaId arrives', async () => {
  let shareHits = 0;
  const fetchImpl = async (url) => {
    if (url.includes('track_id=7381541506425063441')) {
      shareHits += 1;
      return {
        ok: true,
        text: async () => shareHtml({
          trackName: 'Late Track',
          trackInfo: { album: { cover_gradient_effect_color: [{ rgb: '2299dd' }] } },
        }),
      };
    }
    return { ok: true, json: async () => ({ results: [], result: { songs: [] }, data: {} }), text: async () => '{}' };
  };

  const svc = createCoverColor({ fetchImpl, decodeImage: null });
  assert.equal(await svc.colorFor({ title: 'Late Track', artist: 'Indie' }), null);
  const afterId = await svc.colorFor({ title: 'Late Track', artist: 'Indie', mediaId: '7381541506425063441' });
  assert.equal(shareHits, 1);
  assert.ok(afterId && afterId.fill[2] > afterId.fill[0]);
});

test('lyricPalette keeps muted cover hues vivid and clearly brighter than unsung base', () => {
  const { fill, base, next } = lyricPalette([86, 147, 167]);
  const chroma = ([r, g, b]) => Math.max(r, g, b) - Math.min(r, g, b);
  const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  assert.ok(chroma(fill) >= 45, `fill too washed out: ${fill}`);
  assert.ok(lum(fill) - lum(base) >= 35, `insufficient sung/unsung contrast: fill=${fill} base=${base}`);
  assert.ok(lum(base) > lum(next), `base must sit above next: base=${base} next=${next}`);
});
