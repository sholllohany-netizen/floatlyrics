<div align="center">

# FloatLyrics

**Floating Word-by-Word Karaoke Lyrics for Windows · Zero Player Plugins · 5-Source Parallel Matching**

[![CI](https://github.com/sholllohany-netizen/floatlyrics/actions/workflows/ci.yml/badge.svg)](https://github.com/sholllohany-netizen/floatlyrics/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/sholllohany-netizen/floatlyrics?label=Release&color=7C86FF)](https://github.com/sholllohany-netizen/floatlyrics/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/sholllohany-netizen/floatlyrics/total?color=5CD69A)](https://github.com/sholllohany-netizen/floatlyrics/releases)
[![Platform](https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011-0078D6)](#installation)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

English | [简体中文](README_ZH.md) | [Website](https://sholllohany-netizen.github.io/floatlyrics/) | [Download Latest](https://github.com/sholllohany-netizen/floatlyrics/releases/latest)

<img src="docs/images/demo.gif" alt="FloatLyrics real-time word-by-word karaoke lyrics overlay on Windows" width="820">

</div>

---

**FloatLyrics** is a free, open-source floating desktop lyrics overlay for Windows 10 / 11. Driven by **Windows SMTC** (System Media Transport Controls) and an optional **MV3 browser extension**, it displays smooth word-by-word karaoke lyrics above every window — **no player plugins and no music account logins required**.

> 中文用户请查看 [简体中文说明（README_ZH.md）](README_ZH.md) 或访问 [项目主页](https://sholllohany-netizen.github.io/floatlyrics/)。

## Highlights

- **Smooth Word-by-Word Karaoke Sweep**: Highlights each word/syllable along its real sung duration with a centered feathered edge; automatically falls back to clean line-level highlighting (with an optional subtle progress bar) when a song has no word timeline.
- **5 Lyric Sources Queried in Parallel**: Simultaneously searches **Qishui Music (KRC)**, **QQ Music (QRC)**, **Kugou (KRC)**, **NetEase CloudMusic (YRC / LRC)**, and **LRCLIB** with drag-to-reorder priority, live latency monitoring, and automatic circuit-breaker cooldowns.
- **Accurate Matching & Real-World Fixes**:
  - Strict title/artist/duration identity verification plus Simplified/Traditional Chinese folding to avoid wrong-cover mismatches.
  - Reads Qishui Music's local queue cache directly for instant track switches and native master timeline alignment.
  - Built-in **one-click NetEase CloudMusic SMTC sync repair** (downloads pinned BetterNCM + InfLink-rs with mandatory **SHA-256** verification).
- **Album-Art Adaptive Tinting & Modern Dark Settings**:
  - Samples a readable accent color from the playing track's cover art (falling back cleanly to custom colors).
  - 5 built-in presets (Minimal, Outline, Warm Glow, Translucent Pill, Custom), optional bilingual translation line, and live dark / light / aurora wallpaper preview.
- **Precision Timing & Manual Override**: Global offset, remembered per-song offset, mouse-wheel fine-tuning when unlocked, manual lyric search/switching, and drag-and-drop / file-picker `.lrc` import.
- **Bundled MV3 Browser Extension**: Streams millisecond-accurate playhead timing from **13 web music players** (YouTube Music, Spotify Web, Apple Music Web, NetEase, QQ Music, Bilibili Music, SoundCloud, etc.) directly to FloatLyrics.
- **Unobtrusive Desktop UX**: Click-through lock mode out of the box (`Ctrl+Alt+L`), topmost z-order guard when switching apps, auto-hide on pause or fullscreen, customizable global hotkeys with conflict detection, system tray playback controls, and full English + Simplified Chinese UI.

## Supported Players

| Category | Supported Apps / Sites | Notes |
| --- | --- | --- |
| **Windows Desktop Players** | Spotify, Apple Music, Qishui Music (汽水音乐), QQ Music, Kugou, NetEase CloudMusic, PotPlayer, foobar2000, MusicBee, and any SMTC-compatible app | Works out of the box; NetEase desktop client includes a one-click SMTC timeline fix in Settings / Tray |
| **Web Players (via Bundled MV3 Extension)** | YouTube Music, Spotify Web, Apple Music Web, Apple Podcasts, NetEase Music Web, QQ Music Web, Qishui Web, Kugou, Kuwo, Bilibili Music, SoundCloud, Lizhi | Open `Settings → System → Open extension folder` and load unpacked in Chrome / Edge for exact playhead sync |

## Screenshots

| Appearance & Live Preview | Lyrics & Offset Calibration |
| :---: | :---: |
| <img src="docs/images/settings-appearance.png" alt="Appearance settings and live preview" width="420"> | <img src="docs/images/settings-lyrics.png" alt="Lyrics and offset settings" width="420"> |
| **Sources & Health Dashboard** | **System, Hotkeys & Extension** |
| <img src="docs/images/settings-sources.png" alt="Lyric sources and latency monitor" width="420"> | <img src="docs/images/settings-system.png" alt="System settings, hotkeys and extension" width="420"> |

## Installation

### 1. Prebuilt Windows Binaries (Recommended)

Download the latest release from [GitHub Releases](https://github.com/sholllohany-netizen/floatlyrics/releases/latest):

- **Installer**: `FloatLyrics-*-x64.exe` (Windows 10 / 11 x64, customizable install directory)
- **Portable ZIP**: `FloatLyrics-*-x64.zip` — unzip and launch `FloatLyrics.exe` directly
- Config and lyric cache live in `%APPDATA%\FloatLyrics` and are preserved across upgrades.

> **Windows SmartScreen Note**: Binaries are built automatically by GitHub Actions and are currently unsigned, so Windows SmartScreen may warn on first run. Click **More info → Run anyway**. Every release ships with `SHA256SUMS.txt` for verification.

### 2. Build from Source

Requires **Windows 10 / 11** and **Node.js 22+**.

```bash
git clone https://github.com/sholllohany-netizen/floatlyrics.git
cd floatlyrics/fl-src
npm install

npm start       # Run in development mode
npm test        # Run all 225 unit tests
npm run dist    # Build Windows NSIS installer & portable zip (fl-src/dist)
```

## Quick Start

1. Play music in any supported desktop or web player — FloatLyrics detects the track automatically.
2. Press `Ctrl+Alt+L` to unlock the overlay for dragging, hover playback controls, or mouse-wheel timing adjustment; press again to restore click-through.
3. **For web players** (YouTube Music, Spotify Web, etc.): open `Settings → System → Open extension folder`, enable Developer Mode at `chrome://extensions`, click **Load unpacked**, select the folder, and refresh your music tab.
4. Use `Settings → Lyrics` to tune global or per-song offsets, search alternative lyric versions, or import a local `.lrc` file.

### Default Hotkeys

| Shortcut | Action |
| --- | --- |
| `Ctrl+Alt+L` | Lock / Unlock overlay (click-through when locked) |
| `Ctrl+Alt+H` | Show / Hide overlay |
| `Ctrl+Alt+S` | Open Settings |
| `Ctrl+Alt+↑` / `Ctrl+Alt+↓` | Nudge current song lyrics earlier / later by 100ms |

All shortcuts can be customized in `Settings → System` (press `Backspace` or `Delete` to unbind). Conflicts with other apps are highlighted automatically.

## Security & Disclaimer

- **Sandboxed & Privacy-Respecting**: All Electron renderers run with `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, and strict CSP. No accounts, no ads, no tracking of listening history. The optional anonymous active counter (`Settings → System → About`, opt-out anytime) sends only a per-launch random session UUID and app version alongside automatic update checks. See [SECURITY.md](SECURITY.md) and our [Privacy Policy](https://sholllohany-netizen.github.io/floatlyrics/privacy.html).
- **NetEase SMTC Repair**: Runs only when explicitly triggered and confirmed by the user. Downloads pinned releases of `BetterNCMII.dll` (`v1.3.4`) and `InfLink-rs.plugin` (`v3.2.11`) and enforces pinned **SHA-256 checksum verification** before writing to disk. Because DLL sideloading (`msimg32.dll`) is involved, some antivirus engines may raise a false positive.
- **Lyrics Copyright**: FloatLyrics is a local display client that queries public third-party lyric services on demand. All lyrics remain the property of their respective copyright holders. For personal, non-commercial use only.

## Known Limitations

- Windows only (relies on Windows SMTC).
- Word-by-word timelines are not available for every obscure track; line-level highlighting is used automatically as fallback.
- Rare alternate masters or covers with identical titles may need a one-click manual replacement via `Settings → Lyrics`.

## Contributing & License

Contributions, bug reports, and player compatibility notes are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).

Licensed under the [MIT License](LICENSE).
