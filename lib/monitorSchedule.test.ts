import { describe, expect, it } from "vitest";
import {
  computeNextRunAt,
  isDue,
  monitorInputSchema,
  summarizeUptime,
} from "./monitorSchedule";

const t0 = new Date("2026-12-07T10:00:00.000Z");

describe("monitor scheduling", () => {
  it("schedules the next run one interval later when healthy", () => {
    expect(computeNextRunAt(t0, 15).toISOString()).toBe(
      "2026-12-07T10:15:00.000Z",
    );
  });

  it("doubles the interval after repeated failures, capped at 24h", () => {
    expect(computeNextRunAt(t0, 60, 3).toISOString()).toBe(
      "2026-12-07T12:00:00.000Z",
    );
    expect(computeNextRunAt(t0, 1440, 5).toISOString()).toBe(
      "2026-12-08T10:00:00.000Z",
    );
  });

  it("is due only when enabled and nextRunAt has passed", () => {
    expect(isDue({ enabled: true, nextRunAt: t0 }, t0)).toBe(true);
    expect(isDue({ enabled: false, nextRunAt: t0 }, t0)).toBe(false);
    expect(
      isDue({ enabled: true, nextRunAt: new Date(t0.getTime() + 1) }, t0),
    ).toBe(false);
  });

  it("rejects intervals outside the allowed set and high concurrency", () => {
    const base = {
      projectId: "p1",
      endpoint: "https://httpbin.org/get",
    };
    expect(
      monitorInputSchema.safeParse({ ...base, intervalMinutes: 15 }).success,
    ).toBe(true);
    expect(
      monitorInputSchema.safeParse({ ...base, intervalMinutes: 1 }).success,
    ).toBe(false);
    expect(
      monitorInputSchema.safeParse({
        ...base,
        intervalMinutes: 60,
        concurrency: 20,
      }).success,
    ).toBe(false);
  });
});

describe("summarizeUptime", () => {
  it("returns unknown (null) uptime when there are no runs", () => {
    expect(summarizeUptime([]).uptimePercent).toBeNull();
  });

  it("computes uptime, p95 and the latest status", () => {
    const runs = Array.from({ length: 20 }, (_, i) => ({
      status: i === 19 ? "FAILED" : "SUCCESS",
      avgLatency: (i + 1) * 10,
      createdAt: new Date(t0.getTime() + i * 60_000),
    }));
    const s = summarizeUptime(runs);
    expect(s.runs).toBe(20);
    expect(s.uptimePercent).toBe(95);
    expect(s.p95LatencyMs).toBe(190);
    expect(s.lastStatus).toBe("FAILED");
  });
});
