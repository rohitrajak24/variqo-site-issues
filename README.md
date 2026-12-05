# Variqo Daily Site Issues & WhatsApp Backend (`D:\variqo-site-issues`)

Standalone repository for daily multi-site escalation tracking, isolated per-CEO WhatsApp + PDF digests, mobile web issue intake, and per-site `excel | web` source merging — running on its own dedicated Cloudflare D1 database (`variqo-site-issues`) and Worker.

## Architecture

- **`schema/`** — Standalone D1 SQLite migrations (`0001_init.sql`: `team_members`, append-only `site_issue_updates` with `supersedes` & `BEFORE UPDATE/DELETE` triggers, and append-only `audit_log`).
- **`worker/`** — Cloudflare Worker (`variqo-site-issues`) serving:
  - `GET /api/v2/health`
  - `GET /api/v2/forms/site_issues[?site=...&include_resolved=1]` (Cloudflare Access JWT + active `team_members`)
  - `POST /api/v2/forms/site_issues` (`editor`/`admin` role, optimistic `supersedes` `409 not_current`)
  - `GET /api/v2/runner/site_issues` (`x-variqo-runner-token` + optional `CF-Access-Client-Id`)
- **`web/`** — Zero-framework TypeScript mobile-first form (`390px` layout, site filter, auto aging, 1-tap Update/Resolve, 1-click 11-column `.xlsx` export).
- **`python/`** — Standalone `site_issues_whatsapp` package (Excel tracker reader, Web API client, per-site `excel | web` merger, 4-layer Cross-CEO Isolation Guard, Chrome/Edge headless 1-page PDF generator, Meta WhatsApp Cloud API client).
- **`bridge/`** — Route A standalone 1-QR Office-SIM WhatsApp bridge (`@whiskeysockets/baileys`) that polls `/api/v2/runner/outbox` for instant CEO/group alerts without opening inbound ports.
- **`ops/`** — PowerShell daily runner, Windows Task Scheduler installer, Route A bridge launcher (`start_whatsapp_bridge.ps1`), transport switcher (`switch_whatsapp_transport.ps1`), and Cloudflare deploy helper.

## Instant Web-Save -> CEO WhatsApp Routing

- **Route A (Live Today — 1-QR Office-SIM Bridge):** `WHATSAPP_TRANSPORT=queue` enqueues every Web-save alert into D1 `whatsapp_outbox`; run `.\ops\start_whatsapp_bridge.ps1` and scan 1 QR code to deliver instantly to CEO phones (`+91...`) or WhatsApp groups (`...@g.us`).
- **Route B (Official Meta Cloud API, 0% PC):** Flip `WHATSAPP_TRANSPORT=meta` via `.\ops\switch_whatsapp_transport.ps1 -Transport meta -MetaPhoneNumberId "<ID>" -SetSecrets` with zero code rewrite.

## Local Checks

```powershell
# 1. Web build & tests
cd web; npm run check

# 2. Worker types, lint & Miniflare D1 tests
cd ..\worker; npm run check

# 3. Python tests, lint & strict typing
cd ..\python
$env:PYTHONPATH = "$PWD\src"
ruff check src tests
mypy --strict src
pytest -q tests
```

## First-Time Cloudflare Deploy

1. `cd worker; npx wrangler d1 create variqo-site-issues` and copy the returned `database_id` into `worker/wrangler.jsonc`.
2. Set `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in `worker/wrangler.jsonc`, then set `RUNNER_TOKEN`:
   `npx wrangler secret put RUNNER_TOKEN`
3. Seed your first admin/editor users in `team_members` via `wrangler d1 execute variqo-site-issues --remote --command "..."`.
4. Build Web & deploy Worker: `..\ops\deploy_cloudflare.ps1 -Execute`.
