# Architecture

API Reliability Lab is a single Next.js 14 deployable (App Router, "backend for
frontend"): pages and API route handlers live in one app, domain logic lives in
`lib/`, and state lives in PostgreSQL (Prisma) with Redis as an optional shared
cache and rate-limit store.

- [System overview](#system-overview)
- [Request path for a probe](#request-path-for-a-probe)
- [Scheduled monitors](#scheduled-monitors)
- [AI analysis and the agreement eval](#ai-analysis-and-the-agreement-eval)
- [Data model](#data-model)
- [Security model](#security-model)
- [Degradation matrix](#degradation-matrix)
- [Key decisions](#key-decisions)

## System overview

```mermaid
flowchart LR
  subgraph Clients
    B[Browser dashboard]
    K[API client<br/>Bearer key]
    GH[cron-job.org<br/>every 15 min]
  end

  subgraph App["Next.js app (Vercel / Docker)"]
    MW[middleware.ts<br/>JWT gate]
    SSE["/api/simulate/stream<br/>(SSE)"]
    SIM["/api/simulate"]
    MON["/api/monitors"]
    CRON["/api/cron/monitors<br/>CRON_SECRET"]
    EVAL["/api/eval/risk-agreement"]
    ENG[[lib/simulator.ts<br/>probe engine]]
  end

  PG[(PostgreSQL)]
  R[(Redis<br/>optional)]
  AI[Groq / OpenAI<br/>optional]
  T[Public endpoint<br/>under test]

  B --> MW --> SSE --> ENG
  B --> MW --> MON
  B --> MW --> EVAL
  K --> SIM --> ENG
  GH --> CRON --> ENG
  ENG -->|SSRF-checked fetch| T
  ENG --> AI
  ENG --> PG
  SIM --> R
  MON --> PG
  EVAL --> PG
```

Three entry points share **one probe engine** (`runRealSimulation`): the live
dashboard (Server-Sent Events), the programmatic API (hashed API keys), and the
scheduler (cron). Every path goes through the same validation, so there is one
place to get security right.

## Request path for a probe

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant R as Route handler
  participant L as Redis
  participant E as Probe engine
  participant T as Target API
  participant P as Postgres

  C->>R: projectId, endpoint, method, concurrency
  R->>R: auth (session JWT or SHA-256 API-key lookup)
  R->>L: INCR rl:v1:{tier}:{user}:{minute}
  alt over limit
    R-->>C: 429 + X-RateLimit-* headers
  end
  R->>P: findOwnedProject(projectId, userId)
  R->>R: parseProbeOptions (Zod) + assertSafeHttpUrl (DNS → public IPs only)
  R->>E: runRealSimulation
  E->>T: N concurrent fetches (redirect: manual, 10 s timeout)
  E->>E: p50 / p95 / error % → rule risk level
  opt GROQ_API_KEY or OPENAI_API_KEY set
    E->>E: LLM analysis (Zod schema, Redis-cached, 2 retries)
  end
  E->>P: Simulation (+ riskLevel, ruleRiskLevel, analysisSource, source)
  E-->>C: result (SSE "complete" event or JSON)
```

## Scheduled monitors

A **monitor** re-runs a probe every 15 min / 1 h / 6 h / 24 h and the dashboard
shows 7-day uptime, p95 and a latency sparkline per monitor.

```mermaid
flowchart TD
  A[cron-job.org<br/>every 15 min] -->|POST + Bearer CRON_SECRET| B["/api/cron/monitors"]
  B --> C{"constant-time<br/>secret check"}
  C -- no --> X[401]
  C -- yes --> D["SELECT due monitors<br/>enabled AND nextRunAt ≤ now<br/>LIMIT 10"]
  D --> E["claim each:<br/>UPDATE … SET nextRunAt = next<br/>WHERE id = ? AND nextRunAt = seen"]
  E -- "0 rows (another tick won)" --> S[skip]
  E -- "1 row" --> F["run claimed monitors in parallel<br/>runRealSimulation(source: scheduled)"]
  F --> G["update lastStatus, consecutiveFailures,<br/>nextRunAt (2× back-off after 3 failures, ≤ 24 h)"]
```

Design notes:

- **Why an external cron?** GitHub Actions schedules were tried first, but on a
  free repo they fired every 11–14 hours instead of every 15 minutes, so
  cron-job.org is the primary trigger and the GitHub workflow is a backup.
- **Why not Vercel Cron?** Vercel Hobby crons run at most
  once a day. The route also accepts `GET`, so a Vercel cron (or any external
  scheduler) can call it on paid plans.
- **Idempotent claiming.** The conditional `updateMany` is an optimistic lock:
  if two ticks overlap, only one sees `count === 1` for a monitor. The load test
  checks this: a second tick fired straight after the first ran 0 monitors.
- **Bounded work.** 10 monitors per tick, concurrency ≤ 5 per scheduled run, and
  a per-plan cap (Free 3, Pro 20) so the scheduler can't be used as a load
  generator.
- **Back-off.** After 3 consecutive failures the interval doubles (capped at
  24 h), so a dead endpoint is not hammered.

## AI analysis and the agreement eval

Every run computes a **deterministic rule-based risk level**
(`deriveRiskLevel`: error-rate, status-code and latency thresholds). When an
LLM key is configured (`lib/llmProvider.ts`: Groq `openai/gpt-oss-120b`
preferred, else OpenAI `gpt-4o-mini`; `LLM_MODEL` overrides), the model also returns a Zod-validated analysis
(risk level, insights, recommended actions, anomalies). Both verdicts are
stored: `riskLevel` (what the user sees), `ruleRiskLevel` and
`analysisSource` (`llm` | `rules`).

That gives an **honest eval**: how often do the two raters agree?

| Where | What it reports |
|---|---|
| `/api/eval/risk-agreement` + dashboard panel | On the user's own LLM-analysed runs: raw agreement %, **Cohen's kappa** (chance-corrected), within-one-level %, harsher/softer counts, 4×4 confusion matrix |
| `npm run eval:risk` → `docs/eval/risk-agreement.md` | Offline, on a fixed 48-scenario grid using the **exact production prompt** (`buildProbeAnalysisPrompt`), temperature 0 |

It is reported as **agreement, not accuracy**: there are no ground-truth labels,
and the rules are themselves a heuristic. Disagreements are useful signal:
either a threshold is too blunt, or the LLM is reacting to context the rules
ignore.

## Data model

```mermaid
erDiagram
  User ||--o{ Project : owns
  Project ||--o{ Simulation : has
  Project ||--o{ Monitor : has
  Monitor |o--o{ Simulation : produced

  User {
    string id PK
    string email UK
    string password "bcrypt"
    string apiKey UK "SHA-256 of key"
    string apiKeyPrefix "for masked display"
    bool isPaid
    bool isAdmin
  }
  Project {
    string id PK
    string userId FK
    string name "unique per user"
  }
  Monitor {
    string id PK
    string projectId FK "cascade delete"
    string endpoint
    string method
    int concurrency
    int intervalMinutes
    bool enabled
    datetime nextRunAt "indexed with enabled"
    int consecutiveFailures
  }
  Simulation {
    string id PK
    string projectId FK
    string monitorId FK "nullable, set null"
    string source "manual | scheduled"
    float failureRate
    float avgLatency
    string riskLevel "shown to user"
    string ruleRiskLevel "rules verdict"
    string analysisSource "llm | rules"
  }
```

Indexes: `Simulation(projectId, createdAt)` for history,
`Simulation(monitorId, createdAt)` for uptime windows,
`Monitor(enabled, nextRunAt)` for the scheduler's due-query.

## Security model

| Threat | Control | Where |
|---|---|---|
| SSRF (probing `localhost`, cloud metadata, private ranges) | Scheme allow-list + DNS resolution, all resolved IPs must be public; `redirect: "manual"` so a 302 can't bounce inward | `lib/urlSafety.ts` |
| IDOR / cross-tenant writes | Every `projectId` / `monitorId` is resolved through the caller's `userId` | `lib/projectAccess.ts`, monitor routes |
| Leaked API keys | Stored as SHA-256; shown once; masked afterwards | `lib/apiKey.ts` |
| Unauthenticated access | Central `middleware.ts` (JSON 401 for APIs, redirect for pages) + per-route checks | `middleware.ts` |
| Forged cron calls | `CRON_SECRET` compared with `timingSafeEqual`; route rejects everything when unset | `app/api/cron/monitors` |
| Header smuggling via custom probe headers | Hop-by-hop / `Host` headers stripped | `lib/probeOptions.ts` |
| Abuse | Per-user, per-minute limits (Free 10, Pro 100) in Redis with in-memory fallback; monitor caps per plan | `lib/rateLimiter.ts`, `lib/monitorSchedule.ts` |

## Degradation matrix

| Missing | Behaviour |
|---|---|
| Redis | Rate limits fall back to in-memory buckets; caches skipped |
| LLM key (or quota / credits exhausted) | Rule-based analysis; `analysisSource = "rules"`, eval panel explains why it's empty |
| `CRON_SECRET` | Cron route returns 401; monitors stay scheduled but don't run |
| Resend / Razorpay / Sentry | Features disabled; nothing else changes |

## Key decisions

| Decision | Why | Trade-off |
|---|---|---|
| One Next.js app (BFF) | One deploy, shared types, Vercel-native | Long-running work must fit serverless limits |
| SSE for live progress | One-way stream, works on serverless, no socket infra | No client→server messages mid-run |
| Synchronous probes, no job queue | A half-built queue is worse than none; probes finish in seconds | Throughput bound by request duration |
| Optimistic claim instead of a queue for monitors | No extra infra; correct under overlapping ticks | Batch size bounded per tick |
| Store both risk verdicts | Enables an honest LLM eval without labelling effort | Two extra columns per run |
| JWT sessions | Stateless on serverless | Revocation needs a claim refresh |
