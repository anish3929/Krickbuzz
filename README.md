# Krikbuzz Live

[Architecture](ARCHITECTURE.md) · [Contributing](CONTRIBUTING.md) · [Deployment and evaluator checks](DEPLOYMENT.md) · [API reference](API.md) · [Security](SECURITY.md)

A mobile-first cricket match centre with ball-by-ball scores, predictions, chat, and grounded match answers. The demo starts automatically and produces a delivery every three seconds. Log in or create a fan account to enter the match centre. The live feed's read endpoints remain public for API clients.

## Run locally

Use Node.js 24 and npm. Install dependencies with `npm ci` in both `backend` and `frontend`. Copy `backend/.env.example` to `backend/.env`. Generate a private signing secret and assign it to `JWT_SECRET` in that file.

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Run `npm start` in `backend` and `npm run dev` in `frontend`. Open [the local match centre](http://localhost:5173). Vite proxies the API and WebSocket. Set `GROQ_API_KEY` to use Groq for commentary, answer presentation, and chat moderation. Local development without a key uses factual commentary, deterministic answers, and a basic moderation filter. In production, chat returns `503` while the moderator is unavailable. Definitively rejected messages return `422`.

Local development seeds two completed fictional matches with deliveries, sample chat, and prediction rankings. Set `SEED_MOCK_MATCHES=false` to opt out. Run `npm run seed:mock` in `backend` to seed manually. The simulator worker fills in their innings highlights. Select either sample match from the match picker after signing in. The seed is safe to rerun and keeps the live demo and existing accounts.

For operator access, sign up normally, then use SQLite locally to set that specific account's role to `admin`. The demo does not require an admin to start. The admin endpoint is an idempotent start operation.

## Test Logins & Roles

No hardcoded credentials are committed to the repository. To test either role:

- **Fan account:** Click **Sign up** in the UI (or `POST /api/auth/signup`) with any email and a password meeting the policy (8+ chars, upper + lower + digit + symbol). New accounts always default to `role = 'fan'`.
- **Admin account (local/self-hosted):** Sign up first, then promote that account directly in SQLite:
  ```sql
  UPDATE users SET role = 'admin' WHERE email = 'your@email.com';
  ```
  Log in again to receive an admin-scoped token for `POST /api/matches`, `POST /api/matches/:id/balls`, `POST /api/matches/:id/simulate`, `POST /api/matches/:id/simulate/stop`, and `GET /api/admin/llm-usage`.

## Feature Status

| Requirement | Status | Notes |
| --- | --- | --- |
| **M1** Auth & roles | Done | JWT + bcrypt, refresh cookie rotation, account lockout, password reset, server-side `fan`/`admin` |
| **M2** Live feed & data model | Done | Sequenced deliveries, legal-ball overs/run rate, pagination (`?before=`), custom matches & manual ball entry |
| **M3** Realtime | Done | WebSocket fan-out (<1s verified at 50 clients) + `?since=<seq>` replay + HTTP fallback |
| **M4** Predictions & leaderboard | Done | Over-start lock, DB uniqueness constraint, 10/3 scoring, live leaderboard |
| **M5** Fan chat | Done | Realtime WS chat, 5/10s rate limit, Groq moderation (`422` on abuse, `503` fail-closed in prod) |
| **M6** AI commentary & Ask | Done | Non-blocking grounded commentary (`groq`/`groq-cache`/`local-bigram`/`stored`), SQLite-backed Ask with refusal guardrails |
| **M7** Product quality | Done | Responsive mobile UI, `ErrorBoundary`, loading/empty/error states, ARIA/keyboard, OpenAPI contract test |
| **G1** Redis pub/sub scaling | Done | Wired to Railway Redis (`redis: "ok"`); 2-process cluster verified in `docker-compose --profile cluster` |
| **G2** AI innings summary | Done | 3 highlights per innings via Groq fact-ID selection with `local-mmr` fallback |
| **Bonus** Wicket push, PWA, Voice Ask | Done | Web Push (FCM/WNS/APNs/Mozilla) + test receipt, offline scorecard SW, Web Speech `Speak question` with typed fallback |

## AI Usage Log

This project uses AI in two places — runtime product features and engineering assistance:

- **Runtime AI (`groq-sdk`, model `openai/gpt-oss-120b`):**
  - *Commentary:* Picks validated phrasing templates from ball facts only; server binds player names and numbers locally (`groq`, `groq-cache`), with `local-bigram` and `stored` fallbacks.
  - *Ask the match:* Deterministic SQLite stat computation (`backend/ask-stats.js`, `backend/game.js`); refuses questions not answerable from match data.
  - *Chat moderation:* Classifies messages before persistence (`422` block, `503` fail-closed in production).
  - *Innings summaries:* Selects 3 verified fact IDs per completed innings, with `local-mmr` fallback.
- **Development assistance:** AI coding assistants were used to help review requirements, debug Web Push provider allowlists and empty-innings edge cases, expand contract/unit tests, verify the live Railway deployment, and draft documentation (`ARCHITECTURE.md`, `DEPLOYMENT.md`). Every change was verified against automated test suites and live endpoint checks before committing.

## API

Download the OpenAPI 3.0 document from `GET /api/openapi.json`. It includes all HTTP routes and a WebSocket extension. Backend tests validate the document before running Jest.

| Method and path | Request and response |
|---|---|
| `GET /api/health` | `{ "status": "ok" }` |
| `GET /api/health/ready` | SQLite, Redis and Groq health. Returns `503` if a configured dependency fails. |
| `GET /api/admin/llm-usage` | Admin-only daily UTC call counts, tokens, estimated cost, and alert state |
| `POST /api/auth/refresh` | Rotate the browser refresh cookie and return a new access token |
| `POST /api/auth/logout` | Revoke the current session and clear its cookie |
| `POST /api/auth/signup` | `{ email, password, name }` → `{ token, user }` |
| `POST /api/auth/login` | `{ email, password }` → `{ token, user }` |
| `GET /api/matches` | Match list |
| `GET /api/matches/:id/scorecard` | Current innings score, latest sequence, recent deliveries, next prediction, and leaderboard |
| `GET /api/matches/:id/balls?since=0` | `{ balls }`, in sequence order |
| `WS /ws?matchId=demo&since=0` | Ordered `ball` replay, a `sync` snapshot, then live events |
| `POST /api/matches/:id/predictions` | `{ innings, over, bucket, contest_id? }` → `{ success }` |
| `GET /api/matches/:id/predictions` | Latest 40 predictions for the authenticated fan and their current rank |
| `GET /api/matches/:id/leaderboard` | Scored predictions for the current contest |
| `GET /api/matches/:id/innings-summaries` | The latest completed innings and three stored highlights for each |
| `GET /api/matches/:id/chat` | `{ messages }`, most recent 100 |
| `POST /api/matches/:id/chat` | `{ text }` → `{ success, message }` |
| `POST /api/matches/:id/ask` | `{ question }` → `{ answer }` |
| `POST /api/matches/:id/simulate` | Admin only, `{ success, message }` |
| `GET /api/push/config` | Public VAPID key, or `null` when disabled |
| `POST /api/matches/:id/wicket-alerts` | Authenticated device opt-in with a Push API subscription |

Match write requests use `Authorization: Bearer <token>`. Prediction overs are zero-indexed at the API boundary. The three buckets are `0-5`, `6-10`, and `11+`. Predictions close at the first delivery in the over, including an illegal delivery. Exact picks earn 10 points and adjacent picks earn 3. If an innings ends mid-over, its final partial over settles against recorded runs.

## Replay and AI

SQLite commits each delivery and any completed-over settlement before the server broadcasts it. The socket captures a high-water sequence, streams missing deliveries in batches, sends a snapshot, and drains queued live events. The browser stores its cursor for the active page and reconnects from the last applied delivery. A new page starts with a bounded scorecard snapshot.

The simulator tracks the legal-ball count separately from delivery sequence. It starts a new contest after an innings pair or a completed chase, and public sequences continue across contests. Existing legacy delivery history remains replayable. Active legacy contests generated under the old ball-count rules begin a fresh contest on their first new delivery.

Commentary starts with a factual line on the ball event. A SQLite-backed worker processes commentary independently and publishes finalized lines by ball sequence. Groq chooses among permitted formats constructed from ball facts. Ask recognizes supported question types and computes values from the current contest in SQLite. It refuses unsupported questions. The model can select answer presentation, and numeric values always come from the server. Chat text is sent to Groq for moderation when enabled.

When an innings ends, the delivery transaction schedules a summary job. The worker gives Groq verified candidates from the innings and accepts only three distinct candidate IDs. If Groq is unconfigured or fails, the worker saves three factual selections locally. A summary appears live and remains available on reconnect.

## Redis and two instances

Set `REDIS_URL` and the same `REDIS_CHANNEL`, `JWT_SECRET`, and absolute `DB_PATH` on both processes. Start them on different ports on the **same machine**, sharing a local SQLite file. Set `SIMULATOR_ENABLED=true` on exactly one process and `false` on the other. The primary produces balls and processes AI and push jobs. Both processes serve sockets and publish match updates. Use the same VAPID settings on both if alerts are enabled.

Committed events enter a SQLite journal in the same transaction as their source records. Redis Pub/Sub wakes both processes for immediate fan-out. A short journal poll recovers missed wake-ups. SQLite remains authoritative for WebSocket replay and the shared chat quota. A network-mounted SQLite file is outside this setup.

The CI suite starts a Redis service and exercises two API processes. Locally, start a Redis service and set `TEST_REDIS_URL` before running backend tests to enable those tests.

## Wicket alerts, offline scorecard, and voice

- **Wicket alerts.** From the backend directory, run `npx --no-install web-push generate-vapid-keys --json` once. Put the keys and an operator contact such as a `mailto:` URI in the `VAPID_*` environment variables. Restart and choose **Enable wicket alerts** in the live scorecard on a supported browser over HTTPS or localhost. Browser permission is required. A delivery is queued per subscribed device and uses a stable notification tag.
- **Test wicket alerts.** After opting in, choose **Send test alert** on the demo scoreboard. The test uses the same push provider as live wickets without changing the match. The browser returns a one-time receipt after it accepts the notification. On iPhone, add the site to your Home Screen and launch it there. See the [device walkthrough](EVALUATION.md#verify-a-wicket-alert-on-a-phone).
- **Offline scorecard.** Open a match online on the production build once. The app saves the most recent public scorecard and recent deliveries on the device. On network loss the app shows the saved timestamp. The cache excludes authentication, chat, predictions, and other API responses. The browser can install Krikbuzz Live from its app menu.
- **Voice Ask.** Choose **Speak question** on a supported browser, review or edit the transcript, then press **Ask**. The same stored-data answer rules apply. **Read answer aloud** uses browser speech synthesis where available. Browser speech recognition may use its vendor service. Typed Ask is available as a fallback.

## Authentication and operations

New passwords require at least eight characters, uppercase and lowercase letters, a digit, and a special character. The server enforces a 72-byte maximum. Five failed logins within 15 minutes lock that account for 15 minutes. Successful login resets failures. Existing users can still log in with their original passwords.

Bearer tokens expire after one hour. Signup and login set an HttpOnly, SameSite Strict cookie, with Secure enabled in production. The browser rotates it on reload and before expiry. The server stores only a refresh token digest and enforces a fixed seven-day session lifetime. Logout invalidates the session. Use same-origin HTTPS in production.

Set `SENTRY_DSN` for backend error reporting. Set `VITE_SENTRY_DSN` at frontend build time and `SENTRY_BROWSER_ORIGIN` to its HTTPS ingestion origin on the backend. The SDKs send sanitized exceptions without request bodies, cookies, chat, or user profiles.

For the Groq free plan, set `GROQ_FREE_TIER=true` with `GROQ_MODEL=openai/gpt-oss-120b`. The app reserves at most 9 completions per rolling minute and 90 per rolling 24 hours per model, including failures. Commentary and Ask formatting can use one per minute and 12 per day combined. Innings summaries can use an additional 24 per day. This leaves at least 54 daily requests for moderation. Provider limits still apply across apps sharing an account.

The simulator publishes the score with an immediate factual line. An asynchronous worker validates generated sentences against a restricted grammar and binds names and numbers from each delivery. `groq` identifies a fresh provider response, `groq-cache` reuses a validated sentence pattern for an identical outcome, and `local-bigram` samples a small outcome-specific statistical language model trained on the examples in `backend/local-commentary.js`. It runs on CPU without any downloads. `stored` denotes the factual baseline. Only the first source is fresh Groq inference.

The innings worker asks Groq for three distinct fact IDs. When that selection is unavailable, `local-mmr` uses maximal marginal relevance to select the final score and two complementary highlights. Each fact has a delivery vector weighted by runs, extras and six points per wicket for ranking only. The worker penalizes overlap between selected facts. The displayed statistics always come from SQLite.

### Reproducing the live checks

From the repository root with both packages installed and Playwright Chromium available, run `node frontend/e2e/latency-series.mjs`. This opt-in production test creates a disposable fan and exercises the mobile dashboard during five 50-client evaluations and an extended 55-client evaluation. It writes all attempts to a timestamped JSON report and exits unsuccessfully if any evaluation fails. The dashboard reloads, confirms a live connection, checks viewport width, opens the scorecard, returns to commentary and waits for a new sequence in each cycle.

Run `npm run test:evaluator -- https://app-production-7bdbed3d.up.railway.app --extended` in backend. Fifty sockets stay online while five more reconnect. After replay the evaluator waits for 18 further legal balls and enforces a strict sub-second upper bound. The dispatch measurement ends before socket compression and network delivery.

In another PowerShell terminal under frontend, use `$env:KRIKBUZZ_LIVE_TEST='1'` followed by `npx playwright test --reporter=line`. This is an opt-in production test that creates accounts, predictions and chat messages. Run `Remove-Item Env:KRIKBUZZ_LIVE_TEST` afterwards to restore local testing. The push and voice flows use browser adapters. Confirm real device delivery separately.

Set `LLM_INPUT_USD_PER_MILLION` and `LLM_OUTPUT_USD_PER_MILLION` to the contracted rates for the configured model. Set `LLM_DAILY_ALERT_USD` to the desired threshold. The first crossing each UTC day logs a warning and sends a Sentry alert when enabled. Missing rates or missing token data increment `unpriced_calls`. These figures are estimates. The readiness probe uses model metadata and caches external checks for 30 seconds.

## Backup and restore

The primary production process creates a verified SQLite backup on startup and every 24 hours. Set `BACKUP_DIR` to enable scheduling locally. `BACKUP_INTERVAL_HOURS` and `BACKUP_RETENTION` control the interval and number of retained copies. The defaults are 24 hours and 14 copies. Use a private volume and keep a separate off-host copy for disaster recovery.

Run these commands from `backend`. Restore always creates a new file, checks integrity, and invalidates restored sessions. Stop the app before switching `DB_PATH` to the verified restored copy. Keep the old file for rollback.

```sh
npm run backup
npm run restore -- /backups/krikbuzz-example.db /data/restored.db
```

## Container deployment

Compose builds the separate [backend](backend/Dockerfile) and [frontend](frontend/Dockerfile) images. It keeps Redis and the API on the container network and publishes the frontend on loopback port 5173. The frontend proxies `/api` and `/ws` to the backend. The default development stage runs Vite with bind-mounted source files for live editing.

Set a random `JWT_SECRET` in an ignored root `.env` or in the shell. To reuse your existing backend configuration, run these commands from the repository root.

```sh
docker compose --env-file backend/.env up --build --wait
node backend/load/compose-smoke.js
```

Open [the local match centre](http://localhost:5173). The smoke test creates a synthetic account and checks HTTP, Redis readiness, the session cookie, and WebSocket delivery. For the optional second backend, add `--profile cluster` before `up`. Only the primary runs the simulator and backup worker. The named `data` and `backups` volumes persist across restarts.

For a Linux host, including an ARM64 Oracle Cloud VM, set `FRONTEND_TARGET=production` and `NODE_ENV=production` in the deployment environment. The frontend builds static files and serves them through unprivileged Nginx. Set `FRONTEND_URL` to the exact public HTTPS origin, `WS_ORIGINS` to the corresponding `wss://` origin, and `GROQ_API_KEY` for moderation. Point the host HTTPS reverse proxy at `127.0.0.1:5173` and forward WebSocket upgrades. Only the public `VITE_SENTRY_DSN` is a frontend build argument. Keep signing secrets and private provider keys in backend runtime configuration. The root Dockerfile remains available for a single bundled image.

## Test and deploy

See the [evaluation results](EVALUATION.md) for the public 50-client run, prediction settlement, moderation checks and test counts.

- Backend: `npm test -- --runInBand` from `backend`. The suite uses real HTTP and WebSocket listeners, in-memory SQLite, and a mocked Groq adapter.
- Frontend: `npm test` runs the Node utility tests and Vitest with React Testing Library. Use `npm run test:components` for React tests alone, `npm run test:proxy` to test the Vite HTTP and WebSocket proxy, `npm run lint` for lint, and `npm run build` for the production client.
- Browser tests: `npm run test:e2e` from `frontend` installs the matching Chromium version and builds the client before starting its own server with an in-memory database. The suite covers signup, live match navigation, predictions, two-user chat, Ask, push opt-in, and offline loading. Voice and push provider calls use browser test doubles. To use Edge, set `PLAYWRIGHT_CHANNEL=msedge`.
- Load tests: install Grafana k6, set `K6_BIN`, or place a standalone binary in `backend/.tools`. From `backend`, run `npm run test:load:all` for all three workloads. Run `test:load:http` to check API limits, `test:load:rate` for 40 sockets, or `test:load` for 1,020 sockets. Both WebSocket runs target 100 balls per second. Each test starts a loopback-only server with a disposable SQLite database. See the [measured baselines](backend/load/BASELINE.md).
- To serve the production build, build the frontend before starting the backend. Serve it through an HTTPS reverse proxy that forwards `/ws` upgrades to the same backend as `/api`.
- Set `NODE_ENV=production`, `FRONTEND_URL` to your exact public origin, and `GROQ_API_KEY` for the public demo. Set `HOST=0.0.0.0` when the proxy connects from a separate container or host. Set `TRUST_PROXY_HOPS` only when your deployment has a fixed, trusted proxy chain and the edge replaces forwarded headers. Give `DB_PATH` local persistent storage. Keep SQLite, its sidecars, and that storage private.
- Evaluate the public link with 50 clients. Measure maximum time to receive each live delivery and confirm ordered replay after a dropped connection. At 100,000 clients, connection memory, egress bursts, and reconnect traffic are the likely early limits. A multi-host deployment would need a shared durable store.

See [SECURITY.md](SECURITY.md) for vulnerability reporting and release checks.
