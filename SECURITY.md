# Security policy

## Reporting a vulnerability

**Please don't open a public issue.** Report privately through GitHub:
**Security → Report a vulnerability** on this repository
(<https://github.com/AxatSachani/lakshya/security/advisories/new>).

Include what you found, how to reproduce it, and what an attacker could do with it. You'll get
an acknowledgement within 7 days. Please give us a reasonable time to fix it before disclosing
publicly; we'll credit you in the advisory unless you'd rather not.

## The security model

Lakshya is a **single-user app that runs on your own computer**. It holds your Angel One
credentials and, with auto-trade in live mode, can place real orders. So:

- The dashboard API listens on `127.0.0.1` only. Requests with any other `Host` are refused
  (DNS rebinding), and so are write requests coming from another website
  (`ui/src/local_only.js`). There is no login: anything that can reach the port is trusted.
- Don't expose port 3737 to a network, tunnel or reverse proxy. If you set `HOST` or
  `ALLOWED_HOSTS`, you are responsible for putting authentication in front of it.
- Credentials live in `angel-one/.env` and `archive/.env` (git-ignored). The Angel session
  (JWT and feed token) is cached under `data/` for the trading day.
- Telegram alerts go only to `TELEGRAM_DEFAULT_CHAT_ID`.

## Scope

In scope: anything in this repository. Especially interesting:
- reaching the API from another machine or from a web page, or bypassing `local_only.js`;
- placing, changing or closing an order without the gate, the circuit breakers or paper mode;
- leaking credentials, session tokens or the Telegram bot token into logs, the dashboard or git;
- SQL injection through API parameters into SQLite or Postgres;
- an alert or order acting on the wrong instrument, quantity or expiry.

Out of scope: problems that need someone who already controls your computer, and reports from
automated scanners without a working proof.

## What is stored, and where

- `data/` (SQLite, JSON, logs, backups): ideas, scan sessions, settings, followed trades,
  market snapshots, the Angel session cache.
- Postgres (`DATABASE_URL`): the long-term idea archive with outcomes, notifications, saved R:R
  plans, auto-trade config and orders.
- Nothing is sent anywhere except Angel One's API and, if configured, Telegram.
