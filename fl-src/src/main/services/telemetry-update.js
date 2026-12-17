// Anonymous presence heartbeat (opt-out) and version update checker.
//
// Privacy contract:
//   - Each launch generates a fresh in-memory random UUID (`sessionId`). It is
//     never persisted to disk and never derived from hardware or OS identifiers.
//   - Heartbeats send ONLY `{ sid, v, os }` — never track titles, artists,
//     player names, settings, or personal data.
//   - Turning off `behavior.anonymousStats` stops all heartbeats immediately.
//   - Update checks work independently via GitHub Releases even when heartbeats
//     are disabled or no stats Worker URL has been configured yet.
import crypto from 'node:crypto';

// Deployed Cloudflare Worker URL for opt-out anonymous active counter and
// cached GitHub Release metadata. Can be overridden via FLOATLYRICS_STATS_URL.
export const DEFAULT_STATS_ENDPOINT = 'https://floatlyrics-stats.ketchup-aba.workers.dev';

export const GITHUB_RELEASES_API =
  'https://api.github.com/repos/sholllohany-netizen/floatlyrics/releases/latest';
export const GITHUB_RELEASES_PAGE =
  'https://github.com/sholllohany-netizen/floatlyrics/releases';

const DEFAULT_HEARTBEAT_MS = 5 * 60 * 1000;
const DEFAULT_INITIAL_DELAY_MS = 12 * 1000;
const REQUEST_TIMEOUT_MS = 6000;
const BYE_TIMEOUT_MS = 500;

// Parse "v2.5.2" or "2.5.2-beta.1" into numeric core segments + prerelease tag.
export function parseSemver(raw) {
  const s = String(raw || '').trim().replace(/^v/i, '');
  const m = s.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] || '',
  };
}

// Returns 1 if a > b, -1 if a < b, 0 if equal (or unparseable).
export function compareVersions(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (const k of ['major', 'minor', 'patch']) {
    if (pa[k] !== pb[k]) return pa[k] > pb[k] ? 1 : -1;
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre > pb.pre ? 1 : -1;
}

// Only allow opening official GitHub release URLs for this repository.
export function isAllowedReleaseUrl(url) {
  if (typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    if (u.hostname !== 'github.com') return false;
    return u.pathname.startsWith('/sholllohany-netizen/floatlyrics/releases');
  } catch {
    return false;
  }
}

function normalizeEndpoint(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') return '';
    return u.origin + u.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export class TelemetryUpdateService {
  constructor(options = {}) {
    this.appVersion = String(options.appVersion || '0.0.0');
    this.platform = String(options.platform || process.platform || 'win32');
    this.endpoint = normalizeEndpoint(
      options.endpoint !== undefined
        ? options.endpoint
        : (process.env.FLOATLYRICS_STATS_URL || DEFAULT_STATS_ENDPOINT),
    );
    this.githubApiUrl = options.githubApiUrl || GITHUB_RELEASES_API;
    this.fetchImpl = options.fetchImpl || ((...args) => fetch(...args));
    this.enabled = options.enabled !== false;
    this.heartbeatMs = Number(options.heartbeatMs) || DEFAULT_HEARTBEAT_MS;
    this.initialDelayMs = Number(options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS);
    this.onUpdateAvailable = typeof options.onUpdateAvailable === 'function' ? options.onUpdateAvailable : null;
    // Ephemeral per-launch session id — never stored on disk.
    this.sessionId = typeof options.sessionId === 'string' && options.sessionId
      ? options.sessionId
      : crypto.randomUUID();
    this.started = false;
    this.stopped = false;
    this.notifiedVersion = '';
    this.lastUpdateInfo = null;
    this._initialTimer = null;
    this._intervalTimer = null;
  }

  start() {
    if (this.started || this.stopped) return;
    this.started = true;
    this._initialTimer = setTimeout(() => {
      this._initialTimer = null;
      if (this.stopped) return;
      void this._onInitialTick();
    }, Math.max(0, this.initialDelayMs));
    if (this._initialTimer.unref) this._initialTimer.unref();
    this._armHeartbeat();
  }

  setEnabled(next) {
    const want = !!next;
    if (want === this.enabled) return;
    this.enabled = want;
    if (!this.started || this.stopped) return;
    if (want) {
      this._armHeartbeat();
      void this.sendHeartbeat();
    } else {
      this._clearHeartbeat();
    }
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    if (this._initialTimer) {
      clearTimeout(this._initialTimer);
      this._initialTimer = null;
    }
    this._clearHeartbeat();
    if (this.enabled && this.endpoint) {
      void this.sendBye();
    }
  }

  _armHeartbeat() {
    this._clearHeartbeat();
    if (!this.enabled || !this.endpoint || this.stopped) return;
    this._intervalTimer = setInterval(() => {
      if (this.stopped || !this.enabled) return;
      void this.sendHeartbeat();
    }, this.heartbeatMs);
    if (this._intervalTimer.unref) this._intervalTimer.unref();
  }

  _clearHeartbeat() {
    if (this._intervalTimer) {
      clearInterval(this._intervalTimer);
      this._intervalTimer = null;
    }
  }

  async _onInitialTick() {
    // When stats endpoint is configured and enabled, one ping handles both
    // presence and update check. Otherwise fall back to GitHub Releases.
    if (this.enabled && this.endpoint) {
      const ping = await this.sendHeartbeat();
      if (ping && ping.latestVersion) {
        this._handleUpdatePayload(ping.latestVersion, ping.releaseUrl);
        return;
      }
    }
    const upd = await this.checkForUpdates({ silent: true });
    if (upd && upd.ok && upd.hasUpdate) {
      this._notifyOnce(upd);
    }
  }

  _handleUpdatePayload(latestVersion, releaseUrl) {
    const cleanLatest = String(latestVersion || '').trim().replace(/^v/i, '');
    if (!parseSemver(cleanLatest)) return null;
    const safeUrl = isAllowedReleaseUrl(releaseUrl) ? releaseUrl : GITHUB_RELEASES_PAGE;
    const hasUpdate = compareVersions(cleanLatest, this.appVersion) > 0;
    const info = {
      ok: true,
      currentVersion: this.appVersion,
      latestVersion: cleanLatest,
      hasUpdate,
      releaseUrl: safeUrl,
    };
    this.lastUpdateInfo = info;
    if (hasUpdate) this._notifyOnce(info);
    return info;
  }

  _notifyOnce(info) {
    if (!info || !info.hasUpdate || !info.latestVersion) return;
    if (this.notifiedVersion === info.latestVersion) return;
    this.notifiedVersion = info.latestVersion;
    if (this.onUpdateAvailable) {
      try { this.onUpdateAvailable(info); } catch { /* never break timer */ }
    }
  }

  async sendHeartbeat() {
    if (!this.enabled || !this.endpoint) return null;
    try {
      const res = await this.fetchImpl(`${this.endpoint}/v1/ping`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': `FloatLyrics/${this.appVersion}`,
        },
        body: JSON.stringify({
          sid: this.sessionId,
          v: this.appVersion,
          os: this.platform,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res || !res.ok) return null;
      const data = await res.json().catch(() => null);
      if (data && data.latestVersion) {
        this._handleUpdatePayload(data.latestVersion, data.releaseUrl);
      }
      return data;
    } catch {
      return null;
    }
  }

  async sendBye() {
    if (!this.endpoint) return false;
    try {
      await this.fetchImpl(`${this.endpoint}/v1/bye`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': `FloatLyrics/${this.appVersion}`,
        },
        body: JSON.stringify({ sid: this.sessionId }),
        signal: AbortSignal.timeout(BYE_TIMEOUT_MS),
      });
      return true;
    } catch {
      return false;
    }
  }

  async checkForUpdates({ silent = false } = {}) {
    // Prefer Worker /v1/latest when configured (avoids GitHub 60/hr IP rate limit
    // on shared networks), then fall back directly to GitHub Releases API.
    if (this.endpoint) {
      try {
        const res = await this.fetchImpl(`${this.endpoint}/v1/latest`, {
          headers: { 'User-Agent': `FloatLyrics/${this.appVersion}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (res && res.ok) {
          const data = await res.json().catch(() => null);
          const handled = data && this._handleUpdatePayload(data.latestVersion, data.releaseUrl);
          if (handled) return handled;
        }
      } catch { /* fall through to GitHub */ }
    }

    try {
      const res = await this.fetchImpl(this.githubApiUrl, {
        headers: {
          'User-Agent': `FloatLyrics/${this.appVersion}`,
          Accept: 'application/vnd.github+json',
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res || !res.ok) {
        return {
          ok: false,
          currentVersion: this.appVersion,
          latestVersion: '',
          hasUpdate: false,
          releaseUrl: GITHUB_RELEASES_PAGE,
          error: `HTTP ${res ? res.status : 'no-response'}`,
        };
      }
      const data = await res.json();
      const tag = data && (data.tag_name || data.name || '');
      const handled = this._handleUpdatePayload(tag, data && data.html_url);
      if (!handled) {
        return {
          ok: false,
          currentVersion: this.appVersion,
          latestVersion: '',
          hasUpdate: false,
          releaseUrl: GITHUB_RELEASES_PAGE,
          error: 'invalid-version',
        };
      }
      return handled;
    } catch (err) {
      if (silent) return null;
      return {
        ok: false,
        currentVersion: this.appVersion,
        latestVersion: '',
        hasUpdate: false,
        releaseUrl: GITHUB_RELEASES_PAGE,
        error: (err && err.message) || 'network-error',
      };
    }
  }
}

export default TelemetryUpdateService;
