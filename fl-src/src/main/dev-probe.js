import fs from 'node:fs';
import { app } from 'electron';

// Dev-only instrumentation for the overlay window. Never runs in packaged builds
// so environment variables cannot execute arbitrary JS or write files in prod.
export function attachDevProbe(win, label = 'overlay') {
  if (!win || app.isPackaged) return;
  const wc = win.webContents;
  const outPath = process.env.FLOATLYRICS_PROBE_OUT || null;
  const write = (text) => {
    if (!outPath) return;
    try { fs.appendFileSync(outPath, text + '\n'); } catch { /* non-fatal */ }
  };
  const log = (...args) => {
    console.log(`[${label}]`, ...args);
    write(JSON.stringify({ t: Date.now(), log: args.map(fmt).join(' ') }));
  };

  wc.on('did-fail-load', (_e, code, desc, url) => log('did-fail-load', code, desc, url));
  wc.on('did-finish-load', () => log('did-finish-load', wc.getURL()));
  wc.on('render-process-gone', (_e, details) => log('render-process-gone', details));
  wc.on('unresponsive', () => log('unresponsive'));
  wc.on('console-message', (_e, level, message, line, source) => {
    log(`console(${level}) ${source}:${line} ${message}`);
  });

  win.on('ready-to-show', () => log('ready-to-show', 'visible=', win.isVisible()));
  win.on('show', () => log('show'));
  win.on('hide', () => log('hide'));

  const probePath = process.env.FLOATLYRICS_PROBE;
  const shotPath = label === 'settings' ? (process.env.FLOATLYRICS_SETTINGS_SHOT || null) : process.env.FLOATLYRICS_SHOT;
  if (!probePath && !shotPath) return;

  const delay = Number(process.env.FLOATLYRICS_PROBE_DELAY || process.env.FLOATLYRICS_SHOT_DELAY) || 4000;
  const interval = Number(process.env.FLOATLYRICS_PROBE_INTERVAL) || 0;
  let source = null;

  const runProbe = async () => {
    if (win.isDestroyed()) return null;
    try {
      if (source === null) source = fs.readFileSync(probePath, 'utf8');
      const result = await wc.executeJavaScript(source, true);
      write(JSON.stringify({ t: Date.now(), probe: result }));
      return result;
    } catch (err) {
      log('probe failed:', err && err.message);
      return null;
    }
  };

  setTimeout(async () => {
    if (win.isDestroyed()) return log('probe: window destroyed');
    log('probe: bounds', JSON.stringify(win.getBounds()), 'visible', win.isVisible());
    // The renderer cannot see its own webPreferences (contextIsolation), so the
    // only trustworthy answer to "is this window sandboxed?" comes from here.
    try {
      const wp = wc.getLastWebPreferences() || {};
      log('webPreferences', JSON.stringify({ sandbox: wp.sandbox, contextIsolation: wp.contextIsolation, nodeIntegration: wp.nodeIntegration }));
    } catch {}

    if (probePath) {
      const result = await runProbe();
      if (!interval) log('probe result:', JSON.stringify(result, null, 2));
    }

    if (shotPath) {
      // A transparent window that Chromium considers occluded produces no
      // compositor frame, and capturePage then fails rather than returning an
      // empty image. Forcing it on screen and focused first is what makes the
      // capture reliable.
      try {
        win.show();
        await new Promise((r) => setTimeout(r, 400));
        const image = await wc.capturePage();
        fs.writeFileSync(shotPath, image.toPNG());
        log('captured', shotPath, JSON.stringify(image.getSize()));
      } catch (err) {
        log('capture failed:', err && err.message);
      }
    }

    if (process.env.FLOATLYRICS_SHOT_QUIT || process.env.FLOATLYRICS_PROBE_QUIT) {
      setTimeout(() => {
        app.quit();
        setTimeout(() => process.exit(0), 1000).unref();
      }, 200);
    }
  }, delay);

  if (probePath && interval > 0) {
    const timer = setInterval(() => { runProbe(); }, interval);
    win.on('closed', () => clearInterval(timer));
  }
}

function fmt(v) {
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

