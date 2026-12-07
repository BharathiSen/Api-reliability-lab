-- Tier 5: scheduled monitors + fields for the LLM-vs-rules agreement eval.

CREATE TABLE "Monitor" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'GET',
    "concurrency" INTEGER NOT NULL DEFAULT 1,
    "intervalMinutes" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "nextRunAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastRunAt" TIMESTAMP(3),
    "lastStatus" TEXT,
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Monitor_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Monitor_projectId_endpoint_method_key" ON "Monitor"("projectId", "endpoint", "method");
CREATE INDEX "Monitor_enabled_nextRunAt_idx" ON "Monitor"("enabled", "nextRunAt");

ALTER TABLE "Monitor" ADD CONSTRAINT "Monitor_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Simulation" ADD COLUMN "ruleRiskLevel" TEXT;
ALTER TABLE "Simulation" ADD COLUMN "analysisSource" TEXT;
ALTER TABLE "Simulation" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE "Simulation" ADD COLUMN "monitorId" TEXT;

ALTER TABLE "Simulation" ADD CONSTRAINT "Simulation_monitorId_fkey"
    FOREIGN KEY ("monitorId") REFERENCES "Monitor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "Simulation_projectId_createdAt_idx" ON "Simulation"("projectId", "createdAt");
CREATE INDEX "Simulation_monitorId_createdAt_idx" ON "Simulation"("monitorId", "createdAt");
