import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import prisma from "@/lib/prisma";
import { computeAgreement, describeKappa } from "@/lib/riskAgreement";

export const dynamic = "force-dynamic";

/**
 * GET /api/eval/risk-agreement[?projectId=…]
 * How often the LLM's risk level matched the deterministic rules on the
 * caller's own runs. Agreement, not accuracy: neither side is ground truth.
 */
export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  const userId = (session?.user as { id?: string } | undefined)?.id;
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const projectId = new URL(req.url).searchParams.get("projectId");
  const rows = await prisma.simulation.findMany({
    where: {
      project: { userId, ...(projectId ? { id: projectId } : {}) },
      analysisSource: "llm",
      ruleRiskLevel: { not: null },
    },
    select: { riskLevel: true, ruleRiskLevel: true },
    orderBy: { createdAt: "desc" },
    take: 1000,
  });

  const report = computeAgreement(
    rows.map((r) => ({ llm: r.riskLevel, rules: r.ruleRiskLevel })),
  );
  return NextResponse.json({
    ...report,
    kappaLabel: describeKappa(report.cohensKappa),
    note: "Agreement between two raters, not accuracy — there is no ground-truth label.",
  });
}
