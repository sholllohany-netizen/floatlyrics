// Detects whether this build is the Microsoft Store edition.
//
// Microsoft Store policies prohibit downloading external executable DLLs and
// sideloading them into third-party applications. Store builds therefore hide
// the optional NetEase DLL repair helper while keeping every other feature
// (SMTC sync, 5-source parallel word lyrics, MV3 browser extension, local
// timing estimation, presets, cover tinting, update checks) identical.
//
// Set at build time via electron-builder `-c.extraMetadata.floatlyricsEdition=store`
// or at runtime via `FLOATLYRICS_STORE=1` for local testing.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultPkgPath = path.resolve(here, '..', '..', '..', 'package.json');

export function isStoreBuild({ env = process.env, pkgPath = defaultPkgPath } = {}) {
  const flag = String(env?.FLOATLYRICS_STORE || '').trim().toLowerCase();
  if (flag === '1' || flag === 'true') return true;
  if (flag === '0' || flag === 'false') return false;
  try {
    const raw = fs.readFileSync(pkgPath, 'utf8');
    const pkg = JSON.parse(raw);
    return pkg?.floatlyricsEdition === 'store';
  } catch {
    return false;
  }
}

export default isStoreBuild;
