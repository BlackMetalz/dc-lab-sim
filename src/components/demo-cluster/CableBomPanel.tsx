/**
 * Transceivers and cables, counted from the same bundles the diagram draws.
 *
 * Two transceivers per link and one cable: the asymmetry is the whole reason
 * this is computed rather than typed, because counting them the same way is
 * the standard route to an order that is half an order short.
 */

import React from "react";
import { cableBom } from "@/utils/demoClusterAnalysis";
import { FABRIC_COLOR } from "@/utils/demoClusterPresentation";
import { DEMO_CLUSTER } from "@/data/demoCluster";

export const CableBomPanel: React.FC = () => {
  const rows = cableBom();
  const totalLinks = DEMO_CLUSTER.bundles.reduce((n, b) => n + b.linkCount, 0);

  return (
    <div data-testid="cable-bom-panel">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-gray-500 border-b border-gray-800">
            <th className="text-right font-normal py-1.5 w-16">Qty</th>
            <th className="text-left font-normal pl-3">Part</th>
            <th className="text-left font-normal w-28">On</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={`${row.kind}-${row.part}`}
              className="border-b border-gray-900"
            >
              <td className="text-right py-1.5 text-gray-200 tabular-nums">
                {row.count}
              </td>
              <td className="pl-3 text-gray-300">
                {row.part}
                <span className="text-gray-600 ml-2">{row.kind}</span>
              </td>
              <td>
                <span className="flex gap-1">
                  {row.fabrics.map((f) => (
                    <span
                      key={f}
                      title={f}
                      className="inline-block w-2 h-2 rounded-sm mt-1"
                      style={{ background: FABRIC_COLOR[f] }}
                    />
                  ))}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-[11px] text-gray-500 mt-3 leading-relaxed">
        {totalLinks} physical links in total. Parts are described rather than
        ordered: the reference architecture&apos;s part numbers belong to its
        own cable lengths and cage mix, so the order code has to come from the
        vendor configuration for this floor plan.
      </p>
    </div>
  );
};
