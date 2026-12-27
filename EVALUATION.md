# Krikbuzz Live evaluation

## 27 December 2026 · Railway release 8226b304

[Public app](https://app-production-7bdbed3d.up.railway.app/) · [Deployment](https://railway.com/project/a4039054-105d-4475-bad2-4667a6578826/service/9c5fddf4-2651-47b9-9a27-85f7ce65598d?id=8226b304-e66b-4de9-af25-512b4a361081)

This release keeps match-wide pacing and reuses a 4 KiB server compression dictionary for large public frames on each WebSocket. No credentials or private data travel on this stream. An independent Node client observed 960 bytes for the first ball after sync and 272, 343, 303, 225 and 171 bytes on subsequent reads for sequences 61468–61473. The decoded messages were 2,320–2,323 bytes each. Socket read deltas can include adjacent frames.

All 88 backend tests passed with Redis, including ordering, the 50-client regression and a compressed frame check. Local k6 recorded 102,000 messages across 1,020 clients (235 ms maximum at 19.6 balls/s), and 4,000 across 40 clients (29 ms maximum at 100.5 balls/s). These are separate from Railway results.

### Concurrent Chromium and WebSocket results

Every series starts five standard evaluators sequentially and then an extended evaluator. A separate mobile Chromium dashboard continuously reloads, checks its layout, switches tabs and confirms sequence advancement. The original 1,000 ms strict threshold includes clock uncertainty. Replay is checked separately before returning to live delivery.

| Raw results | Standard maximums in ms | Extended maximum in ms |
|---|---|---:|
| [Series 1](./latency-series-1798387484636.json) | 697, 392, 572, 974, 1,029 | 701 |

Series 1 missed the threshold for one of 2,413 observed live deliveries. Sequence 61484 reached the median client within 325 ms and the slowest within 1,029 ms by the conservative clock bound. All five reconnects in every test recovered both missed deliveries.

## 27 December 2026 · Railway release 3b268a66

[Live app](https://app-production-7bdbed3d.up.railway.app/) · [Railway release](https://railway.com/project/a4039054-105d-4475-bad2-4667a6578826/service/9c5fddf4-2651-47b9-9a27-85f7ce65598d?id=3b268a66-018f-4b09-94f8-e8c3637e5095)

The baseline on 461d2c77 showed sockets receiving a single ball at markedly different times. For sequence 61186 the median upper bound was 299 ms and the slowest was 878 ms. The baseline extended run passed. On 396b5734 the shared-address pacing experiment peaked at 902 ms with all six Chromium flows passing. This version regressed under synthetic load at 1,020 connections (2.79 seconds maximum).

The final version spreads writes across the match over at most 98 ms of scheduled delay. Subsequent messages wait behind any earlier queued frame. When balls arrive less than 250 ms apart the server immediately drains timed queues. Replay queues remain separate from timed flushes. The original commit timestamp and strict ceiling remain unchanged. The dispatch metric measures time to the start of broadcast, before pacing. Write callbacks over 150 ms produce rate-limited warnings. A slow network or suspended client can still miss the target.

All 87 backend tests passed including Redis and rapid ball ordering. Local k6 delivered 102,000 messages to 1,020 sockets with a 210 ms maximum at 19.1 balls per second. The 40-socket run reached 100.4 balls per second with a 27 ms maximum. The separate production Chromium suite initially passed five of six flows. The dashboard timed out while still connecting. The unchanged suite passed all six on rerun.

Each series runs `node frontend/e2e/latency-series.mjs` with a signed-in mobile Chromium dashboard reloading and checking scorecard, commentary and sequence advancement throughout. The first five runs have 50 sockets, of which five disconnect and replay two balls each. The extended test adds five sockets to keep 50 continuously online and verifies 18 more legal balls. Numbers include upper clock uncertainty and any deliveries observed during calibration.

| Series | Five standard maximums (ms) | Extended maximum (ms) |
|---|---|---:|
| [First](./latency-series.json) | 661, 690, 933, 363, 538 | 2,095 |
| [Second](./latency-series-1798387220441.json) | 632, 752, 1,807, 569, 1,070 | 2,335 |

The first extended run exceeded one second on sequence 61328. All 55 clients were delayed on that single ball (1,358–2,095 ms). The highest pre-broadcast interval across that run was 28 ms. No slow-write warning was found in the deployment logs reviewed. These observations do not isolate the precise network or client cause.

In the second series, 7 clients missed the deadline on 61385 and one each on 61401 and 61425. The replay itself succeeded. Three of the four late sequences across both series came on the first live delivery following reconnect. This motivated reducing repeated bytes on the public socket.

## 27 December 2026 · Railway release 461d2c77

[Live match centre](https://app-production-7bdbed3d.up.railway.app/) · [Release](https://railway.com/project/a4039054-105d-4475-bad2-4667a6578826/service/9c5fddf4-2651-47b9-9a27-85f7ce65598d?id=461d2c77-b5e6-49f6-9243-d926f939bc13)

All 86 backend tests passed with a real, temporary Redis 8.12.2 service. Two local API processes shared SQLite and Redis. The secondary stopped after sequence 7, replayed sequence 8 after restart and received 9 live. Shared rate limits were enforced across both processes. Railway ran one API instance. Hosted GitHub CI was deferred by the owner.

The frontend passed 13 utility and 19 component tests, lint, build, Vite proxy checks and six local Chromium flows. Both dependency audits reported zero vulnerabilities. OpenAPI validation covered 26 paths. All six production Chromium flows passed on both releases, including a real offline reload. Push and voice used adapters. Reproduction commands are in README.md.

### Live results

During contest 246 the deployed API returned 403 on fan simulation, 200 on a prediction, 409 on its duplicate and 403 after the over closed. The 6–10 prediction for innings 1, API over 15, earned 10 points on six runs and reached rank 2. All nine added Ask questions returned statistics and a request for tomorrow's winner received a refusal. Recalculation from the live feed at sequence 60999 matched 243/1 in 20.0 overs and 218/0 in 14.2 overs.

Sequences 60856–60999 across both deployments had 144 completed commentary lines. Three were fresh Groq responses, 52 used validated Groq cache entries and 89 came from local bigram decoding. No completed line in this sample was empty or marked stored. The first innings closed at 60907 with three locally ranked highlights. These source labels distinguish fresh provider inference from local generation.

At 61017 the second innings returned three Groq-selected highlights. Independent replay of 110 deliveries confirmed 245 runs in 104 legal deliveries, 128 for Warner and 24 boundaries.

### Live latency

Each test intentionally disconnected five sockets for two balls. The 55-socket mode held 50 continuously online and required 18 additional legal deliveries after reconnection. Maximum latency includes clock uncertainty. Dispatch measures the interval from the application's commit timestamp to the broadcast step, before frame compression and network transfer.

| Release | Sequences | Workload | Maximum upper bound | Result |
|---|---|---|---:|---|
| adcfa7c1 | 60869–60891 | 55 sockets, full browser suite | 2,917 ms | Failed |
| 461d2c77 | 60956–60978 | 55 sockets, full browser suite | 1,073 ms | Failed at 60970 |
| 461d2c77 | 60990–60993 | 50 sockets, repeated mobile checks | 536 ms | Passed |
| 461d2c77 | 61001–61022 | 55 sockets, repeated mobile checks | 999 ms | Passed |
| 461d2c77 | 61033–61036 | 50 sockets, repeated mobile checks | 1,402 ms | Failed at 61035 |
| 461d2c77 | 61059–61062 | 50 sockets, repeated mobile checks | 600 ms | Passed |

[Per-ball output for release 461d2c77](./railway-benchmark.json) records all five runs. All five recovered both missing balls for every reconnecting peer, with no sequence violations. The maximum observed pre-broadcast interval was 5 ms. Two runs missed the timing threshold. End-to-end sub-second delivery remains intermittent. The mobile checks used Chromium at 390 px to open signup, check page width and verify that the public scorecard sequence matched its latest ball ten times per run.

Local k6 checks passed 1,482 allowed scorecard requests and 68 throttled requests, with 20.86 ms p95. The 40-client test generated 100.2 balls/s and delivered 4,000 messages with an 18 ms maximum. The 1,020-client test delivered 102,000 messages with a 180 ms maximum at 20.2 balls/s, below the 100 balls/s throughput target. These tests used an isolated local database.

## 27 December 2026 · Railway release 9589cb52

The [public site](https://app-production-7bdbed3d.up.railway.app/) served the new player tables, prediction history and HTTP fallback. [Railway deployment](https://railway.com/project/a4039054-105d-4475-bad2-4667a6578826/service/9c5fddf4-2651-47b9-9a27-85f7ce65598d?id=9589cb52-3306-4ee5-9125-9c4865143b17)

| 50-client evaluator run | Live sequences | Live deliveries | Maximum latency upper bound | Result |
|---|---|---:|---:|---|
| Concurrent with browser tests | 35735–35738 | 240 | 1,549 ms | Failed timing threshold |
| Isolated retry | 35751–35754 | 190 | 918 ms | Passed |
| Isolated repeat | 35800–35803 | 190 | 288 ms | Passed |

All three runs delivered both missed balls to each of the five reconnecting clients before live updates resumed. The first run exceeded the one-second threshold. The isolated runs passed. The timing includes clock uncertainty. The first run counted extra deliveries while collecting the final samples.

The public Chromium suite passed all six flows after correcting the dashboard assertion to accept either batting order. Push and speech recognition used test adapters. A separate browser test blocked WebSockets, observed HTTP replay from sequence 35789, restored WebSockets and verified contiguous deliveries through 35795.

The live API returned the expected fan role restrictions, refresh rotation and logout revocation. Both innings' player statistics matched the 255 deliveries in the Coastal Derby. Ask returned 20 sixes, Varun with six wickets and Arjun with 44 runs. A demo prediction for 11+ runs in contest 145, innings 1, over 2 settled for 3 points after 8 runs. The duplicate submission returned 409 and the personal rank matched the leaderboard.

Local checks passed 63 backend tests, 10 utility tests, 16 React tests and six Chromium flows. Two real Redis tests were skipped. The production build, lint, Vite proxy, OpenAPI validation and both dependency audits passed.

## Previous release

The [public demo](https://app-production-7bdbed3d.up.railway.app/) was tested on 26 December 2026 against [Railway deployment 104d907c](https://railway.com/project/a4039054-105d-4475-bad2-4667a6578826/service/9c5fddf4-2651-47b9-9a27-85f7ce65598d?id=104d907c-772d-4031-aa3d-049249cb4cf2). The service ran one instance with SQLite and Groq. The [readiness endpoint](https://app-production-7bdbed3d.up.railway.app/api/health/ready) reports the current state.

## Live WebSocket test

Run from the repository root with Node 24.

```sh
cd backend
npm ci
npm run test:evaluator -- https://app-production-7bdbed3d.up.railway.app
```

The [evaluator](backend/load/evaluator.js) exited successfully with this output.

```json
{
  "site": "https://app-production-7bdbed3d.up.railway.app",
  "clients": 50,
  "reconnected": 5,
  "replayed": [2, 2, 2, 2, 2],
  "firstLiveSeq": 28651,
  "lastLiveSeq": 28654,
  "liveDeliveries": 190,
  "clockOffsetRangeMs": [1167, 1429],
  "maxDeliveryMs": 276,
  "dependencies": {
    "database": "ok",
    "redis": "disabled",
    "llm": "ok"
  }
}
```

All 50 clients received ball 28651. Five disconnected, leaving 45 to receive balls 28652 and 28653. The five reconnected with `since=28651` and replayed both balls in order before the sync snapshot. All 50 then received live ball 28654. The count of 190 live deliveries excludes the ten replayed deliveries.

The original run detected an unsynchronized Windows clock. The updated test measures server time between the start and end of each health request and uses the upper offset bound from samples taken before and after the run. The 276 ms result includes clock uncertainty.

## Live feature checks

| Feature | Observed result |
|---|---|
| Predictions | A 390 × 844 Chromium viewport enabled Submit for each bucket. An `11+` pick for contest 116, innings 2, over 6 returned HTTP 200 and survived a reload. Balls 28656–28661 scored 2, 4, 4, 1, 2 and 3 runs. The 16-run total awarded 10 points in the fan's history and leaderboard. |
| Moderation | A normal message returned 200 and appeared in chat history. A threatening message returned 422 and was absent from history. |
| Ask | The City Cup answer named Tejas with 81 runs. Summing his deliveries confirmed 81. The app refused an attendance question. |
| Commentary | The 80-ball scorecard contained 23 cached Groq style choices and 57 factual lines. Each line uses the current delivery's facts. All four recent summaries had three stored highlights. |
| Offline scorecard | Chromium reloaded with networking disabled and showed the saved Australia score of 80/2 at 6.0 overs, the target and the save time. |
| Voice Ask | A simulated speech transcript populated the editable question. The live API returned the score after submission. |
| Wicket alerts | The live endpoint returned a public VAPID key. Tests covered notification permission, subscription, deduplication, alert content and opening the match on tap. Physical device delivery remains unverified. |

To repeat the prediction check, sign up and open **Predict** on the demo. Choose a bucket, submit and reload. The pick shows as pending until the target over ends. Check **Ranks** for the current contest. A completed sample match also has existing rankings and highlights.

## Verify a wicket alert on a phone

1. Open the [live demo](https://app-production-7bdbed3d.up.railway.app/) in a regular Chrome tab on Android. On iPhone, use Safari's **Share → Add to Home Screen** and open the installed app.
2. Sign in and select **Enable wicket alerts** on the India vs Australia scorecard. Allow notifications when prompted.
3. Tap **Send test alert**. Check the notification shade for **Test wicket alert · Krikbuzz Live**. Tap it to reopen the match.
4. Look for **Test alert confirmed on this device** with the time. The server records this only after the service worker reports that the browser accepted the notification. A screenshot of the notification and the confirmation documents the phone test.

The test sends a separate push to the subscribed browser. It leaves match scores and live events untouched. If the app only shows **Test sent**, the push provider accepted the request but no receipt arrived. Check device notification settings and try again after 30 seconds.

## Local checks

| Suite | Result | Command |
|---|---|---|
| Backend Jest and API contracts | 53 passed, 2 Redis integration tests skipped. OpenAPI validated 21 paths. | `npm test -- --runInBand` in `backend` |
| Frontend utilities | 8 passed | `npm test` in `frontend` |
| React components and integration flows | 12 passed | Same frontend command |
| Chromium browser flows | 6 passed | `npm run test:e2e` in `frontend` |
| Vite proxy, production build and lint | Passed | `npm run test:proxy`, `npm run build`, `npm run lint` |
| Dependency audits | Zero reported vulnerabilities in either package | `npm audit --audit-level=moderate` in each package |

The 79 passing tests include unit, integration and browser checks. The [GitHub Actions workflow](.github/workflows/ci.yml) configures Redis, runs both suites and checks Docker Compose. It records the evaluator output against the production frontend on the runner. The local checkout had no GitHub remote, so a hosted run is still pending.
