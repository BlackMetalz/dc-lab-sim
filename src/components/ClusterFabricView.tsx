/**
 * Cluster scope of the Topology tab.
 *
 * Answers "what is this node wired to, outside the chassis" from the graph in
 * `@/data/clusterTopology`: the four networks, the switches in each, and the
 * storage and management machines that hang off them.
 */

import React, { useMemo, useState } from "react";
import { Network, Search, Info, AlertTriangle, X, Route } from "lucide-react";
import { useSimulationStore } from "@/store/simulationStore";
import { ClusterFabricDiagram } from "./ClusterFabricDiagram";
import { NETWORK_COLOR, shortLabel } from "@/utils/clusterFabricPresentation";
import {
  ALL_NETWORKS,
  buildClusterTopology,
  componentsOnNetwork,
  isSwitch,
  linksOnNetwork,
  pathBetween,
  type ClusterComponent,
  type ClusterTopology,
  type FabricNetworkId,
} from "@/data/clusterTopology";
import type { NodeNetworkInterface } from "@/types/hardware";

const KIND_LABEL: Record<string, string> = {
  dgx: "DGX node",
  storage: "Storage appliance",
  management: "Management node",
  ufm: "Fabric manager",
  switch: "Switch",
};

/** Components worth offering as trace endpoints, grouped for the picker. */
function traceGroups(
  topo: ClusterTopology,
  network: FabricNetworkId,
): Array<{ label: string; items: ClusterComponent[] }> {
  const onNetwork = componentsOnNetwork(topo, network);
  const groups = [
    { label: "DGX nodes", items: onNetwork.filter((c) => c.kind === "dgx") },
    {
      label: "Switches",
      items: onNetwork.filter((c) => c.kind === "switch"),
    },
    {
      label: "Storage",
      items: onNetwork.filter((c) => c.kind === "storage"),
    },
    {
      label: "Management",
      items: onNetwork.filter(
        (c) => c.kind === "management" || c.kind === "ufm",
      ),
    },
  ];
  return groups.filter((g) => g.items.length > 0);
}

export const ClusterFabricView: React.FC = () => {
  const cluster = useSimulationStore((s) => s.cluster);

  /**
   * A DGX node's management addresses. They live on the node rather than
   * being derived here, which is what lets the diagram, cmsh and ipmitool
   * agree on which host answers to an address.
   */
  const addressesFor = (component: ClusterComponent): NodeNetworkInterface[] =>
    component.kind === "dgx"
      ? (cluster.nodes.find((n) => n.id === component.id)?.networkInterfaces ??
        [])
      : [];

  const topology = useMemo(() => buildClusterTopology(cluster), [cluster]);

  const [networks, setNetworks] = useState<FabricNetworkId[]>(["compute"]);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [traceNetwork, setTraceNetwork] = useState<FabricNetworkId>("compute");
  const [traceFrom, setTraceFrom] = useState("");
  const [traceTo, setTraceTo] = useState("");

  const toggleNetwork = (id: FabricNetworkId) =>
    setNetworks((prev) =>
      prev.includes(id) ? prev.filter((n) => n !== id) : [...prev, id],
    );

  const hits = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return topology.components.filter(
      (c) =>
        c.label.toLowerCase().includes(q) ||
        c.id.toLowerCase().includes(q) ||
        c.kind.toLowerCase().includes(q),
    );
  }, [topology, query]);

  const selected = useMemo(
    () => topology.components.find((c) => c.id === selectedId) ?? null,
    [topology, selectedId],
  );

  const connections = useMemo(() => {
    if (!selected) return [];
    return topology.links
      .filter((l) => l.from === selected.id || l.to === selected.id)
      .map((l) => ({
        link: l,
        other: topology.components.find(
          (c) => c.id === (l.from === selected.id ? l.to : l.from),
        ),
      }))
      .filter(
        (
          c,
        ): c is { link: (typeof topology.links)[0]; other: ClusterComponent } =>
          Boolean(c.other),
      );
  }, [topology, selected]);

  const trace = useMemo(() => {
    if (!traceFrom || !traceTo || traceFrom === traceTo) return null;
    return pathBetween(topology, traceFrom, traceTo, traceNetwork);
  }, [topology, traceFrom, traceTo, traceNetwork]);

  const endpointGroups = useMemo(
    () => traceGroups(topology, traceNetwork),
    [topology, traceNetwork],
  );

  const labelFor = (id: string) =>
    topology.components.find((c) => c.id === id)?.label ?? id;

  return (
    <div className="max-w-[1500px] mx-auto space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Network className="w-6 h-6 text-nvidia-green" />
          <div>
            <h2 className="text-xl font-bold text-white">
              {topology.name} - Between the Nodes
            </h2>
            <p className="text-xs text-gray-400">
              {topology.nodeCount} DGX nodes, {topology.components.length}{" "}
              components, {topology.links.length} links, {topology.suCount}{" "}
              scalable unit{topology.suCount === 1 ? "" : "s"}
            </p>
          </div>
        </div>

        <div className="relative" data-tour="cluster-search">
          <Search className="w-4 h-4 text-gray-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find a component, e.g. Spine-0"
            aria-label="Find a cluster component"
            className="bg-gray-900 border border-gray-700 rounded-lg pl-9 pr-8 py-2 text-sm text-gray-200 w-72 focus:outline-none focus:border-nvidia-green"
          />
          {query.length > 0 && (
            <button
              onClick={() => setQuery("")}
              aria-label="Clear cluster search"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-300"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Network toggles */}
      <div
        className="bg-gray-900 border border-gray-700 rounded-lg p-3"
        data-tour="cluster-networks"
      >
        <p className="text-[11px] text-gray-500 mb-2">
          Four separate networks run between these machines. Toggle them one at
          a time - none of them carries another one&apos;s traffic.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {ALL_NETWORKS.map((id) => {
            const network = topology.networks.find((n) => n.id === id);
            const count = linksOnNetwork(topology, id).length;
            const on = networks.includes(id);
            return (
              <button
                key={id}
                onClick={() => toggleNetwork(id)}
                aria-pressed={on}
                className={`flex items-center gap-2 px-3 py-1.5 rounded-md text-xs border transition-colors ${
                  on
                    ? "bg-gray-800 border-gray-600 text-gray-100"
                    : "bg-transparent border-gray-800 text-gray-600"
                }`}
              >
                <span
                  className="w-2.5 h-2.5 rounded-sm"
                  style={{
                    backgroundColor: on ? NETWORK_COLOR[id] : "transparent",
                    border: `1px solid ${NETWORK_COLOR[id]}`,
                  }}
                />
                {network?.label ?? id}
                <span className="text-gray-500">
                  {network?.rateGbs}G · {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Diagram */}
      <div className="bg-gray-900 border border-gray-700 rounded-lg p-3">
        <ClusterFabricDiagram
          topology={topology}
          visibleNetworks={networks}
          highlightedIds={hits.map((h) => h.id)}
          selectedId={selectedId}
          onSelect={(c) => setSelectedId(c?.id ?? null)}
          pathIds={trace ?? undefined}
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Trace */}
        <div
          className="lg:col-span-2 bg-gray-900 border border-gray-700 rounded-lg p-4"
          data-tour="cluster-trace"
        >
          <h3 className="text-sm font-semibold text-white mb-3 flex items-center gap-2">
            <Route className="w-4 h-4 text-nvidia-green" />
            Trace a route
          </h3>

          <div className="flex flex-wrap gap-2 mb-3">
            <select
              value={traceNetwork}
              onChange={(e) => {
                setTraceNetwork(e.target.value as FabricNetworkId);
                setTraceFrom("");
                setTraceTo("");
              }}
              aria-label="Network"
              className="bg-gray-950 border border-gray-700 rounded-md px-2 py-1.5 text-xs text-gray-200"
            >
              {topology.networks.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.label}
                </option>
              ))}
            </select>

            {(
              [
                ["Trace between, from", traceFrom, setTraceFrom],
                ["Trace between, to", traceTo, setTraceTo],
              ] as const
            ).map(([label, value, setter]) => (
              <select
                key={label}
                value={value}
                onChange={(e) => setter(e.target.value)}
                aria-label={label}
                className="bg-gray-950 border border-gray-700 rounded-md px-2 py-1.5 text-xs text-gray-200"
              >
                <option value="">Pick a component</option>
                {endpointGroups.map((group) => (
                  <optgroup key={group.label} label={group.label}>
                    {group.items.map((c) => (
                      <option key={c.id} value={c.id}>
                        {shortLabel(c)}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            ))}
          </div>

          {trace && trace.length > 0 && (
            <div className="bg-gray-950 border border-gray-800 rounded-md p-3">
              <div className="text-xs text-gray-300 mb-2">
                {trace.length - 1} hop{trace.length - 1 === 1 ? "" : "s"} over{" "}
                {topology.networks.find((n) => n.id === traceNetwork)?.label}
              </div>
              <ol className="space-y-1" data-testid="cluster-trace-hops">
                {trace.map((id, i) => (
                  <li
                    key={id}
                    className="text-[11px] text-gray-400 font-mono flex items-center gap-2"
                  >
                    <span className="text-gray-600 w-4">{i}</span>
                    <span className="text-gray-200">{labelFor(id)}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {traceFrom && traceTo && traceFrom !== traceTo && !trace && (
            <p className="text-xs text-yellow-600">
              These two do not reach each other on this network. That is the
              point of keeping the networks separate.
            </p>
          )}

          {/* How to read this */}
          <h4 className="text-xs font-semibold text-gray-300 mt-4 mb-2">
            How to read this
          </h4>
          <ul className="text-[11px] text-gray-500 space-y-1 leading-relaxed">
            <li>
              <span className="text-gray-300">
                The compute fabric is above the node row, everything else below.
              </span>{" "}
              A leaf switch there takes one rail - the NIC paired with one GPU
              index - from every node, so same-rail traffic between any two
              nodes is a single hop. Changing rail goes up through a spine.
            </li>
            <li>
              <span className="text-gray-300">
                Storage has its own InfiniBand fabric,
              </span>{" "}
              not a share of the compute one, so storage I/O cannot contend with
              NCCL. Each node reaches it through the two dual-port ConnectX-7
              cards in its CPU tray.
            </li>
            <li>
              <span className="text-gray-300">
                In-band and out-of-band are both Ethernet, and both management.
              </span>{" "}
              In-band at 100GbE carries provisioning, BCM, Slurm, home
              directories and user access. Out-of-band at 1GbE carries only BMC
              and device management ports, and is uplinked into in-band so the
              head nodes can reach it.
            </li>
            <li>
              <span className="text-gray-300">
                A dashed outline is modelled,
              </span>{" "}
              not published. Per-port wiring is dashed everywhere because NVIDIA
              does not publish which cable lands in which port.
            </li>
          </ul>
        </div>

        {/* Inspector and caveats */}
        <div className="space-y-4">
          <div className="bg-gray-900 border border-gray-700 rounded-lg p-4">
            <h3 className="text-sm font-semibold text-white mb-3 flex items-center gap-2">
              <Info className="w-4 h-4 text-nvidia-green" />
              {selected ? shortLabel(selected) : "Select a component"}
            </h3>

            {!selected && (
              <p className="text-xs text-gray-500">
                Click any box in the diagram to see what it is and what it is
                wired to.
              </p>
            )}

            {selected && (
              <div className="space-y-2 text-xs">
                <div className="text-gray-300">{selected.label}</div>
                <div className="text-gray-500">
                  {KIND_LABEL[selected.kind] ?? selected.kind}
                  {isSwitch(selected) && ` · ${selected.model}`}
                  {!isSwitch(selected) && ` · ${selected.role}`}
                </div>

                {isSwitch(selected) && (
                  <dl className="grid grid-cols-2 gap-x-2 gap-y-1 text-[11px]">
                    <dt className="text-gray-600">Network</dt>
                    <dd className="text-gray-300">{selected.network}</dd>
                    <dt className="text-gray-600">Tier</dt>
                    <dd className="text-gray-300">{selected.tier}</dd>
                    <dt className="text-gray-600">Ports</dt>
                    <dd className="text-gray-300">{selected.portCount}</dd>
                    <dt className="text-gray-600">Rate</dt>
                    <dd className="text-gray-300">{selected.rateGbs} Gb/s</dd>
                    {selected.lid !== undefined && (
                      <>
                        <dt className="text-gray-600">LID</dt>
                        <dd className="text-gray-300 font-mono">
                          {selected.lid}
                        </dd>
                        <dt className="text-gray-600">GUID</dt>
                        <dd className="text-gray-300 font-mono break-all">
                          {selected.guid}
                        </dd>
                      </>
                    )}
                  </dl>
                )}

                {addressesFor(selected).length > 0 && (
                  <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-[11px]">
                    {addressesFor(selected).map((i) => (
                      <React.Fragment key={i.plane}>
                        <dt className="text-gray-600">{i.network}</dt>
                        <dd className="text-gray-300 font-mono">
                          {i.ipAddress}
                          <span className="text-gray-600"> on {i.name}</span>
                        </dd>
                      </React.Fragment>
                    ))}
                  </dl>
                )}

                <div
                  className={`text-[11px] ${
                    selected.sourcing === "documented"
                      ? "text-green-600"
                      : "text-yellow-600"
                  }`}
                >
                  {selected.sourcing === "documented"
                    ? "Documented by NVIDIA"
                    : "Modelled, not published"}
                </div>

                {selected.note && (
                  <p className="text-[11px] text-gray-500 leading-relaxed">
                    {selected.note}
                  </p>
                )}

                <div className="pt-2 border-t border-gray-800">
                  <div className="text-[11px] text-gray-600 mb-1">
                    {connections.length} link
                    {connections.length === 1 ? "" : "s"}
                  </div>
                  <ul className="space-y-0.5 max-h-48 overflow-auto">
                    {connections.map(({ link, other }) => (
                      <li
                        key={link.id}
                        className="text-[11px] font-mono flex items-center gap-1.5"
                      >
                        <span
                          className="w-2 h-2 rounded-sm shrink-0"
                          style={{
                            backgroundColor: NETWORK_COLOR[link.network],
                          }}
                        />
                        <span className="text-gray-400 truncate">
                          {shortLabel(other)}
                        </span>
                        {link.rail !== undefined && (
                          <span className="text-gray-600">
                            rail {link.rail}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
          </div>

          <div
            className="bg-yellow-900/10 border border-yellow-800/40 rounded-lg p-3"
            data-tour="cluster-caveats"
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
  );
};
