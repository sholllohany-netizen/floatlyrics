// The 汽水 sleeve URL.
//
// Its search result carries `album.url_cover` - a host, an object uri and a
// template prefix - and the share pages render it as
//   {base}{uri}~{template}-crop-center:720:720.jpg
// which was fetched successfully (200, image/jpeg, 37KB) while adding this.
import test from 'node:test';
import assert from 'node:assert/strict';

import { qishuiCoverUrl } from '../src/main/services/cover-color.js';

const album = {
  id: '7138265539339618305',
  name: 'Stay Alone',
  url_cover: {
    uri: 'tos-cn-v-2774c002/oIgjqFbtEEAEgBCOYJfNtApCZAbnoDQeBAp2BX',
    urls: ['https://p3-luna.douyinpic.com/img/'],
    template_prefix: 'tplv-b829550vbb',
  },
};

test('a 汽水 album renders to its share-page image URL', () => {
  assert.equal(
    qishuiCoverUrl(album),
    'https://p3-luna.douyinpic.com/img/tos-cn-v-2774c002/oIgjqFbtEEAEgBCOYJfNtApCZAbnoDQeBAp2BX~tplv-b829550vbb-crop-center:720:720.jpg',
  );
});

test('no template prefix still yields the bare object URL', () => {
  assert.equal(
    qishuiCoverUrl({ url_cover: { uri: 'tos-cn-x/y', urls: ['https://host/img/'] } }),
    'https://host/img/tos-cn-x/y',
  );
});

test('missing pieces return an empty string instead of a broken URL', () => {
  assert.equal(qishuiCoverUrl(null), '');
  assert.equal(qishuiCoverUrl({}), '');
  assert.equal(qishuiCoverUrl({ url_cover: { uri: '', urls: ['https://host/'] } }), '');
  assert.equal(qishuiCoverUrl({ url_cover: { uri: 'a/b', urls: [] } }), '');
});
