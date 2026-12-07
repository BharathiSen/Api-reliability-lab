import { NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import prisma from "@/lib/prisma";
import { runRealSimulation } from "@/lib/simulator";
import {
  MONITOR_BATCH_SIZE,
  computeNextRunAt,
} from "@/lib/monitorSchedule";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Scheduler tick. Called every 15 min by .github/workflows/monitors-cron.yml
 * (Vercel Hobby crons only run daily) with `Authorization: Bearer $CRON_SECRET`.
 *
 * Each tick claims up to MONITOR_BATCH_SIZE due monitors. Claiming = moving
 * nextRunAt forward with a conditional update first, so two overlapping ticks
 * cannot run the same monitor twice.
 */
function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const header = req.headers.get("authorization") ?? "";
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(header);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function tick(req: Request) {
  if (!authorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const now = new Date();
  const due = await prisma.monitor.findMany({
    where: { enabled: true, nextRunAt: { lte: now } },
    orderBy: { nextRunAt: "asc" },
    take: MONITOR_BATCH_SIZE,
  });

  // Claim: only proceeds if nobody else moved nextRunAt since we read it.
  const claimed: typeof due = [];
  for (const monitor of due) {
    const res = await prisma.monitor.updateMany({
      where: { id: monitor.id, nextRunAt: monitor.nextRunAt },
      data: { nextRunAt: computeNextRunAt(now, monitor.intervalMinutes) },
    });
    if (res.count === 1) claimed.push(monitor);
  }

  // Run claimed monitors in parallel so one slow endpoint cannot starve the batch.
  const results = await Promise.all(
    claimed.map(async (monitor) => {
      let status = "FAILED";
      let error: string | undefined;
      try {
        const sim = await runRealSimulation(
          monitor.projectId,
          monitor.endpoint,
          { method: monitor.method, concurrency: monitor.concurrency },
          { source: "scheduled", monitorId: monitor.id },
        );
        status = sim.status;
      } catch (err) {
        error = err instanceof Error ? err.message : "probe failed";
      }

      const failures =
        status === "SUCCESS" ? 0 : monitor.consecutiveFailures + 1;
      await prisma.monitor.update({
        where: { id: monitor.id },
        data: {
          lastRunAt: new Date(),
          lastStatus: error ? "ERROR" : status,
          consecutiveFailures: failures,
          nextRunAt: computeNextRunAt(now, monitor.intervalMinutes, failures),
        },
      });
      return { id: monitor.id, status: error ? "ERROR" : status, error };
    }),
  );

  return NextResponse.json({ ranAt: now, due: due.length, results });
}

export const GET = tick;
export const POST = tick;
