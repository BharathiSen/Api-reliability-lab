import { z } from "zod";
import { httpMethodSchema } from "@/lib/probeOptions";

/**
 * Allowed check intervals (minutes). 15 min is the floor because the scheduler
 * (GitHub Actions cron → /api/cron/monitors) fires every 15 minutes.
 */
export const MONITOR_INTERVALS = [15, 60, 360, 1440] as const;
export type MonitorInterval = (typeof MONITOR_INTERVALS)[number];

/** Per-plan cap on monitors, so a free account cannot turn the cron into a load generator. */
export const MONITOR_LIMITS = { free: 3, pro: 20 } as const;

/** Monitors processed per cron tick (keeps one tick well under serverless time limits). */
export const MONITOR_BATCH_SIZE = 10;

/** Scheduled runs use small concurrency; this is monitoring, not load testing. */
export const MONITOR_MAX_CONCURRENCY = 5;

/** After this many consecutive failures the interval is doubled (capped at 24h). */
export const BACKOFF_AFTER_FAILURES = 3;

export const monitorInputSchema = z.object({
  projectId: z.string().min(1),
  endpoint: z.string().url().max(2048),
  method: httpMethodSchema.default("GET"),
  concurrency: z.coerce
    .number()
    .int()
    .min(1)
    .max(MONITOR_MAX_CONCURRENCY)
    .default(1),
  intervalMinutes: z.coerce
    .number()
    .int()
    .refine((v) => (MONITOR_INTERVALS as readonly number[]).includes(v), {
      message: `intervalMinutes must be one of ${MONITOR_INTERVALS.join(", ")}`,
    }),
});

export type MonitorInput = z.infer<typeof monitorInputSchema>;

/**
 * Next run time after a check. Healthy monitors keep their interval; monitors
 * that keep failing back off (2x, capped at 24h) so a dead endpoint is not hammered.
 */
export function computeNextRunAt(
  from: Date,
  intervalMinutes: number,
  consecutiveFailures = 0,
): Date {
  const factor = consecutiveFailures >= BACKOFF_AFTER_FAILURES ? 2 : 1;
  const minutes = Math.min(intervalMinutes * factor, 1440);
  return new Date(from.getTime() + minutes * 60_000);
}

export function isDue(
  monitor: { enabled: boolean; nextRunAt: Date },
  now: Date,
): boolean {
  return monitor.enabled && monitor.nextRunAt.getTime() <= now.getTime();
}

export type MonitorRun = {
  status: string;
  avgLatency: number;
  createdAt: Date;
};

export type UptimeSummary = {
  runs: number;
  successes: number;
  /** null when there are no runs yet (unknown, not 0%). */
  uptimePercent: number | null;
  p95LatencyMs: number | null;
  lastStatus: string | null;
};

/** Uptime + p95 of per-run average latency over the given runs. */
export function summarizeUptime(runs: MonitorRun[]): UptimeSummary {
  if (!runs.length) {
    return {
      runs: 0,
      successes: 0,
      uptimePercent: null,
      p95LatencyMs: null,
      lastStatus: null,
    };
  }
  const successes = runs.filter((r) => r.status === "SUCCESS").length;
  const latencies = runs.map((r) => r.avgLatency).sort((a, b) => a - b);
  const idx = Math.min(
    latencies.length - 1,
    Math.ceil(0.95 * latencies.length) - 1,
  );
  const latest = runs.reduce((a, b) =>
    a.createdAt.getTime() >= b.createdAt.getTime() ? a : b,
  );
  return {
    runs: runs.length,
    successes,
    uptimePercent: Math.round((successes / runs.length) * 1000) / 10,
    p95LatencyMs: Math.round(latencies[Math.max(0, idx)] ?? 0),
    lastStatus: latest.status,
  };
}
