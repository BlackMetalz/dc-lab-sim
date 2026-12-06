/**
 * The cluster-level graph: what sits between the DGX nodes.
 *
 * `dgxInternals.ts` models the inside of one chassis. This models everything
 * above it -- the four networks a DGX SuperPOD runs on, the switches in each,
 * and the non-DGX machines (storage, management, UFM) that hang off them.
 *
 * The compute fabric reuses `fabricInventory.buildFabricSwitches` rather than
 * deriving switches a second time, so a LID drawn in a diagram is the LID
 * `ibswitches` prints and `flint -d lid-<LID>` opens.
 *
 * Sourcing follows the same discipline as the node-level model: every
 * component and link says whether NVIDIA documents it or whether this model
 * inferred it. The DGX SuperPOD reference architecture (RA-11333-001) gives
 * switch models, media, rates and per-SU switch counts, but stops short of
 * the per-port wiring and of several component counts below full scale.
 */

import type { ClusterConfig, DGXNode } from "@/types/hardware";
import type { Sourcing } from "@/data/dgxInternals";
import {
  buildFabricSwitches,
  getSwitchSpec,
  type FabricSwitch,
} from "@/utils/fabricInventory";

/** Nodes per scalable unit in the DGX SuperPOD reference architecture. */
export const SU_SIZE = 32;

/**
 * Compute-fabric switch counts per NVIDIA's reference architecture, Table 4.
 * Kept as published so a model built for a smaller cluster can still show
 * what full scale looks like. Node counts are the RA's own: 4 SU is 127, not
 * 128, because one DGX is given up to make room for UFM connectivity.
 */
export const SU_FABRIC_TABLE: ReadonlyArray<{
  su: number;
  nodes: number;
  leaf: number;
  spine: number;
}> = [
  { su: 1, nodes: 31, leaf: 8, spine: 4 },
  { su: 2, nodes: 63, leaf: 16, spine: 8 },
  { su: 3, nodes: 95, leaf: 24, spine: 16 },
  { su: 4, nodes: 127, leaf: 32, spine: 16 },
];

export type FabricNetworkId = "compute" | "storage" | "in-band" | "oob";

/** Every network, in the order the reference architecture introduces them. */
export const ALL_NETWORKS: FabricNetworkId[] = [
  "compute",
  "storage",
  "in-band",
  "oob",
];

export interface FabricNetwork {
  id: FabricNetworkId;
  label: string;
  medium: "infiniband" | "ethernet";
  /** Line rate on the DGX side, in Gb/s. */
  rateGbs: number;
  switchModel: string;
  carries: string;
  sourcing: Sourcing;
  note?: string;
}

export type ClusterComponentKind =
  | "dgx"
  | "storage"
  | "management"
  | "ufm"
  | "switch";

interface ClusterComponentBase {
  id: string;
  label: string;
  sourcing: Sourcing;
  note?: string;
}

export interface ClusterHost extends ClusterComponentBase {
  kind: Exclude<ClusterComponentKind, "switch">;
  /** What the machine does, e.g. "Base Command Manager head node". */
  role: string;
  /** Present for DGX nodes: the store's node id, so the two models join. */
  nodeId?: string;
}

export interface ClusterSwitch extends ClusterComponentBase {
  kind: "switch";
  network: FabricNetworkId;
  tier: "spine" | "leaf";
  index: number;
  model: string;
  portCount: number;
  rateGbs: number;
  /** InfiniBand only; Ethernet switches are not in the IB LID space. */
  lid?: number;
  guid?: string;
}

export type ClusterComponent = ClusterHost | ClusterSwitch;

export interface FabricLink {
  id: string;
  network: FabricNetworkId;
  from: string;
  to: string;
  rateGbs: number;
  /**
   * Compute fabric only: which rail the link carries. A rail is one GPU
   * index across every node, and a leaf switch serves exactly one of them.
   */
  rail?: number;
  sourcing: Sourcing;
}

export interface ClusterTopology {
  name: string;
  nodeCount: number;
  suSize: number;
  suCount: number;
  networks: FabricNetwork[];
  components: ClusterComponent[];
  links: FabricLink[];
  caveats: string[];
}

export const isSwitch = (c: ClusterComponent): c is ClusterSwitch =>
  c.kind === "switch";

/** Ethernet switch models the management networks are built from. */
const ETHERNET_SWITCHES = {
  inBand: { model: "SN4600C", portCount: 64, rateGbs: 100 },
  oob: { model: "SN2201", portCount: 48, rateGbs: 1 },
} as const;

/** Ports each DGX node contributes to the storage fabric. */
const STORAGE_PORTS_PER_NODE = 2;
/** Switches modelled per network below one scalable unit. */
const STORAGE_LEAF_COUNT = 2;
const IN_BAND_SWITCH_COUNT = 2;
const OOB_SWITCH_COUNT = 2;
/** Non-DGX machines modelled below one scalable unit. */
const UFM_COUNT = 2;
const STORAGE_APPLIANCE_COUNT = 2;

function buildNetworks(
  computeModel: string,
  computeRate: number,
): FabricNetwork[] {
  return [
    {
      id: "compute",
      label: "Compute fabric",
      medium: "infiniband",
      rateGbs: computeRate,
      switchModel: computeModel,
      carries: "GPU-to-GPU traffic (NCCL). Rail-optimized, full fat-tree.",
      sourcing: "documented",
      note: "Eight NDR400 connections per DGX H100, one per GPU. Traffic on a rail is one hop away from every other node in the scalable unit; changing rail or leaving the SU goes through the spine layer.",
    },
    {
      id: "storage",
      label: "Storage fabric",
      medium: "infiniband",
      rateGbs: computeRate,
      switchModel: computeModel,
      carries:
        "High-performance storage over RDMA, including GPUDirect Storage.",
      sourcing: "documented",
      note: "A separate InfiniBand fabric, independent of the compute fabric so storage I/O and application traffic do not contend. DGX-side links are oversubscribed near 4:3; the storage devices connect 1:1 port to uplink.",
    },
    {
      id: "in-band",
      label: "In-band management",
      medium: "ethernet",
      rateGbs: ETHERNET_SWITCHES.inBand.rateGbs,
      switchModel: ETHERNET_SWITCHES.inBand.model,
      carries:
        "Provisioning, Base Command Manager, Slurm, home filesystem, NGC registry, user access.",
      sourcing: "documented",
      note: "Node connections run at 100 Gb/s and are bonded for resiliency.",
    },
    {
      id: "oob",
      label: "Out-of-band management",
      medium: "ethernet",
      rateGbs: ETHERNET_SWITCHES.oob.rateGbs,
      switchModel: ETHERNET_SWITCHES.oob.model,
      carries:
        "BMC ports, plus the management ports of switches, storage and PDUs.",
      sourcing: "documented",
      note: "Carried on 1 Gb/s copper. The OOB network is itself uplinked to the in-band network so management nodes can reach it at high speed.",
    },
  ];
}

/** The scalable-unit row a node count falls in, clamped to the RA's range. */
export function suCountForNodes(nodeCount: number): number {
  return Math.max(1, Math.ceil(nodeCount / SU_SIZE));
}

/**
 * Build the cluster graph for a cluster in the store.
 *
 * Sizes below one scalable unit are modelled, not published: NVIDIA's RA
 * describes a 31-to-127 node system, and a training cluster is smaller than
 * its smallest configuration. Those counts are marked inferred and listed in
 * `caveats`.
 */
export function buildClusterTopology(cluster: ClusterConfig): ClusterTopology {
  const nodes: DGXNode[] = cluster.nodes ?? [];
  const computeSwitches = buildFabricSwitches(nodes);
  const computeModel = computeSwitches[0]?.model ?? "QM9700";
  const computeRate = computeSwitches[0]?.rate ?? 400;

  const components: ClusterComponent[] = [];
  const links: FabricLink[] = [];

  const addLink = (link: FabricLink) => links.push(link);

  // --- DGX nodes ---------------------------------------------------------
  for (const node of nodes) {
    components.push({
      id: node.id,
      kind: "dgx",
      label: node.hostname || node.id,
      role: `${node.systemType} compute node`,
      nodeId: node.id,
      sourcing: "documented",
    });
  }

  // --- Compute fabric ----------------------------------------------------
  // Reused from fabricInventory so the graph and the InfiniBand tools cannot
  // disagree about a switch's LID, GUID or name.
  const toSwitch = (
    sw: FabricSwitch,
    network: FabricNetworkId,
    idPrefix: string,
  ): ClusterSwitch => ({
    id: `${idPrefix}-${sw.role}-${sw.index}`,
    kind: "switch",
    label: sw.name,
    network,
    tier: sw.role,
    index: sw.index,
    model: sw.model,
    portCount: sw.portCount,
    rateGbs: sw.rate,
    lid: sw.lid,
    guid: sw.guid,
    sourcing: "documented",
  });

  const computeLeaves = computeSwitches
    .filter((s) => s.role === "leaf")
    .map((s) => toSwitch(s, "compute", "compute"));
  const computeSpines = computeSwitches
    .filter((s) => s.role === "spine")
    .map((s) => toSwitch(s, "compute", "compute"));
  components.push(...computeSpines, ...computeLeaves);

  // Rail-optimized: leaf i takes HCA i -- the NIC paired with GPU i -- from
  // every node, so same-rail traffic between any two nodes is one hop.
  for (const node of nodes) {
    node.hcas?.forEach((_hca, rail) => {
      const leaf = computeLeaves[rail];
      if (!leaf) return;
      addLink({
        id: `compute-${node.id}-rail${rail}`,
        network: "compute",
        from: node.id,
        to: leaf.id,
        rateGbs: computeRate,
        rail,
        sourcing: "inferred",
      });
    });
  }

  // Full fat-tree: every leaf uplinks to every spine.
  for (const leaf of computeLeaves) {
    for (const spine of computeSpines) {
      addLink({
        id: `compute-${leaf.id}-${spine.id}`,
        network: "compute",
        from: leaf.id,
        to: spine.id,
        rateGbs: computeRate,
        sourcing: "inferred",
      });
    }
  }

  // --- Storage fabric ----------------------------------------------------
  const storageSpec = getSwitchSpec(computeModel);
  const storageLeaves: ClusterSwitch[] = [];
  for (let i = 0; i < STORAGE_LEAF_COUNT; i++) {
    storageLeaves.push({
      id: `storage-leaf-${i}`,
      kind: "switch",
      label: `${computeModel}/Storage-${i}`,
      network: "storage",
      tier: "leaf",
      index: i,
      model: computeModel,
      portCount: 64,
      rateGbs: computeRate,
      sourcing: "inferred",
      note: `NVIDIA publishes the total storage switch count for a full system but not the leaf and spine split. Modelled as one switch per storage port on a node, which mirrors the two dual-port ConnectX-7 cards being split across the two CPU sockets. ASIC ${storageSpec.asic}.`,
    });
  }
  components.push(...storageLeaves);

  for (const node of nodes) {
    for (let port = 0; port < STORAGE_PORTS_PER_NODE; port++) {
      const leaf = storageLeaves[port % storageLeaves.length];
      if (!leaf) continue;
      addLink({
        id: `storage-${node.id}-p${port}`,
        network: "storage",
        from: node.id,
        to: leaf.id,
        rateGbs: computeRate,
        sourcing: "inferred",
      });
    }
  }

  for (let i = 0; i < STORAGE_APPLIANCE_COUNT; i++) {
    const id = `hps-${i}`;
    components.push({
      id,
      kind: "storage",
      label: `HPS appliance ${i}`,
      role: "High-performance storage, POSIX parallel filesystem over RDMA",
      sourcing: "inferred",
      note: "NVIDIA requires a certified partner filesystem with native InfiniBand support and names no vendor in the reference architecture, so both the appliance count and the vendor are modelled.",
    });
    for (const leaf of storageLeaves) {
      addLink({
        id: `storage-${id}-${leaf.id}`,
        network: "storage",
        from: id,
        to: leaf.id,
        rateGbs: computeRate,
        sourcing: "inferred",
      });
    }
  }

  // --- Management machines -----------------------------------------------
  const headNodes = [cluster.bcmHA?.primary, cluster.bcmHA?.secondary]
    .filter((n): n is string => Boolean(n))
    .map((name, i) => {
      const host: ClusterHost = {
        id: `mgmt-${i}`,
        kind: "management",
        label: name,
        role:
          i === 0
            ? "Base Command Manager head node (primary)"
            : "Base Command Manager head node (secondary)",
        sourcing: "inferred",
        note: "NVIDIA's reference architecture lists five management servers for a full four-SU system without splitting them by role. Modelled here as the HA pair the cluster state already carries.",
      };
      return host;
    });
  components.push(...headNodes);

  const ufmNodes: ClusterHost[] = [];
  for (let i = 0; i < UFM_COUNT; i++) {
    ufmNodes.push({
      id: `ufm-${i}`,
      kind: "ufm",
      label: `UFM appliance ${i}`,
      role: "Unified Fabric Manager: subnet manager and fabric telemetry",
      sourcing: "inferred",
      note: "The reference architecture lists four UFM appliances for a full four-SU system; a pair is modelled at this scale. UFM is what makes the full configuration 127 nodes rather than 128 -- a DGX is removed to make room for its connectivity.",
    });
  }
  components.push(...ufmNodes);

  // UFM manages the InfiniBand fabrics, and attaches to the compute leaves.
  ufmNodes.forEach((ufm, i) => {
    const leaf = computeLeaves[i % Math.max(computeLeaves.length, 1)];
    if (!leaf) return;
    addLink({
      id: `compute-${ufm.id}-${leaf.id}`,
      network: "compute",
      from: ufm.id,
      to: leaf.id,
      rateGbs: computeRate,
      sourcing: "documented",
    });
  });

  // --- In-band management ------------------------------------------------
  const inBandSwitches: ClusterSwitch[] = [];
  for (let i = 0; i < IN_BAND_SWITCH_COUNT; i++) {
    inBandSwitches.push({
      id: `inband-leaf-${i}`,
      kind: "switch",
      label: `${ETHERNET_SWITCHES.inBand.model}/InBand-${i}`,
      network: "in-band",
      tier: "leaf",
      index: i,
      model: ETHERNET_SWITCHES.inBand.model,
      portCount: ETHERNET_SWITCHES.inBand.portCount,
      rateGbs: ETHERNET_SWITCHES.inBand.rateGbs,
      sourcing: "inferred",
      note: "The switch model and the 100 Gb/s bonded node links are documented; the count at this cluster size is modelled as a pair, which is what bonding two node ports for resiliency requires.",
    });
  }
  components.push(...inBandSwitches);

  // Two bonded ports per node, one to each switch, so losing a switch does
  // not take the node off the management network.
  const inBandClients: ClusterComponent[] = components.filter(
    (c) =>
      c.kind === "dgx" ||
      c.kind === "management" ||
      c.kind === "ufm" ||
      c.kind === "storage",
  );
  for (const client of inBandClients) {
    inBandSwitches.forEach((sw, i) => {
      addLink({
        id: `inband-${client.id}-${i}`,
        network: "in-band",
        from: client.id,
        to: sw.id,
        rateGbs: ETHERNET_SWITCHES.inBand.rateGbs,
        sourcing: "inferred",
      });
    });
  }

  // --- Out-of-band management --------------------------------------------
  const oobSwitches: ClusterSwitch[] = [];
  for (let i = 0; i < OOB_SWITCH_COUNT; i++) {
    oobSwitches.push({
      id: `oob-leaf-${i}`,
      kind: "switch",
      label: `${ETHERNET_SWITCHES.oob.model}/OOB-${i}`,
      network: "oob",
      tier: "leaf",
      index: i,
      model: ETHERNET_SWITCHES.oob.model,
      portCount: ETHERNET_SWITCHES.oob.portCount,
      rateGbs: ETHERNET_SWITCHES.oob.rateGbs,
      sourcing: "inferred",
      note: "Switch model and 1 Gb/s copper media are documented; the count at this cluster size is modelled.",
    });
  }
  components.push(...oobSwitches);

  // The OOB network reaches the management port of every device, not just
  // the BMCs -- switches and storage included.
  const oobClients = components.filter(
    (c) => !oobSwitches.some((s) => s.id === c.id),
  );
  oobClients.forEach((client, i) => {
    const sw = oobSwitches[i % Math.max(oobSwitches.length, 1)];
    if (!sw) return;
    addLink({
      id: `oob-${client.id}`,
      network: "oob",
      from: client.id,
      to: sw.id,
      rateGbs: ETHERNET_SWITCHES.oob.rateGbs,
      sourcing: "documented",
    });
  });

  // Documented: OOB is uplinked to in-band so management nodes reach it at
  // high speed. This is the one deliberate crossing between the two planes.
  oobSwitches.forEach((oob, i) => {
    const target = inBandSwitches[i % Math.max(inBandSwitches.length, 1)];
    if (!target) return;
    addLink({
      id: `oob-uplink-${i}`,
      network: "in-band",
      from: oob.id,
      to: target.id,
      rateGbs: ETHERNET_SWITCHES.inBand.rateGbs,
      sourcing: "documented",
    });
  });

  const nodeCount = nodes.length;
  const suCount = suCountForNodes(nodeCount);

  const caveats = [
    "NVIDIA's reference architecture describes systems of 31 to 127 DGX nodes. A cluster smaller than one scalable unit is below its smallest published configuration, so switch and appliance counts at this size are modelled rather than documented.",
    "Per-port wiring is not published. Which switch port a cable lands in is modelled; the switch models, media, rates and per-SU switch counts are documented.",
    "Rack, row and PDU placement is not modelled. The reference architecture lists 38 racks and 108 PDUs for a 127-node system but does not publish a per-rack layout.",
    "The reference architecture calls the out-of-band network physically isolated in one place and logically separated in another. The two statements disagree; this model draws it as a separate network that is uplinked to in-band, which is what the cable tables show.",
  ];
  if (suCount > 1) {
    caveats.push(
      `This cluster spans ${suCount} scalable units, but the compute fabric is modelled at one SU so it matches what ibswitches and ibnetdiscover report. See SU_FABRIC_TABLE for the published per-SU switch counts.`,
    );
  }

  return {
    name: cluster.name,
    nodeCount,
    suSize: SU_SIZE,
    suCount,
    networks: buildNetworks(computeModel, computeRate),
    components,
    links,
    caveats,
  };
}

/** Every link on one network. */
export function linksOnNetwork(
  topo: ClusterTopology,
  network: FabricNetworkId,
): FabricLink[] {
  return topo.links.filter((l) => l.network === network);
}

/** Every component with at least one link on a network. */
export function componentsOnNetwork(
  topo: ClusterTopology,
  network: FabricNetworkId,
): ClusterComponent[] {
  const ids = new Set<string>();
  for (const link of linksOnNetwork(topo, network)) {
    ids.add(link.from);
    ids.add(link.to);
  }
  return topo.components.filter((c) => ids.has(c.id));
}

/**
 * The shortest hop list between two components on one network, endpoints
 * included, or null when they are not connected on it. Breadth-first: on a
 * fat tree every link costs the same, so hop count is the whole story.
 *
 * Only switches forward. Without that rule the search happily routes two
 * leaf switches through a host that happens to have a port on both, which
 * is not a path any packet takes.
 */
export function pathBetween(
  topo: ClusterTopology,
  fromId: string,
  toId: string,
  network: FabricNetworkId,
): string[] | null {
  if (fromId === toId) {
    return topo.components.some((c) => c.id === fromId) ? [fromId] : null;
  }

  const adjacency = new Map<string, string[]>();
  for (const link of linksOnNetwork(topo, network)) {
    if (!adjacency.has(link.from)) adjacency.set(link.from, []);
    if (!adjacency.has(link.to)) adjacency.set(link.to, []);
    adjacency.get(link.from)!.push(link.to);
    adjacency.get(link.to)!.push(link.from);
  }
  if (!adjacency.has(fromId) || !adjacency.has(toId)) return null;

  const transit = new Set(
    topo.components.filter(isSwitch).map((component) => component.id),
  );

  const previous = new Map<string, string>();
  const seen = new Set<string>([fromId]);
  const queue: string[] = [fromId];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current === toId) {
      const path = [current];
      let step = current;
      while (previous.has(step)) {
        step = previous.get(step)!;
        path.unshift(step);
      }
      return path;
    }
    if (current !== fromId && !transit.has(current)) continue;
    for (const next of adjacency.get(current) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      previous.set(next, current);
      queue.push(next);
    }
  }
  return null;
}

/** The compute-fabric leaf a node's rail lands on, or null if it has none. */
export function leafForRail(
  topo: ClusterTopology,
  nodeId: string,
  rail: number,
): string | null {
  const link = linksOnNetwork(topo, "compute").find(
    (l) => l.rail === rail && (l.from === nodeId || l.to === nodeId),
  );
  if (!link) return null;
  return link.from === nodeId ? link.to : link.from;
}

/**
 * The route two specific host ports take across the compute fabric.
 *
 * `pathBetween` answers "can these two machines reach each other", and on a
 * rail-optimized fabric the answer is always yes in two hops, because every
 * node has a port on every leaf. That is not the question a trace asks. A
 * packet leaves a named port on a named rail and has to stay on that rail
 * until it reaches a spine, so the hop count depends on which two ports you
 * picked, not on which two machines.
 */
export function railPath(
  topo: ClusterTopology,
  fromNodeId: string,
  fromRail: number,
  toNodeId: string,
  toRail: number,
): string[] | null {
  const fromLeaf = leafForRail(topo, fromNodeId, fromRail);
  const toLeaf = leafForRail(topo, toNodeId, toRail);
  if (!fromLeaf || !toLeaf) return null;

  // Same rail: one switch, and the pair never touches the spine layer. This
  // is what rail-optimization buys.
  if (fromLeaf === toLeaf) {
    return fromNodeId === toNodeId
      ? [fromNodeId]
      : [fromNodeId, fromLeaf, toNodeId];
  }

  const uplinks = linksOnNetwork(topo, "compute").filter(
    (l) => l.rail === undefined,
  );
  const spinesOf = (leafId: string) =>
    new Set(
      uplinks
        .filter((l) => l.from === leafId || l.to === leafId)
        .map((l) => (l.from === leafId ? l.to : l.from)),
    );
  const fromSpines = spinesOf(fromLeaf);
  const shared = [...spinesOf(toLeaf)].find((id) => fromSpines.has(id));
  if (!shared) return null;

  return [fromNodeId, fromLeaf, shared, toLeaf, toNodeId];
}

/**
 * Whether two DGX nodes reach each other on the same rail, which is the
 * one-hop case the rail-optimized design exists to produce.
 */
export function sharesRail(
  topo: ClusterTopology,
  fromNodeId: string,
  toNodeId: string,
  rail: number,
): boolean {
  const onRail = linksOnNetwork(topo, "compute").filter((l) => l.rail === rail);
  const leafFor = (nodeId: string) =>
    onRail.find((l) => l.from === nodeId)?.to ??
    onRail.find((l) => l.to === nodeId)?.from;
  const a = leafFor(fromNodeId);
  return a !== undefined && a === leafFor(toNodeId);
}
