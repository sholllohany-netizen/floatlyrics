# Security Policy

## Security Architecture

FloatLyrics is designed as a local-first, sandboxed Windows desktop application:

- **Renderer Isolation**: Both the floating overlay and settings windows enforce `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, and strict Content Security Policy (CSP) disallowing remote script execution.
- **No Telemetry or Accounts**: FloatLyrics does not collect analytics, crash telemetry, or music account credentials. Network traffic is limited to user-enabled lyric/cover lookups and optional user-confirmed repair downloads.
- **Verified Downloads**: The optional NetEase CloudMusic SMTC repair (`fl-src/src/main/services/netease-fixer.js`) only executes after explicit user confirmation and enforces pinned **SHA-256** checksums (`PINNED_ASSET_HASHES`) on every downloaded asset, including mirror fallbacks.
- **Automated Reproducible Releases**: Official Windows installers and portable archives are built directly from source by GitHub Actions (`.github/workflows/release.yml`) and published alongside `SHA256SUMS.txt`.

## Supported Versions

Security fixes are applied to the latest release on `main`.

## Reporting a Vulnerability

If you discover a security vulnerability (for example, IPC privilege escalation, XSS/CSP bypass, or supply-chain verification bypass), please open a private security advisory via GitHub's **Security → Advisories** tab, or report it via [GitHub Issues](https://github.com/sholllohany-netizen/floatlyrics/issues) without disclosing exploit details publicly.
