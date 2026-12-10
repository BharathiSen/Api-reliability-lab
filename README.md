# ⚡ API Reliability Lab

**Probe any public API under concurrent load, watch results stream in live, monitor it on a schedule, and get an explained risk verdict — with the AI's verdict measured against deterministic rules.**

[![CI](https://github.com/BharathiSen/Api-reliability-lab/actions/workflows/ci.yml/badge.svg)](https://github.com/BharathiSen/Api-reliability-lab/actions/workflows/ci.yml)
**[🚀 Live demo](https://apireliabilitylab.vercel.app/)** · [Architecture](docs/ARCHITECTURE.md) · [Load-test report](docs/loadtest/results.md) · [AI eval](docs/eval/risk-agreement.md)

<p align="center">
  <img src="public/hero.png" alt="API Reliability Lab dashboard" width="100%" />
</p>

## At a glance

| | |
|---|---|
| **What** | Multi-tenant SaaS: projects → probes (1–20 concurrent GET/POST) → live SSE stream → history, p50/p95/error % → risk analysis → scheduled monitoring |
| **Stack** | Next.js 14 (App Router) · TypeScript · PostgreSQL + Prisma · Redis · NextAuth · Vercel AI SDK + Zod · Docker · GitHub Actions · cron-job.org |
| **Measured** | Rate limiter admitted **exactly 10 of 50** simultaneous requests (Free plan); **~37 ms** platform overhead per probe (p50); scheduler ran 3 due monitors in **0.4 s** with **0** double-runs on an overlapping tick ([details](#measured-performance)) |
| **Security** | SSRF guard (DNS → public IPs only), tenant ownership checks, SHA-256-hashed API keys, auth middleware, constant-time cron secret |
| **Quality** | 43 unit tests (Vitest) + 7 e2e smoke tests (Playwright) · lint, type-check and production build in CI |

## Features

- **Live probing:** fire up to 20 concurrent requests at a public endpoint and stream progress to the dashboard over **Server-Sent Events**. You get p50 / p95 / avg / max latency, error rate and status codes.
- **Scheduled monitors:** re-probe an endpoint every 15 min, 1 h, 6 h or 24 h. The dashboard shows **7-day uptime, p95 and a latency sparkline**. Failing monitors back off automatically.
- **Explained risk:** each run gets a risk level (LOW → CRITICAL) with insights and recommended actions. An LLM (`gpt-oss-120b` on Groq, or OpenAI `gpt-4o-mini`; Zod-validated JSON) produces it when a key is configured; deterministic rules do otherwise.
- **AI vs rules agreement eval:** both verdicts are stored for every run. The dashboard reports how often they agree, with **Cohen's kappa** and a confusion matrix. This is reported as *agreement, not accuracy*, because no ground truth exists.
- **Programmatic API:** `POST /api/simulate` with a Bearer API key (shown once, stored hashed).
- **Plans and limits:** Free (10 req/min, 3 monitors) and Pro (100 req/min, 20 monitors, Razorpay-verified).
- **Graceful degradation:** runs without Redis, an LLM key, email or payments; each one is optional.

## Architecture

```mermaid
flowchart LR
  B[Browser] --> MW[Auth middleware]
  K[API client] --> SIM["/api/simulate"]
  GH[cron-job.org<br/>every 15 min] --> CRON["/api/cron/monitors"]
  MW --> SSE["/api/simulate/stream<br/>(SSE)"]
  MW --> MON["/api/monitors"]
  MW --> EVAL["/api/eval/risk-agreement"]
  SSE --> ENG[[Probe engine<br/>lib/simulator.ts]]
  SIM --> ENG
  CRON --> ENG
  ENG -->|SSRF-checked| T[Target API]
  ENG -.optional.-> AI[Groq / OpenAI]
  ENG --> PG[(Postgres)]
  SIM -.optional.-> R[(Redis)]
  MON --> PG
  EVAL --> PG
```

Three entry points (dashboard, API key, scheduler) share **one probe engine**, so validation, SSRF protection and persistence live in one place. The full write-up covers sequence diagrams, the scheduler's claiming protocol, the data model, the threat model and design trade-offs: **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

## Engineering highlights

1. **Outbound fetches are an attack surface.** The app fetches user-supplied URLs, so `lib/urlSafety.ts` resolves DNS and rejects any private, loopback or link-local address. It also disables redirects, so a `302` can't bounce a request to `169.254.169.254`.
2. **Overlap-safe scheduler without a queue.** Each cron tick claims due monitors with a conditional update (`WHERE id = ? AND nextRunAt = <value read>`). When two ticks overlap, only one wins each monitor. Claimed monitors then run in parallel within a bounded batch.
3. **An honest LLM eval.** Training a model on labels the rules produced would only teach it to copy the rules. Instead, the app stores the LLM verdict and the rule verdict side by side and reports **chance-corrected agreement**. The offline script (`npm run eval:risk`) uses the *exact production prompt* on a fixed 48-scenario grid, so results are comparable after prompt changes.
4. **Multi-tenancy by construction.** Every `projectId` and `monitorId` is resolved through the caller's user ID before use. API keys are stored as SHA-256 hashes, like passwords.
5. **Measured, not claimed.** `npm run loadtest` reproduces every performance number in this README. While measuring, I found and fixed two bugs: the health endpoints were frozen at build time, and Sentry traced 100% of requests to a placeholder DSN.
6. **Optional dependencies fail soft.** In production the Redis host disappeared, and each cache call retried for about 5 s and then threw, so creating a project returned 500 even though the database write had succeeded. `lib/redis.ts` now uses an 800 ms timeout, skips Redis for 30 s after a failure, and cache reads and writes never throw. Functions also moved to Singapore (`sin1`), next to the database.
7. **Monitoring finds real behaviour.** A scheduled monitor on a free-tier Render app failed only on the first probe after the app had been idle: the cold start took longer than the 10 s probe timeout, and the next request answered in under a second. Repeated failures back the interval off, so the dashboard reports that pattern instead of hiding it.

## Measured performance

From [`docs/loadtest/results.md`](docs/loadtest/results.md): production build (`next start`) on a laptop (Ryzen 5 5600H, Windows) with local Postgres and Redis. The LLM was off, so no LLM latency is included.

| Scenario | Result |
|---|---|
| Rate-limit burst: 50 simultaneous `POST /api/simulate` on one Free key | **10 admitted, 40 × `429`**: exactly the configured limit |
| Platform overhead per probe (auth, ownership, SSRF DNS check, rate limit, DB write) | **37 ms p50** · 314 ms p95 |
| End-to-end probe of `example.com`, p50 at 1 / 5 / 20 concurrent requests | 50 ms / 63 ms / 92 ms |
| Scheduler tick with 3 due monitors | 3 ran in **400 ms**; an immediate second tick ran **0** (no double-runs) |
| Server baseline: `GET /api/health`, 2,000 requests at concurrency 50 | 334 req/s · p95 239 ms · 0 errors |
| Monitor cap: 4th monitor on the Free plan | `403` |

These are single-machine numbers that show relative cost and correctness, not production capacity.

## AI vs rules agreement

- **In the app:** the *AI vs Rules Agreement* panel (`GET /api/eval/risk-agreement`) shows agreement %, Cohen's κ, within-one-level %, and harsher or softer counts with a 4×4 confusion matrix, all computed on your own runs.
- **Offline:** `npm run eval:risk` runs the 48-scenario grid through the production prompt at temperature 0. It writes `docs/eval/risk-agreement.md` with the matrix and every disagreement listed.

**Latest offline result** (Groq `openai/gpt-oss-120b`, 48 scenarios, [full report](docs/eval/risk-agreement.md)):

| Exact agreement | Cohen's κ | Within one level | LLM softer / harsher |
|---|---|---|---|
| 31.3% | 0.125 (slight) | 100% | 31 / 2 |

The gap is mostly one pattern: the rules called 28 scenarios `CRITICAL` and the model rated every one of them `HIGH`. The rules escalate any 5xx or timeout, even at a 10% error rate, and the prompt does not define the severity levels. The two never differed by more than one level.

## Tech stack

| Layer | Choice |
|---|---|
| Framework | Next.js 14 App Router, React 18, TypeScript (strict builds) |
| Data | PostgreSQL + Prisma (migrations checked in) |
| Cache / limits | Redis: Upstash REST or `REDIS_URL`, with an in-memory fallback |
| Auth | NextAuth credentials + JWT, custom `middleware.ts`, hashed API keys |
| AI | Vercel AI SDK, Groq `openai/gpt-oss-120b` (default) or OpenAI `gpt-4o-mini`, Zod-structured output, Redis-cached |
| UI | Tailwind, Recharts, Framer Motion |
| Ops | Docker (standalone output), Docker Compose, GitHub Actions (CI + backup scheduler), cron-job.org (scheduler), Sentry (opt-in), Resend, Razorpay |
| Tests | Vitest (unit), Playwright (e2e smoke), a dependency-free load-test script |

## Run locally

```bash
npm install
cp .env.example .env.local        # set DATABASE_URL, NEXTAUTH_SECRET, NEXTAUTH_URL
docker compose up -d postgres redis
npx prisma migrate deploy
npm run dev                       # http://localhost:3000
```

Sign up, create a project and run a probe against the default `https://httpbin.org/get`. Then click **Monitor this endpoint**.

To trigger the scheduler locally, set `CRON_SECRET` in `.env.local` and run:

```bash
curl -X POST -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/cron/monitors
```

| Command | What it does |
|---|---|
| `npm run dev` / `build` / `start` | Develop, build, serve |
| `npm test` | 43 unit tests (SSRF, ownership, auth, cron auth, probe options, API keys, scheduling, agreement metrics, LLM provider selection) |
| `npm run test:e2e` | Playwright smoke tests |
| `npm run lint` · `npx tsc --noEmit` | Lint and type-check |
| `npm run loadtest` | Load test against a running server; writes `docs/loadtest/results.*` |
| `npm run eval:risk` | LLM-vs-rules agreement on the scenario grid (needs `GROQ_API_KEY` or `OPENAI_API_KEY`) |

## Deploying scheduled monitors

1. Set `CRON_SECRET` in the app's environment (Vercel → Settings → Environment Variables).
2. Add the repository secrets `APP_URL` (for example `https://apireliabilitylab.vercel.app`) and `CRON_SECRET` with the same value.
3. Create a free [cron-job.org](https://cron-job.org) job: URL `https://<your-app>/api/cron/monitors`, method `POST`, every 15 minutes, header `Authorization: Bearer <CRON_SECRET>`.
4. Check the secret before testing the cron job: `curl -X POST -H "Authorization: Bearer <CRON_SECRET>" https://<your-app>/api/cron/monitors` should return `200` with `{"ranAt":...,"due":...}`.

If the cron job gets `401`: redeploy after changing the variable, paste the secret instead of typing it, use exactly one space after `Bearer` and no quotes, and leave cron-job.org's *HTTP authentication* option off (it sends `Basic` auth). Pointing the job at `https://httpbin.org/anything` with a dummy header shows exactly what it sends.

`.github/workflows/monitors-cron.yml` stays as a backup and a manual **Run workflow** button. GitHub delays free scheduled jobs by hours, so it isn't the primary scheduler. Both can call the tick safely: the claim step stops a monitor from running twice.

## Project structure

```
app/            pages (marketing, login, dashboard) + API route handlers
components/     dashboard panels, marketing sections, layout
lib/            probe engine, SSRF guard, scheduling, agreement metrics, auth, Redis, rate limits (+ unit tests)
prisma/         schema + migrations
e2e/            Playwright smoke tests
scripts/        load test, offline AI eval
docs/           architecture, load-test report, AI eval
```

## Honest scope

- This is a **probe and monitoring** tool, not a chaos or fault-injection tool and not a large-scale load generator. Concurrency is capped at 20 per run.
- Monitoring granularity is 15 minutes, set by the external scheduler (cron-job.org).
- The AI eval measures **agreement between two raters**. It makes no claim that either rater is correct.

**Next up:** OAuth sign-in, alerting when a monitor goes down (email/webhook), and history pagination.
