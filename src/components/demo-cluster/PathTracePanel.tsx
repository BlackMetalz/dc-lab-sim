/**
 * Pick two machines and see what the packet actually crosses.
 *
 * The bottleneck marker is the part worth having. A path drawn as five equal
 * boxes hides the fact that one of those hops is 200G and the rest are
 * thousands, and that hop is the answer to most "why is this slow" questions.
 */

import React, { useMemo, useState } from "react";
import { ArrowRight, AlertTriangle } from "lucide-react";
import { DEMO_CLUSTER } from "@/data/demoCluster";
import {
  SUGGESTED_TRACES,
  tracePath,
  deviceById,
} from "@/utils/demoClusterAnalysis";
import { FABRIC_COLOR, PATH_COLOR } from "@/utils/demoClusterPresentation";

interface Props {
  onPathChange?: (deviceIds: string[]) => void;
  /** Endpoints chosen elsewhere, e.g. by clicking two boxes in the diagram. */
  request?: { from: string; to: string } | null;
}

const SELECT_CLASS =
  "bg-gray-900 border border-gray-700 rounded px-2 py-1 text-xs text-gray-200 focus:outline-none focus:border-nvidia-green";

export const PathTracePanel: React.FC<Props> = ({ onPathChange, request }) => {
  const [from, setFrom] = useState(SUGGESTED_TRACES[0].from);
  const [to, setTo] = useState(SUGGESTED_TRACES[0].to);

  React.useEffect(() => {
    if (!request) return;
    setFrom(request.from);
    setTo(request.to);
  }, [request]);

  const endpoints = useMemo(
    () =>
      DEMO_CLUSTER.devices
        .filter((d) => d.kind !== "switch" && d.kind !== "pdu")
        .sort((a, b) => a.label.localeCompare(b.label)),
    [],
  );

  const path = useMemo(() => tracePath(from, to), [from, to]);

  React.useEffect(() => {
    if (!path) {
      onPathChange?.([]);
      return;
    }
    onPathChange?.([path.hops[0].from, ...path.hops.map((h) => h.to)]);
  }, [path, onPathChange]);

  const chosen = SUGGESTED_TRACES.find((t) => t.from === from && t.to === to);

  return (
    <div data-testid="path-trace-panel" className="space-y-3">
      <div className="flex flex-wrap gap-2 items-center">
        <select
          className={SELECT_CLASS}
          value={from}
          aria-label="Trace from"
          onChange={(e) => setFrom(e.target.value)}
        >
          {endpoints.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </select>
        <ArrowRight className="w-3 h-3 text-gray-600" />
        <select
          className={SELECT_CLASS}
          value={to}
          aria-label="Trace to"
          onChange={(e) => setTo(e.target.value)}
        >
          {endpoints.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {SUGGESTED_TRACES.map((t) => (
          <button
            key={t.label}
            onClick={() => {
              setFrom(t.from);
              setTo(t.to);
            }}
            className={`text-[10px] px-2 py-1 rounded border transition-colors ${
              t.from === from && t.to === to
                ? "border-nvidia-green text-nvidia-green"
                : "border-gray-700 text-gray-500 hover:text-gray-300"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {!path && (
        <p className="text-xs text-gray-500">
          No forwarding path between these two. The out-of-band network is a
          routing domain of its own and is not walked unless it is the fabric on
          screen, so a BMC is not reachable from a login node here &mdash; which
          is the policy, not a gap in the model.
        </p>
      )}

      {path && (
        <>
          <ol className="space-y-1">
            {path.hops.map((hop, i) => {
              const isBottleneck = i === path.bottleneckIndex;
              const device = deviceById(hop.to);
              return (
                <li
                  key={hop.bundleId}
                  className="flex items-center gap-2 text-xs"
                >
                  <span className="text-gray-600 w-4 tabular-nums">
                    {i + 1}
                  </span>
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ background: FABRIC_COLOR[hop.fabric] }}
                  />
                  <span className="text-gray-400 truncate">{hop.from}</span>
                  <ArrowRight className="w-3 h-3 text-gray-700 shrink-0" />
                  <span className="text-gray-200 truncate">
                    {device?.label ?? hop.to}
                  </span>
                  <span
                    className="ml-auto tabular-nums shrink-0"
                    style={{
                      color: isBottleneck ? PATH_COLOR : "#6b7280",
                    }}
                  >
                    {hop.linkCount}x {hop.rateGbs}G
                    {hop.rail !== undefined ? ` · rail ${hop.rail}` : ""}
                  </span>
                </li>
              );
            })}
          </ol>

          {path.bottleneckIndex !== undefined && (
            <p className="text-[11px] text-yellow-600/90 flex gap-1.5">
              <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" />
              <span>
                Narrowest hop is {path.hops[path.bottleneckIndex].linkCount}x{" "}
                {path.hops[path.bottleneckIndex].rateGbs}G into{" "}
                {path.hops[path.bottleneckIndex].to}. Everything else on this
                path is wider, so that is the figure to plan against.
              </span>
            </p>
          )}

          {chosen && (
            <p className="text-[11px] text-gray-500 leading-relaxed">
              {chosen.why}
            </p>
          )}
        </>
      )}
    </div>
  );
};
