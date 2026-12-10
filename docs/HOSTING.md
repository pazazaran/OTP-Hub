# 100% Free Hosting & Custom Domain Guide

`otp-hub` runs on Node.js 22+ (`node:sqlite` + built-in ESM modules) with **zero npm dependencies**, making it lightweight enough to host permanently at **$0/month** on free cloud tiers, free VPS instances, or your own local machine.

---

## Option Comparison

| Option | Monthly Cost | SQLite Persistence | Cold Starts / Sleep | Open Router Ports Needed | Custom Domain + HTTPS | Best For |
|---|---|---|---|---|---|---|
| **A. Cloudflare Tunnel + Local Machine / Free VPS** | **$0** | **Persistent** (`data/otp-hub.sqlite` on disk) | None (while host runs) | **None** (outbound-only) | Yes (free via Cloudflare-delegated domain or `*.trycloudflare.com` quick test) | **Recommended** — full history persistence, zero sleep, optional private login via Cloudflare Access |
| **B. Render Free Tier (`render.yaml`)** | **$0** | **Ephemeral** (resets on redeploy/restart) | Sleeps after **15 min** idle (~30–60s wake) | None (managed) | Yes (`*.onrender.com` HTTPS or custom domain) | Instant public demo with zero local hardware |
| **C. Docker Self-Hosting** | **$0** (on own hardware / free VPS) | **Persistent** (`-v ./data:/app/data`) | None | Port `3847` (or `80`/`443` via reverse proxy) | Yes (with Caddy / Nginx + Let's Encrypt) | Home lab, LAN, or VPS behind Caddy/Nginx |

---

## Pre-Flight Security Checklist

Before exposing `otp-hub` to the public internet:

1. **Understand `TRUST_PROXY` and `PROXY_MODE` (`src/server/rate-limit.js`, `src/server/session.js`)**:
   - Set `TRUST_PROXY=true` with `PROXY_MODE=xff` (`TRUST_PROXY_HOPS=1`) behind standard reverse proxies (**Render, Caddy, Nginx**). In `xff` mode, `otp-hub` resolves the rightmost untrusted hop from `X-Forwarded-For`, ignores client-supplied `CF-Connecting-IP` headers, and detects `X-Forwarded-Proto: https` so `tmh_sid` cookies include `; Secure`.
   - Set `TRUST_PROXY=true` with `PROXY_MODE=cloudflare` **only** behind Cloudflare Edge / Cloudflare Tunnel so `CF-Connecting-IP` is trusted.
   - **Security warning:** Never expose the Node.js port directly to untrusted networks with `TRUST_PROXY=true` or `PROXY_MODE!=none`, or attackers can spoof forwarded IP headers to bypass rate limits.
2. **Generate a `SESSION_SECRET` on ephemeral hosts**:
   - On persistent disks, `otp-hub` auto-generates and stores a 64-hex secret in SQLite `settings`. On ephemeral hosts (like Render Free Tier), set `SESSION_SECRET` explicitly (or use `generateValue: true` in `render.yaml`). Generate one locally with:
     ```bash
     node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
     ```
3. **Keep `CORS_ORIGIN` empty for same-origin hosting**:
   - Only set `CORS_ORIGIN` (comma-separated origins, e.g. `https://app.example.com`) if a separate frontend origin needs credentialed cross-origin API access. Wildcard `*` is rejected automatically.
4. **Public SMS Disclaimer**:
   - The 7 free SMS providers scrape publicly shared phone numbers upstream. Visitor sessions isolate your UI/API state from other visitors, **not** upstream public SMS websites — never use free SMS numbers for sensitive personal or financial accounts.

---

## Option A — Cloudflare Tunnel (`cloudflared`) + Local Machine or Free VPS (Recommended)

Cloudflare Tunnel creates an encrypted **outbound-only** connection from your machine or free-tier VPS (e.g., Oracle Cloud Always Free) to Cloudflare's edge. You get automatic HTTPS, DDoS protection, **zero open firewall/router ports**, and **persistent `data/otp-hub.sqlite` storage**.

### 1. Start `otp-hub` Bound to Loopback

Because `cloudflared` runs on the same host and forwards traffic locally, bind Node to `127.0.0.1` so the origin port is unreachable from outside the machine except through the tunnel:

```bash
HOST=127.0.0.1 PORT=3847 TRUST_PROXY=true PROXY_MODE=cloudflare npm start
```

Verify locally:
```bash
curl http://127.0.0.1:3847/api/health
```

### 2A. Instant Quick Tunnel (Zero Domain Required, Ephemeral URL)

For quick testing or temporary sharing without a Cloudflare account or domain:

```bash
cloudflared tunnel --url http://127.0.0.1:3847
```

Cloudflare prints a temporary HTTPS URL such as `https://random-words.trycloudflare.com`. Note that `trycloudflare.com` URLs change each time `cloudflared` restarts and have no uptime SLA.

### 2B. Permanent Named Tunnel with Your Own Free Domain

1. Install `cloudflared` ([Cloudflare Downloads](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)) and authenticate:
   ```bash
   cloudflared tunnel login
   ```
2. Create a named tunnel (note the returned `<TUNNEL_UUID>`):
   ```bash
   cloudflared tunnel create otp-hub
   ```
3. Create `~/.cloudflared/config.yml`:
   ```yaml
   tunnel: <TUNNEL_UUID>
   credentials-file: /home/youruser/.cloudflared/<TUNNEL_UUID>.json

   ingress:
     - hostname: otp.yourdomain.dpdns.org
       service: http://127.0.0.1:3847
     - service: http_status:404
   ```
4. Create the Cloudflare DNS CNAME record pointing your hostname to the tunnel:
   ```bash
   cloudflared tunnel route dns otp-hub otp.yourdomain.dpdns.org
   ```
5. Run the tunnel:
   ```bash
   cloudflared tunnel run otp-hub
   ```
   *(For 24/7 operation, install `cloudflared` as a system service via `sudo cloudflared service install`.)*

### 3. Real-Time SSE Compatibility

`GET /api/events` already emits `x-accel-buffering: no`, `cache-control: no-cache, no-transform`, and `: keepalive` frames every 25 seconds (`src/services/events.js`), keeping Server-Sent Events alive cleanly through Cloudflare Tunnel.

### 4. Optional Private Access via Cloudflare Access (Zero Trust Free — Up to 50 Users)

If you want a **private** personal/team hub instead of a public website, put Cloudflare Access in front of your tunnel at **$0/month**:

1. Open the [Cloudflare Zero Trust Dashboard](https://one.dash.cloudflare.com/) (`Zero Trust Free` plan supports **up to 50 users** at $0 with no automatic overage charges).
2. Go to **Access -> Applications -> Add an application -> Self-hosted**.
3. Set the application domain to `otp.yourdomain.dpdns.org`.
4. Add an **Allow** policy (for example: Emails matching your personal address via **One-time PIN**, or GitHub/Google OAuth).
5. Save — visitors must authenticate at Cloudflare's edge before any request reaches `otp-hub`.
6. **Automation / API clients behind Cloudflare Access**: Browser sessions pass Cloudflare's `CF_Authorization` cookie automatically; headless scripts calling `/api/*` behind Access should create a **Cloudflare Access Service Token** and send `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers alongside `Authorization: Bearer <sessionToken>`.

### 5. Free Custom Domain Options (Important Compatibility Notes)

> **Warning — Freenom is discontinued:** Free `.tk`, `.ml`, `.ga`, `.cf`, and `.gq` domains from Freenom are permanently defunct and cannot be registered. Do not rely on outdated guides referencing Freenom.

Choose the right free domain provider based on how you plan to host:

#### Compatible with Cloudflare DNS & Cloudflare Tunnel (Supports NS Delegation)

To route a **Cloudflare Tunnel** (`cloudflared tunnel route dns`), Cloudflare must be authoritative for your domain's nameservers (NS records):

- **DigitalPlat (`dpdns.org` / `qzz.io` / `us.kg`)**: Free subdomains with full DNS/NS delegation (`dash.domain.digitalplat.org`, GitHub login). Point your DigitalPlat domain's NS records to the two Cloudflare nameservers assigned when you add the zone to Cloudflare Free, wait for propagation, and use `cloudflared tunnel route dns`.
- **EU.org (`eu.org`)**: Free community subdomains operating since 1996 that support custom NS delegation to Cloudflare. *Caveat:* registrations go through manual review, which can take anywhere from days to months.

#### Non-Cloudflare-Free Dynamic DNS (Use with Caddy / Nginx + Certbot Instead)

- **DuckDNS (`*.duckdns.org`)** and **FreeDNS (`afraid.org`)** provide free subdomains, **but they do not allow delegating your own Cloudflare Free zone NS records** for named Cloudflare Tunnels.
- If you use **DuckDNS** or **FreeDNS** on a VPS or port-forwarded home host, pair it with **Caddy** (automatic Let's Encrypt HTTPS) or **Nginx + Certbot** instead of Cloudflare Tunnel:

**Example `Caddyfile` for DuckDNS / FreeDNS:**
```caddyfile
yourname.duckdns.org {
    reverse_proxy 127.0.0.1:3847
}
```
Start `otp-hub` with `HOST=127.0.0.1 PORT=3847 TRUST_PROXY=true`. Caddy automatically sets `X-Forwarded-For` and `X-Forwarded-Proto`, handles TLS certificates, and streams SSE without buffering.

**Example Nginx SSE location block (if using Nginx + Certbot):**
```nginx
location / {
    proxy_pass http://127.0.0.1:3847;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header CF-Connecting-IP "";
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 3600s;
}
```

---

## Option B — Render Free Tier (`render.yaml` + `Dockerfile`)

If you have no local machine or VPS and want zero-hardware cloud hosting:

1. Push this repository (including `Dockerfile`, `.dockerignore`, and `render.yaml`) to GitHub/GitLab.
2. In the [Render Dashboard](https://dashboard.render.com/), choose **New -> Blueprint** and select your repository.
3. Render reads `render.yaml` and creates the `otp-hub` Docker web service on `plan: free`:
   - `runtime: docker`, `dockerfilePath: ./Dockerfile`, `healthCheckPath: /api/health`
   - `HOST=0.0.0.0`, `PORT=10000`, `TRUST_PROXY=true`, `DB_PATH=/app/data/otp-hub.sqlite`
   - `SESSION_SECRET` auto-generated via `generateValue: true`
   - Optional prompts for `TEMPMAIL_LOL_API_KEY` and `CORS_ORIGIN` (`sync: false` — leave blank if unneeded).
4. Once healthy, your hub is live at `https://<your-service>.onrender.com`.

### Render Free-Tier Caveats

- **15-minute inactivity sleep**: Render spins down free web services after 15 minutes with no inbound traffic. The next visitor experiences a ~30–60 second cold start.
- **Ephemeral filesystem**: Render's free tier does not include persistent disks. Whenever the container restarts, sleeps/wakes on a fresh instance, or redeploys, `/app/data/otp-hub.sqlite` resets to empty. Active inboxes, SMS claims, and message history do not persist across redeploys on the free tier.

---

## Option C — Docker Self-Hosting (Persistent Storage)

### 1. Build the Image

`.dockerignore` automatically excludes `data/`, `*.sqlite*`, `.env`, `node_modules/`, and `test/` so local database files, test fixtures, and secrets are never baked into the image.

```bash
docker build -t otp-hub .
```

### 2. Run with a Persistent Volume

Create a host `data` directory (or use a Docker named volume):

```bash
mkdir -p data
```

**Linux host permission note:** The container runs as unprivileged user `node` (**UID `1000` / GID `1000`**). When bind-mounting `./data:/app/data` on Linux, ensure the host directory is writable by UID `1000`:

```bash
sudo chown -R 1000:1000 data
```

**Run behind a reverse proxy or Cloudflare Tunnel (`TRUST_PROXY=true`):**
```bash
docker run -d \
  --name otp-hub \
  --restart unless-stopped \
  -p 127.0.0.1:3847:3847 \
  -v "$(pwd)/data:/app/data" \
  -e TRUST_PROXY=true \
  otp-hub
```

> **Session secret persistence across Docker upgrades:** Do **not** generate a new inline `-e SESSION_SECRET="$(node -e ...)"` on every `docker run`, because rotating the signing key on container recreation invalidates existing visitors' `tmh_sid` cookies. Instead, either **omit `SESSION_SECRET`** (so `HubDatabase.getOrCreateSessionSecret()` auto-generates and persists it inside `/app/data/otp-hub.sqlite` across upgrades) or pass **`--env-file .env`** with a fixed `SESSION_SECRET` generated once via `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`.

**Run directly on LAN / host port without a reverse proxy (`TRUST_PROXY=false`):**
```bash
docker run -d \
  --name otp-hub \
  --restart unless-stopped \
  -p 3847:3847 \
  -v "$(pwd)/data:/app/data" \
  -e TRUST_PROXY=false \
  otp-hub
```

Check container health:
```bash
docker ps
curl http://127.0.0.1:3847/api/health
```

### 3. Zero-Data-Loss Container Upgrades

Because SQLite lives outside the container in `./data` (or a named volume), upgrading preserves all existing rows and runs additive migrations automatically on startup. If you set `SESSION_SECRET` explicitly, keep the same value (for example via `--env-file .env`), or omit `SESSION_SECRET` so `HubDatabase.getOrCreateSessionSecret()` continues using the key persisted in `/app/data/otp-hub.sqlite`:

```bash
git pull
docker build -t otp-hub .
docker stop otp-hub
docker rm otp-hub
# Re-run the same `docker run ... -v "$(pwd)/data:/app/data"` command (with the same `--env-file .env`, or omitting `SESSION_SECRET`)
```

### 4. Safe SQLite WAL Backups

`otp-hub` runs SQLite in **WAL mode** (`otp-hub.sqlite`, `otp-hub.sqlite-wal`, `otp-hub.sqlite-shm`). Copying only `otp-hub.sqlite` while the server is running can miss uncommitted WAL frames. To back up safely:

- **Option 1 (Cleanest):** Stop the container (`docker stop otp-hub`), copy the entire `data/` folder, and start it again (`docker start otp-hub`).
- **Option 2 (Online SQLite backup):** Use SQLite's online backup command:
  ```bash
  sqlite3 data/otp-hub.sqlite ".backup 'data/backup-$(date +%F).sqlite'"
  ```
