/**
 * Demo Cluster tab: one worked design, 30 HGX B300 nodes, drawn to a depth
 * you could cost.
 *
 * The Topology tab answers "what is this wired to" for the cluster the
 * simulator is running. This answers a different question: what a real order
 * of this size actually comes to, and which of the reference architecture's
 * numbers survive being shrunk to a third of a scalable unit. The fabric
 * picker, the port budget and the comparison panel are three views of the
 * same arithmetic rather than three features.
 */

import React, { useCallback, useMemo, useState } from "react";
import {
  AlertTriangle,
  Boxes,
  Network,
  Search,
  Server,
  X,
  Zap,
} from "lucide-react";
import {
  ALL_FABRICS,
  DEMO_CLUSTER,
  type DemoFabricId,
} from "@/data/demoCluster";
import { SOURCES } from "@/data/demoClusterSources";
import {
  fabricSummary,
  findDevices,
  portBudget,
  powerSummary,
} from "@/utils/demoClusterAnalysis";
import {
  FABRIC_COLOR,
  PATH_COLOR,
  ROLE_LABEL,
  formatRatio,
} from "@/utils/demoClusterPresentation";
import {
  DemoClusterDiagram,
  type DemoClusterScene,
} from "./DemoClusterDiagram";
import { PortBudgetPanel } from "./demo-cluster/PortBudgetPanel";
import { CableBomPanel } from "./demo-cluster/CableBomPanel";
import { RaComparisonPanel } from "./demo-cluster/RaComparisonPanel";
import { PathTracePanel } from "./demo-cluster/PathTracePanel";
import { HeadroomPanel } from "./demo-cluster/HeadroomPanel";

type PanelId = "ports" | "bom" | "ra" | "trace" | "headroom";

const PANELS: Array<{ id: PanelId; label: string }> = [
  { id: "ports", label: "Port budget" },
  { id: "trace", label: "Path trace" },
  { id: "headroom", label: "Headroom" },
  { id: "bom", label: "Cables & optics" },
  { id: "ra", label: "Against the RA" },
];

const EMPTY: string[] = [];

export const DemoClusterView: React.FC = () => {
  const [scene, setScene] = useState<DemoClusterScene>("compute");
  const [panel, setPanel] = useState<PanelId>("ports");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pathIds, setPathIds] = useState<string[]>(EMPTY);
  /**
   * Endpoints the diagram asked for, handed to the trace panel.
   *
   * Clicking a box is the obvious way to start a trace, and without this it
   * was the one thing clicking a box could not do: selection and tracing
   * looked identical on screen and behaved completely differently.
   */
  const [traceRequest, setTraceRequest] = useState<{
    from: string;
    to: string;
  } | null>(null);

  const hits = useMemo(
    () => (query.trim() ? findDevices(query).map((d) => d.id) : EMPTY),
    [query],
  );
  const selected = useMemo(
    () => DEMO_CLUSTER.devices.find((d) => d.id === selectedId) ?? null,
    [selectedId],
  );
  /**
   * A rack box is not a device, so looking one up in `devices` finds nothing
   * and the inspector stays blank - clicking a rack looked like a dead
   * control. Racks are worth inspecting in their own right, so they get
   * their own lookup rather than being made unclickable.
   */
  const selectedRack = useMemo(
    () => DEMO_CLUSTER.racks.find((r) => r.id === selectedId) ?? null,
    [selectedId],
  );
  const rackDevices = useMemo(
    () =>
      (selectedRack?.deviceIds ?? [])
        .map((id) => DEMO_CLUSTER.devices.find((d) => d.id === id))
        .filter(
          (d): d is (typeof DEMO_CLUSTER.devices)[number] => d !== undefined,
        ),
    [selectedRack],
  );
  const budget = selected ? portBudget(selected.id) : undefined;
  const power = useMemo(() => powerSummary(), []);

  // The diagram only paints the traced path for the fabric on screen, so a
  // trace is worth nothing while the rack view is up.
  const activePath = scene === "racks" ? EMPTY : pathIds;
  const handlePathChange = useCallback((ids: string[]) => setPathIds(ids), []);

  /**
   * Trace from the selected box to this one.
   *
   * A rack stands in for any node inside it: all of them are cabled to the
   * same eight leaves, so the path has the same shape whichever you pick.
   */
  const asEndpoint = (id: string): string =>
    DEMO_CLUSTER.racks
      .find((r) => r.id === id)
      ?.deviceIds.find((d) => d.startsWith("node-")) ?? id;

  const traceTo = useCallback(
    (toId: string) => {
      if (!selectedId || selectedId === toId) return;
      setTraceRequest({ from: asEndpoint(selectedId), to: asEndpoint(toId) });
      setPanel("trace");
    },
    [selectedId],
  );

  const summaryFor = (id: DemoFabricId) => fabricSummary(id);

  return (
    <div className="flex-1 overflow-auto p-4 md:p-6">
      <div className="max-w-[1500px] mx-auto space-y-4">
        {/* ---- header ---- */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex gap-3">
            <Boxes className="w-8 h-8 text-nvidia-green mt-0.5" />
            <div>
              <h1 className="text-xl font-bold text-white">
                {DEMO_CLUSTER.name}
              </h1>
              <p className="text-xs text-gray-500 mt-0.5">
                {DEMO_CLUSTER.gpuCount} GPUs &middot;{" "}
                {DEMO_CLUSTER.devices.length} devices &middot;{" "}
                {DEMO_CLUSTER.racks.length} racks &middot;{" "}
                {DEMO_CLUSTER.bundles.reduce((n, b) => n + b.linkCount, 0)}{" "}
                links &middot; {Math.round(power.totalKw)} kW
              </p>
            </div>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-gray-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find a component, e.g. Storage-Leaf"
              aria-label="Find a component"
              data-testid="demo-cluster-search"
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
        </div>

        {/* ---- fabric picker ---- */}
        <div
          data-tour="demo-cluster-fabrics"
          className="bg-gray-900/40 border border-gray-800 rounded-lg p-3"
        >
          <p className="text-xs text-gray-500 mb-2.5">
            Five networks run between these machines. They are drawn one at a
            time: at thirty nodes, overlaying them produces a picture with
            nothing legible in it.
          </p>
          <div
            className="flex flex-wrap gap-2"
            role="tablist"
            aria-label="Fabric"
          >
            {ALL_FABRICS.map((id) => {
              const s = summaryFor(id);
              const active = scene === id;
              return (
                <button
                  key={id}
                  role="tab"
                  aria-selected={active}
                  data-testid={`demo-fabric-${id}`}
                  onClick={() => setScene(id)}
                  className={`flex items-center gap-2 px-3 py-1.5 rounded border text-xs transition-colors ${
                    active
                      ? "border-gray-500 bg-gray-800 text-white"
                      : "border-gray-800 text-gray-500 hover:text-gray-300"
                  }`}
                >
                  <span
                    className="w-2 h-2 rounded-sm"
                    style={{ background: FABRIC_COLOR[id] }}
                  />
                  <span className="font-medium">{s.label}</span>
                  <span className="text-gray-600">
                    {s.switchCount} sw &middot; {s.linkCount} links
                  </span>
                </button>
              );
            })}
            <button
              role="tab"
              aria-selected={scene === "racks"}
              data-testid="demo-fabric-racks"
              onClick={() => setScene("racks")}
              className={`flex items-center gap-2 px-3 py-1.5 rounded border text-xs transition-colors ${
                scene === "racks"
                  ? "border-gray-500 bg-gray-800 text-white"
                  : "border-gray-800 text-gray-500 hover:text-gray-300"
              }`}
            >
              <Server className="w-3 h-3" />
              <span className="font-medium">Racks &amp; power</span>
              <span className="text-gray-600">
                {Math.round(power.heaviestRackKw)} kW peak
              </span>
            </button>
          </div>

          {scene !== "racks" && (
            <p className="text-[11px] text-gray-500 mt-2.5">
              {DEMO_CLUSTER.fabrics.find((f) => f.id === scene)?.topology}
              {" · "}
              {DEMO_CLUSTER.fabrics.find((f) => f.id === scene)?.carries}
              {summaryFor(scene as DemoFabricId).worstOversubscription !==
                undefined && (
                <>
                  {" · worst down:up "}
                  {formatRatio(
                    summaryFor(scene as DemoFabricId)
                      .worstOversubscription as number,
                  )}
                </>
              )}
            </p>
          )}
        </div>

        {/* ---- diagram ---- */}
        <div
          data-tour="demo-cluster-diagram"
          className="bg-gray-900/40 border border-gray-800 rounded-lg p-2"
        >
          <DemoClusterDiagram
            scene={scene}
            highlightedIds={hits}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onTraceTo={traceTo}
            pathIds={activePath}
          />

          {/* Two highlight colours meant two different things with nothing
              on screen saying so, which read as a bug: clicking a box while
              a trace was up looked like the click had done nothing. */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-2 pt-2 pb-1 text-[10px] text-gray-500">
            <span className="flex items-center gap-1.5">
              <span className="w-3 h-2.5 rounded-sm border-[1.5px] border-white" />
              selected &mdash; shown in the inspector
            </span>
            <span className="flex items-center gap-1.5">
              <span
                className="w-3 h-2.5 rounded-sm border-[1.5px]"
                style={{ borderColor: PATH_COLOR }}
              />
              on the traced path &mdash; set in Path trace
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-3 h-2.5 rounded-sm border border-dashed border-gray-500" />
              modelled, not published
            </span>
            <span className="text-gray-600">
              Click to select
              {selectedId ? (
                <>
                  , shift-click another box to trace from{" "}
                  <span className="text-gray-400">
                    {selected?.label ?? selectedRack?.label ?? selectedId}
                  </span>
                </>
              ) : (
                ", then shift-click a second box to trace between them"
              )}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* ---- analysis panels ---- */}
          <div
            data-tour="demo-cluster-panels"
            className="lg:col-span-2 bg-gray-900/40 border border-gray-800 rounded-lg p-4"
          >
            <div
              className="flex flex-wrap gap-1.5 mb-4"
              role="tablist"
              aria-label="Analysis"
            >
              {PANELS.map((p) => (
                <button
                  key={p.id}
                  role="tab"
                  aria-selected={panel === p.id}
                  data-testid={`demo-panel-${p.id}`}
                  onClick={() => setPanel(p.id)}
                  className={`px-3 py-1.5 rounded text-xs transition-colors ${
                    panel === p.id
                      ? "bg-gray-800 text-white"
                      : "text-gray-500 hover:text-gray-300"
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {panel === "ports" && (
              <PortBudgetPanel
                fabric={scene === "racks" ? "compute" : scene}
                selectedId={selectedId}
                onSelect={setSelectedId}
              />
            )}
            {panel === "headroom" && <HeadroomPanel />}
            {panel === "bom" && <CableBomPanel />}
            {panel === "ra" && <RaComparisonPanel />}
            {panel === "trace" && (
              <PathTracePanel
                onPathChange={handlePathChange}
                request={traceRequest}
              />
            )}
          </div>

          {/* ---- inspector ---- */}
          <div
            data-tour="demo-cluster-inspector"
            className="bg-gray-900/40 border border-gray-800 rounded-lg p-4"
          >
            {!selected && !selectedRack && (
              <p className="text-xs text-gray-500">
                Click a box to see what it is, what is plugged into it and where
                the figure came from.
              </p>
            )}

            {selectedRack && (
              <div className="space-y-3" data-testid="demo-inspector">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-medium text-white">
                      {selectedRack.label}
                    </h2>
                    <p className="text-xs text-gray-500">
                      {selectedRack.kind} rack
                    </p>
                  </div>
                  <button
                    onClick={() => setSelectedId(null)}
                    aria-label="Clear selection"
                    className="text-gray-600 hover:text-gray-300"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <p className="text-[11px] text-gray-400">
                  {Math.round(selectedRack.powerKw * 10) / 10} kW &middot;{" "}
                  {rackDevices.reduce((n, d) => n + (d.rackUnits ?? 0), 0)}U of
                  42 used &middot; {rackDevices.length} devices
                </p>

                <div className="flex flex-wrap gap-1">
                  {rackDevices.map((d) => (
                    <button
                      key={d.id}
                      onClick={() => setSelectedId(d.id)}
                      className="text-[10px] px-1.5 py-0.5 rounded border border-gray-700 text-gray-400 hover:text-gray-200 hover:border-gray-500"
                    >
                      {d.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {selected && (
              <div className="space-y-3" data-testid="demo-inspector">
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="text-sm font-medium text-white">
                      {selected.label}
                    </h2>
                    <button
                      onClick={() => setSelectedId(null)}
                      aria-label="Clear selection"
                      className="text-gray-600 hover:text-gray-300"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <p className="text-xs text-gray-500">{selected.model}</p>
                </div>

                <div className="flex flex-wrap gap-1">
                  {selected.fabrics.map((f) => (
                    <span
                      key={f}
                      className="text-[10px] px-1.5 py-0.5 rounded"
                      style={{
                        color: FABRIC_COLOR[f],
                        border: `1px solid ${FABRIC_COLOR[f]}40`,
                      }}
                    >
                      {f}
                    </span>
                  ))}
                </div>

                <table className="w-full text-[11px]">
                  <tbody>
                    {selected.ports.map((p, i) => (
                      <tr key={i} className="border-b border-gray-900">
                        <td className="py-1 text-gray-500">
                          {ROLE_LABEL[p.role]}
                        </td>
                        <td className="text-right text-gray-300 tabular-nums">
                          {p.count}x {p.rateGbs}G
                        </td>
                        <td className="text-right text-gray-600 pl-2">
                          {p.cage}
                        </td>
                        <td className="text-right text-gray-600 pl-2">
                          {p.portsUsed > 0 && p.portsUsed !== p.count
                            ? `${p.portsUsed} ports`
                            : ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                {budget?.chassisPorts !== undefined && (
                  <p className="text-[11px] text-gray-400">
                    {budget.portsUsed} of {budget.chassisPorts} ports used,{" "}
                    <span
                      className={
                        (budget.free ?? 0) <= 4
                          ? "text-yellow-500"
                          : "text-gray-400"
                      }
                    >
                      {budget.free} free
                    </span>
                    {budget.oversubscription !== undefined && (
                      <>
                        {" "}
                        &middot; down:up {formatRatio(budget.oversubscription)}
                      </>
                    )}
                  </p>
                )}

                {selected.rackId && (
                  <p className="text-[11px] text-gray-500">
                    {selected.rackId}
                    {selected.rackUnits ? ` · ${selected.rackUnits}U` : ""}
                    {selected.powerKw ? ` · ${selected.powerKw} kW` : ""}
                  </p>
                )}

                {selected.note && (
                  <p className="text-[11px] text-gray-400 leading-relaxed">
                    {selected.note}
                  </p>
                )}

                <p className="text-[11px]">
                  {selected.sourcing === "documented" ? (
                    <span className="text-nvidia-green">
                      Documented by NVIDIA
                    </span>
                  ) : (
                    <span className="text-yellow-600">
                      Modelled, not published
                    </span>
                  )}
                  {selected.sourceRef && SOURCES[selected.sourceRef].url && (
                    <>
                      {" · "}
                      <a
                        href={SOURCES[selected.sourceRef].url}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="text-blue-400 hover:text-blue-300"
                      >
                        {SOURCES[selected.sourceRef].label}
                      </a>
                    </>
                  )}
                </p>
              </div>
            )}
          </div>
        </div>

        {/* ---- caveats ---- */}
        <div
          data-tour="demo-cluster-caveats"
          className="bg-yellow-900/10 border border-yellow-800/40 rounded-lg p-4"
        >
          <h2 className="text-xs font-medium text-yellow-600 flex items-center gap-1.5 mb-2">
            <AlertTriangle className="w-3.5 h-3.5" />
            What this model does not claim to know
          </h2>
          <ul className="space-y-1.5">
            {DEMO_CLUSTER.caveats.map((c) => (
              <li
                key={c}
                className="text-[11px] text-gray-400 leading-relaxed pl-3 border-l border-yellow-800/40"
              >
                {c}
              </li>
            ))}
          </ul>
        </div>

        {/* ---- routing domains ---- */}
        <div className="bg-gray-900/40 border border-gray-800 rounded-lg p-4">
          <h2 className="text-xs font-medium text-gray-300 flex items-center gap-1.5 mb-2.5">
            <Network className="w-3.5 h-3.5" />
            Routing domains on the Ethernet fabric
          </h2>
          <table className="w-full text-[11px]">
            <tbody>
              {DEMO_CLUSTER.vrfs.map((vrf) => (
                <tr key={vrf.name} className="border-b border-gray-900">
                  <td className="py-1.5 text-gray-200 w-24">{vrf.name}</td>
                  <td className="text-gray-400">{vrf.carries}</td>
                  <td className="text-right w-32">
                    {vrf.advertised ? (
                      <span className="text-nvidia-green">
                        advertised outward
                      </span>
                    ) : (
                      <span className="text-gray-600">kept inside</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-[11px] text-gray-500 mt-2.5 flex gap-1.5">
            <Zap className="w-3 h-3 mt-0.5 shrink-0" />
            <span>
              One physical Ethernet fabric carries all of these, separated by
              EVPN-VXLAN rather than by cabling. The out-of-band domain is never
              advertised outward, which is why reaching a BMC means going
              through a bastion.
            </span>
          </p>
        </div>
      </div>
    </div>
  );
};
