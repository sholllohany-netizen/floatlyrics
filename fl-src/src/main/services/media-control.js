import path from 'node:path';
import { spawn } from 'node:child_process';

// Windows PowerShell 5.1: the SMTC control API is reached through WinRT, which
// PowerShell 7 no longer ships the runtime for.
const POWERSHELL = process.env.SystemRoot
  ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  : 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

export const MEDIA_COMMANDS = ['previous', 'toggle', 'next'];

const TIMEOUT_MS = 5000;

export function isMediaCommand(command) {
  return MEDIA_COMMANDS.includes(command);
}

// Kept pure and exported so the argument shape is testable. Deliberately does
// not touch the filesystem or `electron`: every main-process module that imports
// `electron` or util/paths.js becomes unimportable from the plain-node test
// runner, and this module needs to stay testable.
export function buildMediaControlArgs(command, aumid, scriptFile) {
  return [
    '-NoProfile', '-ExecutionPolicy', 'Bypass',
    '-File', scriptFile,
    '-Command', command,
    '-Aumid', String(aumid || ''),
  ];
}

// Sends one transport command to a media session.
//
// Owned here rather than in ipc.js so the tray menu and the IPC channel go
// through the same allowlist and the same 5s kill - previously both
// media-control.ps1 and an IPC handler existed, but nothing in the UI ever
// called them, so the feature was unreachable.
//
// `aumid` targets one specific session; empty means "whatever Windows considers
// current", which is wrong when several players are open.
export function runMediaCommand(command, aumid, scriptFile) {
  if (!isMediaCommand(command)) return Promise.resolve({ ok: false, error: 'invalid-command' });
  if (!scriptFile) return Promise.resolve({ ok: false, error: 'missing-script' });
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(POWERSHELL, buildMediaControlArgs(command, aumid, scriptFile), {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch (err) {
      resolve({ ok: false, error: err && err.message });
      return;
    }
    let output = '';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      if (!child.killed) {
        try { child.kill(); } catch { /* ignore */ }
      }
      finish({ ok: false, error: 'timeout' });
    }, TIMEOUT_MS);
    if (timer.unref) timer.unref();
    child.stdout.on('data', (chunk) => { output += chunk.toString('utf8'); });
    child.on('error', (err) => finish({ ok: false, error: err && err.message }));
    child.on('close', () => {
      try {
        finish(JSON.parse(output.trim().split(/\r?\n/).filter(Boolean).pop() || '{}'));
      } catch {
        finish({ ok: false, error: 'invalid-control-response' });
      }
    });
  });
}
