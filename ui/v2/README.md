# trading-flow v2 dashboard

SvelteKit + TypeScript + Tailwind. Served by Express at `/v2` while the legacy
dashboard at `/` stays untouched.

## Pages
| URL | What |
|---|---|
| `/v2` | Market Overview (L0) |
| `/v2/index/:u` | Index Detail (L1) — chart, deep bias, option chain, constituents |
| `/v2/strike/:sym` | Strike Detail (L2) — premium chart with spot overlay, greeks, target solver |
| `/v2/scalper/:u` | Scalper Mode (L3) — 3-pane synced PUT \| INDEX \| CALL |

URL format for L2: `NIFTY-16JUN2026-23250-CE`.

## Dev

```bash
cd ui/v2
npm install              # once
npm run dev              # Vite HMR on :5173, proxies /api → :3737
```

In dev the Vite server runs on `http://127.0.0.1:5173/v2/` with hot reload.
The Express backend must still be running on :3737 for the API proxy to work.

## Build

```bash
cd ui/v2
npm run build            # outputs to ui/v2/build/
```

Express picks up the new build automatically (no restart needed for the v2
mount — it's just `express.static`). For backend changes restart with:

```bash
launchctl kickstart -k gui/$(id -u)/com.tradingflow.ui
```

## Architecture

- **`src/lib/api/`** — typed client + helpers (`market.ts` exports every endpoint
  used across all pages; `types.ts` mirrors server response shapes).
- **`src/lib/stores/feed.ts`** — single `EventSource('/api/stream')` with
  auto-reconnect, exposes `spots`, `optionTicks`, `feedStatus`, `lastEventAt`
  as Svelte stores. Started by the root layout.
- **`src/lib/stores/crosshair.ts`** — cross-pane crosshair sync for L3.
- **`src/lib/components/`** — reusable components, each polls its own data and
  decides when to refresh; live spots stream via the feed store.
- **`src/routes/`** — file-based routing, all client-rendered (SSR off,
  `adapter-static` with SPA fallback to `index.html`).

## Caching

- The SPA shell (`index.html`) is served `Cache-Control: no-store` — refreshes
  always get the latest entry hashes.
- Hashed assets under `_app/immutable/` are served `max-age=31536000, immutable`.
- API endpoints have per-route in-memory caches (10s–60s) to soak up Angel One
  rate limits.

## Notes

- New constituent weights → edit `angel-one/data/index_weights_seed.json` then
  `node archive/scripts/sync_constituents.js`. The daily cron
  (`com.tradingflow.constituents` @ 06:00 IST) only refreshes the **symbol list**
  from NSE archives — weights are the bundled seed.
- Historical OI/IV time series aren't available from Angel's candle API. The
  L2 page notes this; a follow-up phase can record WS ticks and surface them.
