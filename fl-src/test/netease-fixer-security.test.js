import test from 'node:test';
import assert from 'node:assert/strict';
import { NeteaseFixer, PINNED_ASSET_HASHES, sha256Hex, humanizeStepDetail } from '../src/main/services/netease-fixer.js';

function makeFakePe(arch, size = 120000) {
  const buf = Buffer.alloc(size, 0x20);
  buf.writeUInt16LE(0x5a4d, 0); // MZ
  buf.writeUInt32LE(0x80, 0x3c); // e_lfanew
  buf.writeUInt32LE(0x00004550, 0x80); // PE\0\0
  buf.writeUInt16LE(arch === 'x86' ? 0x014c : 0x8664, 0x84);
  return buf;
}

function makeFakeZip(size = 520000) {
  const buf = Buffer.alloc(size, 0x41);
  buf[0] = 0x50; // P
  buf[1] = 0x4b; // K
  return buf;
}

test('NeteaseFixer enforces PINNED_ASSET_HASHES by default', () => {
  const fixer = new NeteaseFixer();
  assert.equal(fixer.expectedHashes, PINNED_ASSET_HASHES);
  for (const key of ['x64', 'x86', 'plugin']) {
    assert.match(PINNED_ASSET_HASHES[key], /^[0-9a-f]{64}$/, `pinned hash for ${key} must be 64-char hex`);
  }
});

test('NeteaseFixer rejects tampered bytes when SHA-256 does not match pinned digest', async () => {
  const badDll = makeFakePe('x64');
  const badPlugin = makeFakeZip();
  const writes = [];
  const fixer = new NeteaseFixer({
    fetchImpl: async (url) => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => (url.endsWith('.plugin') ? badPlugin : badDll),
    }),
    fsImpl: {
      exists: async () => false,
      writeFile: async (p) => writes.push(p),
      copy: async () => {},
      mkdir: async () => {},
      readFile: async () => Buffer.alloc(0),
      rm: async () => {},
    },
    execImpl: async () => '',
  });

  const res = await fixer.fix({
    detected: { found: true, installDir: 'C:\\CloudMusic', arch: 'x64', betterncmInjected: false, pluginInstalled: false },
  });
  assert.equal(res.ok, false);
  assert.equal(writes.length, 0, 'tampered downloads must never be written to disk');
  const dllStep = res.steps.find((s) => s.name === 'download-dll');
  const pluginStep = res.steps.find((s) => s.name === 'download-plugin');
  assert.match(dllStep.detail, /sha256 mismatch/i);
  assert.match(pluginStep.detail, /sha256 mismatch/i);
  assert.match(humanizeStepDetail(dllStep.detail), /SHA-256/);
});

test('NeteaseFixer accepts downloads whose SHA-256 matches expectedHashes', async () => {
  const goodDll = makeFakePe('x64');
  const goodPlugin = makeFakeZip();
  const copied = [];
  const fixer = new NeteaseFixer({
    expectedHashes: {
      x64: sha256Hex(goodDll),
      x86: sha256Hex(makeFakePe('x86')),
      plugin: sha256Hex(goodPlugin),
    },
    fetchImpl: async (url) => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => (url.endsWith('.plugin') ? goodPlugin : goodDll),
    }),
    fsImpl: {
      exists: async () => false,
      writeFile: async () => {},
      copy: async (_src, dst) => copied.push(dst),
      mkdir: async () => {},
      readFile: async () => Buffer.alloc(0),
      rm: async () => {},
    },
    execImpl: async () => '',
  });

  const res = await fixer.fix({
    detected: { found: true, installDir: 'C:\\CloudMusic', arch: 'x64', betterncmInjected: false, pluginInstalled: false },
  });
  assert.equal(res.ok, true);
  assert.equal(copied.length, 2);
});
