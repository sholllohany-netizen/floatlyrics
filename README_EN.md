<div align="center">

# FloatLyrics

**Floating Word-by-Word Karaoke Lyrics for Windows · No Player Plugins Required · 5-Source Parallel Matching**

[![CI](https://github.com/sholllohany-netizen/floatlyrics/actions/workflows/ci.yml/badge.svg)](https://github.com/sholllohany-netizen/floatlyrics/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/sholllohany-netizen/floatlyrics?label=Release&color=7C86FF)](https://github.com/sholllohany-netizen/floatlyrics/releases)
[![Platform](https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011-0078D6)](#installation)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

[简体中文](README.md) | English

<img src="docs/images/overlay.png" alt="FloatLyrics floating word-by-word karaoke overlay" width="820">

</div>

---

FloatLyrics is a sleek desktop lyrics overlay for Windows. Driven by Windows System Media Transport Controls (SMTC) and an optional MV3 browser extension, it displays smooth word-by-word karaoke lyrics above every window — **no player plugins or music account logins required**.

## Highlights

- **Smooth Word-by-Word Karaoke Sweep**: Highlights each syllable/word with a configurable feathered sweep when word-level timelines are available, and gracefully falls back to line-level highlighting (with an optional subtle progress bar) otherwise.
- **5 Lyric Sources Queried in Parallel**: Searches **Qishui Music (KRC)**, **QQ Music (QRC)**, **Kugou (KRC)**, **NetEase CloudMusic (YRC / LRC)**, and **LRCLIB** concurrently, complete with drag-to-reorder priority, live latency metrics, and automatic circuit-breaker cooldowns for flaky sources.
- **Accurate Matching & Real-World Fixes**:
  - Strict title/artist/duration identity checks and Simplified/Traditional Chinese folding prevent wrong-cover mismatches.
  - Reads Qishui Music's local queue cache directly for instant track switches and native master timeline alignment.
  - Built-in **one-click NetEase CloudMusic SMTC sync repair** (installs pinned BetterNCM + InfLink-rs with mandatory SHA-256 verification).
- **Album-Art Adaptive Tinting & Modern Dark Settings**:
  - Extracts a readable accent color from the playing track's album art (with clean fallback to custom colors).
  - 5 built-in presets (Minimal, Outline, Warm Glow, Translucent Pill, Custom), optional bilingual translation line, and live dark / light / aurora wallpaper preview.
- **Precision Timing & Manual Override**: Global offset, remembered per-song offset, mouse-wheel fine-tuning when unlocked, manual lyric search/switching, and drag-and-drop / file-picker `.lrc` import.
- **Bundled MV3 Browser Extension**: Streams exact playhead timing from 13 web music players directly to FloatLyrics.
- **Stay-Out-of-Your-Way Desktop UX**: Click-through lock mode by default (`Ctrl+Alt+L`), auto-hide on pause or fullscreen, customizable global hotkeys with conflict detection, system tray media controls, and full Simplified Chinese + English UI.

## Supported Players

| Category | Supported Apps / Sites | Notes |
| --- | --- | --- |
| **Windows Desktop Players** | Qishui Music, Spotify, Apple Music, QQ Music, Kugou, NetEase CloudMusic, PotPlayer, foobar2000, and any SMTC-compatible app | Works out of the box; NetEase desktop client includes a one-click SMTC timeline fix in Settings / Tray |
| **Web Players (via Bundled Extension)** | YouTube Music, Spotify Web, NetEase Music Web, QQ Music Web, Qishui Web, Apple Music Web, Apple Podcasts, Kugou, Kuwo, Bilibili Music, SoundCloud, Lizhi | Open `Settings → System → Open extension folder` and load it as an unpacked extension in Chrome / Edge |

## Screenshots

| Appearance & Live Preview | Lyrics & Offset Calibration |
| :---: | :---: |
| <img src="docs/images/settings-appearance.png" alt="Appearance settings and live preview" width="420"> | <img src="docs/images/settings-lyrics.png" alt="Lyrics and offset settings" width="420"> |
| **Sources & Health Dashboard** | **System, Hotkeys & Extension** |
| <img src="docs/images/settings-sources.png" alt="Lyric sources and latency monitor" width="420"> | <img src="docs/images/settings-system.png" alt="System settings, hotkeys and extension" width="420"> |

## Installation

### 1. Prebuilt Binaries (Recommended)

Download the latest release from [GitHub Releases](https://github.com/sholllohany-netizen/floatlyrics/releases):

- **Installer**: `FloatLyrics-*-x64.exe`
- **Portable ZIP**: `FloatLyrics-*-x64.zip` — unzip and launch `FloatLyrics.exe` directly.
- Config and lyric cache live in `%APPDATA%\FloatLyrics`, preserved across upgrades.

> **Windows SmartScreen Note**: Binaries are currently unsigned, so Windows SmartScreen may show a warning on first launch. Click **More info → Run anyway**. Every GitHub Release includes a `SHA256SUMS.txt` file for verification.

### 2. Build from Source

Requires **Windows 10 / 11** and **Node.js 22+**.

```bash
git clone https://github.com/sholllohany-netizen/floatlyrics.git
cd floatlyrics/fl-src
npm install

npm start       # Run in development mode
npm test        # Run the full unit test suite
npm run dist    # Build Windows NSIS installer & portable zip (fl-src/dist)
```

## Quick Start

1. Play music in any supported desktop or web player — FloatLyrics detects the track automatically.
2. Press `Ctrl+Alt+L` to unlock the overlay for dragging, hover controls, or mouse-wheel timing adjustment; press again to re-enable click-through.
3. **For web players** (YouTube Music, Spotify Web, etc.): open `Settings → System → Open extension folder`, enable Developer Mode in `chrome://extensions`, click **Load unpacked**, select the folder, and refresh your music tab.
4. Use `Settings → Lyrics` to adjust global or per-song timing offsets, search alternative lyric versions, or drop in a local `.lrc` file.

### Default Hotkeys

| Shortcut | Action |
| --- | --- |
| `Ctrl+Alt+L` | Lock / Unlock overlay (click-through when locked) |
| `Ctrl+Alt+H` | Show / Hide overlay |
| `Ctrl+Alt+S` | Open Settings |
| `Ctrl+Alt+↑` / `Ctrl+Alt+↓` | Nudge lyrics earlier / later by 100ms |

All shortcuts can be customized in `Settings → System` (press `Backspace` or `Delete` to unbind). Conflicts with other apps are highlighted automatically.

## Security & Disclaimer

- **Sandboxed & Local-First**: All Electron renderers run with `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, and strict CSP. No telemetry or analytics are collected.
- **NetEase SMTC Repair**: Only runs when explicitly triggered and confirmed by the user. Downloads pinned releases of `BetterNCMII.dll` (`v1.3.4`) and `InfLink-rs.plugin` (`v3.2.11`) and enforces pinned **SHA-256 checksum verification** before writing to disk. Because DLL sideloading (`msimg32.dll`) is involved, some antivirus engines may raise a false positive.
- **Lyrics Copyright**: FloatLyrics is a local display client that queries public third-party lyric services on demand. All lyrics remain the property of their respective copyright holders. For personal, non-commercial use only.

## Known Limitations

- Windows only (relies on Windows SMTC).
- Word-by-word timelines are not available for every obscure track; line-level highlighting is used automatically as fallback.
- Rare alternate masters or covers with identical titles may need a one-click manual replacement via `Settings → Lyrics`.

## License

[MIT](LICENSE)
