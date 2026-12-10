// One-click repair for NetEase CloudMusic lyric sync.
//
// CloudMusic registers an SMTC session but never pushes a playhead timeline,
// so lyrics cannot follow progress. The community fix is the BetterNCM injector
// DLL + the InfLink-rs plugin: once NetEase pushes a real timeline, the existing
// SMTC pipeline in smtc-bridge.js syncs with zero further changes. This module
// only installs those two components.
//
// Every side effect (network, filesystem, process spawning) is routed through
// injectable dependencies so the logic is fully unit-testable without touching
// the real machine.

import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import { execFile } from 'node:child_process';

// --- External facts (do not re-fetch; supplied by the feature spec) ---

// BetterNCMII.dll v1.3.4 (DLL search-order hijack renamed to msimg32.dll).
const DLL_X64_URL =
  'https://github.com/std-microblock/chromatic/releases/download/1.3.4/BetterNCMII.dll';
const DLL_X86_URL =
  'https://github.com/std-microblock/chromatic/releases/download/1.3.4/BetterNCMII86.dll';
// InfLink-rs plugin v3.2.11.
const PLUGIN_URL =
  'https://github.com/apoint123/inflink-rs/releases/download/v3.2.11/InfLink-rs.plugin';

// Pinned SHA-256 digests of the official GitHub release assets above.
// Enforced by default on every download (including third-party mirrors)
// to prevent supply-chain tampering.
export const PINNED_ASSET_HASHES = Object.freeze({
  x64: 'a7c77af418d7940e63faa58ea036fba1f4baad497947109ea52ed78c8e86608f',
  x86: 'b7be606f353c5ca36235ff1f4dfccde62dc459a4b07a506698d663a1953864f2',
  plugin: 'f437b6ecda3915c147e5e195f4f5dae4c4a7534a8f8b46eae8636c401bf956f3',
});

// Downloaded assets are several MB; reject anything implausibly small.
const DLL_MIN_BYTES = 100000;
const PLUGIN_MIN_BYTES = 500000;

// Locations to probe when the running process does not reveal its path.
const COMMON_EXE_PATHS = [
  'C:\\Program Files\\CloudMusic\\cloudmusic.exe',
  'C:\\Program Files (x86)\\CloudMusic\\cloudmusic.exe',
  'C:\\Program Files\\NetEase\\CloudMusic\\cloudmusic.exe',
];

// Download fallbacks. Direct GitHub is unreachable from mainland China, so the
// same asset is retried through well-known read-only GitHub proxies. The empty
// prefix means "try GitHub itself first"; each attempt is time-boxed so a dead
// route costs seconds, not minutes.
const MIRROR_PREFIXES = ['', 'https://ghfast.top/', 'https://gh-proxy.com/'];
const DOWNLOAD_TIMEOUT_MS = 20000;

const PS_FIND_PROCESS =
  "Get-Process -Name cloudmusic -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Path";

function versionInfoCommand(exe) {
  return `(Get-Item ${psQuote(exe)}).VersionInfo.FileVersion`;
}

// --- Pure helpers (exported for focused unit tests) ---

// Parse a PE image buffer and report the machine word size. Verifies both the
// DOS 'MZ' header and the 'PE\0\0' signature before trusting the machine field.
export function readPeArch(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b.length < 0x40) return null;
  if (b.readUInt16LE(0) !== 0x5a4d) return null;
  const eLfanew = b.readUInt32LE(0x3c);
  if (eLfanew + 6 > b.length) return null;
  if (b.readUInt32LE(eLfanew) !== 0x00004550) return null;
  const machine = b.readUInt16LE(eLfanew + 4);
  if (machine === 0x8664) return 'x64';
  if (machine === 0x014c) return 'x86';
  return null;
}

export function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// Whether a version string is in the InfLink-rs tested family (3.1.x). The spec
// gates on the first two segments, so only major/minor matter; unparseable
// input yields null rather than a guessed verdict.
export function parseVersionSupported(version) {
  if (!version) return null;
  const segs = String(version)
    .split('.')
    .map((s) => parseInt(s, 10));
  if (segs.length < 2 || segs.some((n) => Number.isNaN(n))) return null;
  const [major, minor] = segs;
  return major === 3 && minor === 1;
}

// Quote a path for a single-quoted PowerShell string literal ('' escapes ').
function psQuote(p) {
  return `'${String(p).replace(/'/g, "''")}'`;
}

// --- User-facing humanisation helpers (exported for focused tests) ---

// Internal step names are diagnostic identifiers; the UI shows these labels.
export const STEP_LABELS = {
  detect: '检测网易云',
  'download-dll': '下载 BetterNCM 组件',
  'download-plugin': '下载 InfLink-rs 插件',
  'install-plugin': '安装 InfLink-rs 插件',
  'install-dll': '写入网易云安装目录',
};

// Map a raw internal detail (an English fetch/fs/PowerShell error) onto an
// actionable Chinese sentence. Unknown text passes through unchanged so no
// information is ever lost.
export function humanizeStepDetail(detail) {
  const s = String(detail || '').trim();
  if (!s) return '';
  const http = s.match(/^http (\d{3})/i);
  if (http) return `下载失败（服务器返回 ${http[1]}）`;
  if (/sha256 mismatch/i.test(s)) return '文件完整性校验（SHA-256）未通过，已拒绝写入（可能被代理篡改或下载损坏），请重试';
  if (/too small|not downloaded/i.test(s)) return '下载不完整或缺失（可能被网络拦截），请重试';
  if (/timeout|timed out|aborted/i.test(s)) return '下载超时，请检查网络后重试';
  if (/fetch failed|unreachable|ENOTFOUND|ECONNRESET|UND_ERR/i.test(s)) {
    return '无法连接下载源（直连 GitHub 在国内常被阻断），请重试或开启代理';
  }
  if (/elevation failed|elevation declined/i.test(s)) {
    return '管理员权限复制未成功：可能你取消了 Windows 授权，或文件被网易云占用';
  }
  if (/EPERM|EACCES|EBUSY|permission denied/i.test(s)) {
    return '文件被占用或没有权限——请先完全退出网易云音乐，再重试';
  }
  if (/not found/i.test(s)) return '没有找到网易云（可能未安装或不在常见安装位置）';
  return s;
}

// One labelled Chinese line per failed step; empty string when all succeeded.
export function humanizeFailedSteps(steps) {
  return (steps || [])
    .filter((s) => s && s.ok === false)
    .map((s) => `${STEP_LABELS[s.name] || s.name}：${humanizeStepDetail(s.detail)}`)
    .join('\n');
}

// Locate cloudmusic.exe: first via the running process, then well-known paths.
// Standalone so tests can exercise the fallback chain without a full instance.
export async function resolveCloudMusicExe({
  execImpl,
  fsImpl,
  localAppData = process.env.LOCALAPPDATA || '',
} = {}) {
  try {
    const out = await execImpl(PS_FIND_PROCESS);
    const p = (out || '').toString().trim();
    if (p) return p;
  } catch {}
  const candidates = [...COMMON_EXE_PATHS];
  if (localAppData) {
    candidates.push(path.join(localAppData, 'NetEase', 'CloudMusic', 'cloudmusic.exe'));
  }
  for (const c of candidates) {
    try {
      if (await fsImpl.exists(c)) return c;
    } catch {}
  }
  return null;
}

// --- Default injected implementations (real machine behaviour) ---

function buildDefaultFs() {
  return {
    exists: async (p) => {
      try {
        await fsp.access(p);
        return true;
      } catch {
        return false;
      }
    },
    readFile: (p) => fsp.readFile(p),
    // PE sniffing only needs the DOS+PE headers; reading a multi-hundred-MB exe
    // whole would be wasteful. Returns the first `n` bytes of the file.
    readHead: async (p, n) => {
      const handle = await fsp.open(p, 'r');
      try {
        const b = Buffer.alloc(n);
        const { bytesRead } = await handle.read(b, 0, n, 0);
        return b.subarray(0, bytesRead);
      } finally {
        await handle.close();
      }
    },
    readdir: (p) => fsp.readdir(p),
    writeFile: (p, d) => fsp.writeFile(p, d),
    copy: (src, dst) => fsp.copyFile(src, dst),
    mkdir: (dir, opts) => fsp.mkdir(dir, opts),
    stat: (p) => fsp.stat(p),
    // Temp cleanup after a fix; force tolerates a file that was never written.
    rm: (p) => fsp.rm(p, { force: true }),
  };
}

// PowerShell writes stdout in the system OEM codepage (this machine is CP950),
// which mangles non-ASCII paths (e.g. "D:\Apps\网易云音乐\CloudMusic") the moment
// we decode them. Forcing UTF-8 on the console before every command keeps the
// bytes in sync with the utf8 decoding execFile applies.
const PS_UTF8_PREFIX =
  '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;';

const POWERSHELL = process.env.SystemRoot
  ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  : 'powershell.exe';

function defaultExecImpl(command) {
  return new Promise((resolve, reject) => {
    execFile(
      POWERSHELL,
      ['-NoProfile', '-Command', PS_UTF8_PREFIX + command],
      { windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return reject(err);
        resolve((stdout || '').toString());
      },
    );
  });
}

function isPermissionDenied(err) {
  return !!(err && (err.code === 'EPERM' || err.code === 'EACCES'));
}

export class NeteaseFixer {
  constructor(options = {}) {
    this.now = options.now || (() => Date.now());
    this.fetchImpl = options.fetchImpl || ((...args) => fetch(...args));
    this.fsImpl = options.fsImpl || buildDefaultFs();
    this.execImpl = options.execImpl || defaultExecImpl;
    // Injectable so tests can force-stop without real delays.
    this.sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.paths = options.paths || {
      tmp: os.tmpdir(),
      pluginDir: 'C:\\betterncm\\plugins',
    };
    this.expectedHashes = options.expectedHashes === undefined
      ? PINNED_ASSET_HASHES
      : options.expectedHashes;
    this._preferredMirror = null;
  }

  // Try the preferred/direct asset URL first, then each mirror prefix. Validates
  // size, optional SHA-256 digest, and structural binary validator before accepting.
  async _download(url, minBytes, { expectedSha256, validate } = {}) {
    let lastErr = new Error('no download source succeeded');
    const prefixes = this._preferredMirror !== null
      ? [this._preferredMirror, ...MIRROR_PREFIXES.filter((p) => p !== this._preferredMirror)]
      : MIRROR_PREFIXES;
    for (const prefix of prefixes) {
      const candidate = prefix + url;
      try {
        const res = await this.fetchImpl(candidate, {
          signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
        });
        if (!res || res.ok === false) {
          throw new Error(`http ${res && res.status ? res.status : 'no response'}`);
        }
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length <= minBytes) throw new Error(`too small (${buf.length} bytes)`);
        if (expectedSha256) {
          const actual = sha256Hex(buf);
          if (actual !== String(expectedSha256).toLowerCase()) {
            throw new Error(`sha256 mismatch (${actual.slice(0, 12)})`);
          }
        }
        if (typeof validate === 'function') validate(buf);
        this._preferredMirror = prefix;
        return { buf, via: prefix === '' ? 'direct' : prefix.replace(/^https:\/\//, '').replace(/\/$/, '') };
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr;
  }

  async _isCloudMusicRunning() {
    try {
      const out = await this.execImpl(PS_FIND_PROCESS);
      return !!(out && String(out).trim());
    } catch {
      return false;
    }
  }

  // Public probes used by the app layer before a fix starts: the install dir
  // may be unwritable and the DLL locked while CloudMusic is up, so the caller
  // offers to quit it first.
  async isCloudMusicRunning() {
    return this._isCloudMusicRunning();
  }

  // Force-stop CloudMusic and wait for the process to actually disappear
  // (Stop-Process returns before teardown finishes). Resolves true once the
  // process is gone; false if it is still alive after ~2s.
  async stopCloudMusic() {
    if (!(await this._isCloudMusicRunning())) return true;
    try {
      await this.execImpl('Stop-Process -Name cloudmusic -Force -ErrorAction SilentlyContinue');
    } catch {}
    for (let i = 0; i < 5; i += 1) {
      await this.sleep(400);
      if (!(await this._isCloudMusicRunning())) return true;
    }
    return !(await this._isCloudMusicRunning());
  }

  // Run a UAC-elevated PowerShell copy. Returns true only if the target file
  // is confirmed byte-identical afterwards - a UAC prompt the user dismissed
  // leaves the destination untouched, and "exists" alone would count a stale
  // file from an earlier attempt as success.
  async _elevateCopy(tmp, dest) {
    const inner = `Copy-Item -Force ${psQuote(tmp)} ${psQuote(dest)}`;
    const cmd =
      `Start-Process powershell -Verb RunAs -Wait ` +
      `-ArgumentList '-NoProfile','-Command','${inner.replace(/'/g, "''")}'`;
    try {
      await this.execImpl(cmd);
      const [src, dst] = await Promise.all([
        this.fsImpl.readFile(tmp),
        this.fsImpl.readFile(dest),
      ]);
      return src.length === dst.length && src.equals(dst);
    } catch {
      return false;
    }
  }

  async detect() {
    const exePath = await resolveCloudMusicExe({
      execImpl: this.execImpl,
      fsImpl: this.fsImpl,
    });
    if (!exePath) return { found: false };

    const installDir = path.dirname(exePath);

    let version = null;
    try {
      const out = await this.execImpl(versionInfoCommand(exePath));
      const v = (out || '').toString().trim();
      if (v) version = v;
    } catch {}
    const versionSupported = parseVersionSupported(version);

    let arch = null;
    try {
      const head = this.fsImpl.readHead
        ? await this.fsImpl.readHead(exePath, 4096)
        : await this.fsImpl.readFile(exePath);
      arch = readPeArch(head);
    } catch {}

    let betterncmInjected = false;
    try {
      betterncmInjected = await this.fsImpl.exists(path.join(installDir, 'msimg32.dll'));
    } catch {}

    let pluginInstalled = false;
    try {
      if (await this.fsImpl.exists(this.paths.pluginDir)) {
        const entries = await this.fsImpl.readdir(this.paths.pluginDir);
        pluginInstalled = entries.some((n) => {
          const lower = String(n).toLowerCase();
          return lower.endsWith('.plugin') && lower.includes('inflink');
        });
      }
    } catch {}

    const storeVersion = installDir.toLowerCase().includes('windowsapps');
    const needsFix = !storeVersion && (!betterncmInjected || !pluginInstalled);

    return {
      found: true,
      installDir,
      exePath,
      version,
      versionSupported,
      arch,
      betterncmInjected,
      pluginInstalled,
      storeVersion,
      needsFix,
    };
  }

  async fix({ onProgress, detected } = {}) {
    const progress = typeof onProgress === 'function' ? onProgress : () => {};
    const steps = [];
    const record = (step) => {
      steps.push(step);
      progress(step);
    };

    const det = detected && detected.found && detected.installDir ? detected : await this.detect();
    if (!det.found) {
      const step = { name: 'detect', ok: false, detail: 'NetEase CloudMusic not found' };
      record(step);
      return { ok: false, steps, elevated: false, note: 'not-found' };
    }

    // Download DLL and plugin in parallel after structural validation.
    const targetArch = det.arch === 'x86' ? 'x86' : 'x64';
    const dllUrl = targetArch === 'x86' ? DLL_X86_URL : DLL_X64_URL;
    const dllTmp = path.join(this.paths.tmp, `floatlyrics-ncm-${this.now()}.dll`);
    const pluginTmp = path.join(this.paths.tmp, `floatlyrics-inflink-${this.now()}.plugin`);

    const [dllRes, pluginRes] = await Promise.all([
      (async () => {
        try {
          const { buf, via } = await this._download(dllUrl, DLL_MIN_BYTES, {
            expectedSha256: this.expectedHashes && this.expectedHashes[targetArch],
            validate: (buf) => {
              const gotArch = readPeArch(buf);
              if (gotArch !== targetArch) throw new Error(`invalid PE binary (expected ${targetArch}, got ${gotArch || 'unknown'})`);
            },
          });
          await this.fsImpl.writeFile(dllTmp, buf);
          record({ name: 'download-dll', ok: true, detail: via === 'direct' ? undefined : `via ${via}` });
          return buf;
        } catch (e) {
          record({ name: 'download-dll', ok: false, detail: e.message });
          return null;
        }
      })(),
      (async () => {
        try {
          const { buf, via } = await this._download(PLUGIN_URL, PLUGIN_MIN_BYTES, {
            expectedSha256: this.expectedHashes && this.expectedHashes.plugin,
            validate: (buf) => {
              if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
                throw new Error('invalid plugin archive header');
              }
            },
          });
          await this.fsImpl.writeFile(pluginTmp, buf);
          record({ name: 'download-plugin', ok: true, detail: via === 'direct' ? undefined : `via ${via}` });
          return buf;
        } catch (e) {
          record({ name: 'download-plugin', ok: false, detail: e.message });
          return null;
        }
      })(),
    ]);
    const dllBuf = dllRes;
    const pluginBuf = pluginRes;

    // --- install-plugin (failure here does not block the dll step) ---
    try {
      if (!pluginBuf) throw new Error('plugin not downloaded');
      await this.fsImpl.mkdir(this.paths.pluginDir, { recursive: true });
      const dest = path.join(this.paths.pluginDir, 'InfLink-rs.plugin');
      await this.fsImpl.copy(pluginTmp, dest);
      record({ name: 'install-plugin', ok: true });
    } catch (e) {
      record({ name: 'install-plugin', ok: false, detail: e.message });
    }

    // --- install-dll ---
    let elevated = false;
    const copyWithElevation = async (dest) => {
      try {
        await this.fsImpl.copy(dllTmp, dest);
        record({ name: 'install-dll', ok: true });
      } catch (copyErr) {
        if (isPermissionDenied(copyErr)) {
          const elevatedOk = await this._elevateCopy(dllTmp, dest);
          if (elevatedOk) {
            elevated = true;
            record({ name: 'install-dll', ok: true });
          } else {
            record({ name: 'install-dll', ok: false, detail: 'elevation failed' });
          }
        } else {
          throw copyErr;
        }
      }
    };
    try {
      if (!dllBuf) throw new Error('dll not downloaded');
      const dest = path.join(det.installDir, 'msimg32.dll');
      if (det.betterncmInjected) {
        const existing = await this.fsImpl.readFile(dest);
        if (existing.equals(dllBuf)) {
          record({ name: 'install-dll', ok: true, detail: 'already up to date' });
        } else if (existing.length !== dllBuf.length) {
          // Already injected with a different build; do not clobber it.
          record({ name: 'install-dll', ok: true, detail: 'existing msimg32.dll kept' });
        } else {
          await copyWithElevation(dest);
        }
      } else {
        await copyWithElevation(dest);
      }
    } catch (e) {
      record({ name: 'install-dll', ok: false, detail: e.message });
    }

    // The staged downloads have served their purpose; failed runs used to
    // leave multi-MB temp files in %TEMP% on every retry. rm is absent in
    // test fakes that predate it, so guard the call.
    if (typeof this.fsImpl.rm === 'function') {
      for (const p of [dllTmp, pluginTmp]) {
        try {
          await this.fsImpl.rm(p);
        } catch {}
      }
    }

    const result = {
      ok: steps.length > 0 && steps.every((s) => s.ok),
      steps,
      elevated,
    };
    if (await this._isCloudMusicRunning()) result.note = 'restart-required';
    return result;
  }

  // Pure function: build the user-facing message object for the UI/tray.
  buildFixSummary(det, fix) {
    const lines = [];
    const ok = !!(fix && fix.ok);

    if (ok) {
      lines.push(
        'Installed BetterNCM 1.3.4 + InfLink-rs 3.2.11. Restart NetEase CloudMusic ' +
          'for the fix to take effect. If lyrics still do not scroll, open the plugin ' +
          'icon at the top-right of CloudMusic, open InfLink settings and enable SMTC.',
      );
      if (det && det.versionSupported === false) {
        lines.push(
          `Your CloudMusic version ${det.version || 'unknown'} was not tested with ` +
            'InfLink-rs (tested: 3.1.20-3.1.27).',
        );
      }
    }

    if (det && det.storeVersion) {
      lines.push('Microsoft Store version of CloudMusic cannot be patched.');
    }

    if (!ok && !(det && det.storeVersion)) {
      lines.push('NetEase lyric fix did not complete. Check the steps and try again.');
    }

    return {
      ok,
      storeVersion: !!(det && det.storeVersion),
      versionUntested: !!(det && det.versionSupported === false),
      lines,
      text: lines.join('\n'),
    };
  }
}

export default NeteaseFixer;
