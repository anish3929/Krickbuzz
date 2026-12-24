# Local performance baseline

The benchmark ran on Windows with Node 24.14.0 and k6 2.4.0. The load generator and backend shared a machine. Each run used an isolated loopback server and a fresh SQLite database with WAL enabled. These figures describe this machine and workload.

| Scenario | Target balls/s | Measured balls/s | Delivered | Gaps | Maximum delivery latency | Scorecard read p95 | Tick including fan-out p95 |
|---|---:|---:|---:|---:|---:|---:|---:|
| 40 sockets | 100 | 99.9 | 4,000 / 4,000 | 0 | 3 ms | 0.26 ms | 2.54 ms |
| 1,020 sockets | 100 | 41.1 | 102,000 / 102,000 | 0 | 29 ms | 0.43 ms | 39.72 ms |

The two WebSocket cases generate 100 deliveries each. The clock starts when all sockets are connected. Each tick stores a delivery and its journal event, then broadcasts to the subscribers. A separate synchronous read measures the SQLite-backed scorecard. The delivery check verifies all sequences and a maximum latency below one second. Actual throughput is reported separately. At 1,020 clients, the combined 100 balls/s target was missed.

The HTTP workload made 1,568 requests across one setup flow and 10 concurrent virtual users. It confirmed the sixth chat post and eleventh Ask request were refused with HTTP 429. The first 18 requests consumed part of the development IP quota. Of 1,550 scorecard requests, 1,482 succeeded and the remaining 68 were rate limited as expected. Successful scorecard requests took 8.05 ms at p95 and 14.23 ms maximum. All 1,567 checks passed.

Run `npm run test:load:all` from the backend directory. For a new baseline, record the machine, versions, workload, achieved rate, latency and delivery counts.
