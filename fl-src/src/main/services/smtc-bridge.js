import path from 'node:path';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { scriptPath } from '../util/paths.js';
import { normalizeSmtcSession } from './session-picker.js';

// PowerShell 5.1 on purpose: it is the only shipped PowerShell that still
// carries System.Runtime.WindowsRuntime, which the WinRT await bridge in
// nowplaying.ps1 needs. PowerShell 7 dropped the assembly.
const POWERSHELL = process.env.SystemRoot
  ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  : 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

const MAX_BACKOFF_MS = 8000;

// Owns the lifetime of nowplaying.ps1: spawns it, parses its NDJSON stdout, and
// restarts it with exponential backoff if it dies. The script is told our pid
// so it can exit on its own when Electron goes away.
export class SmtcBridge {
  constructor({ tickMs = 800, onEnvelope, onStatus } = {}) {
    this.tickMs = tickMs;
    this.onEnvelope = onEnvelope || (() => {});
    this.onStatus = onStatus || (() => {});
    this.child = null;
    this.stopped = false;
    this.attempts = 0;
    this.timer = null;
  }

  start() {
    this.stopped = false;
    if (this.child && !this.child.killed) return;
    this._spawn();
  }

  // Transport commands deliberately do NOT live here any more: they run through
  // runMediaCommand in services/media-control.js, which ipc.js and index.js
  // share. Keeping a second implementation here is how the tray ended up
  // calling a function nothing had imported.
  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.child && !this.child.killed) {
      try {
        this.child.kill();
      } catch {
        // already gone
      }
    }
    this.child = null;
  }

  _spawn() {
    if (this.stopped) return;
    const args = [
      '-NoProfile',
      '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath('nowplaying.ps1'),
      '-TickMs', String(this.tickMs),
      '-ParentPid', String(process.pid),
    ];
    let child;
    try {
      child = spawn(POWERSHELL, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      this.onStatus({ ok: false, reason: `spawn failed: ${err && err.message}` });
      this._scheduleRestart();
      return;
    }

    this.child = child;
    const decoder = new StringDecoder('utf8');
    let buffer = '';
    let produced = false;

    child.stdout.on('data', (chunk) => {
      buffer += decoder.write(chunk);
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let envelope;
        try {
          envelope = JSON.parse(line);
        } catch {
          continue;
        }
        if (!produced) {
          produced = true;
          this.attempts = 0;
          this.onStatus({ ok: true });
        }
        // Stamped on the way in, so every consumer downstream - the picker, the
        // overlay, the lyric orchestrator - sees the same capture instant.
        if (Array.isArray(envelope.sessions)) {
          envelope.sessions = envelope.sessions.map(normalizeSmtcSession).filter(Boolean);
        }
        this.onEnvelope(envelope);
      }
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8').trim();
      if (text) console.warn('[smtc-bridge] ps stderr:', text.slice(0, 400));
    });

    let terminated = false;
    const handleTermination = (reason) => {
      if (terminated) return;
      terminated = true;
      if (this.child === child) this.child = null;
      if (this.stopped) return;
      if (!produced) {
        this.onStatus({ ok: false, reason });
      }
      this._scheduleRestart();
    };

    child.on('error', (err) => {
      console.warn('[smtc-bridge] spawn error:', err && err.message);
      handleTermination(`spawn error: ${err && err.message}`);
    });

    child.on('exit', (code) => {
      handleTermination(`exited before first tick (code ${code})`);
    });
  }

  _scheduleRestart() {
    if (this.stopped) return;
    const delay = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** this.attempts);
    this.attempts += 1;
    this.timer = setTimeout(() => {
      this.timer = null;
      this._spawn();
    }, delay);
  }
}


