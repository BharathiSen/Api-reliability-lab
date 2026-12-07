# LLM vs rules: risk-level agreement

_Generated 2026-12-07T14:29:49.518Z by `npm run eval:risk` · groq `openai/gpt-oss-120b` · temperature 0._

**What this measures:** how often the LLM's `riskLevel` matches the
deterministic rules (`deriveRiskLevel` in `lib/simulator.ts`) when both see
the same probe metrics. It is **agreement between two raters, not accuracy**:
the 48 scenarios are synthetic and neither side is ground truth.

| Metric | Value |
|---|---|
| Scenarios compared | 48 |
| Exact agreement | **31.3%** |
| Cohen's kappa | **0.125** (slight) |
| Within one severity level | 100% |
| LLM harsher than rules | 2 |
| LLM softer than rules | 31 |

## Confusion matrix (rows = rules, columns = LLM)

| rules \ LLM | LOW | MEDIUM | HIGH | CRITICAL |
|---|---|---|---|---|
| **LOW** | 4 | 1 | 0 | 0 |
| **MEDIUM** | 0 | 2 | 1 | 0 |
| **HIGH** | 0 | 3 | 9 | 0 |
| **CRITICAL** | 0 | 0 | 28 | 0 |

## Where they disagree

| Scenario | Rules | LLM |
|---|---|---|
| 200 OK · p95≈1100ms · N=10 | MEDIUM | HIGH |
| 200 OK · p95≈1600ms · N=1 | HIGH | MEDIUM |
| 200 OK · p95≈1600ms · N=10 | HIGH | MEDIUM |
| 200 OK · p95≈3000ms · N=10 | HIGH | MEDIUM |
| 200 OK · p95≈700ms · N=10 | LOW | MEDIUM |
| 404 · 60% errors · p95≈1500ms · N=10 | CRITICAL | HIGH |
| 404 · 60% errors · p95≈200ms · N=10 | CRITICAL | HIGH |
| 408 · 10% errors · p95≈1500ms · N=10 | CRITICAL | HIGH |
| 408 · 10% errors · p95≈200ms · N=10 | CRITICAL | HIGH |
| 408 · 30% errors · p95≈1500ms · N=10 | CRITICAL | HIGH |
| 408 · 30% errors · p95≈200ms · N=10 | CRITICAL | HIGH |
| 408 · 60% errors · p95≈1500ms · N=10 | CRITICAL | HIGH |
| 408 · 60% errors · p95≈200ms · N=10 | CRITICAL | HIGH |
| 429 · 60% errors · p95≈1500ms · N=10 | CRITICAL | HIGH |
| 429 · 60% errors · p95≈200ms · N=10 | CRITICAL | HIGH |
| 500 · 10% errors · p95≈1500ms · N=10 | CRITICAL | HIGH |
| 500 · 10% errors · p95≈200ms · N=10 | CRITICAL | HIGH |
| 500 · 30% errors · p95≈1500ms · N=10 | CRITICAL | HIGH |
| 500 · 30% errors · p95≈200ms · N=10 | CRITICAL | HIGH |
| 500 · 60% errors · p95≈1500ms · N=10 | CRITICAL | HIGH |
| 500 · 60% errors · p95≈200ms · N=10 | CRITICAL | HIGH |
| 502 · 10% errors · p95≈1500ms · N=10 | CRITICAL | HIGH |
| 502 · 10% errors · p95≈200ms · N=10 | CRITICAL | HIGH |
| 502 · 30% errors · p95≈1500ms · N=10 | CRITICAL | HIGH |
| 502 · 30% errors · p95≈200ms · N=10 | CRITICAL | HIGH |
| 502 · 60% errors · p95≈1500ms · N=10 | CRITICAL | HIGH |
| 502 · 60% errors · p95≈200ms · N=10 | CRITICAL | HIGH |
| 503 · 10% errors · p95≈1500ms · N=10 | CRITICAL | HIGH |
| 503 · 10% errors · p95≈200ms · N=10 | CRITICAL | HIGH |
| 503 · 30% errors · p95≈1500ms · N=10 | CRITICAL | HIGH |
| 503 · 30% errors · p95≈200ms · N=10 | CRITICAL | HIGH |
| 503 · 60% errors · p95≈1500ms · N=10 | CRITICAL | HIGH |
| 503 · 60% errors · p95≈200ms · N=10 | CRITICAL | HIGH |

## How to read this

- Kappa corrects for chance agreement, which matters because a few classes
  dominate the grid.
- Disagreements are where a human should look: either a rule threshold is
  too blunt, or the LLM is reacting to context (status code semantics, tail
  latency) the rules ignore.
- Re-run after changing the prompt or the thresholds; the scenario grid is
  fixed so results are comparable across runs.
