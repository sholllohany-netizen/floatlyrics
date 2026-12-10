// What ships must be complete. These are the two ways a build has silently
// broken before, both invisible to a unit test of the logic:
//   - src/ps/*.ps1 truncated to 0 bytes, so a fresh install has no SMTC bridge
//     and no playback controls (happened twice: nowplaying.ps1, then
//     media-control.ps1);
//   - src/extension missing from the tree while the installed app still had
//     one, so the "open extension folder" button pointed at nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const size = (rel) => fs.statSync(path.join(root, rel)).size;

test('the PowerShell bridge is not empty', () => {
  for (const name of ['nowplaying.ps1', 'media-control.ps1']) {
    const rel = path.join('src', 'ps', name);
    assert.ok(size(rel) > 500, `${name} is ${size(rel)} bytes - truncated?`);
    assert.match(read(rel), /param\(/, `${name} does not look like a script`);
  }
});

test('the browser extension ships with the app', () => {
  const manifest = JSON.parse(read('src/extension/manifest.json'));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.content_scripts?.[0]?.matches?.length > 0, 'no host matches');
  for (const name of ['background.js', 'content.js']) {
    assert.ok(size(path.join('src', 'extension', name)) > 200, `${name} is missing or empty`);
  }
  assert.ok(
    fs.existsSync(path.join(root, 'src', 'extension', 'README.md')),
    'the extension needs its own instructions',
  );
});

test('the build config keeps the extension and unpacks the scripts', () => {
  const pkg = JSON.parse(read('package.json'));
  const b = pkg.build;
  assert.ok(b, 'no electron-builder config');
  assert.ok(
    b.asarUnpack?.some((p) => p.startsWith('src/ps')),
    'PowerShell cannot run from inside an asar - src/ps must be unpacked',
  );
  assert.ok(
    b.extraResources?.some((r) => r.from === 'src/extension' && r.to === 'extension'),
    'the extension must land in resources/extension, which is where paths.js looks',
  );
  assert.ok(b.files?.includes('src/**/*'), 'the app source must be packaged');
});
