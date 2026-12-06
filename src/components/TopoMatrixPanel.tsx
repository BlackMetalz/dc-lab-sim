/**
 * The `nvidia-smi topo -m` matrix, derived from the interconnect graph.
 *
 * Shown beside the diagram so the picture and the command output can be read
 * against each other: every cell here is the classification of a real route
 * through the graph, not a fixed string.
 */

import React from "react";
import { Terminal } from "lucide-react";
import {
  buildTopoMatrix,
  explainTopoCode,
  type DGXInternalTopology,
  type TopoCode,
} from "@/data/dgxInternals";

export interface TopoMatrixPanelProps {
  topology: DGXInternalTopology;
  /** Called when a cell is picked, to trace that pair on the diagram. */
  onTrace?: (fromId: string, toId: string) => void;
}

const codeColor = (code: TopoCode): string => {
  if (code === "X") return "text-gray-600";
  if (code.startsWith("NV")) return "text-nvidia-green";
  if (code === "PXB" || code === "PIX") return "text-cyan-400";
  if (code === "PHB" || code === "NODE") return "text-yellow-500";
  return "text-orange-400";
};

export const TopoMatrixPanel: React.FC<TopoMatrixPanelProps> = ({
  topology,
  onTrace,
}) => {
  const matrix = buildTopoMatrix(topology);
  const columns = [...matrix.gpus, ...matrix.adapters];

  return (
    <div className="bg-nvidia-black border border-gray-800 rounded-lg overflow-hidden">
      <div className="flex items-center gap-2 px-4 py-2.5 border-b border-gray-800">
        <Terminal className="w-4 h-4 text-nvidia-green" />
        <h3 className="text-sm font-semibold text-white">nvidia-smi topo -m</h3>
        <span className="text-[11px] text-gray-500">
          derived from the graph above
        </span>
      </div>

      <div className="overflow-x-auto">
        <table className="text-[11px] font-mono w-full">
          <caption className="sr-only">
            Connection matrix between GPUs and network adapters
          </caption>
          <thead>
            <tr className="text-gray-500">
              <th scope="col" className="text-left px-3 py-2 font-normal" />
              {columns.map((c) => (
                <th
                  key={c.id}
                  scope="col"
                  className="px-2 py-2 font-normal whitespace-nowrap"
                >
                  {c.kind === "gpu" ? c.id.replace("gpu", "GPU") : c.deviceName}
                </th>
              ))}
              <th scope="col" className="px-3 py-2 font-normal text-left">
                CPU Affinity
              </th>
              <th scope="col" className="px-2 py-2 font-normal">
                NUMA
              </th>
            </tr>
          </thead>
          <tbody>
            {matrix.rows.map((row) => (
              <tr key={row.gpu.id} className="border-t border-gray-900">
                <th
                  scope="row"
                  className="text-left px-3 py-1.5 text-gray-300 font-normal whitespace-nowrap"
                >
                  {row.gpu.id.replace("gpu", "GPU")}
                </th>
                {row.cells.map((cell, i) => (
                  <td key={columns[i].id} className="px-2 py-1.5 text-center">
                    <button
                      type="button"
                      onClick={() => onTrace?.(row.gpu.id, columns[i].id)}
                      title={`${row.gpu.label} to ${columns[i].label}: ${explainTopoCode(cell)}`}
                      className={`${codeColor(cell)} hover:underline disabled:no-underline`}
                      disabled={cell === "X"}
                    >
                      {cell}
                    </button>
                  </td>
                ))}
                <td className="px-3 py-1.5 text-gray-400 whitespace-nowrap">
                  {row.cpuAffinity}
                </td>
                <td className="px-2 py-1.5 text-center text-gray-400">
                  {row.numaNode}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="px-4 py-2 text-[11px] text-gray-500 border-t border-gray-800">
        Click any code to trace that route on the diagram.
      </p>
    </div>
  );
};
