# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in **OTP Hub**, please report it privately through GitHub's **Security Advisories** ("Report a vulnerability") rather than opening a public issue. Include clear reproduction steps, affected endpoints or files, and any suggested mitigation.

## Deployment & Operational Security Boundaries

- **Proxy Header Trust (`PROXY_MODE`, `TRUST_PROXY_HOPS`, `TRUST_PROXY`):** Set `PROXY_MODE=xff` (default in Docker/Render) when running behind standard reverse proxies (Render, Caddy, Nginx) so `X-Forwarded-For` is resolved from the right (`TRUST_PROXY_HOPS`) and client-supplied `CF-Connecting-IP` headers are ignored. Use `PROXY_MODE=cloudflare` only behind Cloudflare Edge/Tunnel. Never expose the origin port directly to untrusted networks with proxy trust enabled.
- **Session & CSRF Protection:** Visitor sessions (`tmh_sid`) use HMAC-SHA256 signed tokens verified in constant time. Mutating browser requests enforce same-origin checks (`Origin` / `Sec-Fetch-Site`), and JSON endpoints (including `POST /api/session/import`) require `Content-Type: application/json`.
- **Session Secret Management:** On persistent storage, `otp-hub` auto-generates and persists a 64-hex HMAC signing secret in SQLite `settings`. On ephemeral hosts, configure `SESSION_SECRET` explicitly via environment variables.
- **Sandboxed Email Rendering & Tracker Blocking:** Incoming HTML email bodies are sanitized and rendered inside an opaque-origin `iframe` (`sandbox="allow-popups allow-popups-to-escape-sandbox"`—blocking script execution and same-origin DOM access). Remote images and CSS `url(...)` loads are blocked by default (`img-src data:;`) with an explicit per-message opt-in button.
- **CSV Export Neutralization & Outbound Fetch Guards:** CSV exports neutralize spreadsheet formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`), scraped SMS `sourceUrl` values are pinned to each provider's allowlisted origin, and outbound requests enforce manual redirect validation and streaming response byte limits.
- **Public Free SMS Privacy Notice:** The 7 built-in free SMS providers scrape publicly shared numbers upstream. Per-visitor sessions isolate dashboard state between visitors, **not** the upstream public SMS websites—never use free public SMS numbers for banking, personal recovery, or sensitive accounts.
