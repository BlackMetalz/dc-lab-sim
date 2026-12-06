/**
 * Topology tab.
 *
 * Two scopes over the same question -- what is this wired to:
 * `NodeInternalsView` cuts one DGX chassis open, `ClusterFabricView` draws
 * what sits between chassis. They are separate graphs, so they are separate
 * views rather than one diagram that zooms.
 */

import React, { useState } from "react";
import { CircuitBoard, Network } from "lucide-react";
import { NodeInternalsView } from "./NodeInternalsView";
import { ClusterFabricView } from "./ClusterFabricView";

type Scope = "node" | "cluster";

const SCOPES: Array<{
  id: Scope;
  label: string;
  hint: string;
  Icon: typeof CircuitBoard;
}> = [
  {
    id: "node",
    label: "Inside a node",
    hint: "GPUs, PCIe switches, NICs, NVSwitch",
    Icon: CircuitBoard,
  },
  {
    id: "cluster",
    label: "Across the cluster",
    hint: "Leaf/spine, storage, BCM, in-band and out-of-band",
    Icon: Network,
  },
];

export const TopologyView: React.FC = () => {
  const [scope, setScope] = useState<Scope>("node");

  return (
    <div className="flex-1 overflow-auto p-4 md:p-6">
      <div className="max-w-[1500px] mx-auto mb-4">
        <div
          className="inline-flex rounded-lg border border-gray-700 overflow-hidden"
          role="tablist"
          aria-label="Topology scope"
        >
          {SCOPES.map(({ id, label, hint, Icon }) => (
            <button
              key={id}
              role="tab"
              aria-selected={scope === id}
              onClick={() => setScope(id)}
              className={`flex items-center gap-2 px-4 py-2 text-sm transition-colors ${
                scope === id
                  ? "bg-gray-800 text-white"
                  : "bg-gray-950 text-gray-500 hover:text-gray-300"
              }`}
            >
              <Icon className="w-4 h-4" />
              <span className="font-medium">{label}</span>
              <span className="hidden md:inline text-[11px] text-gray-500">
                {hint}
              </span>
            </button>
          ))}
        </div>
      </div>

      {scope === "node" ? <NodeInternalsView /> : <ClusterFabricView />}
    </div>
  );
};
