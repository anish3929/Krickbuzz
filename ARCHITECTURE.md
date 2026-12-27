# Architecture — Krikbuzz Live

A real-time cricket match centre designed for deterministic replay, grounded AI output, and simple single-host operation with a clear path to multi-node scaling.

## System Diagram

```mermaid
flowchart LR
  subgraph Client["Browser / PWA"]
    UI["React 19 + Vite + Tailwind"]
    SW["Service Worker (offline scorecard + push)"]
  end

  subgraph Railway["Railway Production (single host)"]
    App["Node.js + Express + ws (:3000)"]
    Sim["Simulator + AI / Push Workers"]
    DB[("SQLite WAL (/data/krikbuzz.db)")]
    Redis[("Redis Pub/Sub + Rate Limits")]
  end

  Groq["Groq API (openai/gpt-oss-120b)"]
  Push["Web Push Providers (FCM / WNS / APNs / Mozilla)"]

  UI -- "HTTPS /api/*" --> App
  UI -- "WSS /ws?matchId=...&since=seq" --> App
  App <--> DB
  App <--> Redis
  Sim --> DB
  Sim --> Redis
  Sim -. "commentary / summaries (async)" .-> Groq
  App -. "chat moderation (sync, fail-closed)" .-> Groq
  Sim -. "wicket & test alerts" .-> Push
  Push --> SW
```

On Railway, `app` runs with `numReplicas: 1` because SQLite lives on the attached `/data` persistent volume. In a local two-process cluster (`docker compose --profile cluster`), both API processes share the same SQLite file and coordinate fan-out through Redis Pub/Sub (`krikbuzz:live:v1`), with `SIMULATOR_ENABLED=true` on exactly one process.

## Data Model (SQLite, WAL mode, `foreign_keys = ON`)

| Table | Purpose & Key Constraints |
| --- | --- |
| `users` | Accounts (`id`, unique `email`, bcrypt `password`, `name`, `role`: `fan` \| `admin`) |
| `refresh_sessions` | Rotating refresh token digests (`id`, `user_id`, unique `token_hash`, `expires_at`) |
| `login_attempts` | Per-user lockout state (5 failures in 15 min → 15 min lock) |
| `password_resets` | Single-use hashed reset tokens with expiry index |
| `matches` | Match registry (`demo`, seeded mock matches, admin-created custom matches) |
| `balls` | Append-only deliveries with `UNIQUE(match_id, seq)`, `contest_id`, `innings`, `over`, `ball`, `legal`, `runs`, `extras`, `wickets`, `batsman`, `bowler`, `commentary`, `commentary_source`, `commentary_ready` |
| `predictions` | One prediction per fan per over via `UNIQUE / ON CONFLICT (match_id, user_id, contest_id, innings, over) DO NOTHING` |
| `chat` | Match chat history (paginated via `?before=<id>`) |
| `chat_attempts` | Persistent 5-messages-per-10s rate-limit ledger per user |
| `live_events` | Transactional outbox journal committed atomically with deliveries/settlements |
| `innings_summaries` | Pending & completed 3-highlight summaries per `(match_id, contest_id, innings)` |
| `commentary_styles` | Cached validated Groq sentence templates keyed by `(model, outcome)` |
| `groq_requests` | Rolling per-minute / per-day budget ledger for `GROQ_FREE_TIER=true` |
| `llm_usage`, `llm_alerts` | Daily UTC token/cost estimates and threshold alert state |
| `push_subscriptions` | Web Push subscriptions keyed by `UNIQUE(match_id, endpoint)` |
| `push_checks` | One-time receipt tracking for `Send test alert` |
| `wicket_deliveries` | Retry queue for wicket push notifications keyed by `(subscription_id, seq)` |

### Core Data Invariants
- **Strict sequence ordering:** Every delivery is committed with a monotonically increasing `seq` per match before any WebSocket frame is emitted.
- **Legal-ball overs:** Overs and run rate count `legal = 1` deliveries only; wides/no-balls increment `seq` and runs without advancing the legal ball count.
- **Idempotent predictions:** Enforced in SQLite, not just client UI. Over locks on the first delivery of that over (including extras).
- **Reconnect replay (zero gaps):** On `WS /ws?matchId=<id>&since=<seq>`, the server snapshots the high-water `seq`, streams missed `balls` in ascending order in batches, sends a `sync` snapshot, and then drains queued live events. If sockets are blocked, the browser falls back to HTTP `GET /api/matches/:id/balls?since=<seq>`.

## AI Grounding & Guardrails

- **Commentary (M6a):** Live deliveries always ship immediately with a factual line (`stored`) so Groq latency never blocks the feed. An async worker generates/reuses a template from ball facts only and binds names/numbers locally (`groq`, `groq-cache`, or CPU-local `local-bigram`).
- **Ask the match (M6b):** Numeric facts (score, wickets, overs, run rate, top scorer, strike rate, economy, boundaries, powerplay, most expensive over, partnership, dot balls) are computed directly from SQLite in [ask-stats.js](backend/ask-stats.js) and [game.js](backend/game.js). The LLM never invents numbers; unsupported questions return a refusal (`"I don't have that information in the current match data."`).
- **Chat moderation (M5):** Messages go through Groq classification (`422` on abuse). In production, moderation fails closed (`503`) when the LLM is unavailable.
- **Innings summaries (G2):** Groq chooses 3 distinct fact IDs from verified SQLite candidates; if unavailable or throttled, `local-mmr` selects the final score plus 2 complementary highlights locally.

## Trade-offs & Scaling Limits

| Decision | Benefit | Trade-off |
| --- | --- | --- |
| **SQLite (WAL) on a single volume** | Zero external DB latency, atomic outbox + replay journal, trivial backup/restore | Single-writer host constraint — Railway `app` stays at 1 replica |
| **Redis Pub/Sub + journal poll** | Immediate multi-process fan-out on one host; recovers dropped pub/sub wake-ups | Does not remove the single-SQLite-file constraint across separate hosts |
| **Style template caching (`groq-cache`)** | Stays within Groq free-tier limits while binding exact player/run facts locally | Lower phrasing variety than generating fresh prose per delivery |
| **Fail-closed chat moderation in prod** | Prevents unmoderated abuse from bypassing AI moderation | Chat returns `503` during a Groq outage or invalid API key |
| **Web Push + Service Worker PWA** | Real offline scorecard & wicket notifications without native apps | Push delivery depends on browser/OS vendor support (FCM/WNS/APNs) |

### What breaks first at 100,000 concurrent fans?
1. **Per-connection WebSocket memory & fan-out egress:** Holding 100k TLS/WS connections on one Node process saturates heap, file descriptors, and outbound bandwidth during a single-ball broadcast burst.
2. **Reconnect thundering herd:** If a deploy or network blip drops thousands of clients simultaneously, replay reads (`since=<seq>`) and HTTP fallback polling spike CPU and I/O.
3. **Single SQLite writer:** High chat/prediction write concurrency and multiple stateless app hosts would require migrating from SQLite to **PostgreSQL** (with read replicas) and sharding WebSocket gateways behind a load balancer + Redis Streams/NATS.
