# Deploy Krikbuzz Live

A public demo needs a single HTTPS origin for the React app, Express API and WebSocket endpoint. The always-live simulator writes to SQLite every three seconds. Use persistent local storage and exactly one simulator. The app starts a fresh `demo` automatically.

## Choose a host

| Option | What evaluators get | Limits |
|---|---|---|
| [Railway Free](https://docs.railway.com/pricing/free-trial) | Hosted service, public HTTPS domain, 0.5 GB volume | $5 of monthly usage. Services stop when the allowance is spent. |
| [Oracle Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) | A Linux VM and persistent block storage | Availability depends on the home region. Oracle can reclaim idle instances. |
| [Cloudflare Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) | Temporary HTTPS URL for a separate local demo | The URL depends on the tunnel and computer staying online. |
| [Tailscale Funnel](https://tailscale.com/docs/features/tailscale-funnel) | Public HTTPS URL for a local service | Requires a Tailscale account and an online machine. Bandwidth limits apply. |

For a judging window, use a hosted service with a persistent volume. A tunnel is suitable for a scheduled walkthrough. The [GitHub Actions workflow](.github/workflows/ci.yml) validates the builds on a temporary runner.

## Single-service deployment

Use the root [Dockerfile](Dockerfile) with the repository root as the build context. It serves the compiled frontend alongside the API and WebSocket. Start from source and lockfiles only. Exclude local `.env` files, SQLite data and sidecars, backups, browser traces and prebuilt binaries. Use a fresh database for evaluators.

| Setting | Value |
|---|---|
| `NODE_ENV` | `production` |
| `HOST` | `0.0.0.0` inside the container |
| `PORT` | Use the host-provided value or `3000` |
| `FRONTEND_URL` | The exact public origin, such as `https://demo.example.com`, without a trailing slash |
| `JWT_SECRET` | A newly generated private secret of at least 32 bytes |
| `DB_PATH` | `/data/krikbuzz.db` on a mounted persistent volume |
| `BACKUP_DIR` | `/data/backups` if using a single volume |
| `BACKUP_RETENTION` | Start with `2` on a small volume and monitor free space |
| `SIMULATOR_ENABLED` | `true` for the primary process |
| `GROQ_API_KEY`, `GROQ_MODEL` | A configured key and a model available to that account |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | One stable key pair and operator contact for push alerts |
| `TRUST_PROXY_HOPS` | Set only for the trusted reverse proxy chain. The edge must replace client-supplied forwarding headers. |

Generate secrets locally and enter them in the provider's secret store. Use the backend-only environment for private keys. Chat returns `503` in production when AI moderation is unavailable. Without a Groq key, commentary, summaries and supported Ask answers use stored facts. Wicket notifications require VAPID configuration and browser opt-in.

## Production Architecture (Railway)

```mermaid
flowchart LR
  subgraph Client["Fan / Admin Browser (PWA)"]
    UI["React SPA + ErrorBoundary"]
    SW["Service Worker (sw.js)\nOffline shell + Push receipt"]
    Cache["Cache Storage\nPer-match public scorecards"]
  end

  subgraph Railway["Railway Project: Krickbuzz (production)"]
    App["app service (Node 24 / Express + ws)\n1 replica, PORT 3000"]
    Vol["Persistent Volume (/data)\nSQLite WAL (krikbuzz.db + backups)"]
    Redis["Managed Redis 8.2\nPub/Sub wake-up + rate-limit store"]
  end

  Groq["Groq API\nModeration / commentary styles / summary IDs"]
  Push["Web Push Providers\nFCM / WNS / Mozilla / Apple"]
  Resend["Resend API (optional)\nPassword reset email"]

  UI -- "HTTPS /api/* + WSS /ws" --> App
  SW -- "POST /api/push/receipt" --> App
  UI --> Cache
  App -- "Read/Write WAL" --> Vol
  App -- "PUB/SUB + rateStore" --> Redis
  App -- "HTTPS" --> Groq
  App -- "VAPID Web Push" --> Push
  Push --> SW
  App -- "HTTPS (optional)" --> Resend
```

### Scaling Considerations

- **Single-node Railway baseline (current):** One `app` container serves static assets, REST API, WebSocket hub, simulator, and backup worker using a local SQLite WAL volume (`/data/krikbuzz.db`). Managed Redis handles pub/sub signaling and shared `express-rate-limit` counters (`/api/health/ready` reports `database: ok`, `redis: ok`, `llm: ok`).
- **2-process single-host cluster (`docker compose --profile cluster`):** Runs `backend` (`SIMULATOR_ENABLED=true`) and `replica` (`SIMULATOR_ENABLED=false`) on the same host sharing the local SQLite volume and Redis channel. Both processes accept WebSocket clients and fan out committed journal events immediately on Redis wake-up.
- **100,000-fan horizontal path:** Move authoritative match state, replay log, and chat/prediction tables off single-host SQLite to PostgreSQL (or Redis Streams for hot replay), terminate TLS/WS at sharded stateless edge nodes subscribed to Redis pub/sub / NATS, and cache public `/scorecard` snapshots at a CDN.

### Backup & Restore Procedures

The primary production process writes an integrity-checked SQLite backup on startup and every `BACKUP_INTERVAL_HOURS` (default `24`) to `BACKUP_DIR` (`/data/backups`).

```sh
# Create an on-demand verified backup
cd backend
npm run backup

# Restore into a new verified database file (never overwrites live DB; revokes refresh sessions)
npm run restore -- /data/backups/krikbuzz-<timestamp>.db /data/restored.db
```

Rollback steps: stop the service, switch `DB_PATH` to `/data/restored.db` (keeping the previous file as rollback), start the service, and verify `GET /api/health/ready`.

### Complete Environment Variable Reference

| Variable | Required | Default / Example | Purpose |
|---|---|---|---|
| `NODE_ENV` | Yes | `production` | Enables strict fail-closed chat moderation, secure cookies, and CSP upgrades |
| `HOST` | Yes (container) | `0.0.0.0` | Network interface bound by Express/ws |
| `PORT` | No | `3000` | HTTP + WebSocket port |
| `FRONTEND_URL` | Yes | `https://<domain>` | Allowed CORS & WebSocket origin(s), comma-separated, no trailing slash |
| `JWT_SECRET` | Yes | 32+ random bytes | HS256 signing key for 1-hour access tokens |
| `DB_PATH` | Recommended | `/data/krikbuzz.db` | Persistent SQLite database path |
| `BACKUP_DIR` | Recommended | `/data/backups` | Directory for scheduled verified SQLite backups |
| `BACKUP_INTERVAL_HOURS` | No | `24` | Scheduled backup cadence (`1`–`168`) |
| `BACKUP_RETENTION` | No | `14` (`2` on 500 MB volume) | Number of retained backup files |
| `SIMULATOR_ENABLED` | No | `true` | Run the live `demo` simulator, commentary/summary/push workers, and backups (`false` on replicas) |
| `SEED_MOCK_MATCHES` | No | `false` in prod | Idempotently seed `mock-city-cup` and `mock-coastal-derby` on startup |
| `TRUST_PROXY_HOPS` | Behind proxy | `1` on Railway | Trusted reverse-proxy hop count for client IP extraction |
| `REDIS_URL` | Recommended | `${{Redis.REDIS_URL}}` | Enables Redis pub/sub fan-out and shared rate-limit store |
| `REDIS_CHANNEL` | No | `krikbuzz:live:v1` | Redis channel & rate-limiter key prefix |
| `GROQ_API_KEY` | Yes (prod chat) | — | Groq SDK key for moderation, commentary styles, and innings summaries |
| `GROQ_MODEL` | No | `llama-3.3-70b-versatile` | Groq model identifier |
| `GROQ_FREE_TIER` | No | `false` | Enables style caching and separate commentary/summary/chat budgets |
| `LLM_INPUT_USD_PER_MILLION` | No | — | Optional cost-estimate rate for `/api/admin/llm-usage` |
| `LLM_OUTPUT_USD_PER_MILLION` | No | — | Optional cost-estimate rate for `/api/admin/llm-usage` |
| `LLM_DAILY_ALERT_USD` | No | — | Optional daily UTC cost threshold warning |
| `VAPID_PUBLIC_KEY` | For push | — | Web Push VAPID public key (`npx web-push generate-vapid-keys --json`) |
| `VAPID_PRIVATE_KEY` | For push | — | Web Push VAPID private key |
| `VAPID_SUBJECT` | For push | `mailto:ops@example.com` | Contact URI for Web Push providers |
| `RESEND_API_KEY` | Optional | — | Enables outbound password-reset emails via Resend |
| `EMAIL_FROM` | Optional | `Krikbuzz <no-reply@example.com>` | Verified sender address for password-reset emails |
| `SENTRY_DSN` / `VITE_SENTRY_DSN` | Optional | — | Sanitized backend / frontend error reporting |
| `SENTRY_BROWSER_ORIGIN` | Optional | — | HTTPS Sentry ingestion origin added to CSP `connect-src` |

## Railway

1. Create a single service from the project root. Choose the root Dockerfile. Use a connected Git repository or the [Railway CLI](https://docs.railway.com/cli/deploying) from the project root.
2. Attach a [persistent volume](https://docs.railway.com/volumes) at `/data`. Railway mounts it as root. Set `RAILWAY_RUN_UID=0` so the bundled image can initialize the mount and switch to the unprivileged Node user before starting the app.
3. Generate a public domain. Set `FRONTEND_URL` to the full HTTPS origin. For a generated domain, Railway supports `https://${{RAILWAY_PUBLIC_DOMAIN}}` as a service variable. See the [variables reference](https://docs.railway.com/variables/reference).
4. Apply the environment settings above, configure `/api/health` as the startup health check and deploy. Keep one replica and check the volume and usage before the judging window.
5. Set `SEED_MOCK_MATCHES=true` to populate the two sample matches when the simulator starts, or run `npm run seed:mock` in the running backend's working directory. The primary worker generates their highlights. Seeding is idempotent.

## Linux VM with Docker Compose

Use the [Compose file](docker-compose.yml) with an ignored root `.env`. Set `FRONTEND_TARGET=production`, `NODE_ENV=production`, the public `FRONTEND_URL` and corresponding `WS_ORIGINS` such as `wss://demo.example.com`. Keep the API, Redis and data volumes private. The frontend listens on host loopback port 5173.

```sh
docker compose config --quiet
docker compose up --build --wait
docker compose ps
docker compose exec backend npm run seed:mock
```

Terminate TLS at the host reverse proxy. Forward `/`, `/api/` and WebSocket upgrades at `/ws` to the frontend. Preserve the browser origin and allow long-lived sockets. Use `docker compose --profile cluster up --build --wait` for a second backend on the same host with the same SQLite volume and Redis channel. The replica has simulation disabled. Keep the SQLite file on a local filesystem.

## Temporary walkthrough

Run the demo from a clean project copy or use an isolated `DB_PATH` with a new signing secret. Do not expose the existing development database. Build the frontend and use the bundled app on loopback only. For a quick tunnel, run `cloudflared tunnel --url http://127.0.0.1:3030` and set the backend `FRONTEND_URL` to the generated HTTPS origin before starting the backend on that port. Use production mode and the same provider settings as the hosted service. Keep the host awake throughout the walkthrough.

## Verify the evaluator link

Run from a machine outside the host network. Substitute the assigned HTTPS origin for the example below.

```sh
cd backend
npm ci
npm run test:evaluator -- https://demo.example.com
```

The read-only check loads the homepage, validates health and the demo scorecard, opens 50 sockets, then disconnects five clients for two balls. It verifies replay before live delivery. It brackets the server clock with six health requests before and after the run and uses the upper offset bound to measure latency. A passing run has no gaps or duplicates and a maximum below one second. Keep the output with the deployment revision and timestamp.

Open the HTTPS link in a private browser window and create a fan account. Verify that the demo advances without an admin action. Submit a prediction and check the leaderboard after the over, send a chat message, and ask for the top scorer and an unknown statistic. Verify the device-specific features with permission on a supported browser. Confirm `/api/health/ready` reports the intended provider configuration.

Share the public origin, sample match names and test results with evaluators. Give evaluators a signup path and keep operator credentials private.
