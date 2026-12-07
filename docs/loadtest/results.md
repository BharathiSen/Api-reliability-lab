# Load test results

_Generated 2026-12-07T13:42:02.655Z by `npm run loadtest` against `next start` (production build)._

**Machine:** AMD Ryzen 5 5600H with Radeon Graphics · 12 cores · 15 GB RAM · Node v22.19.0 · win32 10.0.26300
**Backing services:** local Postgres 15 + Redis 7 (Docker). OpenAI disabled, so runs use the rule-based analysis (no LLM latency in these numbers).
**Probe target:** `https://example.com/` — end-to-end times include real internet latency to it.

## A. Server baseline — `GET /api/health` (dynamic route — framework + middleware baseline)

| Requests | Concurrency | Throughput | p50 | p95 | p99 | Errors |
|---|---|---|---|---|---|---|
| 2000 | 50 | **334 req/s** | 138 ms | 239 ms | 267 ms | 0 |

## B. Rate limiter under a burst — `POST /api/simulate`

50 concurrent requests on one Free-plan API key (limit 10/min):

| Admitted (200) | Rejected (429) | Other | Expected admitted | 429 p95 |
|---|---|---|---|---|
| **10** | 40 | 0 | 10 | 769 ms |

## C. Platform overhead per probe

Server time *around* the outbound probe (API-key hash lookup, ownership check,
SSRF DNS resolution, rate limit, metrics, Postgres write) = end-to-end time minus
the slowest probe's own latency. 9 runs at concurrency 1 / 5 / 20.

| Overhead p50 | Overhead p95 | E2E p50 (N=1) | E2E p50 (N=5) | E2E p50 (N=20) |
|---|---|---|---|---|
| **37 ms** | 314 ms | 50 ms | 63 ms | 92 ms |

## D. Scheduler tick — `POST /api/cron/monitors`

| Due monitors | Ran | Tick time | Immediate 2nd tick ran | No secret → | 4th monitor on Free → |
|---|---|---|---|---|---|
| 3 | 3 (SUCCESS, SUCCESS, SUCCESS) | 400 ms | 0 | 401 | 403 |

## Caveats

- Single machine, client and server on the same host: numbers show relative
  cost and correctness, not production capacity.
- Vercel serverless adds cold starts and network hops not measured here.
