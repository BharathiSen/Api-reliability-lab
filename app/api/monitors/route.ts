import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import prisma from "@/lib/prisma";
import { findOwnedProject } from "@/lib/projectAccess";
import { assertSafeHttpUrl, UnsafeUrlError } from "@/lib/urlSafety";
import {
  MONITOR_LIMITS,
  monitorInputSchema,
  summarizeUptime,
} from "@/lib/monitorSchedule";

export const dynamic = "force-dynamic";

const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

async function currentUser() {
  const session = await getServerSession(authOptions);
  const id = (session?.user as { id?: string } | undefined)?.id;
  if (!id) return null;
  return prisma.user.findUnique({
    where: { id },
    select: { id: true, isPaid: true, isAdmin: true },
  });
}

function unauthorized() {
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}

/** GET /api/monitors?projectId=… → monitors with 7-day uptime + p95 and a latency trend. */
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return unauthorized();

  const projectId = new URL(req.url).searchParams.get("projectId");
  if (!projectId) {
    return NextResponse.json({ error: "projectId is required" }, { status: 400 });
  }
  const project = await findOwnedProject(projectId, user.id);
  if (!project) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }

  const since = new Date(Date.now() - WINDOW_MS);
  const monitors = await prisma.monitor.findMany({
    where: { projectId },
    orderBy: { createdAt: "asc" },
    include: {
      simulations: {
        where: { createdAt: { gte: since } },
        orderBy: { createdAt: "asc" },
        select: { status: true, avgLatency: true, createdAt: true },
      },
    },
  });

  return NextResponse.json(
    monitors.map(({ simulations, ...m }) => ({
      ...m,
      uptime7d: summarizeUptime(simulations),
      trend: simulations.slice(-24).map((s) => ({
        t: s.createdAt,
        latency: Math.round(s.avgLatency),
        ok: s.status === "SUCCESS",
      })),
    })),
  );
}

/** POST /api/monitors → create a scheduled probe (SSRF-checked, plan-capped). */
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return unauthorized();

  const parsed = monitorInputSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid monitor" },
      { status: 400 },
    );
  }
  const input = parsed.data;

  const project = await findOwnedProject(input.projectId, user.id);
  if (!project) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }

  let endpoint: string;
  try {
    endpoint = await assertSafeHttpUrl(input.endpoint);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof UnsafeUrlError ? err.message : "Unsafe endpoint URL" },
      { status: 400 },
    );
  }

  const limit = user.isPaid || user.isAdmin ? MONITOR_LIMITS.pro : MONITOR_LIMITS.free;
  const existing = await prisma.monitor.count({
    where: { project: { userId: user.id } },
  });
  if (existing >= limit) {
    return NextResponse.json(
      { error: `Monitor limit reached (${limit} on your plan).` },
      { status: 403 },
    );
  }

  try {
    const monitor = await prisma.monitor.create({
      data: {
        projectId: project.id,
        endpoint,
        method: input.method,
        concurrency: input.concurrency,
        intervalMinutes: input.intervalMinutes,
        nextRunAt: new Date(),
      },
    });
    return NextResponse.json(monitor, { status: 201 });
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") {
      return NextResponse.json(
        { error: "This endpoint is already monitored in this project." },
        { status: 409 },
      );
    }
    throw err;
  }
}

async function findOwnedMonitor(id: string, userId: string) {
  return prisma.monitor.findFirst({
    where: { id, project: { userId } },
    select: { id: true },
  });
}

/** PATCH /api/monitors { id, enabled } → pause / resume. Resuming runs at the next tick. */
export async function PATCH(req: Request) {
  const user = await currentUser();
  if (!user) return unauthorized();

  const body = (await req.json().catch(() => ({}))) as {
    id?: unknown;
    enabled?: unknown;
  };
  if (typeof body.id !== "string" || typeof body.enabled !== "boolean") {
    return NextResponse.json(
      { error: "id (string) and enabled (boolean) are required" },
      { status: 400 },
    );
  }
  if (!(await findOwnedMonitor(body.id, user.id))) {
    return NextResponse.json({ error: "Monitor not found" }, { status: 404 });
  }

  const monitor = await prisma.monitor.update({
    where: { id: body.id },
    data: body.enabled
      ? { enabled: true, nextRunAt: new Date(), consecutiveFailures: 0 }
      : { enabled: false },
  });
  return NextResponse.json(monitor);
}

/** DELETE /api/monitors?id=… (past runs stay in history, unlinked). */
export async function DELETE(req: Request) {
  const user = await currentUser();
  if (!user) return unauthorized();

  const id = new URL(req.url).searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }
  if (!(await findOwnedMonitor(id, user.id))) {
    return NextResponse.json({ error: "Monitor not found" }, { status: 404 });
  }
  await prisma.monitor.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
