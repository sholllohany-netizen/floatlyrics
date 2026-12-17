# FloatLyrics Anonymous Presence & Update Worker

Runs on **Cloudflare Workers Free Plan ($0/month)** using SQLite-backed Durable Objects.

## What it tracks (and what it never collects)

- **Tracks**: Live concurrent active sessions (12-minute TTL), daily unique launches, peak concurrent users, and app version distribution.
- **Also serves**: Cached `/v1/latest` GitHub Release metadata for in-app update checks.
- **Never collects**: IP addresses, track titles, artists, player names, hardware IDs, or any personal information. Each app launch generates a fresh in-memory random UUID that disappears when the app closes.

## 3-Step Deployment

Requires a free Cloudflare account and Node.js 22+.

```bash
cd stats-worker
npx wrangler login
npx wrangler deploy
npx wrangler secret put DASHBOARD_KEY   # set a password for viewing /stats
```

After deployment, Cloudflare prints your Worker URL (e.g. `https://floatlyrics-stats.<your-subdomain>.workers.dev`).

1. Paste that URL into `DEFAULT_STATS_ENDPOINT` in `fl-src/src/main/services/telemetry-update.js` and ship a new release.
2. Open your live dashboard anytime in a browser:
   - HTML dashboard: `https://floatlyrics-stats.<your-subdomain>.workers.dev/stats?key=YOUR_DASHBOARD_KEY`
   - JSON API: `https://floatlyrics-stats.<your-subdomain>.workers.dev/stats?key=YOUR_DASHBOARD_KEY&format=json`
