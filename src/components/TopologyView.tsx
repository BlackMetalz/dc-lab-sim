/**
 * Topology tab.
 *
 * Answers "where does this component physically sit, and what is it wired to"
 * for a single DGX node, from the interconnect graph in `@/data/dgxInternals`.
 */

import React, { useMemo, useState } from "react";
import {
  CircuitBoard,
  Search,
  Info,
  AlertTriangle,
  X,
  Cable,
  Route,
  ArrowRight,
} from "lucide-react";
import { useSimulationStore } from "@/store/simulationStore";
import { DGXInternalsDiagram } from "./DGXInternalsDiagram";
import { TopoMatrixPanel } from "./TopoMatrixPanel";
import {
  getInternalTopology,
  MODELLED_SYSTEMS,
  describePath,
  traceableComponents,
  findComponents,
  pathBetween,
  classifyPath,
  cpuAffinityForSocket,
  pairedAdapterForGpu,
  getNode,
  type InternalEdgeKind,
  type InternalNode,
} from "@/data/dgxInternals";
import { getSystemDisplayName, type SystemType } from "@/data/hardwareSpecs";

const LAYERS: Array<{ id: InternalEdgeKind; label: string; color: string }> = [
  { id: "nvlink", label: "NVLink", color: "#76b900" },
  { id: "pcie", label: "PCIe", color: "#6b7a99" },
  { id: "upi", label: "Inter-socket (UPI)", color: "#e0b020" },
];

const KIND_LABEL: Record<string, string> = {
  "cpu-socket": "CPU socket",
  "pcie-switch": "PCIe switch",
  gpu: "GPU",
  nvswitch: "NVSwitch",
  hca: "Network adapter",
  dpu: "BlueField DPU",
  nvme: "Storage",
  bmc: "BMC",
};

export const TopologyView: React.FC = () => {
  const clusterSystemType = useSimulationStore((s) => s.systemType);

  // This tab is a reference view rather than a live view of the cluster, so it
  // keeps its own architecture selection. It opens on the cluster's own
  // architecture when that one has been mapped, and otherwise on one that has,
  // so the tab is never a dead end.
  const [viewedSystem, setViewedSystem] = useState<SystemType>(() =>
    getInternalTopology(clusterSystemType)
      ? clusterSystemType
      : MODELLED_SYSTEMS[0],
  );

  const topology = useMemo(
    () => getInternalTopology(viewedSystem),
    [viewedSystem],
  );
  const showingOtherSystem = viewedSystem !== clusterSystemType;

  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [layers, setLayers] = useState<InternalEdgeKind[]>([
    "nvlink",
    "pcie",
    "upi",
  ]);
  const [traceFrom, setTraceFrom] = useState("");
  const [traceTo, setTraceTo] = useState("");

  const trace = useMemo(
    () =>
      topology && traceFrom && traceTo && traceFrom !== traceTo
        ? describePath(topology, traceFrom, traceTo)
        : null,
    [topology, traceFrom, traceTo],
  );

  const traceGroups = useMemo(
    () => (topology ? traceableComponents(topology) : []),
    [topology],
  );

  const hits = useMemo(
    () => (topology ? findComponents(topology, query) : []),
    [topology, query],
  );

  const selected = useMemo(
    () =>
      topology && selectedId ? (getNode(topology, selectedId) ?? null) : null,
    [topology, selectedId],
  );

  const connections = useMemo(() => {
    if (!topology || !selected) return [];
    return topology.edges
      .filter((e) => e.from === selected.id || e.to === selected.id)
      .map((e) => {
        const otherId = e.from === selected.id ? e.to : e.from;
        return { edge: e, other: getNode(topology, otherId) };
      })
      .filter(
        (c): c is { edge: (typeof topology.edges)[0]; other: InternalNode } =>
          Boolean(c.other),
      );
  }, [topology, selected]);

  if (!topology) {
    return (
      <div className="flex-1 overflow-auto p-6">
        <div className="max-w-3xl mx-auto bg-gray-900 border border-gray-700 rounded-lg p-8 text-center">
          <CircuitBoard className="w-10 h-10 text-gray-600 mx-auto mb-4" />
          <h2 className="text-lg font-bold text-white mb-2">
            {getSystemDisplayName(viewedSystem)} is not mapped yet
          </h2>
          <p className="text-sm text-gray-400">
            Pick an architecture that has been modelled.
          </p>
        </div>
      </div>
    );
  }

  const toggleLayer = (id: InternalEdgeKind) =>
    setLayers((prev) =>
      prev.includes(id) ? prev.filter((l) => l !== id) : [...prev, id],
    );

  const pairedAdapter =
    selected?.kind === "gpu"
      ? pairedAdapterForGpu(topology, selected.id)
      : undefined;

  return (
    <div className="flex-1 overflow-auto p-4 md:p-6">
      <div className="max-w-[1500px] mx-auto space-y-4">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <CircuitBoard className="w-6 h-6 text-nvidia-green" />
            <div>
              <h2 className="text-xl font-bold text-white">
                {topology.displayName} - Inside the Chassis
              </h2>
              <p className="text-xs text-gray-400">
                {topology.nodes.length} components, {topology.edges.length}{" "}
                connections
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <select
              value={viewedSystem}
              onChange={(e) => {
                setViewedSystem(e.target.value as SystemType);
                setSelectedId(null);
                setTraceFrom("");
                setTraceTo("");
              }}
              aria-label="Architecture"
              className="bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-sm text-gray-200 focus:outline-none focus:border-nvidia-green"
            >
              {MODELLED_SYSTEMS.map((sys) => (
                <option key={sys} value={sys}>
                  {getSystemDisplayName(sys)}
                </option>
              ))}
            </select>

            <div className="relative" data-tour="topology-search">
              <Search className="w-4 h-4 text-gray-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Find a component, e.g. mlx5_0"
                aria-label="Find a component"
                className="bg-gray-900 border border-gray-700 rounded-lg pl-9 pr-8 py-2 text-sm text-gray-200 w-72 focus:outline-none focus:border-nvidia-green"
              />
              {query && (
                <button
                  onClick={() => setQuery("")}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-300"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <div
              className="flex items-center gap-2"
              data-tour="topology-layers"
            >
              {LAYERS.map((l) => (
                <button
                  key={l.id}
                  onClick={() => toggleLayer(l.id)}
                  aria-pressed={layers.includes(l.id)}
                  className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs border transition-colors ${
                    layers.includes(l.id)
                      ? "border-gray-600 bg-gray-800 text-gray-200"
                      : "border-gray-800 bg-gray-900 text-gray-600"
                  }`}
                >
                  <span
                    className="w-3 h-0.5 rounded"
                    style={{
                      backgroundColor: layers.includes(l.id) ? l.color : "#333",
                    }}
                  />
                  {l.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {showingOtherSystem && (
          <p className="text-xs text-gray-500">
            Your cluster is configured as{" "}
            <span className="text-gray-300">
              {getSystemDisplayName(clusterSystemType)}
            </span>
            , which has not been mapped yet. Showing{" "}
            <span className="text-gray-300">{topology.displayName}</span>{" "}
            instead.
          </p>
        )}

        {query && (
          <p className="text-xs text-gray-400">
            {hits.length === 0 ? (
              <>
                No component matches{" "}
                <span className="text-gray-200 font-mono">{query}</span>.
                {/bluefield|bf-?3|dpu/i.test(query) && (
                  <span className="text-yellow-500">
                    {" "}
                    A standard {topology.displayName} ships ConnectX-7 adapters
                    for storage, not BlueField DPUs - see the caveats below.
                  </span>
                )}
              </>
            ) : (
              <>
                {hits.length} match{hits.length === 1 ? "" : "es"} highlighted.
              </>
            )}
          </p>
        )}

        <div className="grid grid-cols-1 xl:grid-cols-[1fr_340px] gap-4 items-start">
          {/* Diagram + derived matrix */}
          <div className="space-y-4">
            <div className="bg-nvidia-black border border-gray-800 rounded-lg p-2">
              <DGXInternalsDiagram
                topology={topology}
                highlightedIds={hits.map((h) => h.id)}
                selectedId={selectedId}
                onSelect={(n) => setSelectedId(n ? n.id : null)}
                visibleLayers={layers}
                pathEdgeIds={trace?.hops
                  .map((h) => h.via?.id)
                  .filter((id): id is string => Boolean(id))}
                pathNodeIds={trace?.hops.map((h) => h.node.id)}
              />
              <div className="border-t border-gray-800 px-3 py-2.5">
                <h4 className="text-[11px] font-semibold text-gray-300 mb-1.5">
                  How to read this
                </h4>
                <ul className="text-[11px] text-gray-500 space-y-1 leading-relaxed">
                  <li>
                    <span className="text-gray-300">
                      Each column is one GPU.
                    </span>{" "}
                    The adapter directly above a GPU is the one dedicated to it
                    - that one-to-one pairing is what makes the east-west fabric
                    rail-optimised.
                  </li>
                  <li>
                    <span className="text-gray-300">
                      A dashed bracket is one PCIe domain.
                    </span>{" "}
                    Two GPUs and their two adapters hang off a shared PCIe
                    switch, which is why a GPU reaches its own adapter as PXB
                    but anything further as PHB or SYS.
                  </li>
                  <li>
                    <span className="text-gray-300">
                      A network module is physical packaging,
                    </span>{" "}
                    not a PCIe boundary: NVIDIA consolidates four ConnectX-7
                    cards into one module on an interposer board that reaches
                    the CPUs at one end and the GPU tray at the other. Each
                    module serves one CPU socket, so the module split is also
                    the NUMA split.
                  </li>
                  <li>
                    <span className="text-gray-300">
                      The adapters in the CPU tray are not compute NICs.
                    </span>{" "}
                    They are dual-port cards in ordinary PCIe slots, carrying
                    storage and in-band management, deliberately kept off the
                    compute fabric so north-south I/O cannot contend with NCCL.
                    The kernel numbers every mlx5 device in PCI bus order, so
                    these slot cards take numbers in the middle of the run -
                    mlx5_7 and mlx5_8 are storage ports, not GPU 7 and GPU 8.
                  </li>
                </ul>
              </div>

              <div
                className="border-t border-gray-800 p-3 space-y-3"
                data-tour="topology-trace"
              >
                <div className="flex flex-wrap items-end gap-2">
                  <div className="flex items-center gap-1.5 text-xs text-gray-300">
                    <Route className="w-4 h-4 text-nvidia-green" />
                    Trace a route
                  </div>
                  <select
                    value={traceFrom}
                    onChange={(e) => setTraceFrom(e.target.value)}
                    aria-label="Trace from"
                    className="bg-gray-900 border border-gray-700 rounded px-2 py-1.5 text-xs text-gray-200 focus:outline-none focus:border-nvidia-green"
                  >
                    <option value="">From...</option>
                    {traceGroups.map((g) => (
                      <optgroup key={g.group} label={g.group}>
                        {g.nodes.map((n) => (
                          <option key={n.id} value={n.id}>
                            {n.label}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                  <ArrowRight className="w-4 h-4 text-gray-600 mb-1.5" />
                  <select
                    value={traceTo}
                    onChange={(e) => setTraceTo(e.target.value)}
                    aria-label="Trace to"
                    className="bg-gray-900 border border-gray-700 rounded px-2 py-1.5 text-xs text-gray-200 focus:outline-none focus:border-nvidia-green"
                  >
                    <option value="">To...</option>
                    {traceGroups.map((g) => (
                      <optgroup key={g.group} label={g.group}>
                        {g.nodes.map((n) => (
                          <option key={n.id} value={n.id}>
                            {n.label}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                  {(traceFrom || traceTo) && (
                    <button
                      onClick={() => {
                        setTraceFrom("");
                        setTraceTo("");
                      }}
                      className="text-xs text-gray-500 hover:text-gray-300 px-2 py-1.5"
                    >
                      Clear
                    </button>
                  )}
                </div>

                {trace && (
                  <div className="bg-black/40 border border-gray-800 rounded p-3 space-y-2">
                    <div className="flex items-center gap-3 flex-wrap">
                      <span className="px-2 py-0.5 rounded bg-[#ffb020]/15 text-[#ffb020] text-sm font-mono font-bold">
                        {trace.code}
                      </span>
                      <span className="text-xs text-gray-400">
                        {trace.meaning}
                      </span>
                    </div>

                    <ol className="flex items-center gap-1.5 flex-wrap text-[11px]">
                      {trace.hops.map((hop) => (
                        <li
                          key={hop.node.id}
                          className="flex items-center gap-1.5"
                        >
                          {hop.via && (
                            <span className="text-gray-600 font-mono">
                              {hop.via.kind === "nvlink" && hop.via.linkCount
                                ? `-- NVLink x${hop.via.linkCount} -->`
                                : `-- ${hop.via.pcieLink ?? hop.via.kind} -->`}
                            </span>
                          )}
                          <span className="px-1.5 py-0.5 rounded bg-gray-800 text-gray-200 font-mono">
                            {hop.node.deviceName ?? hop.node.label}
                          </span>
                        </li>
                      ))}
                    </ol>

                    <p className="text-[11px] text-gray-500">
                      {trace.allNvlink
                        ? "Stays on the NVLink fabric; this traffic never touches PCIe."
                        : trace.sameNuma
                          ? "Stays on one CPU socket."
                          : "Crosses the inter-socket link, which is the slowest hop available inside the chassis."}
                    </p>
                  </div>
                )}

                {traceFrom && traceTo && traceFrom === traceTo && (
                  <p className="text-[11px] text-gray-500">
                    Pick two different components.
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-4 px-3 py-2 text-[11px] text-gray-500 border-t border-gray-800">
                <span className="flex items-center gap-1.5">
                  <span className="inline-block w-4 border-t border-gray-500" />
                  documented by NVIDIA
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="inline-block w-4 border-t border-dashed border-gray-500" />
                  inferred
                </span>
                <span>N0 / N1 = NUMA node</span>
                <span className="flex items-center gap-1.5">
                  <span className="inline-block w-4 border-t-2 border-[#ffb020]" />
                  traced route
                </span>
              </div>
            </div>

            <TopoMatrixPanel
              topology={topology}
              onTrace={(from, to) => {
                setTraceFrom(from);
                setTraceTo(to);
                setSelectedId(null);
              }}
            />
          </div>

          {/* Inspector */}
          <div className="space-y-4">
            <div className="bg-gray-900 border border-gray-700 rounded-lg p-4 min-h-[180px]">
              {!selected ? (
                <div className="text-center text-sm text-gray-500 py-8">
                  <Info className="w-5 h-5 mx-auto mb-2 text-gray-600" />
                  Select a component to inspect it.
                </div>
              ) : (
                <div className="space-y-3">
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-sm font-bold text-white">
                        {selected.label}
                      </h3>
                      <button
                        onClick={() => setSelectedId(null)}
                        aria-label="Close inspector"
                        className="text-gray-500 hover:text-gray-300"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                    <span className="text-xs text-gray-400">
                      {KIND_LABEL[selected.kind] ?? selected.kind}
                    </span>
                  </div>

                  <dl className="space-y-1.5 text-xs">
                    {selected.pciAddress && (
                      <div className="flex justify-between gap-2">
                        <dt className="text-gray-500">PCI address</dt>
                        <dd className="text-gray-200 font-mono">
                          {selected.pciAddress}
                        </dd>
                      </div>
                    )}
                    {selected.deviceName && (
                      <div className="flex justify-between gap-2">
                        <dt className="text-gray-500">Device</dt>
                        <dd className="text-gray-200 font-mono">
                          {selected.deviceName}
                        </dd>
                      </div>
                    )}
                    {selected.interfaceName && (
                      <div className="flex justify-between gap-2">
                        <dt className="text-gray-500">Interface</dt>
                        <dd className="text-gray-200 font-mono">
                          {selected.interfaceName}
                        </dd>
                      </div>
                    )}
                    {selected.numaNode !== undefined && (
                      <>
                        <div className="flex justify-between gap-2">
                          <dt className="text-gray-500">NUMA node</dt>
                          <dd className="text-gray-200 font-mono">
                            {selected.numaNode}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-2">
                          <dt className="text-gray-500">CPU affinity</dt>
                          <dd className="text-gray-200 font-mono">
                            {cpuAffinityForSocket(topology, selected.numaNode)}
                          </dd>
                        </div>
                      </>
                    )}
                    <div className="flex justify-between gap-2">
                      <dt className="text-gray-500">Source</dt>
                      <dd
                        className={
                          selected.sourcing === "documented"
                            ? "text-nvidia-green"
                            : "text-yellow-500"
                        }
                      >
                        {selected.sourcing}
                      </dd>
                    </div>
                  </dl>

                  {pairedAdapter && (
                    <div className="bg-black/40 border border-gray-800 rounded p-2 text-xs">
                      <span className="text-gray-500">Paired adapter: </span>
                      <span className="text-gray-200 font-mono">
                        {pairedAdapter.deviceName}
                      </span>
                      <span className="text-gray-500">
                        {" "}
                        ({classifyPath(topology, selected.id, pairedAdapter.id)}
                        )
                      </span>
                    </div>
                  )}

                  {selected.note && (
                    <p className="text-xs text-gray-400 leading-relaxed border-l-2 border-gray-700 pl-2">
                      {selected.note}
                    </p>
                  )}

                  <div>
                    <h4 className="text-xs font-semibold text-gray-300 mb-1.5 flex items-center gap-1.5">
                      <Cable className="w-3.5 h-3.5" />
                      Connected to
                    </h4>
                    <ul className="space-y-1 max-h-56 overflow-auto pr-1">
                      {connections.map(({ edge, other }) => (
                        <li
                          key={edge.id}
                          className="flex items-center justify-between gap-2 text-xs"
                        >
                          <button
                            onClick={() => setSelectedId(other.id)}
                            className="text-gray-300 hover:text-nvidia-green truncate text-left"
                          >
                            {other.label}
                          </button>
                          <span className="text-gray-600 font-mono shrink-0">
                            {edge.kind === "nvlink" && edge.linkCount
                              ? `NV x${edge.linkCount}`
                              : (edge.pcieLink ?? edge.kind)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  {selected.kind === "gpu" && (
                    <div className="text-xs text-gray-500">
                      Hop to GPU 0:{" "}
                      <span className="font-mono text-gray-300">
                        {classifyPath(topology, selected.id, "gpu0")}
                      </span>
                      {" - "}
                      {
                        pathBetween(topology, selected.id, "gpu0")?.nodes.length
                      }{" "}
                      nodes on the path
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Caveats */}
            <div
              className="bg-yellow-900/10 border border-yellow-800/40 rounded-lg p-3"
              data-tour="topology-caveats"
            >
              <h4 className="text-xs font-semibold text-yellow-500 mb-2 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" />
                What is documented, and what is not
              </h4>
              <ul className="space-y-2">
                {topology.caveats.map((c, i) => (
                  <li
                    key={i}
                    className="text-[11px] text-gray-400 leading-relaxed"
                  >
                    {c}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
