# Krikbuzz Live API

The server publishes its [OpenAPI 3.0 document](backend/openapi.js) at `GET /api/openapi.json`. All HTTP paths below are relative to the site origin. Use JSON request bodies and `Authorization: Bearer <token>` on protected routes. The read feed and WebSocket are public.

## Sessions

| Method and path | Input | Result |
|---|---|---|
| `POST /api/auth/signup` | `email`, `password`, `name` | `{ token, user }` with a fan role |
| `POST /api/auth/login` | `email`, `password` | `{ token, user }` |
| `POST /api/auth/refresh` | Refresh cookie | New `{ token, user }` and rotated cookie |
| `POST /api/auth/logout` | Refresh cookie | `{ success: true }` and session revocation |

The access token lasts one hour. The HttpOnly refresh cookie lasts up to seven days and is scoped to `/api/auth`. Use the same HTTPS origin for browser requests. A new password needs at least eight characters, uppercase and lowercase letters, a digit and a special character, with a maximum of 72 UTF-8 bytes. Five failed logins within 15 minutes lock the account for 15 minutes.

## Public reads

| Path | Result |
|---|---|
| `GET /api/health` | Exact liveness response `{"status":"ok"}` with `X-Server-Time` in Unix milliseconds |
| `GET /api/health/ready` | SQLite, Redis and Groq status. Optional integrations can report `disabled`. |
| `GET /api/matches` | Array of matches including `demo` |
| `GET /api/matches/:id/scorecard` | Current innings, target, result, prediction window, last 80 balls, rankings and highlights |
| `GET /api/matches/:id/balls?since=6` | `{ balls }` containing every later delivery in sequence order |
| `GET /api/matches/:id/balls?before=81&contest_id=1` | Up to 40 earlier deliveries in order, with `hasMore`. Use the oldest sequence for the next page. |
| `GET /api/matches/:id/leaderboard` | Current contest rankings with `name` and `total_score` |
| `GET /api/matches/:id/chat` | `{ messages }` with the most recent 100 accepted messages |
| `GET /api/matches/:id/innings-summaries` | `{ summaries }` with up to four completed innings and three highlights each |
| `GET /api/push/config` | `{ publicKey }` with the VAPID public key or `null` |

## Authenticated actions

| Path | Body | Result |
|---|---|---|
| `GET /api/matches/:id/predictions` | None | `{ predictions, personalRank }` with the signed-in fan's latest 40 picks and current contest rank. A null score means pending. |
| `POST /api/matches/:id/predictions` | `{ innings, over, bucket, contest_id? }` | `{ success: true }` |
| `POST /api/matches/:id/chat` | `{ text }` up to 500 characters | `{ success, message }` |
| `POST /api/matches/:id/ask` | `{ question }` up to 300 characters | `{ answer }` or a refusal for unavailable facts |
| `POST /api/matches/:id/wicket-alerts` | Browser push subscription with `endpoint` and `keys` | `{ subscribed: true }` |
| `POST /api/matches/:id/wicket-alerts/status` | `{ endpoint }` | `{ subscribed, test }` with the last test's `sentAt` and nullable `confirmedAt` timestamps, or `test: null` |
| `POST /api/matches/:id/wicket-alerts/test` | `{ endpoint }` | HTTP 202 with `{ accepted: true }` after the provider accepts the test |
| `POST /api/matches/:id/wicket-alerts/unsubscribe` | `{ endpoint }` | `{ subscribed: false }` |
| `POST /api/matches/demo/simulate` | No body, admin only | Idempotent simulator start |
| `GET /api/admin/llm-usage` | Admin only | UTC daily usage and cost estimates |

## Replay and live events

The service worker sends `POST /api/push/receipt` with the single-use `receipt` from the test notification after the browser resolves `showNotification`. The receipt expires after two minutes and requires no account cookie. The device must already belong to the authenticated fan to send a test. Tests are limited to one per device every 30 seconds and three per account per minute.

Start with the scorecard and connect at `wss://<host>/ws?matchId=demo&since=<seq>`. Local development uses `ws://`. The initial cursor is the latest sequence already applied to the client. Every missed ball arrives in ascending order, then a `sync` snapshot, followed by live events. Resume from the last applied cursor after a disconnect.

- `ball` includes the increasing integer `seq`, delivery facts, and the live score. A wide or no-ball increments the sequence without increasing the legal-ball count.
- `sync` includes the current score, commentary updates, rankings and summaries.
- `commentary` updates the delivery with the matching `seq`.
- `chat`, `leaderboard` and `innings-summary` update the matching panel.

Delivery records and commentary updates include `commentary_source`. The value is `groq` for a fresh model response, `groq-cache` for a reused validated pattern, `local-bigram` for locally generated commentary, or `stored` for a factual baseline. All names and scores come from the current ball. A live ball also carries millisecond timestamps `committedAt` and `dispatchedAt`. Timing excludes historical replay.

Innings summaries contain three verified highlights. The `source` field distinguishes Groq selection (`groq`), local relevance ranking (`local-mmr`) and historical or baseline selections (`stored`).

For predictions, copy `innings`, `over` and `contest_id` from the current scorecard's open `prediction` object. The API uses zero-based over indexes. Submit exactly one of `0-5`, `6-10` or `11+`. The first delivery, including an illegal delivery, closes the window. Exact picks earn 10 points, adjacent picks 3, and other picks 0. Partial final overs settle using recorded runs including extras.

## Errors

JSON errors carry an `error` string. Expect `400` for invalid input, `401` for missing or expired auth, `403` for insufficient permission or locked predictions, `404` for unknown matches, `409` for conflicts, `422` for blocked chat, `429` for throttling or lockout, and `503` for unavailable dependencies or capacity. Chat accepts five attempts per ten seconds and Ask accepts ten requests per minute per user.

## Read-only example

```sh
BASE=http://localhost:5173
curl "$BASE/api/health"
curl "$BASE/api/matches/demo/scorecard"
curl "$BASE/api/matches/demo/balls?since=6"
```

See [DEPLOYMENT.md](DEPLOYMENT.md#verify-the-evaluator-link) for the 50-client replay check.
