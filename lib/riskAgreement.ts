/**
 * LLM-vs-rules agreement for risk levels.
 *
 * Neither side is ground truth: the rules are hand-written thresholds and the
 * LLM is a model's opinion. So we report *agreement* (raw % and Cohen's kappa),
 * never "accuracy". Kappa corrects for agreement you would get by chance when
 * one class (usually LOW) dominates.
 */

export const RISK_LEVELS = ["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;
export type Risk = (typeof RISK_LEVELS)[number];

export type RiskPair = { llm: string | null; rules: string | null };

export type AgreementReport = {
  /** Pairs where both sides produced a valid level. */
  n: number;
  agreements: number;
  /** Raw agreement, 0–100 with one decimal; null when n = 0. */
  agreementPercent: number | null;
  /** Cohen's kappa rounded to 3 decimals; null when undefined (n = 0 or one class only on both sides). */
  cohensKappa: number | null;
  /** Agreement within one severity step (e.g. MEDIUM vs HIGH counts). */
  withinOnePercent: number | null;
  /** LLM rated more severe than the rules. */
  llmMoreSevere: number;
  /** LLM rated less severe than the rules. */
  llmLessSevere: number;
  /** matrix[rulesIndex][llmIndex] counts, indices follow RISK_LEVELS. */
  confusion: number[][];
};

function toIndex(level: string | null): number {
  if (!level) return -1;
  return (RISK_LEVELS as readonly string[]).indexOf(level.toUpperCase());
}

function round(value: number, digits: number) {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

export function computeAgreement(pairs: RiskPair[]): AgreementReport {
  const k = RISK_LEVELS.length;
  const confusion = Array.from({ length: k }, () => Array(k).fill(0) as number[]);
  let n = 0;
  let agreements = 0;
  let withinOne = 0;
  let llmMoreSevere = 0;
  let llmLessSevere = 0;

  for (const pair of pairs) {
    const r = toIndex(pair.rules);
    const l = toIndex(pair.llm);
    if (r < 0 || l < 0) continue;
    n += 1;
    const row = confusion[r]!;
    row[l] = (row[l] ?? 0) + 1;
    if (r === l) agreements += 1;
    if (Math.abs(r - l) <= 1) withinOne += 1;
    if (l > r) llmMoreSevere += 1;
    if (l < r) llmLessSevere += 1;
  }

  if (n === 0) {
    return {
      n,
      agreements,
      agreementPercent: null,
      cohensKappa: null,
      withinOnePercent: null,
      llmMoreSevere,
      llmLessSevere,
      confusion,
    };
  }

  const observed = agreements / n;
  let expected = 0;
  for (let i = 0; i < k; i++) {
    const rowTotal = confusion[i]!.reduce((a, b) => a + b, 0);
    const colTotal = confusion.reduce((a, row) => a + row[i]!, 0);
    expected += (rowTotal / n) * (colTotal / n);
  }
  const kappa = expected === 1 ? null : (observed - expected) / (1 - expected);

  return {
    n,
    agreements,
    agreementPercent: round(observed * 100, 1),
    cohensKappa: kappa === null ? null : round(kappa, 3),
    withinOnePercent: round((withinOne / n) * 100, 1),
    llmMoreSevere,
    llmLessSevere,
    confusion,
  };
}

/** Landis & Koch bands — a plain-English label for kappa. */
export function describeKappa(kappa: number | null): string {
  if (kappa === null) return "not enough variety to compute";
  if (kappa < 0) return "worse than chance";
  if (kappa < 0.21) return "slight";
  if (kappa < 0.41) return "fair";
  if (kappa < 0.61) return "moderate";
  if (kappa < 0.81) return "substantial";
  return "almost perfect";
}
