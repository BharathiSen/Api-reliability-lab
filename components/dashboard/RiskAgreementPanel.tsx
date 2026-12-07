"use client";

import { useEffect, useState } from "react";
import { Scale } from "lucide-react";

type Report = {
  n: number;
  agreementPercent: number | null;
  cohensKappa: number | null;
  kappaLabel: string;
  withinOnePercent: number | null;
  llmMoreSevere: number;
  llmLessSevere: number;
  confusion: number[][];
};

const LEVELS = ["LOW", "MEDIUM", "HIGH", "CRITICAL"];

/**
 * LLM vs rule-based risk level on this project's runs. Shown as agreement,
 * never accuracy: neither rater is ground truth.
 */
export function RiskAgreementPanel({
  projectId,
  refreshKey,
}: {
  projectId: string;
  refreshKey: number;
}) {
  const [report, setReport] = useState<Report | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/eval/risk-agreement?projectId=${encodeURIComponent(projectId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: Report | null) => {
        if (!cancelled) setReport(data);
      })
      .catch(() => {
        if (!cancelled) setReport(null);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, refreshKey]);

  if (!report) return null;

  const max = Math.max(1, ...report.confusion.flat());

  return (
    <div className="ds-card p-6">
      <div className="flex items-center gap-2 mb-1">
        <Scale className="w-4 h-4 text-[#00C8FF]" />
        <h3 className="font-bold text-white text-sm uppercase tracking-widest">
          AI vs Rules Agreement
        </h3>
      </div>
      <p className="text-xs text-[#9AA6C4] mb-4">
        How often the LLM&apos;s risk level matches the deterministic rules on
        the same metrics. This is agreement between two raters, not accuracy —
        there is no ground truth.
      </p>

      {report.n === 0 ? (
        <p className="text-xs text-[#9AA6C4]">
          No LLM-analysed runs yet. Runs only count when a Groq or OpenAI key is
          configured; without one every run uses the rules.
        </p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div className="grid grid-cols-2 gap-3 content-start">
            <Stat label="Agreement" value={`${report.agreementPercent}%`} />
            <Stat
              label="Cohen's κ"
              value={report.cohensKappa === null ? "—" : String(report.cohensKappa)}
              hint={report.kappaLabel}
            />
            <Stat label="Within 1 level" value={`${report.withinOnePercent}%`} />
            <Stat
              label="LLM harsher / softer"
              value={`${report.llmMoreSevere} / ${report.llmLessSevere}`}
              hint={`of ${report.n} runs`}
            />
          </div>
          <div>
            <p className="text-[10px] uppercase text-[#9AA6C4] mb-2">
              Rows: rules · Columns: LLM
            </p>
            <table className="text-[10px] font-mono w-full border-separate border-spacing-0.5">
              <thead>
                <tr>
                  <th />
                  {LEVELS.map((l) => (
                    <th key={l} className="text-[#9AA6C4] font-normal">
                      {l.slice(0, 4)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {report.confusion.map((row, i) => (
                  <tr key={LEVELS[i]}>
                    <th className="text-[#9AA6C4] font-normal text-left pr-1">
                      {LEVELS[i]!.slice(0, 4)}
                    </th>
                    {row.map((count, j) => (
                      <td
                        key={j}
                        className="text-center py-1.5 rounded"
                        style={{
                          color: count ? "#fff" : "rgba(255,255,255,0.25)",
                          background: `rgba(${i === j ? "0,200,255" : "255,112,112"},${
                            count ? 0.12 + 0.5 * (count / max) : 0.03
                          })`,
                        }}
                      >
                        {count}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="bg-black/30 p-3 rounded-lg border border-white/5">
      <p className="text-[10px] uppercase text-[#9AA6C4] font-semibold mb-1">{label}</p>
      <p className="text-white font-mono text-lg">{value}</p>
      {hint ? <p className="text-[10px] text-[#9AA6C4]">{hint}</p> : null}
    </div>
  );
}
