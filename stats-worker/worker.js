// FloatLyrics anonymous presence counter + cached latest-release endpoint.
//
// Designed for Cloudflare Workers Free Plan using SQLite-backed Durable Objects.
// Privacy guarantees:
//   - Never reads, logs, or stores client IP addresses, headers, track names,
//     or hardware identifiers.
//   - Clients send only an ephemeral per-launch random UUID (`sid`), app version
//     (`v`), and OS tag (`os`).

import { DurableObject } from 'cloudflare:workers';

const GITHUB_LATEST_API =
  'https://api.github.com/repos/sholllohany-netizen/floatlyrics/releases/latest';
const GITHUB_RELEASES_FALLBACK =
  'https://github.com/sholllohany-netizen/floatlyrics/releases';

const ONLINE_TTL_MS = 12 * 60 * 1000; // 12 min (> 2x the 5-min client heartbeat)
const RELEASE_CACHE_MS = 15 * 60 * 1000;
const MAX_HISTORY_DAYS = 30;

const SID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const VER_RE = /^[0-9A-Za-z._-]{1,32}$/;

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function timingSafeEqual(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa || sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i += 1) { diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i); }
  return diff === 0;
}

function utcDayKey(ts = Date.now()) {
  return new Date(ts).toISOString().slice(0, 10);
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class PresenceHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    // Live online sessions live in memory: { lastSeen, v, os }
    this.sessions = new Map();
    // Daily unique session tracking persisted in DO storage
    this.todayKey = '';
    this.todaySids = new Set();
    this.todayPeak = 0;
    this.history = {}; // { 'YYYY-MM-DD': { sessions: number, peakOnline: number, versions: { [v]: number } } }
    this.releaseCache = { at: 0, latestVersion: '', releaseUrl: GITHUB_RELEASES_FALLBACK };
    this.loaded = false;
  }

  async _ensureLoaded() {
    if (this.loaded) return;
    const [savedToday, savedHistory] = await Promise.all([
      this.ctx.storage.get('today'),
      this.ctx.storage.get('history'),
    ]);
    this.history = savedHistory && typeof savedHistory === 'object' ? savedHistory : {};
    const nowDay = utcDayKey();
    if (savedToday && savedToday.day === nowDay) {
      this.todayKey = savedToday.day;
      this.todaySids = new Set(Array.isArray(savedToday.sids) ? savedToday.sids : []);
      this.todayPeak = Number(savedToday.peak) || 0;
    } else {
      this.todayKey = nowDay;
      this.todaySids = new Set();
      this.todayPeak = 0;
    }
    this.loaded = true;
  }

  _rollDayIfNeeded(now) {
    const day = utcDayKey(now);
    if (day === this.todayKey) return false;
    this.todayKey = day;
    this.todaySids = new Set();
    this.todayPeak = this.sessions.size;
    // Trim history to last MAX_HISTORY_DAYS
    const keys = Object.keys(this.history).sort();
    while (keys.length > MAX_HISTORY_DAYS) {
      delete this.history[keys.shift()];
    }
    return true;
  }

  _pruneExpired(now) {
    for (const [sid, info] of this.sessions.entries()) {
      if (now - info.lastSeen > ONLINE_TTL_MS) this.sessions.delete(sid);
    }
  }

  async _getLatestRelease() {
    const now = Date.now();
    if (this.releaseCache.latestVersion && now - this.releaseCache.at < RELEASE_CACHE_MS) {
      return this.releaseCache;
    }
    try {
      const res = await fetch(GITHUB_LATEST_API, {
        headers: {
          'User-Agent': 'FloatLyrics-Stats-Worker',
          Accept: 'application/vnd.github+json',
        },
      });
      if (res.ok) {
        const data = await res.json();
        const latestVersion = String(data.tag_name || '').trim().replace(/^v/i, '');
        const releaseUrl = typeof data.html_url === 'string' && data.html_url.startsWith('https://github.com/')
          ? data.html_url
          : GITHUB_RELEASES_FALLBACK;
        if (latestVersion) {
          this.releaseCache = { at: now, latestVersion, releaseUrl };
        }
      }
    } catch { /* serve previous cache if GitHub is momentarily unreachable */ }
    return this.releaseCache;
  }

  async _persistDay(v) {
    const day = this.todayKey;
    const row = this.history[day] || { sessions: 0, peakOnline: 0, versions: {} };
    row.sessions = this.todaySids.size;
    row.peakOnline = Math.max(row.peakOnline || 0, this.todayPeak);
    if (v) row.versions[v] = (row.versions[v] || 0) + 1;
    this.history[day] = row;
    await this.ctx.storage.put({
      today: { day, sids: [...this.todaySids].slice(-10000), peak: this.todayPeak },
      history: this.history,
    });
  }

  async fetch(request) {
    await this._ensureLoaded();
    const url = new URL(request.url);
    const now = Date.now();
    this._pruneExpired(now);
    const rolled = this._rollDayIfNeeded(now);

    if (request.method === 'POST' && url.pathname === '/v1/ping') {
      let body;
      try { body = await request.json(); } catch { return json({ ok: false, error: 'bad-json' }, 400); }
      const sid = String(body?.sid || '').trim();
      const v = String(body?.v || 'unknown').trim();
      const os = String(body?.os || 'win32').trim().slice(0, 24);
      if (!SID_RE.test(sid) || !VER_RE.test(v)) {
        return json({ ok: false, error: 'invalid-payload' }, 400);
      }

      this.sessions.set(sid, { lastSeen: now, v, os });
      const onlineNow = this.sessions.size;
      const isNewSessionToday = !this.todaySids.has(sid);
      const peakRaised = onlineNow > this.todayPeak;
      if (isNewSessionToday) this.todaySids.add(sid);
      if (peakRaised) this.todayPeak = onlineNow;

      if (rolled || isNewSessionToday || peakRaised) {
        await this._persistDay(isNewSessionToday ? v : null);
      }
      const rel = await this._getLatestRelease();
      return json({
        ok: true,
        latestVersion: rel.latestVersion || undefined,
        releaseUrl: rel.releaseUrl,
      });
    }

    if (request.method === 'POST' && url.pathname === '/v1/bye') {
      let body;
      try { body = await request.json(); } catch { return json({ ok: true }); }
      const sid = String(body?.sid || '').trim();
      if (SID_RE.test(sid)) this.sessions.delete(sid);
      return json({ ok: true });
    }

    if (request.method === 'GET' && url.pathname === '/v1/latest') {
      const rel = await this._getLatestRelease();
      return json({
        ok: true,
        latestVersion: rel.latestVersion || '',
        releaseUrl: rel.releaseUrl,
      });
    }

    if (request.method === 'GET' && url.pathname === '/v1/stats') {
      const versionsOnline = {};
      for (const info of this.sessions.values()) {
        versionsOnline[info.v] = (versionsOnline[info.v] || 0) + 1;
      }
      const rel = await this._getLatestRelease();
      const days = Object.keys(this.history).sort().reverse().slice(0, 14).map((date) => ({
        date,
        sessions: this.history[date]?.sessions || 0,
        peakOnline: this.history[date]?.peakOnline || 0,
        versions: this.history[date]?.versions || {},
      }));
      return json({
        onlineNow: this.sessions.size,
        todayKey: this.todayKey,
        todaySessions: this.todaySids.size,
        todayPeak: this.todayPeak,
        latestVersion: rel.latestVersion || '',
        versionsOnline,
        history: days,
        updatedAt: new Date(now).toISOString(),
      });
    }

    return json({ ok: false, error: 'not-found' }, 404);
  }
}

function renderDashboardHtml(stats) {
  const verRows = Object.entries(stats.versionsOnline || {})
    .sort((a, b) => b[1] - a[1])
    .map(([v, n]) => `<tr><td>v${escapeHtml(v)}</td><td>${n}</td></tr>`)
    .join('') || '<tr><td colspan="2" class="muted">暂无在线会话</td></tr>';

  const dayRows = (stats.history || [])
    .map((d) => `<tr><td>${escapeHtml(d.date)}</td><td>${d.sessions}</td><td>${d.peakOnline}</td></tr>`)
    .join('') || '<tr><td colspan="3" class="muted">暂无历史记录</td></tr>';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="30">
<title>FloatLyrics 实时在线看板</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; font-family: "Segoe UI", "Microsoft YaHei", system-ui, sans-serif; background: #0b0d14; color: #e8ecf7; }
  .wrap { max-width: 820px; margin: 36px auto; padding: 0 20px; }
  h1 { font-size: 22px; margin: 0 0 6px; display: flex; align-items: center; gap: 10px; }
  .dot { width: 10px; height: 10px; border-radius: 50%; background: #5cd69a; box-shadow: 0 0 10px #5cd69a; display: inline-block; }
  .sub { color: #8c95ab; font-size: 13px; margin: 0 0 24px; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 14px; margin-bottom: 24px; }
  .card { background: #141824; border: 1px solid rgba(148,163,255,.16); border-radius: 12px; padding: 18px; }
  .label { color: #8c95ab; font-size: 12.5px; margin-bottom: 8px; }
  .num { font-size: 34px; font-weight: 700; color: #7c86ff; line-height: 1.1; }
  .num.live { color: #5cd69a; }
  h2 { font-size: 15px; margin: 22px 0 10px; color: #cbd5e1; }
  table { width: 100%; border-collapse: collapse; background: #141824; border: 1px solid rgba(148,163,255,.14); border-radius: 10px; overflow: hidden; }
  th, td { text-align: left; padding: 10px 14px; border-bottom: 1px solid rgba(148,163,255,.08); font-size: 13.5px; }
  th { color: #8c95ab; font-weight: 600; background: rgba(255,255,255,.02); }
  tr:last-child td { border-bottom: 0; }
  .muted { color: #6e778c; text-align: center; }
</style>
</head>
<body>
<div class="wrap">
  <h1><span class="dot"></span>FloatLyrics 实时在线看板</h1>
  <p class="sub">仅统计匿名随机临时会话，不采集 IP、歌曲或设备标识 · 每 30 秒自动刷新 · 最新版 v${escapeHtml(stats.latestVersion || '—')}</p>
  <div class="cards">
    <div class="card"><div class="label">当前实时在线</div><div class="num live">${stats.onlineNow}</div></div>
    <div class="card"><div class="label">今日启动会话 (${escapeHtml(stats.todayKey)})</div><div class="num">${stats.todaySessions}</div></div>
    <div class="card"><div class="label">今日最高同时在线</div><div class="num">${stats.todayPeak}</div></div>
  </div>
  <h2>当前在线版本分布</h2>
  <table><thead><tr><th>版本</th><th>在线人数</th></tr></thead><tbody>${verRows}</tbody></table>
  <h2>近 14 天活跃趋势（UTC）</h2>
  <table><thead><tr><th>日期</th><th>当日启动会话数</th><th>最高同时在线</th></tr></thead><tbody>${dayRows}</tbody></table>
</div>
</body>
</html>`;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/health') {
      return json({ ok: true });
    }

    const stub = env.PRESENCE_HUB.get(env.PRESENCE_HUB.idFromName('global'));

    if (
      (request.method === 'POST' && (url.pathname === '/v1/ping' || url.pathname === '/v1/bye'))
      || (request.method === 'GET' && url.pathname === '/v1/latest')
    ) {
      return stub.fetch(request);
    }

    if (request.method === 'GET' && (url.pathname === '/stats' || url.pathname === '/')) {
      const expectedKey = String(env.DASHBOARD_KEY || '');
      const authHeader = request.headers.get('Authorization') || '';
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const provided = url.searchParams.get('key') || bearer;
      if (!expectedKey || !timingSafeEqual(provided, expectedKey)) {
        return json({ ok: false, error: 'unauthorized' }, 401);
      }
      const statsRes = await stub.fetch(new Request('https://internal/v1/stats'));
      const stats = await statsRes.json();
      const wantJson = url.searchParams.get('format') === 'json'
        || (request.headers.get('Accept') || '').includes('application/json');
      if (wantJson) return json(stats);
      return new Response(renderDashboardHtml(stats), {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }

    return json({ ok: false, error: 'not-found' }, 404);
  },
};
