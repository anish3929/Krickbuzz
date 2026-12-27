# Krikbuzz Live improvement priorities

The local implementation covers P0 and the P1 changes below, including authenticated admin controls for starting the demo and viewing AI usage. The development server still needs a production build for an offline shell. The shared Redis store has a mocked transport test and a two-process integration test that requires a running Redis service. P2 remains open.

## P0 — Match continuity and correct results

| Area | Change | Acceptance check |
|---|---|---|
| M3 | Fall back to HTTP replay when WebSockets fail. Retry WebSockets from the last contiguous sequence. | Block the socket, deliver several balls, then restore it. Verify no missing or repeated deliveries and current chat, scores and ranks. |
| M1 | Isolate refresh from login and signup throttling. | Shared-IP page reloads preserve sessions while login attempts stay limited. |
| M2, M6 | Use the same stored player statistics for batting, bowling, Ask and highlights. Support sixes, named batters, wicket leaders and the batting pair. | Compare both innings with the recorded balls, including extras and ties. Refuse unknown players and missing batting pairs. |
| M4 | Show the current contest's full prediction history, personal rank and the next opening after over 20. | Check pending and scored picks, duplicate display names and rollover. |
| M5 | Show the remaining message allowance and cooldown. Keep production moderation fail-closed. | The sixth attempt is blocked, rejected drafts persist and sending resumes when a slot opens. |

## P1 — Match experience and operator tools

- M3. Page older deliveries by sequence within the current contest.
- M2. Seed samples automatically for local development with an explicit opt-out.
- M6 and G2. Add more fact-based commentary formats, best bowling, powerplay and fall-of-wicket highlights. Page earlier summaries.
- M7 and bonus. Align offline styling with the match centre, remove unused CSS, save per-match public scorecards and offer voice locale choices. Verify offline reloads from production assets and the development preview.
- M1 and M2. Provide an admin view of usage and simulator status with protected controls. Preserve the always-live demo and its replay history.
- M5. Improve development-only moderation and document configuring a local Groq key. Keep secrets in the environment.
- G1. Share rate limits between workers when Redis is configured. Verify two processes with one shared quota.

## P2 — External dependencies and changes to the operating model

- M1. Email verification and password recovery require an email sender, a verified sender identity and a public callback origin. Use expiring single-use tokens, generic responses and session revocation on reset.
- M2. Custom live matches need separate rosters, simulator ownership and lifecycle controls. Define reset as a new contest with a continuous sequence. Keep the evaluator's demo running.
- G1. Multi-host operation requires a shared transactional database, migrations, a single delivery writer per match and a durable replay path. The current SQLite file supports workers on one host.
- Bonus. Confirm push delivery on a physical device using the test alert. Keep the delivery receipt separate from a provider acceptance response.
