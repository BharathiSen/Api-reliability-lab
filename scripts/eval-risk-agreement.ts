/**
 * Offline eval: LLM risk level vs deterministic rules on a fixed scenario grid.
 *
 *   npm run eval:risk            (needs GROQ_API_KEY or OPENAI_API_KEY in .env / .env.local)
 *
 * Uses the exact production prompt + schema from lib/simulator.ts, so the
 * numbers describe what ships. Writes docs/eval/risk-agreement.{md,json}.
 *
 * Reported as AGREEMENT (raw % + Cohen's kappa), not accuracy: the scenarios
 * are synthetic and neither rater is ground truth.
 */
import { mkdirSync, writeFileSync } from "fs";
import path from "path";
import { generateObject } from "ai";
import { languageModel, providerOptions, resolveLLMConfig } from "../lib/llmProvider";
import {
  buildProbeAnalysisPrompt,
  deriveRiskLevel,
  probeAnalysisSchema,
} from "../lib/simulator";
import { computeLoadMetrics, type HttpMethod } from "../lib/probeOptions";
import {
  RISK_LEVELS,
  computeAgreement,
  describeKappa,
} from "../lib/riskAgreement";

for (const file of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(file); // does not override variables already set
  } catch {
    // file missing — fine
  }
}

type Scenario = {
  name: string;
  statusCode: number;
  concurrency: number;
  errorCount: number;
  latencies: number[];
};

/** Deterministic latencies around a target p95 so the grid is reproducible. */
function spread(n: number, p95: number): number[] {
  return Array.from({ length: n }, (_, i) =>
    Math.round(p95 * (0.5 + (0.5 * (i + 1)) / n)),
  );
}

function buildScenarios(): Scenario[] {
  const out: Scenario[] = [];
  // Healthy endpoints across a latency range, single probe and concurrent.
  for (const p95 of [80, 350, 700, 1100, 1600, 3000]) {
    for (const concurrency of [1, 10]) {
      out.push({
        name: `200 OK · p95≈${p95}ms · N=${concurrency}`,
        statusCode: 200,
        concurrency,
        errorCount: 0,
        latencies: spread(concurrency, p95),
      });
    }
  }
  // Failing endpoints: status × error rate × latency.
  for (const statusCode of [404, 429, 500, 502, 503, 408]) {
    for (const errorCount of [1, 3, 6]) {
      for (const p95 of [200, 1500]) {
        out.push({
          name: `${statusCode} · ${errorCount * 10}% errors · p95≈${p95}ms · N=10`,
          statusCode,
          concurrency: 10,
          errorCount,
          latencies: spread(10, p95),
        });
      }
    }
  }
  return out;
}

async function main() {
  const config = resolveLLMConfig();
  if (!config) {
    console.error("No GROQ_API_KEY or OPENAI_API_KEY — nothing to compare against.");
    process.exit(1);
  }
  const MODEL = config.modelId;

  const scenarios = buildScenarios();
  const rows: Array<{
    scenario: string;
    rules: string;
    llm: string | null;
    error?: string;
  }> = [];

  // Small pool so we stay polite with rate limits.
  // Groq's free tier allows 8k tokens/min (~900 per call), so go one at a time and pace.
  const POOL = config.provider === "groq" ? 1 : 4;
  const PAUSE_MS = config.provider === "groq" ? 7000 : 0;
  let cursor = 0;
  async function worker() {
    while (cursor < scenarios.length) {
      const s = scenarios[cursor++]!;
      const method: HttpMethod = "GET";
      const metrics = computeLoadMetrics(
        s.latencies,
        s.errorCount,
        s.concurrency,
        method,
      );
      const rules = deriveRiskLevel(
        s.errorCount > 0,
        s.statusCode,
        metrics.avgMs,
        metrics.errorRatePercent,
      );
      const prompt = buildProbeAnalysisPrompt({
        endpoint: "https://api.example.com/v1/orders",
        method,
        concurrency: s.concurrency,
        loadMetrics: metrics,
        statusCode: s.statusCode,
        historicalAvgLatency: metrics.avgMs,
        contentType: "application/json",
        snippet: s.statusCode === 200 ? '{"ok":true}' : '{"error":"upstream"}',
      });
      try {
        const { object } = await generateObject({
          model: languageModel(config!),
          providerOptions,
          schema: probeAnalysisSchema,
          prompt,
          temperature: 0,
          maxRetries: 6, // free tiers rate-limit; the SDK honours retry-after
        });
        rows.push({ scenario: s.name, rules, llm: object.riskLevel });
      } catch (err) {
        rows.push({
          scenario: s.name,
          rules,
          llm: null,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      process.stdout.write(".");
      await new Promise((r) => setTimeout(r, PAUSE_MS));
    }
  }
  await Promise.all(Array.from({ length: POOL }, worker));
  process.stdout.write("\n");

  rows.sort((a, b) => a.scenario.localeCompare(b.scenario));
  const report = computeAgreement(rows);
  const failed = rows.filter((r) => r.llm === null).length;
  if (report.n === 0) {
    console.error(
      `All ${rows.length} LLM calls failed; not writing a report. First error: ${rows[0]?.error ?? "unknown"}`,
    );
    process.exit(1);
  }

  const outDir = path.join(process.cwd(), "docs", "eval");
  mkdirSync(outDir, { recursive: true });
  const generatedAt = new Date().toISOString();
  writeFileSync(
    path.join(outDir, "risk-agreement.json"),
    JSON.stringify({ generatedAt, model: MODEL, report, rows }, null, 2) + "\n",
  );

  const header = `| rules \\ LLM | ${RISK_LEVELS.join(" | ")} |\n|---|${RISK_LEVELS.map(() => "---").join("|")}|`;
  const matrix = report.confusion
    .map((row, i) => `| **${RISK_LEVELS[i]}** | ${row.join(" | ")} |`)
    .join("\n");
  const disagreements = rows
    .filter((r) => r.llm && r.llm !== r.rules)
    .map((r) => `| ${r.scenario} | ${r.rules} | ${r.llm} |`)
    .join("\n");

  const md = `# LLM vs rules: risk-level agreement

_Generated ${generatedAt} by \`npm run eval:risk\` · ${config.provider} \`${MODEL}\` · temperature 0._

**What this measures:** how often the LLM's \`riskLevel\` matches the
deterministic rules (\`deriveRiskLevel\` in \`lib/simulator.ts\`) when both see
the same probe metrics. It is **agreement between two raters, not accuracy**:
the ${rows.length} scenarios are synthetic and neither side is ground truth.

| Metric | Value |
|---|---|
| Scenarios compared | ${report.n}${failed ? ` (${failed} LLM call(s) failed, excluded)` : ""} |
| Exact agreement | **${report.agreementPercent}%** |
| Cohen's kappa | **${report.cohensKappa}** (${describeKappa(report.cohensKappa)}) |
| Within one severity level | ${report.withinOnePercent}% |
| LLM harsher than rules | ${report.llmMoreSevere} |
| LLM softer than rules | ${report.llmLessSevere} |

## Confusion matrix (rows = rules, columns = LLM)

${header}
${matrix}

## Where they disagree

| Scenario | Rules | LLM |
|---|---|---|
${disagreements || "| — | — | — |"}

## How to read this

- Kappa corrects for chance agreement, which matters because a few classes
  dominate the grid.
- Disagreements are where a human should look: either a rule threshold is
  too blunt, or the LLM is reacting to context (status code semantics, tail
  latency) the rules ignore.
- Re-run after changing the prompt or the thresholds; the scenario grid is
  fixed so results are comparable across runs.
`;
  writeFileSync(path.join(outDir, "risk-agreement.md"), md);

  console.log(
    `n=${report.n} agreement=${report.agreementPercent}% kappa=${report.cohensKappa} (${describeKappa(report.cohensKappa)}) failed=${failed}`,
  );
}

void main();
