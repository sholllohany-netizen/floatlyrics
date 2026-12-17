import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isStoreBuild } from '../src/main/util/edition.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const readSrc = (rel) => fs.readFileSync(path.join(here, '..', 'src', rel), 'utf8');

test('isStoreBuild detects store edition from package metadata and env overrides', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fl-edition-'));
  try {
    const stdPkg = path.join(dir, 'std.json');
    const storePkg = path.join(dir, 'store.json');
    fs.writeFileSync(stdPkg, JSON.stringify({ name: 'floatlyrics', version: '2.5.4' }));
    fs.writeFileSync(storePkg, JSON.stringify({ name: 'floatlyrics', version: '2.5.4', floatlyricsEdition: 'store' }));

    assert.equal(isStoreBuild({ env: {}, pkgPath: stdPkg }), false);
    assert.equal(isStoreBuild({ env: {}, pkgPath: storePkg }), true);
    assert.equal(isStoreBuild({ env: { FLOATLYRICS_STORE: '1' }, pkgPath: stdPkg }), true);
    assert.equal(isStoreBuild({ env: { FLOATLYRICS_STORE: '0' }, pkgPath: storePkg }), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('store edition hides third-party DLL repair entry points in main, tray, and settings', () => {
  const main = readSrc('main/index.js');
  const tray = readSrc('main/tray.js');
  const settingsJs = readSrc('renderer/settings/settings.js');
  assert.match(main, /const STORE_EDITION = isStoreBuild\(\)/);
  assert.match(main, /const neteaseFixer = STORE_EDITION \? null : new NeteaseFixer\(\)/);
  assert.match(main, /storeEdition: STORE_EDITION/);
  assert.match(tray, /state\.storeEdition/);
  assert.match(settingsJs, /if \(info\.storeEdition\)[\s\S]*?fix-netease/);
});
