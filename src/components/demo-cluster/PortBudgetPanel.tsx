/**
 * What each switch has left, and what it is oversubscribed by.
 *
 * This is the table a drawing cannot be costed without. Oversubscription is
 * shown as a ratio rather than a decimal because that is how it gets argued
 * about, and free ports are shown because that is the number somebody asks
 * for the first time the cluster grows.
 */

import React from "react";
import { DEMO_CLUSTER, type DemoFabricId } from "@/data/demoCluster";
import { portBudget } from "@/utils/demoClusterAnalysis";
import { formatRatio } from "@/utils/demoClusterPresentation";

interface Props {
  fabric: DemoFabricId;
  onSelect?: (deviceId: string) => void;
  selectedId?: string | null;
}

export const PortBudgetPanel: React.FC<Props> = ({
  fabric,
  onSelect,
  selectedId,
}) => {
  const switches = DEMO_CLUSTER.devices.filter(
    (d) => d.kind === "switch" && d.fabrics.includes(fabric),
  );

  return (
    <div data-testid="port-budget-panel">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-gray-500 border-b border-gray-800">
            <th className="text-left font-normal py-1.5">Switch</th>
            <th className="text-right font-normal">Down</th>
            <th className="text-right font-normal">Up</th>
            <th className="text-right font-normal">Ports</th>
            <th className="text-right font-normal">Free</th>
            <th className="text-right font-normal pr-1">Down : up</th>
          </tr>
        </thead>
        <tbody>
          {switches.map((sw) => {
            const b = portBudget(sw.id);
            if (!b) return null;
            const tight = (b.free ?? 99) <= 4;
            return (
              <tr
                key={sw.id}
                onClick={() => onSelect?.(sw.id)}
                className={`border-b border-gray-900 cursor-pointer hover:bg-gray-800/60 ${
                  selectedId === sw.id ? "bg-gray-800" : ""
                }`}
              >
                <td className="py-1.5 text-gray-200">
                  {sw.label}
                  <span className="text-gray-600 ml-2">{sw.model}</span>
                </td>
                <td className="text-right text-gray-400">{b.down || "–"}</td>
                <td className="text-right text-gray-400">{b.up || "–"}</td>
                <td className="text-right text-gray-300">
                  {b.portsUsed}/{b.chassisPorts}
                </td>
                <td
                  className={`text-right ${tight ? "text-yellow-500" : "text-gray-400"}`}
                >
                  {b.free}
                </td>
                <td className="text-right pr-1 text-gray-300">
                  {b.oversubscription === undefined
                    ? "–"
                    : formatRatio(b.oversubscription)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="text-[11px] text-gray-500 mt-3 leading-relaxed">
        Ports are chassis ports, not links. A breakout puts four 100G links on
        one 800G port, so a budget counted in links overstates what the switch
        is using. A switch with no uplink row is a single-tier fabric: there is
        nothing above it to be oversubscribed against.
      </p>
    </div>
  );
};
