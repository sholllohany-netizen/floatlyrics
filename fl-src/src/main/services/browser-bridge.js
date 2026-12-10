import http from 'node:http';

const DEFAULT_PORT = Number(process.env.FLOATLYRICS_BRIDGE_PORT) || 17821;
const MAX_BODY = 32768;

export function normalizeBrowserSample(input) {
  if (!input || typeof input !== 'object') return null;
  const title = typeof input.title === 'string' ? input.title.trim().slice(0, 300) : '';
  if (!title) return null;
  const artist = typeof input.artist === 'string' ? input.artist.trim().slice(0, 300) : '';
  const mediaId = typeof input.mediaId === 'string' ? input.mediaId.trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 128) : '';
  const positionSec = Number(input.positionSec);
  const endTimeSec = Number(input.endTimeSec);
  const rate = Number(input.playbackRate);
  const status = input.status === 'Playing' || input.status === 'Paused' ? input.status : 'Stopped';
  // The instant the position was true. The page stamps its own reading; a page
  // too old to send one falls back to receipt, which only costs the HTTP hop.
  // Pinned at ingest on purpose: this same object is later re-forwarded whenever
  // the SMTC tick fires, and re-stamping would claim a 400ms-old position is
  // current - the rewind this is here to prevent.
  const now = Date.now();
  const sentAtMs = Number(input.sentAtMs);
  const capturedAtMs = Number.isFinite(sentAtMs) && sentAtMs > 0 && Math.abs(now - sentAtMs) <= 60_000
    ? sentAtMs
    : now;
  return {
    aumid: 'YouTubeMusic.extension',
    title,
    artist,
    album: typeof input.album === 'string' ? input.album.trim().slice(0, 300) : '',
    mediaId,
    // The running content script's own version (see content.js). Printable
    // ASCII only - it lands in the diagnostic log, and nothing a page sends
    // may reach that log unbounded.
    extVersion: typeof input.extVersion === 'string'
      ? input.extVersion.replace(/[^ -~]/g, '').slice(0, 20)
      : '',
    positionSec: Number.isFinite(positionSec) ? Math.max(0, Math.min(positionSec, 24 * 60 * 60)) : 0,
    endTimeSec: Number.isFinite(endTimeSec) ? Math.max(0, Math.min(endTimeSec, 24 * 60 * 60)) : 0,
    status,
    source: 'browser-extension',
    // Which reading the page used: the Media Session it shares with Windows
    // SMTC, or the player bar's DOM. A closed set, so nothing a page sends can
    // reach the diagnostic log unbounded.
    titleSource: input.titleSource === 'dom' ? 'dom'
      : (input.titleSource === 'mediaSession' ? 'mediaSession' : 'unknown'),
    capturedAtMs,
    playbackRate: Number.isFinite(rate) && rate > 0 ? rate : undefined,
  };
}

export class BrowserBridge {
  constructor({ port = DEFAULT_PORT, onSample = () => {}, onStatus = () => {} } = {}) {
    this.port = port;
    this.onSample = onSample;
    this.onStatus = onStatus;
    this.server = null;
    this.lastSampleAt = 0;
  }

  start() {
    if (this.server) return;
    const server = http.createServer((req, res) => {
      const origin = String(req.headers.origin || '');
      const isAllowedOrigin = !origin
        || origin.startsWith('chrome-extension://')
        || origin.startsWith('moz-extension://')
        || origin.startsWith('extension://');
      if (!isAllowedOrigin) {
        res.writeHead(403);
        res.end();
        return;
      }
      if (origin) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
      }
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
      if (req.method === 'GET' && req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, lastSampleAt: this.lastSampleAt }));
        return;
      }
      if (req.method !== 'POST' || req.url !== '/state') {
        res.writeHead(404); res.end(); return;
      }
      let body = '';
      let tooLarge = false;
      req.setEncoding('utf8');
      req.on('error', () => { try { res.end(); } catch { /* ignore */ } });
      req.on('data', (chunk) => {
        if (tooLarge) return;
        if (body.length + chunk.length > MAX_BODY) {
          tooLarge = true;
          res.writeHead(413);
          res.end();
          req.destroy();
          return;
        }
        body += chunk;
      });
      req.on('end', () => {
        if (tooLarge) return;
        let sample = null;
        try { sample = normalizeBrowserSample(JSON.parse(body)); } catch {}
        if (!sample) { res.writeHead(400); res.end(); return; }
        this.lastSampleAt = Date.now();
        this.onSample(sample);
        res.writeHead(204); res.end();
      });
    });
    this.server = server;
    server.on('error', (error) => {
      if (this.server === server) this.server = null;
      this.onStatus({ ok: false, reason: error.message });
    });
    server.listen(this.port, '127.0.0.1', () => this.onStatus({ ok: true, port: this.port }));
  }

  stop() {
    if (!this.server) return;
    const s = this.server;
    this.server = null;
    if (typeof s.closeAllConnections === 'function') s.closeAllConnections();
    s.close();
  }

  // How long ago the page last reported. The decision that consumes this -
  // whether the extension's reading is still worth trusting over Windows SMTC -
  // lives in source-preference.js; the bridge only owns the clock.
  ageMs() {
    return this.lastSampleAt ? Date.now() - this.lastSampleAt : Infinity;
  }
}


