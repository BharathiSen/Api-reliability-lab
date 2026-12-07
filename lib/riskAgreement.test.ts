import { describe, expect, it } from "vitest";
import { computeAgreement, describeKappa } from "./riskAgreement";

describe("computeAgreement", () => {
  it("reports null metrics for an empty set", () => {
    const r = computeAgreement([]);
    expect(r.n).toBe(0);
    expect(r.agreementPercent).toBeNull();
    expect(r.cohensKappa).toBeNull();
  });

  it("skips pairs with a missing or unknown level", () => {
    const r = computeAgreement([
      { llm: "LOW", rules: null },
      { llm: "BANANA", rules: "LOW" },
      { llm: "low", rules: "LOW" },
    ]);
    expect(r.n).toBe(1);
    expect(r.agreementPercent).toBe(100);
  });

  it("gives kappa = 1 for perfect agreement across classes", () => {
    const r = computeAgreement([
      { llm: "LOW", rules: "LOW" },
      { llm: "HIGH", rules: "HIGH" },
      { llm: "CRITICAL", rules: "CRITICAL" },
    ]);
    expect(r.cohensKappa).toBe(1);
  });

  it("matches a hand-computed kappa and tracks severity direction", () => {
    // rules: LOW x5, HIGH x5. llm agrees on 4 LOW + 3 HIGH,
    // says MEDIUM once for a LOW, LOW twice for a HIGH.
    const pairs = [
      ...Array(4).fill({ llm: "LOW", rules: "LOW" }),
      { llm: "MEDIUM", rules: "LOW" },
      ...Array(3).fill({ llm: "HIGH", rules: "HIGH" }),
      ...Array(2).fill({ llm: "LOW", rules: "HIGH" }),
    ];
    const r = computeAgreement(pairs);
    expect(r.n).toBe(10);
    expect(r.agreementPercent).toBe(70);
    // po = 0.7; pe = 0.5*0.6 + 0*0.1 + 0.5*0.3 = 0.45; kappa = 0.25/0.55
    expect(r.cohensKappa).toBe(0.455);
    expect(r.llmMoreSevere).toBe(1);
    expect(r.llmLessSevere).toBe(2);
    expect(r.withinOnePercent).toBe(80);
    expect(r.confusion[0]).toEqual([4, 1, 0, 0]);
    expect(r.confusion[2]).toEqual([2, 0, 3, 0]);
  });

  it("labels kappa bands", () => {
    expect(describeKappa(0.455)).toBe("moderate");
    expect(describeKappa(null)).toMatch(/not enough/);
  });
});
