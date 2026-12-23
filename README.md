<p align="center">
  <img src="ui/v2/static/logo.svg" width="72" height="72" alt="Lakshya logo">
</p>

<h1 align="center">Lakshya</h1>

<p align="center">
  <b>Self-hosted NIFTY, BANKNIFTY and SENSEX options trading dashboard and intraday signal engine for Angel One.</b><br>
  Live index and option-chain data, multi-timeframe CE/PE trade ideas, OI and max-pain context,
  a risk-reward calculator, trade analytics, Telegram alerts and an optional, guarded auto-trade.
</p>

<p align="center">
  <a href="https://github.com/AxatSachani/lakshya/actions/workflows/ci.yml"><img src="https://github.com/AxatSachani/lakshya/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue" alt="License: Apache-2.0"></a>
  <img src="https://img.shields.io/badge/node-22%2B-339933" alt="Node.js 22+">
  <img src="https://img.shields.io/badge/SvelteKit-Svelte_5-ff3e00" alt="SvelteKit and Svelte 5">
  <img src="https://img.shields.io/badge/Angel_One-SmartAPI-1a73e8" alt="Angel One SmartAPI">
  <img src="https://img.shields.io/badge/market-NSE_%7C_BSE-orange" alt="NSE and BSE">
</p>

<p align="center">
  <img src="docs/images/risk-reward-calculator.png" alt="Lakshya risk/reward calculator for an index option: invested amount, max profit, max loss, blended R:R, break-even, payoff ladder and per-target breakdown" width="900">
</p>

**Lakshya** (लक्ष्य, "target") is a free, open-source **Indian index options dashboard** that runs on
your own computer. It streams NIFTY 50, BANK NIFTY, SENSEX and India VIX from the **Angel One
SmartAPI**, builds the live **option chain** with Greeks and open interest, and every five
minutes during market hours scans 5-minute, 15-minute and 1-hour charts (EMA, RSI, MACD, VWAP)
for **intraday CE/PE buying ideas** with an entry, stop-loss and two targets. Each idea is scored
with options-market context (OI build-up, max pain, put-call ratio, tape, futures basis, fair
value gaps, order blocks and market breadth), then followed until it hits a target or the stop,
so you can see over time which setups actually work.

It is a research and decision-support tool. **It is not investment advice**, and trading
options carries a high risk of loss.

## Features

| | |
| --- | --- |
| **Market overview** | Index cards with intraday bias, India VIX, sector moves, advance/decline, open ideas and confluence zones. |
| **Index detail** | Candlestick chart, multi-timeframe bias, option chain with Greeks and OI change, constituents heatmap, key levels. |
| **Strike detail and scalper** | Premium chart with spot overlay, Greeks and a target solver; a three-pane PUT / INDEX / CALL scalping view. |
| **Signal engine** | A 5-minute scan with quality filters (VIX regime, volume, chop, opening range, gap, daily bias, pin zone, OI build-up) and a second, anticipation-based engine with a watchlist. |
| **Outcome tracking** | Every idea is auto-labelled as T1, T2, stop-loss or expired, with peak return (MFE) and drawdown (MAE). |
| **History analytics** | Win rate by confidence, index, engine, time of day, weekday, IV regime and max-pain bias; best and worst trades; CSV export. |
| **Risk/reward calculator** | Lots and lot size, entry, stop and several targets with partial exits, payoff ladder, break-even and account risk; plans are saved. |
| **Positions** | The ideas you followed, with live premium, P&L and risk. |
| **Alerts** | Desktop notifications, sounds, a notification centre and Telegram messages with action buttons. |
| **Auto-trade (optional)** | Paper mode by default. Live mode places Angel One orders only through a gate, per-index allocation, a daily loss limit, a position cap, a lot-size check and a kill switch. |

<table>
  <tr>
    <td width="50%"><img src="docs/images/history-analytics.png" alt="History analytics: win rates, peak return, drawdown and calibration panels for past ideas"></td>
    <td width="50%"><img src="docs/images/auto-trade.png" alt="Auto-trade settings in paper trading mode with the master switch off"></td>
  </tr>
  <tr>
    <td align="center">History analytics</td>
    <td align="center">Auto-trade, paper mode by default</td>
  </tr>
</table>

## How it works

```text
Angel One SmartAPI ──► angel-one/   login (TOTP), candles, option chain, WebSocket feed, orders
                          │
          ┌───────────────┼──────────────────────────────┐
          ▼               ▼                              ▼
     engine/          ui/src/server.js                 archive/
  5-minute scan     Express API + live stream      Postgres archive, sync,
  → ideas           (localhost:3737) + dashboard   backups, index constituents
          │               │  ▲
          └──► data/ (SQLite, JSON, logs)    ui/v2/  SvelteKit dashboard (static build)
```

- **`angel-one/`**: SmartAPI client, instrument master, option chain, OI flow, max pain, tape,
  basis, fair value gaps, order blocks, breadth and daily levels.
- **`engine/`**: the intraday scanner (`intraday_scan.js`), its rules (`rules.json`), triggers,
  the watchlist engine and a replay tool for backtesting changes.
- **`ui/src/`**: the API server, auto-labelling of outcomes, Telegram, notifications and
  auto-trade (gate, monitor, orders).
- **`ui/v2/`**: the dashboard (SvelteKit, Svelte 5, TypeScript, Tailwind, lightweight-charts).
- **`archive/`**: Postgres migrations, nightly sync, backups and index constituents.
- **`scripts/`**: start, stop, restart and status helpers, and the macOS LaunchAgent installer.

## Getting started

### What you need

- **Node.js 22.13 or newer** (it uses the built-in `node:sqlite`). CI runs Node 26.
- **PostgreSQL 14 or newer**, plus `pg_dump` of the same major version for backups.
- **An Angel One account with SmartAPI access**: create an app at
  [smartapi.angelbroking.com](https://smartapi.angelbroking.com/) for the API key, and enable TOTP
  to get the TOTP secret.
- Optional: a **Telegram bot** for alerts (create one with @BotFather).
- macOS for the background jobs (LaunchAgents). On Linux, run the same commands with systemd or cron.

### 1. Install

```bash
git clone https://github.com/AxatSachani/lakshya.git
cd lakshya
for p in angel-one archive ui ui/v2; do (cd $p && npm ci); done
(cd ui/v2 && npm run build)
```

### 2. Configure

```bash
cp angel-one/.env.example angel-one/.env    # Angel One keys, optional Telegram
cp archive/.env.example archive/.env        # Postgres connection
```

Fill in both files. They are git-ignored; never commit them.

### 3. Create the database

```bash
createdb lakshya
for f in archive/migrations/*.sql; do psql "$(grep ^DATABASE_URL archive/.env | cut -d= -f2-)" -v ON_ERROR_STOP=1 -f "$f"; done
```

Check the Angel One login with `cd angel-one && npm run test-auth`.

### 4. Run it

**macOS, in the background (recommended):**

```bash
./scripts/install-agents.sh    # writes the LaunchAgents for this folder (never overwrites)
./scripts/start.sh             # installs, builds, migrates, starts, opens http://localhost:3737
./scripts/status.sh            # what's running, recent errors
./scripts/stop.sh              # stop everything
```

The background jobs:

| Job | When |
| --- | --- |
| Dashboard and API (`ui/src/server.js`) | always on |
| Signal scan (`engine/intraday_scan.js`) | every 5 minutes, market hours only |
| Archive sync to Postgres | weekdays 15:45 |
| Next-day levels | daily 16:00 |
| Index constituents | daily 06:00 |
| Postgres backup to `data/backups/` (30 days kept) | daily 23:00 |

**Or by hand, in two terminals:**

```bash
node ui/src/server.js              # dashboard at http://localhost:3737
node engine/intraday_scan.js       # one scan; run it every 5 minutes during market hours
```

For dashboard development, `cd ui/v2 && npm run dev` serves it with hot reload on port 5173 and
proxies `/api` to the server.

## Configuration

| Setting | Where | What it does |
| --- | --- | --- |
| `ANGEL_API_KEY`, `ANGEL_CLIENT_CODE`, `ANGEL_MPIN`, `ANGEL_TOTP_SECRET` | `angel-one/.env` | SmartAPI login. Required. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_DEFAULT_CHAT_ID` | `angel-one/.env` | Telegram alerts, sent only to this chat. Optional. |
| `DATABASE_URL` | `archive/.env` | The Postgres archive. |
| `PORT` | environment | Dashboard port, default 3737. |
| `HOST`, `ALLOWED_HOSTS` | environment | Listen address (default `127.0.0.1`) and extra host names. Read [SECURITY.md](SECURITY.md) first. |
| Engine rules | `engine/rules.json` | Watchlist, timeframes, indicators, bias criteria, filters and engine settings. |
| Auto-trade | dashboard → Auto-trade | Paper/live, per-index lots and capital, filters, daily loss limit, position cap. |

## Safety

- **Local only.** The API listens on `127.0.0.1`, refuses other host names and refuses write
  requests from other websites. There is no login, so never expose the port to a network.
- **Paper first.** Auto-trade starts in paper mode with the master switch off. Live orders go
  through the gate, the circuit breakers and a lot-size check against Angel's instrument master,
  and the kill switch squares off open positions.
- **Your keys stay on your machine.** Nothing is sent anywhere except Angel One and, if you set it
  up, Telegram.

## Contributing

Contributions are welcome: bug reports, wrong-signal reports, tests, new indicators, other
brokers and UI improvements. Read **[CONTRIBUTING.md](CONTRIBUTING.md)** for the project rules and
checks, and look for issues labelled
[`good first issue`](https://github.com/AxatSachani/lakshya/labels/good%20first%20issue). Every
pull request is reviewed and merged by the maintainer. Security problems go through
[SECURITY.md](SECURITY.md), not public issues.

## Disclaimer

Lakshya is software for research and education. It is not investment advice, not a
recommendation to buy or sell any security, and not affiliated with Angel One, NSE or BSE.
Signals can be wrong, data can be late or missing, and options can lose their entire value
quickly. You alone are responsible for your trades, including any placed by auto-trade.

## License

[Apache License 2.0](LICENSE). Charts use TradingView's
[Lightweight Charts](https://github.com/tradingview/lightweight-charts) (Apache-2.0).
