# Contributing to FloatLyrics

Thanks for your interest in improving **FloatLyrics**! Bug reports, player compatibility notes, translations, and pull requests are all welcome.

## Development Setup

FloatLyrics targets **Windows 10 / 11** with **Node.js 22+**.

```bash
git clone https://github.com/sholllohany-netizen/floatlyrics.git
cd floatlyrics/fl-src
npm install
npm start       # Launch Electron in dev mode
npm test        # Run the full unit & regression test suite
```

## Project Layout

- `fl-src/src/main` — Electron main process, SMTC bridge, lyric orchestrator, window management, tray, IPC.
- `fl-src/src/main/services` — Lyric providers (Qishui / QQ / Kugou / NetEase / LRCLIB), matching, health circuit breaker, cover color extraction.
- `fl-src/src/preload` — Sandboxed preload bridges (`sandbox: true`, `contextIsolation: true`).
- `fl-src/src/renderer` — Overlay window (`overlay/`) and settings workbench (`settings/`).
- `fl-src/src/ps` — Windows PowerShell 5.1 SMTC capture & media control scripts.
- `fl-src/src/extension` — Optional Manifest V3 browser extension for web music players.
- `fl-src/test` — `node --test` unit and regression tests.

## Pull Request Guidelines

1. Keep changes focused and add/update unit tests in `fl-src/test/` for any logic or bug fix.
2. Run `npm test` inside `fl-src/` and ensure all tests pass with zero failures.
3. Keep Electron security invariants intact (`sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, strict CSP, no unverified remote binaries).
4. If bumping the app version, keep `fl-src/package.json`, `fl-src/package-lock.json`, `fl-src/src/main/services/lrclib.js`, and `fl-src/src/main/services/wordlyric.js` (`USER_AGENT`) in sync.
