# OTP Hub

A 100% free, zero-npm-dependency **OTP Hub** built on Node.js 22+ (`node:sqlite` + built-in ESM modules), ready for local automation or public multi-user production hosting. It combines a high-trust disposable email pool (7 providers / 39+ clean domains), a 500+ number 100% free public SMS pool (7 providers), first-class **Paired Mail + SMS Identities** with localized QA personas, intelligent OTP & verification-link extraction (with TOTP `otpauth://`, recovery codes, WebOTP & multilingual support), real-time SSE streaming, OpenAPI 3.1.0 discovery, multi-visitor session isolation (with portable session import), sliding-window rate limiting, and production HTTP security headers.

## Architecture Overview

```mermaid
flowchart LR
    Client["Web Dashboard / Automation API\n(REST + SSE + /wait)"] --> Security["Session Isolation (tmh_sid)\nRate Limiter & CSP Headers"]
    Security --> Services["Pair, Inbox, SMS & Poller Services\n+ Intelligent OTP/Link Extractor"]
    Services --> Mail["7 Disposable Email Providers\n(39+ Rotating Domains, SLA Failover)"]
    Services --> Sms["7 Free Public SMS Providers\n(500+ Live Numbers)"]
    Services --> Db[("SQLite WAL Store\n(data/otp-hub.sqlite)")]
```

## Features

- **Zero-Dependency Node.js 22+ Runtime**: Pure built-in ESM (`node:http`, `node:sqlite`, `node:crypto`, `node:zlib`, `node:test`) with zero `dependencies` or `devDependencies` in `package.json`.
- **High-Trust Disposable Email Pool & Failover (7 Providers / 39+ Domains)**:
  - **Temp-Mail.io** (`tempmail_io`) — Rotating `.com` domains with natural human-style handles (`alex.carter84@...`)
  - **Mail.tm** (`mailtm`) — Authenticated REST mailboxes with rich HTML/text & custom prefixes
  - **Inboxes.com** (`inboxes`) — Clean `.com` domain pool ranked by domain trust with zero-signup allocation
  - **TempMail.plus** (`tempmail_plus`) — High-trust rotating domains (`fexpost.com`, `merepost.com`, `fexbox.org`, `rover.info`, `any.pink`, `mailto.plus`, `mailbox.in.ua`, `fextemp.com`)
  - **Guerrilla Mail** (`guerrillamail`) — Session-backed mailboxes with clean alias domains (`pokemail.net`, `sharklasers.com`, `grr.la`)
  - **Maildrop.cc** (`maildrop`) — GraphQL mailboxes with RFC822 MIME parsing & alternate alias
  - **TempMail.lol** (`tempmail_lol`) — Fast rotating domains with optional `TEMPMAIL_LOL_API_KEY` support
  - `provider: "auto"` prioritizes high-trust tiers, uses rolling SLA latency/success telemetry as a health tie-breaker, supports explicit `domain` selection via `GET /api/domains`, and fails over around throttled or degraded upstreams.
- **100% Free Public Temp-SMS Pool (7 Providers / 500+ Live Numbers)**:
  - **Receive-SMS.co** (`receivesmsco`) — High-freshness multi-country numbers
  - **MyTempSMS** (`mytempsms`) — Clean rotating numbers with recency tracking
  - **Receive-SMS-Free** (`receivesmsfree`) — Multi-page US, CA, NL, FI, BE & UK numbers
  - **AnonymSMS** (`anonymsms`) — Rotating UK & FI numbers with ISO timestamps
  - **Receive-SMS.cc** (`receivesmscc`) — Live US, UK, CA, NL, FI & BE numbers
  - **FreePhoneNum** (`freephonenum`) — Free US & CA disposable numbers
  - **SMS-Online.co** (`smsonline`) — Multi-country numbers (US, UK, RO, ES, DE)
  - Auto-verification skips quiet/errored numbers on claim and marks pre-existing messages as `isHistorical: true`.
  - *(Safety note: public free SMS numbers are shared publicly upstream — never use them for banking, private accounts, or sensitive credentials.)*
- **First-Class Paired Mail + SMS Identities**:
  - Mint both an Email inbox and a verified-live Free SMS number together (`POST /api/pairs` or batch `POST /api/pairs/batch`), optionally paired with a localized QA Persona (`fullName`, `username`, `password`, address)
  - Swap either channel seamlessly (`POST /api/pairs/:pairId/rotate-email`, `POST /api/pairs/:pairId/rotate-sms`)
  - Long-poll for an OTP on either channel concurrently (`GET /api/pairs/:pairId/wait?hasOtp=true`)
- **Intelligent OTP & Verification-Link Extraction**:
  - Extracts email & SMS OTP formats (`849201`, `123-456`, `G-849201`, `(153869)`, `Use XXXXXX to verify`, brand-prefixed SMS, WebOTP, multilingual ES/FR/DE/PT/IT/CJK keywords, markdown/CJK brackets) plus recovery codes, TOTP `otpauth://` URIs, service brand detection, and tracking-pixel counts while rejecting CSS hex colors, years, prices, phone numbers, and URL tokens.
- **Multi-User Session Isolation & Production Hardening**:
  - Per-visitor signed `tmh_sid` cookies and bearer/header session tokens (`Authorization: Bearer` / `X-Session-Token`) so concurrent visitors cannot view, poll, wait on, or rotate each other's pairs or channels.
  - Sliding-window rate limiting (`provision`, `probe`, `api`), SSE & blocking `/wait` concurrency caps, active-channel caps, strict security headers, non-wildcard CORS, and automatic gzip compression (`>= 1024` bytes).

## Quick Start

### Local (Node.js 22+)

```bash
cd OTP-Hub
npm start
```

Then open **http://127.0.0.1:3847**.

### Docker (Local or Self-Hosted)

```bash
docker build -t otp-hub .
docker run -d \
  --name otp-hub \
  --restart unless-stopped \
  -p 3847:3847 \
  -v otp_hub_data:/app/data \
  -e TRUST_PROXY=false \
  otp-hub
```

> **Proxy note:** The `Dockerfile` defaults `TRUST_PROXY=true` for reverse-proxied deployments (Cloudflare Tunnel, Render, Caddy, Nginx). When exposing port `3847` directly on localhost or a LAN without a reverse proxy, pass `-e TRUST_PROXY=false` so clients cannot spoof `CF-Connecting-IP` or `X-Forwarded-For` headers.

## Step-by-Step Tutorial

### Part 1 — Web Dashboard Walkthrough (No Code)

1. **Start the server and verify live health:**
   Run `npm start` and open `http://127.0.0.1:3847`. Confirm the top status pill turns green (**Live Stream**), and check the pool summary (`39 Domains (7/7) · 500+ SMS (7/7)`).
2. **Mint a Paired Identity:**
   Click **+ Quick Pair** (or press `P`). **OTP Hub** mints both a clean disposable email address and a verified-live public SMS number alongside a matching localized QA persona.
3. **Trigger and capture an OTP:**
   - Press `C` (or click **Copy Both**) to copy the minted address/number into a signup or verification flow.
   - Click **Wait OTP** (or press `W`) to activate Turbo Wait Radar, or let the 5-second background poller ingest incoming messages automatically.
   - As soon as a verification email or SMS lands, the **OTP Spotlight** surfaces the parsed code (`O` copies the latest OTP directly to your clipboard) and highlights clickable verification links.
4. **Rotate around blocked domains or quiet numbers:**
   If an upstream site rejects a disposable domain or an SMS channel receives no traffic, click **Swap** on either the Mail or SMS row inside the pair card. **OTP Hub** switches to the next healthy provider/domain while preserving the pair and persona.
5. **Inspect payloads & export session artifacts:**
   Open **API & Lab** (`Ctrl+K`) to test raw text/HTML against `/api/extract` in the **Extractor Lab**, watch real-time SSE frames, copy or restore a portable `ses_...` token, or export all captured OTPs via **Export Session JSON** / **Export OTPs CSV**.

### Part 2 — Automated OTP Capture via REST API

#### Quick `curl` Flow

```bash
# 1. Mint a Paired Mail + SMS Identity (auto-mints an isolated visitor session)
PAIR_JSON=$(curl -s -X POST http://127.0.0.1:3847/api/pairs \
  -H "Content-Type: application/json" \
  -d '{"smsCountry":"US"}')

TOKEN=$(node -e "const d = JSON.parse(process.argv[1]); console.log(d.sessionToken);" "$PAIR_JSON")
PAIR_ID=$(node -e "const d = JSON.parse(process.argv[1]); console.log(d.pairId);" "$PAIR_JSON")
EMAIL=$(node -e "const d = JSON.parse(process.argv[1]); console.log(d.inbox.address);" "$PAIR_JSON")
echo "Minted: $EMAIL (pair: $PAIR_ID)"

# 2. Trigger your app's signup/OTP email to $EMAIL, then long-poll until an OTP arrives
curl -s "http://127.0.0.1:3847/api/pairs/${PAIR_ID}/wait?hasOtp=true&timeout=30000" \
  -H "Authorization: Bearer ${TOKEN}"

# 3. Optional: Swap to a different high-trust mail provider/domain if a site blocks the first one
curl -s -X POST "http://127.0.0.1:3847/api/pairs/${PAIR_ID}/rotate-email" \
  -H "Authorization: Bearer ${TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"provider":"tempmail_plus"}'

# 4. Clean up the pair when finished
curl -s -X DELETE "http://127.0.0.1:3847/api/pairs/${PAIR_ID}" \
  -H "Authorization: Bearer ${TOKEN}"
```

#### Zero-Dependency Node.js 22+ Automation Script

```js
const BASE = 'http://127.0.0.1:3847';

// 1. Mint a paired Mail + SMS identity
const pairRes = await fetch(`${BASE}/api/pairs`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ smsCountry: 'US', label: 'signup-e2e' }),
});
const pair = await pairRes.json();
const headers = { Authorization: `Bearer ${pair.sessionToken}` };

console.log('Email:', pair.inbox.address, 'SMS:', pair.smsNumber.phoneNumber);

// 2. Trigger verification against your app using pair.inbox.address / pair.smsNumber.phoneNumber ...

// 3. Wait up to 30s for an extracted OTP on either channel
const waitRes = await fetch(`${BASE}/api/pairs/${pair.pairId}/wait?hasOtp=true&timeout=30000`, {
  headers,
});
const result = await waitRes.json();
const message = result.message || result.smsMessage;
console.log('Captured OTP:', message?.primaryOtp, 'Link:', message?.primaryLink);

// 4. Clean up
await fetch(`${BASE}/api/pairs/${pair.pairId}`, { method: 'DELETE', headers });
```

### Part 3 — Explicit Domain Selection & Cross-Client Session Portability

```bash
# List all available disposable email domains ranked by trust score
curl -s http://127.0.0.1:3847/api/domains

# Pin an inbox to a specific domain
curl -s -X POST http://127.0.0.1:3847/api/inboxes \
  -H "Authorization: Bearer ${TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"domain":"fexpost.com","prefix":"qa.verify"}'

# Sync an existing CLI/CI session into another browser or script
curl -s -X POST http://127.0.0.1:3847/api/session/import \
  -H "Content-Type: application/json" \
  -d "{\"sessionToken\":\"${TOKEN}\"}"
```

## 100% Free Website Hosting & Custom Domain

See **[docs/HOSTING.md](docs/HOSTING.md)** for full step-by-step instructions covering:

- **Option A — Cloudflare Tunnel (`cloudflared`) + Free Custom Domain (+ Optional Cloudflare Access)**: $0/month, zero open router/firewall ports, automatic HTTPS, persistent local `data/otp-hub.sqlite`, SSE support, optional Zero Trust login gating (up to 50 users free), and accurate free-domain guidance (`DigitalPlat` / `dpdns.org`, `EU.org`, vs. `DuckDNS` / `FreeDNS` with Caddy/Nginx).
- **Option B — Render Free Tier (`render.yaml` + `Dockerfile`)**: One-click Blueprint deployment with automatic `*.onrender.com` HTTPS, dynamic `PORT=10000`, and clear notes on Render's 15-minute idle spin-down and ephemeral SQLite disk behavior.
- **Option C — Docker Self-Hosting**: Persistent bind mounts (`-v "$(pwd)/data:/app/data"`), Linux UID `1000:1000` permissions, zero-data-loss container upgrades, and safe SQLite WAL backups.

## Project Structure

```text
OTP-Hub/
├── .github/                 # CI workflow & PR template
├── docs/                    # Hosting & reverse-proxy guides
├── public/                  # Static dashboard (HTML, CSS, ESM client JS, SVG assets)
├── src/
│   ├── config.js            # Environment & runtime configuration loader
│   ├── index.js             # Entrypoint, HTTP server lifecycle & background pollers
│   ├── db/database.js       # SQLite WAL store, additive migrations & retention pruning
│   ├── providers/
│   │   ├── mail/            # 7 disposable email providers + SLA failover registry
│   │   └── sms/             # 7 public free SMS scrapers + origin-pinned fetchers
│   ├── server/              # HTTP app, security headers, rate limiter, sessions, OpenAPI
│   ├── services/            # Hub/SMS orchestration, SSE stream, OTP/link extractor
│   └── utils/               # Safe HTTP client, RFC822/MIME sanitizer, persona & RNG helpers
└── test/
    ├── unit/                # Extractor, MIME, Mail & SMS parser unit suites
    ├── integration/         # API, failover, hardening, security & migration suites
    ├── e2e/                 # End-to-end config, security, browser CDP & scenario suites
    └── helpers/             # Shared test harness, synthetic DB fixture & CDP/SSE clients
```

## Configuration (Environment Variables)

Copy [`.env.example`](.env.example) to `.env` (never commit `.env`) or configure environment variables in your container/host. Environment variables below map directly to `src/config.js`, `src/providers/mail/tempmail-lol.js`, `src/services/sms-service.js`, and `src/services/sms-poller.js`:

| Variable | Default | Valid Range / Values | Notes |
|---|---|---|---|
| `HOST` | `127.0.0.1` | Any valid bind IP (`0.0.0.0`, `::`, `127.0.0.1`) | Trimmed; empty string falls back to `127.0.0.1`. Use `0.0.0.0` in Docker/Render, `127.0.0.1` behind local `cloudflared`. |
| `PORT` | `3847` | Integer `0..65535` | Trimmed; empty/non-numeric falls back to `3847`. `0` picks an ephemeral port. Render typically injects `10000`. |
| `DB_PATH` | `./data/otp-hub.sqlite` | File path or `:memory:` | Parent directory is created recursively on startup. |
| `TRUST_PROXY` | `false` | `true`/`1`/`yes`/`on` or `false`/`0`/`no`/`off` | When `true`, honors forwarded IP headers (via `PROXY_MODE`) and `X-Forwarded-Proto: https` for rate limits, CORS, and `Secure` cookies. |
| `PROXY_MODE` | `none` *(or `xff` if `TRUST_PROXY=true`)* | `none`, `xff`, `cloudflare` | `xff` reads the rightmost `X-Forwarded-For` hop (ignoring `CF-Connecting-IP`); `cloudflare` trusts `CF-Connecting-IP`; `none` uses direct socket IP. |
| `TRUST_PROXY_HOPS` | `1` | Integer `1..10` | Trusted proxy hop count from the right of `X-Forwarded-For` when `PROXY_MODE=xff`. |
| `RETENTION_HOURS` | `24` | Integer `1..720` | Hours after channel expiry before background retention cleanup prunes expired rows and orphaned session settings. |
| `SESSION_SECRET` | *(auto-generated)* | Non-empty string (recommended 64 hex chars) | If unset, a random 64-hex secret is generated and persisted in SQLite `settings`. Set explicitly on ephemeral hosts like Render Free Tier. |
| `CORS_ORIGIN` | *(empty — same-origin only)* | Comma-separated origins | Trailing slashes are stripped; wildcard `*` is ignored. Same-origin requests matching the active scheme are allowed. |
| `RATE_LIMIT_WINDOW_MS` | `60000` | `1000..3600000` ms | Sliding-window duration for API, probe, and provision rate limits. |
| `RATE_LIMIT_PROVISION_MAX` | `20` | `1..10000` | Max provisioning requests per window per IP and per session (`POST /api/pairs`, `/api/inboxes`, `/api/sms/numbers`, `rotate-email`, `rotate-sms`). |
| `RATE_LIMIT_PROBE_MAX` | `30` | `1..10000` | Max active poll/health-probe requests per window per IP (`check`, `poll`, `poll-all`, `GET /api/sms/catalog?force=true`). |
| `RATE_LIMIT_API_MAX` | `180` | `1..100000` | Max total `/api/*` requests per window per IP across all endpoints. |
| `MAX_SSE_PER_IP` | `10` | `1..1000` | Max simultaneous `GET /api/events` SSE connections per client IP. |
| `MAX_SSE_GLOBAL` | `200` | `1..10000` | Max simultaneous global `GET /api/events` SSE connections. |
| `MAX_WAIT_PER_SESSION` | `6` | `1..1000` | Max concurrent blocking `/wait` long-poll requests per visitor session. |
| `MAX_ACTIVE_CHANNELS_PER_SESSION` | `20` | `1..1000` | Max active email + SMS channels per visitor session (a new pair uses 2 slots unless reusing an active SMS number in the session). |
| `DEFAULT_POLL_INTERVAL_MS` | `5000` | `2000..300000` ms | Fallback auto-poll interval used when creating/polling inboxes. |
| `DEFAULT_TTL_MINUTES` | `60` | `1..10080` min | Parsed and clamped by `src/config.js`. *Note:* runtime inbox creation currently reads per-session `settings.defaultTtlMinutes` (`60` default) from SQLite settings. |
| `SMS_IDLE_TTL_MS` | `5400000` | Positive finite number (`> 0` ms) | Idle TTL (default `5400000` ms / 90 minutes) read in `src/services/sms-service.js` and `src/services/sms-poller.js` to auto-pause idle public SMS pollers unless actively waited on or polled. |
| `TEMPMAIL_LOL_API_KEY` | *(unset)* | Optional Bearer token string | Sent as `Authorization: Bearer <key>` to `api.tempmail.lol` to bypass free IP `captcha_required` limits. |

## Session Isolation, Security & Rate Limiting

### Visitor Session Contract (`src/server/session.js`)

- **Browser Flow**: `GET /` and `GET /api/session` mint an HMAC-SHA256-signed cookie `tmh_sid=<ses_...>.<hmacSha256Hex>` with `HttpOnly; Path=/; SameSite=Lax`. When served over HTTPS or behind a proxy with `TRUST_PROXY=true` and `X-Forwarded-Proto: https`, `; Secure` is appended automatically.
- **API / Automation Flow**: Clients can call `GET /api/session` or directly call `POST /api/pairs`, `POST /api/inboxes`, or `POST /api/sms/numbers` (which auto-mint a session if absent and return `sessionId` and `sessionToken` in the JSON payload). Pass the token back via `Authorization: Bearer <sessionToken>`, `X-Session-Token: <sessionToken>`, or the `tmh_sid` cookie.
- **Strict Ownership Scoping & CSRF Guards**: Every pair, inbox, SMS number, email/SMS message, poll, rotate, `/wait`, and `settings` (`app:<sessionId>`) operation is scoped to `req.sessionId`. Cross-session lookups or mutations return `404`. Mutating requests validate `Origin` / `Sec-Fetch-Site`, and JSON bodies (plus `/api/session/import`) require `Content-Type: application/json`.
- **SSE Isolation**: `GET /api/events` delivers `pair.*`, `inbox.*`, `message.*`, `sms.*`, and `settings.updated` events **only** to connections matching that event's `sessionId`. Only provider health updates (`providers.checked`, `sms.providers_checked`) are broadcast publicly.

### Rate Limits & HTTP Security Headers

- **Rate-Limit Tiers** (`src/server/rate-limit.js`):
  - `provision` (`20/min` per IP & per session) — creating/rotating inboxes, SMS numbers, and pairs
  - `probe` (`30/min` per IP) — upstream provider health checks, channel polling, and forced SMS catalog refreshes
  - `api` (`180/min` per IP) — all `/api/*` endpoints (including `/api/health`)
  - Exceeding any rate limit or concurrency cap returns HTTP `429` JSON (`{ error, rateLimited: true, retryAfterMs }`) with `Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset` headers.
- **Security Headers** (`src/server/app.js`): All HTTP and SSE responses include:
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY`
  - `Referrer-Policy: no-referrer`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()`
  - `Cross-Origin-Opener-Policy: same-origin`
  - `Strict-Transport-Security: max-age=31536000; includeSubDomains` *(on HTTPS requests)*
  - `Content-Security-Policy` (`default-src 'self'`, `script-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, `frame-src 'self' about: data:` for sandboxed email preview)
  - Non-wildcard CORS (`Vary: Origin`, `Access-Control-Allow-Credentials: true`) allowing same-origin or explicit `CORS_ORIGIN` entries.

## SQLite Persistence & Safe Migrations

- `HubDatabase` (`src/db/database.js`) recursively creates `path.dirname(DB_PATH)` and configures `PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`, and `PRAGMA busy_timeout = 5000` (producing `.sqlite`, `.sqlite-wal`, and `.sqlite-shm` files).
- Startup migrations are strictly additive and foreign-key-safe (`PRAGMA foreign_keys = OFF` inside an `IMMEDIATE` transaction followed by `PRAGMA foreign_key_check`), preserving all pre-existing data in `data/otp-hub.sqlite` across upgrades. Legacy rows with `session_id IS NULL` remain intact in SQLite and are kept isolated from public visitor `ses_*` sessions.
- When `SESSION_SECRET` is not supplied via environment variables, an auto-generated 64-hex secret is stored in SQLite `settings` (`key = 'session_secret'`) so session cookies remain valid across restarts whenever `DB_PATH` is on persistent storage.

## REST & SSE API Reference

### Session, Health, Events & Static Assets

| Method & Path | Description |
|---|---|
| `GET /api/session` | Ensure/mint visitor session (`tmh_sid` cookie) and return `{ sessionId, sessionToken, created }` |
| `POST /api/session/import` | Import a signed `sessionToken` on another client (`Set-Cookie: tmh_sid`) for portable cross-device/CI access |
| `GET /api/health` | Hub status (`ok`, `uptimeSec`), session-scoped `stats`, `providers`, `smsProviders`, `poolSummary` (no external network calls) |
| `GET /api/metrics` | Live rolling Mail & SMS provider SLA telemetry (EWMA latency, success rates), SSE client count, memory & session stats |
| `GET /api/openapi.json` | Dynamically generated OpenAPI 3.1.0 specification covering all Hub endpoints |
| `GET /api/events` | Unified Server-Sent Events stream (`connected`, 25s `: keepalive` heartbeats, `x-accel-buffering: no`) |
| `GET /favicon.ico` | Serves `favicon.ico` or falls back to `favicon.svg` (`204` if absent) |

### Paired Identities

| Method & Path | Description |
|---|---|
| `GET /api/pairs` | List all paired Mail + SMS identities for the current session |
| `POST /api/pairs` | Mint a new paired Mail + Free SMS identity (returns `201` with `sessionId`, `sessionToken`, and `persona`) |
| `POST /api/pairs/batch` | Batch-mint multiple Paired Mail + SMS identities (`count`, respecting session channel caps) |
| `GET /api/pairs/:pairId` | Get pair channels plus Mail & SMS messages |
| `POST /api/pairs/:pairId/poll` | Poll both Email and SMS channels in parallel |
| `POST /api/pairs/:pairId/rotate-email` | Swap to a fresh Email provider/domain (preserves pair `persona`) |
| `POST /api/pairs/:pairId/rotate-sms` | Swap to a fresh Free SMS number (preserves pair `persona`) |
| `GET /api/pairs/:pairId/wait` | Long-poll for an OTP/message on either channel (`channel=any\|mail\|sms`, `hasOtp`, `hasLink`, `timeout`) |
| `DELETE /api/pairs/:pairId` | Delete the pair and its channels |

### Email Providers, Domains, Inboxes & Messages

| Method & Path | Description |
|---|---|
| `GET /api/domains` | List available disposable email domains across providers (`domain`, `provider`, `trustTier`, `trustScore`) |
| `GET /api/providers` | List Email providers, cached health metadata, and rolling SLA metrics |
| `POST /api/providers/check` | Actively probe all Email providers and broadcast `providers.checked` |
| `GET /api/inboxes` | List Email inboxes (`?status=active\|expired`) for the current session |
| `POST /api/inboxes` | Create a standalone Email inbox (`provider`, `domain`, `prefix`, `label`, `ttlMinutes`) |
| `POST /api/inboxes/poll-all` | Poll all active Email inboxes in the current session |
| `GET / PATCH / DELETE /api/inboxes/:id` | Inspect, update (`label`/`status`), or delete an Email inbox |
| `POST /api/inboxes/:id/poll` | Poll a specific Email inbox immediately |
| `GET /api/inboxes/:id/messages` | List messages for an inbox (`search`, `otpOnly`, `hasLinkOnly`, `unreadOnly`, `hideWelcome`, `since`, `limit`) |
| `GET /api/inboxes/:id/wait` | Blocking long-poll for a matching email (`timeout`, `from`, `subject`, `hasOtp`, `hasLink`, `since`, `includeWelcome`) |
| `GET /api/messages` | Query Email messages across the current session |
| `GET / PATCH / DELETE /api/messages/:id` | Read a message, mark read/unread (`{ isRead }`), or delete a message |
| `GET /api/messages/:id/raw` | Download an RFC 822 `.eml` representation (`message/rfc822`) of a session-owned email |
| `POST /api/messages/mark-all-read` | Mark all unread Mail and/or SMS messages (`{ channel: 'all'\|'mail'\|'sms' }`) read for the current session |

### SMS Providers, Catalog, Numbers & Messages

| Method & Path | Description |
|---|---|
| `GET /api/sms/providers` | List free SMS providers, cached health metadata, and rolling SLA metrics |
| `POST /api/sms/providers/check` | Actively probe all free SMS providers and broadcast `sms.providers_checked` |
| `GET /api/sms/catalog` | Browse deduplicated live free numbers (`?provider=...&country=US&force=true`) |
| `GET /api/sms/numbers` | List claimed SMS numbers for the current session |
| `POST /api/sms/numbers` | Claim a free SMS number (`provider`, `country`, `phoneDigits`, `label`) |
| `POST /api/sms/numbers/poll-all` | Poll all active SMS numbers in the current session |
| `GET / PATCH / DELETE /api/sms/numbers/:id` | Inspect, update, or delete a claimed SMS number |
| `POST /api/sms/numbers/:id/poll` | Poll a specific SMS number immediately |
| `GET /api/sms/numbers/:id/messages` | List SMS messages for a number (`search`, `otpOnly`, `hasLinkOnly`, `unreadOnly`, `hideHistorical`, `since`, `limit`) |
| `GET /api/sms/numbers/:id/wait` | Blocking long-poll for a matching SMS (`timeout`, `sender`, `contains`, `hasOtp`, `hasLink`, `since`, `includeHistorical`) |
| `GET /api/sms/messages` | Query SMS messages across the current session |
| `GET / PATCH / DELETE /api/sms/messages/:id` | Read an SMS, mark read/unread (`{ isRead }`), or delete an SMS |

### Utilities, Personas, Export & Settings

| Method & Path | Description |
|---|---|
| `POST /api/extract` | Stateless OTP/verification-link/TOTP/recovery/tracker extraction preview for `{ subject, text, html }` |
| `POST /api/persona/generate` | Generate a localized synthetic QA identity persona (`{ country, handle }`) |
| `GET /api/export` | Export current session pairs, channels, and extracted OTPs (`?format=json\|csv`) |
| `GET /api/settings` | Read current session settings (merged over defaults) |
| `PATCH /api/settings` | Update current session settings |

## Testing

Run the unit and integration suites (built-in `node:test`):

```bash
npm test
```

You can also target individual suites:

```bash
npm run test:unit
npm run test:integration
npm run test:e2e
```

## Security & License

- See **[SECURITY.md](SECURITY.md)** for proxy trust configuration (`PROXY_MODE`, `TRUST_PROXY`), sandboxed email rendering, tracker blocking, CSRF/SSRF guards, and public SMS privacy boundaries.
- Licensed under the **[MIT License](LICENSE)**.
