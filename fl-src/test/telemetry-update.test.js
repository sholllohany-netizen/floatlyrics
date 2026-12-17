import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TelemetryUpdateService,
  parseSemver,
  compareVersions,
  isAllowedReleaseUrl,
} from '../src/main/services/telemetry-update.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const readSrc = (rel) => fs.readFileSync(path.join(here, '..', 'src', rel), 'utf8');

test('semver parser and comparator order versions accurately', () => {
  assert.deepEqual(parseSemver('v2.5.3'), { major: 2, minor: 5, patch: 3, pre: '' });
  assert.equal(compareVersions('2.5.3', '2.5.2'), 1);
  assert.equal(compareVersions('v2.6.0', '2.5.9'), 1);
  assert.equal(compareVersions('2.5.2', 'v2.5.2'), 0);
  assert.equal(compareVersions('2.5.1', '2.5.2'), -1);
  assert.equal(compareVersions('2.5.3', '2.5.3-beta.1'), 1);
  assert.equal(compareVersions('invalid', '2.5.2'), 0);
});

test('isAllowedReleaseUrl only permits official repository releases over HTTPS', () => {
  assert.equal(isAllowedReleaseUrl('https://github.com/sholllohany-netizen/floatlyrics/releases/tag/v2.6.0'), true);
  assert.equal(isAllowedReleaseUrl('https://github.com/sholllohany-netizen/floatlyrics/releases'), true);
  assert.equal(isAllowedReleaseUrl('http://github.com/sholllohany-netizen/floatlyrics/releases'), false);
  assert.equal(isAllowedReleaseUrl('https://evil.example/sholllohany-netizen/floatlyrics/releases'), false);
  assert.equal(isAllowedReleaseUrl('https://github.com/other/repo/releases'), false);
});

test('sendHeartbeat sends ONLY ephemeral sid, version, and os, and respects opt-out', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, method: opts.method, body: JSON.parse(opts.body) });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        latestVersion: '2.6.0',
        releaseUrl: 'https://github.com/sholllohany-netizen/floatlyrics/releases/tag/v2.6.0',
      }),
    };
  };

  const notified = [];
  const svc = new TelemetryUpdateService({
    appVersion: '2.5.2',
    platform: 'win32-x64',
    endpoint: 'https://stats.example.workers.dev/',
    enabled: false,
    fetchImpl,
    onUpdateAvailable: (info) => notified.push(info),
  });

  // Disabled -> zero network calls.
  assert.equal(await svc.sendHeartbeat(), null);
  assert.equal(calls.length, 0);

  // Re-enable -> sends strictly { sid, v, os }.
  svc.setEnabled(true);
  const res = await svc.sendHeartbeat();
  assert.equal(res.latestVersion, '2.6.0');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://stats.example.workers.dev/v1/ping');
  assert.deepEqual(Object.keys(calls[0].body).sort(), ['os', 'sid', 'v']);
  assert.equal(calls[0].body.v, '2.5.2');
  assert.equal(calls[0].body.os, 'win32-x64');
  assert.equal(calls[0].body.sid, svc.sessionId);
  assert.equal(notified.length, 1);
  assert.equal(notified[0].latestVersion, '2.6.0');

  // Repeat ping for same latestVersion does not spam notifications.
  await svc.sendHeartbeat();
  assert.equal(notified.length, 1);

  // Fresh instance generates a distinct ephemeral session id.
  const svc2 = new TelemetryUpdateService({ appVersion: '2.5.2' });
  assert.notEqual(svc2.sessionId, svc.sessionId);
});

test('checkForUpdates falls back to GitHub Releases when no stats endpoint is configured', async () => {
  const seen = [];
  const svc = new TelemetryUpdateService({
    appVersion: '2.5.2',
    endpoint: '',
    fetchImpl: async (url) => {
      seen.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          tag_name: 'v2.6.1',
          html_url: 'https://github.com/sholllohany-netizen/floatlyrics/releases/tag/v2.6.1',
        }),
      };
    },
  });
  const out = await svc.checkForUpdates();
  assert.equal(seen.length, 1);
  assert.match(seen[0], /api\.github\.com\/repos\/sholllohany-netizen\/floatlyrics\/releases\/latest/);
  assert.equal(out.ok, true);
  assert.equal(out.hasUpdate, true);
  assert.equal(out.latestVersion, '2.6.1');
});

test('stop() sends /v1/bye when enabled and configured', async () => {
  const urls = [];
  const svc = new TelemetryUpdateService({
    appVersion: '2.5.2',
    endpoint: 'https://stats.example.workers.dev',
    enabled: true,
    fetchImpl: async (url) => {
      urls.push(url);
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });
  svc.stop();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(urls, ['https://stats.example.workers.dev/v1/bye']);
});

test('settings UI wires anonymousStats switch and check-update action', () => {
  const html = readSrc('renderer/settings/settings.html');
  const js = readSrc('renderer/settings/settings.js');
  assert.match(html, /name="anonymousStats"/);
  assert.match(html, /data-action="check-update"/);
  assert.match(js, /anonymousStats:\s*\['behavior',\s*'anonymousStats'\]/);
  assert.match(js, /act === 'check-update'/);
});
