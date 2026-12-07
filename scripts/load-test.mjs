#!/usr/bin/env node
/**
 * Load test for API Reliability Lab — no dependencies, Node 20+.
 *
 *   BASE_URL=http://127.0.0.1:3000 CRON_SECRET=… npm run loadtest
 *
 * Run it against a production build (`npm run build && npm start`) backed by a
 * scratch database. It creates a throwaway user, project and API key, then:
 *
 *   A. GET /api/health            — raw request throughput / latency
 *   B. POST /api/simulate burst   — 50 concurrent requests on one Free API key;
 *                                   the limiter must admit exactly 10
 *   C. Probe overhead             — server time spent around the probe itself
 *                                   (auth, SSRF DNS check, rate limit, DB write)
 *   D. Scheduler tick             — 3 due monitors through /api/cron/monitors
 *
 * Writes docs/loadtest/results.{json,md}.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = (process.env.BASE_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const CRON_SECRET = process.env.CRON_SECRET ?? "";
const TARGET = process.env.PROBE_TARGET ?? "https://example.com/";

function pct(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function stats(latencies) {
  const s = [...latencies].sort((a, b) => a - b);
  const avg = s.reduce((a, b) => a + b, 0) / (s.length || 1);
  return {
    count: s.length,
    p50: Math.round(pct(s, 50)),
    p95: Math.round(pct(s, 95)),
    p99: Math.round(pct(s, 99)),
    avg: Math.round(avg),
    max: Math.round(s[s.length - 1] ?? 0),
  };
}

async function timed(fn) {
  const t = performance.now();
  const res = await fn();
  return { res, ms: performance.now() - t };
}

/** Run `total` requests with `concurrency` workers. */
async function pool(total, concurrency, fn) {
  let next = 0;
  const out = [];
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < total) {
        const i = next++;
        out[i] = await fn(i);
      }
    }),
  );
  return out;
}

// ---------- session helpers (NextAuth credentials flow) ----------
const jar = new Map();
function storeCookies(res) {
  for (const c of res.headers.getSetCookie?.() ?? []) {
    const [pair] = c.split(";");
    const eq = pair.indexOf("=");
    jar.set(pair.slice(0, eq), pair.slice(eq + 1));
  }
}
function cookieHeader() {
  return [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
}
async function req(pathname, init = {}) {
  const res = await fetch(BASE + pathname, {
    redirect: "manual",
    ...init,
    headers: { cookie: cookieHeader(), ...(init.headers ?? {}) },
  });
  storeCookies(res);
  return res;
}

async function setup() {
  const email = `loadtest+${Date.now()}@example.com`;
  const password = `lt-${Math.random().toString(36).slice(2)}-Aa1!`;
  let res = await req("/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password, name: "Load Test" }),
  });
  if (!res.ok) throw new Error(`register failed: ${res.status} ${await res.text()}`);

  const { csrfToken } = await (await req("/api/auth/csrf")).json();
  res = await req("/api/auth/callback/credentials", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ csrfToken, email, password, json: "true" }),
  });
  if (![200, 302].includes(res.status)) throw new Error(`login failed: ${res.status}`);

  res = await req("/api/projects", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: `loadtest-${Date.now()}` }),
  });
  const project = await res.json();
  const projectId = project.id ?? project.project?.id;
  if (!projectId) throw new Error(`project create failed: ${JSON.stringify(project)}`);

  res = await req("/api/user/generate-api-key", { method: "POST" });
  const keyBody = await res.json();
  const apiKey = keyBody.apiKey ?? keyBody.key;
  if (!apiKey) throw new Error(`api key failed: ${JSON.stringify(keyBody)}`);
  return { projectId, apiKey };
}

// ---------- scenarios ----------
async function scenarioHealth() {
  const total = 2000;
  const concurrency = 50;
  const t0 = performance.now();
  const rows = await pool(total, concurrency, async () => {
    const { res, ms } = await timed(() => fetch(`${BASE}/api/health`));
    await res.arrayBuffer();
    return { ok: res.ok, ms };
  });
  const seconds = (performance.now() - t0) / 1000;
  return {
    total,
    concurrency,
    errors: rows.filter((r) => !r.ok).length,
    rps: Math.round(total / seconds),
    latencyMs: stats(rows.map((r) => r.ms)),
  };
}

let runCounter = 0;
async function simulate(apiKey, projectId, concurrency) {
  // A unique custom probe header makes the route skip its Redis result cache,
  // so every measured run performs real outbound probes.
  const headers = JSON.stringify({ "X-Loadtest-Run": String(++runCounter) });
  return timed(async () => {
    const res = await fetch(`${BASE}/api/simulate`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ projectId, endpoint: TARGET, method: "GET", concurrency, headers }),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  });
}

async function waitForNextMinute() {
  const ms = 60_000 - (Date.now() % 60_000) + 500;
  console.log(`  waiting ${Math.round(ms / 1000)}s for a fresh rate-limit window…`);
  await new Promise((r) => setTimeout(r, ms));
}

async function scenarioRateLimit(ctx) {
  await waitForNextMinute();
  const burst = 50;
  const rows = await Promise.all(
    Array.from({ length: burst }, () => simulate(ctx.apiKey, ctx.projectId, 1)),
  );
  const ok = rows.filter((r) => r.res.status === 200).length;
  const limited = rows.filter((r) => r.res.status === 429).length;
  return {
    burst,
    admitted: ok,
    rejected429: limited,
    other: burst - ok - limited,
    expectedAdmitted: 10,
    rejectLatencyMs: stats(rows.filter((r) => r.res.status === 429).map((r) => r.ms)),
  };
}

async function scenarioOverhead(ctx) {
  await waitForNextMinute();
  const rows = [];
  for (const concurrency of [1, 1, 1, 5, 5, 5, 20, 20, 20]) {
    const { res, ms } = await simulate(ctx.apiKey, ctx.projectId, concurrency);
    if (res.status !== 200) continue;
    const lm = res.body.loadMetrics ?? {};
    // Concurrent probes finish when the slowest one does, so maxMs ≈ probe wall time.
    rows.push({ concurrency, totalMs: ms, probeMs: lm.maxMs ?? 0, overheadMs: ms - (lm.maxMs ?? 0) });
  }
  const by = (n) => rows.filter((r) => r.concurrency === n);
  return {
    target: TARGET,
    runs: rows.length,
    overheadMs: stats(rows.map((r) => r.overheadMs)),
    endToEndMs: {
      c1: stats(by(1).map((r) => r.totalMs)),
      c5: stats(by(5).map((r) => r.totalMs)),
      c20: stats(by(20).map((r) => r.totalMs)),
    },
  };
}

async function scenarioScheduler(ctx) {
  if (!CRON_SECRET) return { skipped: "CRON_SECRET not set" };
  const endpoints = ["https://example.com/", "https://example.org/", "https://example.net/"];
  for (const endpoint of endpoints) {
    const res = await req("/api/monitors", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: ctx.projectId, endpoint, intervalMinutes: 15 }),
    });
    if (res.status !== 201) throw new Error(`monitor create: ${res.status} ${await res.text()}`);
  }
  const denied = await fetch(`${BASE}/api/cron/monitors`, { method: "POST" });
  const { res, ms } = await timed(() =>
    fetch(`${BASE}/api/cron/monitors`, {
      method: "POST",
      headers: { authorization: `Bearer ${CRON_SECRET}` },
    }),
  );
  const body = await res.json();
  // A second tick straight away must find nothing due (claiming works).
  const again = await (
    await fetch(`${BASE}/api/cron/monitors`, {
      method: "POST",
      headers: { authorization: `Bearer ${CRON_SECRET}` },
    })
  ).json();
  const fourth = await req("/api/monitors", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ projectId: ctx.projectId, endpoint: "https://example.edu/", intervalMinutes: 15 }),
  });
  return {
    monitors: endpoints.length,
    unauthenticatedStatus: denied.status,
    tickMs: Math.round(ms),
    ran: body.results?.length ?? 0,
    statuses: body.results?.map((r) => r.status),
    secondTickRan: again.results?.length ?? 0,
    fourthMonitorOnFreePlanStatus: fourth.status,
  };
}

function markdown(r) {
  const h = r.health;
  const rl = r.rateLimit;
  const o = r.overhead;
  const s = r.scheduler;
  return `# Load test results

_Generated ${r.generatedAt} by \`npm run loadtest\` against \`next start\` (production build)._

**Machine:** ${r.machine.cpu} · ${r.machine.cores} cores · ${r.machine.memGb} GB RAM · Node ${r.machine.node} · ${r.machine.platform}
**Backing services:** local Postgres 15 + Redis 7 (Docker). LLM disabled, so runs use the rule-based analysis (no LLM latency in these numbers).
**Probe target:** \`${o.target}\` — end-to-end times include real internet latency to it.

## A. Server baseline — \`GET /api/health\` (dynamic route — framework + middleware baseline)

| Requests | Concurrency | Throughput | p50 | p95 | p99 | Errors |
|---|---|---|---|---|---|---|
| ${h.total} | ${h.concurrency} | **${h.rps} req/s** | ${h.latencyMs.p50} ms | ${h.latencyMs.p95} ms | ${h.latencyMs.p99} ms | ${h.errors} |

## B. Rate limiter under a burst — \`POST /api/simulate\`

${rl.burst} concurrent requests on one Free-plan API key (limit 10/min):

| Admitted (200) | Rejected (429) | Other | Expected admitted | 429 p95 |
|---|---|---|---|---|
| **${rl.admitted}** | ${rl.rejected429} | ${rl.other} | ${rl.expectedAdmitted} | ${rl.rejectLatencyMs.p95} ms |

## C. Platform overhead per probe

Server time *around* the outbound probe (API-key hash lookup, ownership check,
SSRF DNS resolution, rate limit, metrics, Postgres write) = end-to-end time minus
the slowest probe's own latency. ${o.runs} runs at concurrency 1 / 5 / 20.

| Overhead p50 | Overhead p95 | E2E p50 (N=1) | E2E p50 (N=5) | E2E p50 (N=20) |
|---|---|---|---|---|
| **${o.overheadMs.p50} ms** | ${o.overheadMs.p95} ms | ${o.endToEndMs.c1.p50} ms | ${o.endToEndMs.c5.p50} ms | ${o.endToEndMs.c20.p50} ms |

## D. Scheduler tick — \`POST /api/cron/monitors\`

${
  s.skipped
    ? `Skipped: ${s.skipped}.`
    : `| Due monitors | Ran | Tick time | Immediate 2nd tick ran | No secret → | 4th monitor on Free → |
|---|---|---|---|---|---|
| ${s.monitors} | ${s.ran} (${(s.statuses ?? []).join(", ")}) | ${s.tickMs} ms | ${s.secondTickRan} | ${s.unauthenticatedStatus} | ${s.fourthMonitorOnFreePlanStatus} |`
}

## Caveats

- Single machine, client and server on the same host: numbers show relative
  cost and correctness, not production capacity.
- Vercel serverless adds cold starts and network hops not measured here.
`;
}

async function main() {
  console.log(`Load testing ${BASE}`);
  const health = await fetch(`${BASE}/api/health`).catch(() => null);
  if (!health?.ok) throw new Error(`${BASE}/api/health is not reachable`);

  const ctx = await setup();
  console.log("A. health throughput…");
  const healthRes = await scenarioHealth();
  console.log("B. rate-limit burst…");
  const rateLimit = await scenarioRateLimit(ctx);
  console.log("C. probe overhead…");
  const overhead = await scenarioOverhead(ctx);
  console.log("D. scheduler tick…");
  const scheduler = await scenarioScheduler(ctx);

  const cpus = os.cpus();
  const result = {
    generatedAt: new Date().toISOString(),
    baseUrl: BASE,
    machine: {
      cpu: cpus[0]?.model.trim() ?? "unknown",
      cores: cpus.length,
      memGb: Math.round(os.totalmem() / 1024 ** 3),
      node: process.version,
      platform: `${os.platform()} ${os.release()}`,
    },
    health: healthRes,
    rateLimit,
    overhead,
    scheduler,
  };

  const outDir = path.join(process.cwd(), "docs", "loadtest");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, "results.json"), JSON.stringify(result, null, 2) + "\n");
  writeFileSync(path.join(outDir, "results.md"), markdown(result));
  console.log(JSON.stringify(result, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
