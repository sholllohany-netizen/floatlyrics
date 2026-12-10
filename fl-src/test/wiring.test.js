// Wiring tests: every callback the UI expects to exist, and the push that made
// the settings panel current instead of ten seconds behind.
//
// These are the failures that never show up in unit tests because nothing calls
// them: a menu item bound to a name the action object does not have (the tray's
// transport items did exactly that - enabled, clickable, silent), a preload
// surface the renderer never subscribes to, a channel missing from one of the
// three copies of the IPC name list.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { StateLog } from '../src/main/services/state-log.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(here, '..', 'src', rel), 'utf8');

test('every tray callback has an action behind it', () => {
  const tray = read('main/tray.js');
  const index = read('main/index.js');
  // The object handed to createTray(actions) - the only source of tray actions.
  const block = index.split('const actions = {')[1]?.split('\n  };')[0] ?? '';
  assert.ok(block.length > 100, 'could not find the actions object');
  // Matches `key: value`, `key(args) {}` and bare shorthand `key,`.
  const defined = new Set([...block.matchAll(/^\s{4}([A-Za-z_$][\w$]*)\s*[,:(]/gm)].map((m) => m[1]));
  const used = new Set([...tray.matchAll(/handlers\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]));
  const missing = [...used].filter((k) => !defined.has(k));
  assert.deepEqual(missing, [], `tray items wired to nothing: ${missing.join(', ')}`);
  // The three transport items are the reported bug; name them so a regression
  // reads as itself and not as "some callback is missing".
  for (const k of ['mediaPrev', 'mediaToggle', 'mediaNext']) {
    assert.ok(defined.has(k), `${k} missing from actions`);
    assert.ok(used.has(k), `${k} no longer used by the tray`);
  }
});

test('the settings panel subscribes to the pushed source updates', () => {
  const channels = read('renderer/shared/ipc-channels.cjs');
  const preload = read('preload/settings.preload.cjs');
  const main = read('main/index.js');
  const settings = read('renderer/settings/settings.js');
  assert.ok(/SOURCES_UPDATE:\s*'sources:update'/.test(channels), 'channel not declared');
  assert.ok(/SOURCES_UPDATE:\s*'sources:update'/.test(preload), 'preload copy drifted');
  assert.ok(/onSourcesUpdate:\s*on\(CH\.SOURCES_UPDATE\)/.test(preload), 'preload does not expose it');
  assert.ok(/sendToSettings\(CH\.SOURCES_UPDATE/.test(main), 'main never pushes');
  assert.ok(/settingsApi\.onSourcesUpdate/.test(settings), 'panel never listens');
  // A poll that is the only source of truth is the bug; it must now be slow.
  const interval = settings.match(/setInterval\(pollSources,\s*(\d+)\)/);
  assert.ok(interval, 'no backstop poll');
  assert.ok(Number(interval[1]) >= 20000, 'the old ten-second poll is back as the primary path');
});

test('the diagnostic log is served from memory, not re-read per request', () => {
  // read() used to parse the whole file on every call. Since the panel now
  // asks far more often (push instead of a 10s poll), that would be a
  // synchronous disk read per event burst.
  const file = path.join(os.tmpdir(), 'fl-state-log-' + process.pid, 'diag.ndjson');
  const log = new StateLog(file, { now: () => 1700000000000 });

  // Writing to a directory that does not exist makes appendFile fail. The ring
  // must still answer: it is the read path the panel uses.
  log.write('pick', { title: 'A' }, { key: 'pick' });
  log.write('pick', { title: 'B' }, { key: 'pick' });
  assert.deepEqual(log.read().map((e) => e.title), ['A', 'B']);

  // A deduped repeat is not a new entry.
  log.write('pick', { title: 'B' }, { key: 'pick' });
  assert.equal(log.read().length, 2);
});

test('read() still picks up the previous session from disk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fl-state-log-'));
  const file = path.join(dir, 'diag.ndjson');
  fs.writeFileSync(file, [
    JSON.stringify({ t: 1, kind: 'pick', title: 'old' }),
    JSON.stringify({ t: 2, kind: 'verdict', verdict: 'none' }),
  ].join('\n') + '\n');
  const log = new StateLog(file);
  assert.deepEqual(log.read().map((e) => e.kind), ['pick', 'verdict']);
  // Newest last, same order as the file.
  log.write('pick', { title: 'new' }, { key: 'pick' });
  assert.deepEqual(log.read().map((e) => e.kind), ['pick', 'verdict', 'pick']);
});
