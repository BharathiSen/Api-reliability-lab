"use client";

import { useCallback, useEffect, useState } from "react";
import { Clock, Loader2, Pause, Play, Plus, Trash2 } from "lucide-react";
import { toast } from "react-hot-toast";
import type { HttpMethod } from "./types";

type MonitorRow = {
  id: string;
  endpoint: string;
  method: string;
  concurrency: number;
  intervalMinutes: number;
  enabled: boolean;
  nextRunAt: string;
  lastRunAt: string | null;
  lastStatus: string | null;
  consecutiveFailures: number;
  uptime7d: {
    runs: number;
    uptimePercent: number | null;
    p95LatencyMs: number | null;
  };
  trend: Array<{ t: string; latency: number; ok: boolean }>;
};

const INTERVAL_LABELS: Record<number, string> = {
  15: "15 min",
  60: "1 hour",
  360: "6 hours",
  1440: "24 hours",
};

function relative(iso: string | null): string {
  if (!iso) return "never";
  const diff = new Date(iso).getTime() - Date.now();
  const mins = Math.round(Math.abs(diff) / 60_000);
  const text =
    mins < 1 ? "now" : mins < 60 ? `${mins}m` : `${Math.round(mins / 60)}h`;
  if (text === "now") return text;
  return diff >= 0 ? `in ${text}` : `${text} ago`;
}

/** Tiny inline latency sparkline; red dots mark failed runs. */
function Sparkline({ points }: { points: MonitorRow["trend"] }) {
  if (points.length < 2) {
    return <span className="text-[10px] text-[#9AA6C4]">collecting…</span>;
  }
  const w = 120;
  const h = 28;
  const max = Math.max(...points.map((p) => p.latency), 1);
  const xy = points.map((p, i) => [
    (i / (points.length - 1)) * w,
    h - 2 - (p.latency / max) * (h - 4),
  ]);
  return (
    <svg width={w} height={h} aria-label="latency trend">
      <polyline
        fill="none"
        stroke="#00C8FF"
        strokeWidth="1.5"
        points={xy.map(([x, y]) => `${x},${y}`).join(" ")}
      />
      {points.map((p, i) =>
        p.ok ? null : (
          <circle key={i} cx={xy[i]![0]} cy={xy[i]![1]} r="2.5" fill="#ff7070" />
        ),
      )}
    </svg>
  );
}

export function MonitorsPanel({
  projectId,
  endpoint,
  method,
}: {
  projectId: string;
  endpoint: string;
  method: HttpMethod;
}) {
  const [monitors, setMonitors] = useState<MonitorRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [intervalMinutes, setIntervalMinutes] = useState(60);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/monitors?projectId=${encodeURIComponent(projectId)}`);
      if (res.ok) setMonitors((await res.json()) as MonitorRow[]);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);

  const create = async () => {
    setCreating(true);
    try {
      const res = await fetch("/api/monitors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, endpoint, method, intervalMinutes }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        toast.error(data.error ?? "Could not create monitor");
        return;
      }
      toast.success("Monitor scheduled — first check on the next tick");
      await load();
    } finally {
      setCreating(false);
    }
  };

  const toggle = async (m: MonitorRow) => {
    const res = await fetch("/api/monitors", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: m.id, enabled: !m.enabled }),
    });
    if (res.ok) await load();
    else toast.error("Could not update monitor");
  };

  const remove = async (m: MonitorRow) => {
    const res = await fetch(`/api/monitors?id=${encodeURIComponent(m.id)}`, {
      method: "DELETE",
    });
    if (res.ok) {
      setMonitors((prev) => prev.filter((x) => x.id !== m.id));
      toast.success("Monitor removed (past runs stay in history)");
    } else toast.error("Could not delete monitor");
  };

  return (
    <div className="ds-card p-6">
      <div className="flex items-center gap-2 mb-1">
        <Clock className="w-4 h-4 text-[#00C8FF]" />
        <h3 className="font-bold text-white text-sm uppercase tracking-widest">
          Scheduled Monitors
        </h3>
      </div>
      <p className="text-xs text-[#9AA6C4] mb-4">
        Re-probe an endpoint on a schedule and track uptime and p95 over 7 days.
        Failing monitors back off to half frequency after 3 straight failures.
      </p>

      <div className="flex flex-wrap items-center gap-2 mb-5">
        <span className="text-xs font-mono text-white/80 truncate max-w-[260px]" title={endpoint}>
          {method} {endpoint}
        </span>
        <select
          className="ds-input !w-auto !py-1.5 text-xs"
          value={intervalMinutes}
          onChange={(e) => setIntervalMinutes(Number(e.target.value))}
          aria-label="Check interval"
        >
          {Object.entries(INTERVAL_LABELS).map(([v, label]) => (
            <option key={v} value={v}>
              every {label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="ds-btn-primary !py-1.5 !px-3 text-xs flex items-center gap-1"
          onClick={create}
          disabled={creating || !endpoint}
        >
          {creating ? <Loader2 className="w-3 h-3 animate-spin" /> : <Plus className="w-3 h-3" />}
          Monitor this endpoint
        </button>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-xs text-[#9AA6C4]">
          <Loader2 className="w-3 h-3 animate-spin" /> Loading monitors…
        </div>
      ) : monitors.length === 0 ? (
        <p className="text-xs text-[#9AA6C4]">No monitors yet for this project.</p>
      ) : (
        <div className="space-y-2">
          {monitors.map((m) => (
            <div
              key={m.id}
              className="grid grid-cols-12 items-center gap-3 bg-black/30 p-3 rounded-lg border border-white/5"
            >
              <div className="col-span-12 md:col-span-4 min-w-0">
                <p className="text-xs font-mono text-white truncate" title={m.endpoint}>
                  {m.method} {m.endpoint}
                </p>
                <p className="text-[10px] text-[#9AA6C4]">
                  every {INTERVAL_LABELS[m.intervalMinutes] ?? `${m.intervalMinutes}m`} ·{" "}
                  {m.enabled ? `next ${relative(m.nextRunAt)}` : "paused"}
                  {m.consecutiveFailures >= 3 ? " · backing off" : ""}
                </p>
              </div>
              <div className="col-span-4 md:col-span-2">
                <p className="text-[10px] uppercase text-[#9AA6C4]">Uptime 7d</p>
                <p
                  className="font-mono text-sm"
                  style={{
                    color:
                      m.uptime7d.uptimePercent === null
                        ? "#9AA6C4"
                        : m.uptime7d.uptimePercent >= 99
                          ? "#00C8FF"
                          : "#ff7070",
                  }}
                >
                  {m.uptime7d.uptimePercent === null ? "—" : `${m.uptime7d.uptimePercent}%`}
                </p>
              </div>
              <div className="col-span-4 md:col-span-2">
                <p className="text-[10px] uppercase text-[#9AA6C4]">p95 · runs</p>
                <p className="font-mono text-sm text-white">
                  {m.uptime7d.p95LatencyMs ?? "—"}
                  <span className="text-white/40 text-xs">ms · {m.uptime7d.runs}</span>
                </p>
              </div>
              <div className="col-span-4 md:col-span-2">
                <Sparkline points={m.trend} />
              </div>
              <div className="col-span-12 md:col-span-2 flex justify-end gap-1">
                <button
                  type="button"
                  className="ds-btn-ghost !p-1.5"
                  onClick={() => toggle(m)}
                  aria-label={m.enabled ? "Pause monitor" : "Resume monitor"}
                  title={m.enabled ? "Pause" : "Resume"}
                >
                  {m.enabled ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                </button>
                <button
                  type="button"
                  className="ds-btn-ghost !p-1.5"
                  onClick={() => remove(m)}
                  aria-label="Delete monitor"
                  title="Delete"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
