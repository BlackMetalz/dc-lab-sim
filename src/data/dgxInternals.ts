/**
 * DGX internal interconnect graph.
 *
 * A typed node/edge model of what physically sits inside a single DGX chassis
 * and how it is wired: CPU sockets, PCIe switches, GPUs, NVSwitches, network
 * adapters and storage. This is the data layer the Topology view renders, and
 * the model `nvidia-smi topo -m` should derive its matrix from rather than
 * assembling hardcoded strings.
 *
 * SOURCING
 * --------
 * Every node and edge carries a `sourcing` marker:
 *   "documented" - stated in the NVIDIA DGX H100/H200 User Guide
 *   "inferred"   - not stated by NVIDIA; derived from PCI bus numbering or
 *                  from established architecture specs, and explained inline
 *
 * This distinction matters: this app teaches for a certification exam, so a
 * plausible-looking guess presented as fact is worse than an honest gap.
 *
 * Primary source: "Introduction to NVIDIA DGX H100/H200 Systems",
 * https://docs.nvidia.com/dgx/dgxh100-user-guide/introduction-to-dgxh100.html
 */

import type { SystemType } from "./hardwareSpecs";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type InternalNodeKind =
  | "cpu-socket"
  | "pcie-switch"
  | "gpu"
  | "nvswitch"
  | "hca"
  | "dpu"
  | "nvme"
  | "bmc";

export type InternalEdgeKind =
  | "nvlink" // GPU <-> NVSwitch
  | "pcie" // anything <-> PCIe switch / root port
  | "upi"; // CPU socket <-> CPU socket

/** What a network adapter is wired up to do in this chassis. */
export type AdapterRole = "compute-fabric" | "storage" | "management";

export type Sourcing = "documented" | "inferred";

export interface InternalNode {
  id: string;
  kind: InternalNodeKind;
  label: string;
  /** Rendering/grouping hint: which physical area of the chassis this sits in. */
  zone: "cpu-tray" | "gpu-tray" | "network-module" | "storage" | "motherboard";
  /** NUMA node / CPU socket this device is affine to, where that is meaningful. */
  numaNode?: number;
  /** PCI BDF, where the device has one. */
  pciAddress?: string;
  /** Linux device name, e.g. "mlx5_0" for an HCA. */
  deviceName?: string;
  /** Network interface name, e.g. "ibp24s0". */
  interfaceName?: string;
  /** For adapters: what this adapter is for. */
  role?: AdapterRole;
  /**
   * For GPUs: the compute-fabric adapter dedicated to this GPU. Explicit
   * because two GPUs share a PCIe switch with two adapters, so switch
   * membership alone cannot identify the pair.
   */
  pairedAdapterId?: string;
  sourcing: Sourcing;
  /** Why this entry is here, surfaced in the UI as a callout. */
  note?: string;
}

export interface InternalEdge {
  id: string;
  kind: InternalEdgeKind;
  from: string;
  to: string;
  /** Aggregate bandwidth of this connection in GB/s, where known. */
  bandwidthGBs?: number;
  /** For NVLink edges: how many bonded links, which is what `NV#` reports. */
  linkCount?: number;
  /** For PCIe edges: generation and width, e.g. "Gen5 x16". */
  pcieLink?: string;
  sourcing: Sourcing;
}

export interface DGXInternalTopology {
  systemType: SystemType;
  displayName: string;
  nodes: InternalNode[];
  edges: InternalEdge[];
  /** Physical cores per socket, used to build CPU affinity ranges. */
  coresPerSocket: number;
  socketCount: number;
  /** Caveats to surface in the UI rather than bury. */
  caveats: string[];
}

// ---------------------------------------------------------------------------
// DGX H100
// ---------------------------------------------------------------------------

/**
 * Documented GPU <-> compute-NIC pairing, straight from Table 6 of the user
 * guide. Each GPU gets exactly one single-port ConnectX-7. `module` is the
 * guide's "Network Module/CPU" column, which ties each group of four adapters
 * to a CPU socket.
 *
 * `nicBus` is documented. `gpuBus` is inferred: on every pair the GPU sits
 * exactly three buses above its NIC, which is what you would expect if the two
 * hang off a shared PCIe switch.
 */
const H100_GPU_NIC_PAIRS: ReadonlyArray<{
  gpu: number;
  device: string;
  interfaceName: string;
  nicBus: number;
  gpuBus: number;
  module: 0 | 1;
}> = [
  {
    gpu: 0,
    device: "mlx5_0",
    interfaceName: "ibp24s0",
    nicBus: 0x18,
    gpuBus: 0x1b,
    module: 0,
  },
  {
    gpu: 1,
    device: "mlx5_3",
    interfaceName: "ibp64s0",
    nicBus: 0x40,
    gpuBus: 0x43,
    module: 0,
  },
  {
    gpu: 2,
    device: "mlx5_4",
    interfaceName: "ibp79s0",
    nicBus: 0x4f,
    gpuBus: 0x52,
    module: 0,
  },
  {
    gpu: 3,
    device: "mlx5_5",
    interfaceName: "ibp94s0",
    nicBus: 0x5e,
    gpuBus: 0x61,
    module: 0,
  },
  {
    gpu: 4,
    device: "mlx5_6",
    interfaceName: "ibp154s0",
    nicBus: 0x9a,
    gpuBus: 0x9d,
    module: 1,
  },
  {
    gpu: 5,
    device: "mlx5_9",
    interfaceName: "ibp192s0",
    nicBus: 0xc0,
    gpuBus: 0xc3,
    module: 1,
  },
  {
    gpu: 6,
    device: "mlx5_10",
    interfaceName: "ibp206s0",
    nicBus: 0xce,
    gpuBus: 0xd1,
    module: 1,
  },
  {
    gpu: 7,
    device: "mlx5_11",
    interfaceName: "ibp220s0",
    nicBus: 0xdc,
    gpuBus: 0xdf,
    module: 1,
  },
];

/** Documented dual-port adapters for storage and in-band management. */
const H100_SERVICE_ADAPTERS: ReadonlyArray<{
  slot: number;
  bus: number;
  devices: [string, string];
  role: AdapterRole;
}> = [
  { slot: 2, bus: 0x29, devices: ["mlx5_1", "mlx5_2"], role: "storage" },
  { slot: 3, bus: 0x82, devices: ["irdma0", "irdma1"], role: "management" },
  { slot: 1, bus: 0xaa, devices: ["mlx5_7", "mlx5_8"], role: "storage" },
];

const hex = (bus: number): string =>
  `0000:${bus.toString(16).padStart(2, "0")}:00.0`;

/**
 * Socket affinity from PCI bus number. On a two-socket Xeon platform buses
 * 0x00-0x7f are enumerated under socket 0 and 0x80-0xff under socket 1, which
 * is consistent with every documented address in the user guide.
 */
export function socketForBus(bus: number): number {
  return bus < 0x80 ? 0 : 1;
}

function buildDgxH100(): DGXInternalTopology {
  const nodes: InternalNode[] = [];
  const edges: InternalEdge[] = [];

  const pushEdge = (e: InternalEdge) => edges.push(e);

  // --- CPU sockets -------------------------------------------------------
  for (let s = 0; s < 2; s++) {
    nodes.push({
      id: `cpu${s}`,
      kind: "cpu-socket",
      label: `CPU ${s} - Intel Xeon 8480C`,
      zone: "cpu-tray",
      numaNode: s,
      sourcing: "documented",
      note: "56 cores. The DGX H100 has two sockets, so every device is affine to one of them - that affinity is what `nvidia-smi topo -m` reports in its NUMA column.",
    });
  }
  pushEdge({
    id: "upi-cpu0-cpu1",
    kind: "upi",
    from: "cpu0",
    to: "cpu1",
    sourcing: "inferred",
  });

  // --- PCIe switches -----------------------------------------------------
  // Inferred: NVIDIA does not publish the switch count. Four switches, each
  // carrying two GPUs and their two paired NICs, accounts for all 8 GPUs and
  // all 8 compute NICs and matches the +3 bus offset within each pair.
  for (let sw = 0; sw < 4; sw++) {
    const socket = sw < 2 ? 0 : 1;
    nodes.push({
      id: `pcie-sw${sw}`,
      kind: "pcie-switch",
      label: `PCIe Gen5 switch ${sw}`,
      zone: "network-module",
      numaNode: socket,
      sourcing: "inferred",
      note: "Switch count is not published by NVIDIA. Modelled as two GPUs plus their two paired ConnectX-7 adapters per switch, which is what the PCI bus numbering implies.",
    });
    pushEdge({
      id: `pcie-cpu${socket}-sw${sw}`,
      kind: "pcie",
      from: `cpu${socket}`,
      to: `pcie-sw${sw}`,
      pcieLink: "Gen5 x16",
      sourcing: "inferred",
    });
  }

  // --- NVSwitches --------------------------------------------------------
  for (let i = 0; i < 4; i++) {
    nodes.push({
      id: `nvsw${i}`,
      kind: "nvswitch",
      label: `NVSwitch ${i} (4th gen)`,
      zone: "gpu-tray",
      sourcing: "documented",
      note: "All eight GPUs connect to every NVSwitch, which is why any GPU pair gets the full 900 GB/s and why `topo -m` shows NV18 everywhere rather than a mix.",
    });
  }

  // --- GPUs, their paired NICs, and the PCIe switch they share -----------
  for (const pair of H100_GPU_NIC_PAIRS) {
    const socket = socketForBus(pair.gpuBus);
    const sw = `pcie-sw${Math.floor(pair.gpu / 2)}`;

    nodes.push({
      id: `gpu${pair.gpu}`,
      kind: "gpu",
      label: `GPU ${pair.gpu} - H100 SXM5 80GB`,
      zone: "gpu-tray",
      numaNode: socket,
      pciAddress: hex(pair.gpuBus),
      pairedAdapterId: `hca-${pair.device}`,
      sourcing: "inferred",
      note: "GPU bus address inferred from the documented NIC address of its pair (consistently +3).",
    });

    nodes.push({
      id: `hca-${pair.device}`,
      kind: "hca",
      label: `ConnectX-7 (${pair.device})`,
      zone: "network-module",
      numaNode: socket,
      pciAddress: hex(pair.nicBus),
      deviceName: pair.device,
      interfaceName: pair.interfaceName,
      role: "compute-fabric",
      sourcing: "documented",
      note: `Single-port NDR 400Gb/s, dedicated to GPU ${pair.gpu}. Not a card in a slot: this is one of four ConnectX-7 ASICs on Cedar-7 module ${pair.module}. This one-NIC-per-GPU pairing is what makes the east-west fabric rail-optimized: GPU ${pair.gpu} on every node talks over the same rail.`,
    });

    // GPU and its NIC both hang off the shared PCIe switch.
    pushEdge({
      id: `pcie-${sw}-gpu${pair.gpu}`,
      kind: "pcie",
      from: sw,
      to: `gpu${pair.gpu}`,
      pcieLink: "Gen5 x16",
      sourcing: "inferred",
    });
    pushEdge({
      id: `pcie-${sw}-${pair.device}`,
      kind: "pcie",
      from: sw,
      to: `hca-${pair.device}`,
      pcieLink: "Gen5 x16",
      sourcing: "inferred",
    });

    // Every GPU has 18 NVLink4 links spread across the four NVSwitches.
    for (let i = 0; i < 4; i++) {
      pushEdge({
        id: `nvlink-gpu${pair.gpu}-nvsw${i}`,
        kind: "nvlink",
        from: `gpu${pair.gpu}`,
        to: `nvsw${i}`,
        linkCount: i < 2 ? 5 : 4, // 18 links split 5/5/4/4 across 4 switches
        bandwidthGBs: 225,
        sourcing: "inferred",
      });
    }
  }

  // --- Storage and management adapters -----------------------------------
  for (const a of H100_SERVICE_ADAPTERS) {
    const socket = socketForBus(a.bus);
    a.devices.forEach((dev, port) => {
      nodes.push({
        id: `hca-${dev}`,
        kind: "hca",
        label: `ConnectX-7 dual-port (${dev})`,
        zone: "motherboard",
        numaNode: socket,
        pciAddress: `0000:${a.bus.toString(16).padStart(2, "0")}:00.${port}`,
        deviceName: dev,
        role: a.role,
        sourcing: "documented",
        note:
          a.role === "storage"
            ? `Slot ${a.slot}. Storage traffic, kept off the compute fabric so north-south I/O cannot contend with NCCL.`
            : `Slot ${a.slot}. In-band management.`,
      });
      pushEdge({
        id: `pcie-cpu${socket}-${dev}`,
        kind: "pcie",
        from: `cpu${socket}`,
        to: `hca-${dev}`,
        pcieLink: "Gen5 x16",
        sourcing: "inferred",
      });
    });
  }

  // --- Storage -----------------------------------------------------------
  nodes.push({
    id: "nvme-os",
    kind: "nvme",
    label: "2 x 1.92TB NVMe M.2 (RAID 1, OS)",
    zone: "storage",
    numaNode: 0,
    sourcing: "documented",
  });
  nodes.push({
    id: "nvme-data",
    kind: "nvme",
    label: "8 x 3.84TB NVMe U.2 (RAID 0, data cache)",
    zone: "storage",
    numaNode: 0,
    sourcing: "documented",
  });
  pushEdge({
    id: "pcie-cpu0-nvme-os",
    kind: "pcie",
    from: "cpu0",
    to: "nvme-os",
    sourcing: "inferred",
  });
  pushEdge({
    id: "pcie-cpu0-nvme-data",
    kind: "pcie",
    from: "cpu0",
    to: "nvme-data",
    sourcing: "inferred",
  });

  // --- BMC ---------------------------------------------------------------
  nodes.push({
    id: "bmc",
    kind: "bmc",
    label: "BMC (out-of-band management)",
    zone: "motherboard",
    sourcing: "documented",
    note: "Reachable over the dedicated management port with ipmitool whether or not the host OS is up.",
  });
  pushEdge({
    id: "pcie-cpu0-bmc",
    kind: "pcie",
    from: "cpu0",
    to: "bmc",
    sourcing: "inferred",
  });

  return {
    systemType: "DGX-H100",
    displayName: "NVIDIA DGX H100",
    nodes,
    edges,
    coresPerSocket: 56,
    socketCount: 2,
    caveats: [
      "A standard DGX H100 ships with ConnectX-7 adapters, not BlueField DPUs. The 2022 datasheet listed 2 x dual-port BlueField-3 for storage and in-band management; the current user guide and 2024 datasheet list 2 x dual-port ConnectX-7 instead. NVIDIA's networking docs describe both as supported storage I/O options, so BlueField-3 on a DGX H100 is a configuration choice rather than a fixed part. The DGX B200 ships with both.",
      "NVIDIA does not publish the PCIe switch count or layout. The four-switch arrangement here is inferred from PCI bus numbering and is marked as such on every affected node and edge.",
      "GPU PCI addresses are inferred from the documented addresses of their paired adapters.",
      "Connection codes follow the definitions in the `nvidia-smi topo -m` legend. GPU-to-GPU (NV18), GPU-to-paired-adapter (PXB) and cross-socket (SYS) are confident; the code for a cross-switch, same-socket pair should be checked against real hardware output before it is relied on.",
    ],
  };
}

export const DGX_H100_INTERNALS: DGXInternalTopology = buildDgxH100();

/**
 * DGX H200 is the same chassis and the same interconnect as the H100; only the
 * GPU memory differs, which does not change the graph.
 */
export const DGX_H200_INTERNALS: DGXInternalTopology = {
  ...DGX_H100_INTERNALS,
  systemType: "DGX-H200",
  displayName: "NVIDIA DGX H200",
  nodes: DGX_H100_INTERNALS.nodes.map((n) =>
    n.kind === "gpu"
      ? { ...n, label: n.label.replace("H100 SXM5 80GB", "H200 SXM5 141GB") }
      : n,
  ),
};

const TOPOLOGIES: Partial<Record<SystemType, DGXInternalTopology>> = {
  "DGX-H100": DGX_H100_INTERNALS,
  "DGX-H200": DGX_H200_INTERNALS,
};

/**
 * Returns the internal topology for a system, or null when it has not been
 * modelled yet. Callers should treat null as "fall back to the existing
 * NVLink-only view" rather than substituting another architecture's graph.
 */
export function getInternalTopology(
  systemType: SystemType,
): DGXInternalTopology | null {
  return TOPOLOGIES[systemType] ?? null;
}

/** The architectures whose internals have been modelled, in display order. */
export const MODELLED_SYSTEMS: SystemType[] = (
  Object.keys(TOPOLOGIES) as SystemType[]
).filter((s) => TOPOLOGIES[s] !== undefined);

export function isInternalTopologyAvailable(systemType: SystemType): boolean {
  return getInternalTopology(systemType) !== null;
}

// ---------------------------------------------------------------------------
// Derivations
// ---------------------------------------------------------------------------

export function getNode(
  topo: DGXInternalTopology,
  id: string,
): InternalNode | undefined {
  return topo.nodes.find((n) => n.id === id);
}

export function getNodesByKind(
  topo: DGXInternalTopology,
  kind: InternalNodeKind,
): InternalNode[] {
  return topo.nodes.filter((n) => n.kind === kind);
}

/** Adjacency list, built once per call site. */
function buildAdjacency(
  topo: DGXInternalTopology,
): Map<string, Array<{ to: string; edge: InternalEdge }>> {
  const adj = new Map<string, Array<{ to: string; edge: InternalEdge }>>();
  for (const n of topo.nodes) adj.set(n.id, []);
  for (const e of topo.edges) {
    adj.get(e.from)?.push({ to: e.to, edge: e });
    adj.get(e.to)?.push({ to: e.from, edge: e });
  }
  return adj;
}

export interface TopologyPath {
  /** Node ids from source to destination, inclusive. */
  nodes: string[];
  edges: InternalEdge[];
}

/**
 * Edge traversal cost. NVLink is cheapest so a GPU-to-GPU query reports the
 * NVLink route traffic actually takes, rather than an equal-hop-count path
 * back down through the PCIe tree. Crossing sockets is costliest.
 */
/**
 * Whether a component can forward traffic on behalf of others. Only switching
 * fabric can: GPUs, adapters, drives and the BMC are endpoints, so a path may
 * reach them but never pass through them.
 */
function isTransitNode(kind: InternalNodeKind): boolean {
  return kind === "cpu-socket" || kind === "pcie-switch" || kind === "nvswitch";
}

function edgeCost(edge: InternalEdge): number {
  switch (edge.kind) {
    case "nvlink":
      return 1;
    case "pcie":
      return 10;
    case "upi":
      return 100;
  }
}

/**
 * Lowest-cost path between two components. Dijkstra rather than plain BFS:
 * several routes often share a hop count, and which one is reported changes
 * the answer, so the tie must be broken deliberately and not by insertion
 * order.
 */
export function pathBetween(
  topo: DGXInternalTopology,
  fromId: string,
  toId: string,
): TopologyPath | null {
  if (!getNode(topo, fromId) || !getNode(topo, toId)) return null;
  if (fromId === toId) return { nodes: [fromId], edges: [] };

  const adj = buildAdjacency(topo);
  const dist = new Map<string, number>([[fromId, 0]]);
  const prev = new Map<string, { node: string; edge: InternalEdge }>();
  const settled = new Set<string>();

  for (;;) {
    let current: string | null = null;
    let best = Number.POSITIVE_INFINITY;
    for (const [id, d] of dist) {
      if (!settled.has(id) && d < best) {
        best = d;
        current = id;
      }
    }
    if (current === null) break;
    if (current === toId) break;
    settled.add(current);

    const currentKind = getNode(topo, current)?.kind;
    const canForward =
      current === fromId ||
      (currentKind !== undefined && isTransitNode(currentKind));
    if (!canForward) continue;

    for (const { to, edge } of adj.get(current) ?? []) {
      if (settled.has(to)) continue;
      const next = best + edgeCost(edge);
      if (next < (dist.get(to) ?? Number.POSITIVE_INFINITY)) {
        dist.set(to, next);
        prev.set(to, { node: current, edge });
      }
    }
  }

  if (!dist.has(toId)) return null;

  const nodes: string[] = [toId];
  const edges: InternalEdge[] = [];
  let cursor = toId;
  while (cursor !== fromId) {
    const step = prev.get(cursor);
    if (!step) return null;
    edges.unshift(step.edge);
    nodes.unshift(step.node);
    cursor = step.node;
  }
  return { nodes, edges };
}

/** The connection codes `nvidia-smi topo -m` prints. */
export type TopoCode =
  | "X"
  | "PIX"
  | "PXB"
  | "PHB"
  | "NODE"
  | "SYS"
  | `NV${number}`;

/**
 * Classify a path into the code `nvidia-smi topo -m` would print for it.
 *
 *   X    - self
 *   NV#  - bonded NVLinks
 *   PIX  - at most one PCIe bridge
 *   PXB  - multiple PCIe bridges, without reaching the host bridge
 *   PHB  - traverses the PCIe host bridge (the CPU)
 *   NODE - crosses host bridges inside one NUMA node
 *   SYS  - crosses the SMP interconnect between NUMA nodes
 */
export function classifyPath(
  topo: DGXInternalTopology,
  fromId: string,
  toId: string,
): TopoCode {
  if (fromId === toId) return "X";

  const path = pathBetween(topo, fromId, toId);
  if (!path) return "SYS";

  const nvlinkEdges = path.edges.filter((e) => e.kind === "nvlink");
  if (nvlinkEdges.length > 0 && path.edges.every((e) => e.kind === "nvlink")) {
    // GPU -> NVSwitch -> GPU. Report the per-GPU bonded link total.
    const from = getNode(topo, fromId);
    if (from?.kind === "gpu") {
      const total = topo.edges
        .filter(
          (e) => e.kind === "nvlink" && (e.from === fromId || e.to === fromId),
        )
        .reduce((sum, e) => sum + (e.linkCount ?? 0), 0);
      return `NV${total}`;
    }
  }

  if (path.edges.some((e) => e.kind === "upi")) return "SYS";

  const a = getNode(topo, fromId);
  const b = getNode(topo, toId);
  if (
    a?.numaNode !== undefined &&
    b?.numaNode !== undefined &&
    a.numaNode !== b.numaNode
  ) {
    return "SYS";
  }

  const switchHops = path.nodes.filter(
    (id) => getNode(topo, id)?.kind === "pcie-switch",
  ).length;
  const crossesCpu = path.nodes.some(
    (id) => getNode(topo, id)?.kind === "cpu-socket",
  );

  // Reaching the CPU means traversing the PCIe host bridge.
  if (crossesCpu) return "PHB";
  // A PCIe switch presents an upstream port plus downstream ports, so even one
  // switch is several bridges. That is why a DGX H100 reports its GPU-to-paired
  // -adapter hop as PXB and not PIX.
  if (switchHops >= 1) return "PXB";
  return "PIX";
}

/**
 * Linux CPU affinity range for a device, as `topo -m` prints it. Two sockets of
 * 56 physical cores enumerate as 0-55 / 56-111 with hyperthread siblings
 * continuing at 112.
 */
export function cpuAffinityForSocket(
  topo: DGXInternalTopology,
  socket: number,
): string {
  const n = topo.coresPerSocket;
  const total = n * topo.socketCount;
  const lo = socket * n;
  return `${lo}-${lo + n - 1},${total + lo}-${total + lo + n - 1}`;
}

/** The compute-fabric adapter dedicated to a given GPU, if there is one. */
export function pairedAdapterForGpu(
  topo: DGXInternalTopology,
  gpuId: string,
): InternalNode | undefined {
  const gpu = getNode(topo, gpuId);
  if (!gpu?.pairedAdapterId) return undefined;
  return getNode(topo, gpu.pairedAdapterId);
}

/**
 * Free-text component search, for the "where is X?" interaction.
 * Matches label, device name, interface name and kind.
 */
export function findComponents(
  topo: DGXInternalTopology,
  query: string,
): InternalNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return topo.nodes.filter((n) =>
    [n.label, n.deviceName, n.interfaceName, n.kind, n.role, n.pciAddress]
      .filter((v): v is string => typeof v === "string")
      .some((v) => v.toLowerCase().includes(q)),
  );
}

// ---------------------------------------------------------------------------
// Explanations
// ---------------------------------------------------------------------------

/**
 * The legend `nvidia-smi topo -m` prints for a code, so the diagram and the
 * terminal tell the same story.
 */
export function explainTopoCode(code: TopoCode): string {
  if (code.startsWith("NV")) {
    const n = code.slice(2);
    return `Connection traversing a bonded set of ${n} NVLinks.`;
  }
  switch (code) {
    case "X":
      return "Self.";
    case "PIX":
      return "Connection traversing at most a single PCIe bridge.";
    case "PXB":
      return "Connection traversing multiple PCIe bridges, without traversing the PCIe Host Bridge.";
    case "PHB":
      return "Connection traversing PCIe as well as a PCIe Host Bridge (typically the CPU).";
    case "NODE":
      return "Connection traversing PCIe as well as the interconnect between PCIe Host Bridges within a NUMA node.";
    case "SYS":
      return "Connection traversing PCIe as well as the SMP interconnect between NUMA nodes (e.g. QPI/UPI).";
    default:
      return "";
  }
}

/** One step along a traced route. */
export interface PathHop {
  node: InternalNode;
  /** The edge taken to arrive at this node; absent on the first hop. */
  via?: InternalEdge;
}

export interface PathExplanation {
  from: InternalNode;
  to: InternalNode;
  code: TopoCode;
  meaning: string;
  hops: PathHop[];
  /** True when both endpoints sit on the same CPU socket. */
  sameNuma: boolean;
  /** Whether the route stays on NVLink the whole way. */
  allNvlink: boolean;
}

/**
 * Trace a route between two components and explain what it costs, in the same
 * vocabulary `nvidia-smi topo -m` uses.
 */
export function describePath(
  topo: DGXInternalTopology,
  fromId: string,
  toId: string,
): PathExplanation | null {
  const from = getNode(topo, fromId);
  const to = getNode(topo, toId);
  if (!from || !to) return null;

  const path = pathBetween(topo, fromId, toId);
  if (!path) return null;

  const hops: PathHop[] = path.nodes.map((id, i) => {
    const node = getNode(topo, id);
    if (!node) throw new Error(`path references unknown node ${id}`);
    return i === 0 ? { node } : { node, via: path.edges[i - 1] };
  });

  const code = classifyPath(topo, fromId, toId);

  return {
    from,
    to,
    code,
    meaning: explainTopoCode(code),
    hops,
    sameNuma:
      from.numaNode !== undefined &&
      to.numaNode !== undefined &&
      from.numaNode === to.numaNode,
    allNvlink:
      path.edges.length > 0 && path.edges.every((e) => e.kind === "nvlink"),
  };
}

export interface TopoMatrixRow {
  gpu: InternalNode;
  /** Codes against every GPU, then against every compute-fabric adapter. */
  cells: TopoCode[];
  cpuAffinity: string;
  numaNode: number;
}

export interface TopoMatrix {
  gpus: InternalNode[];
  adapters: InternalNode[];
  rows: TopoMatrixRow[];
}

/** Numeric suffix of an `mlx5_N` device name, for sorting. */
function mlxIndex(node: InternalNode): number {
  const m = /^mlx5_(\d+)$/.exec(node.deviceName ?? "");
  return m ? Number(m[1]) : Number.POSITIVE_INFINITY;
}

/**
 * Build the matrix `nvidia-smi topo -m` prints, derived from the graph rather
 * than assembled from fixed strings.
 *
 * Columns cover every `mlx5` adapter, storage and management ones included,
 * ordered by device number -- that is what the real tool lists. Adapters with
 * another driver (the Intel `irdma` ports) do not appear under these names.
 */
export function buildTopoMatrix(topo: DGXInternalTopology): TopoMatrix {
  const gpus = getNodesByKind(topo, "gpu");
  const adapters = getNodesByKind(topo, "hca")
    .filter((n) => /^mlx5_\d+$/.test(n.deviceName ?? ""))
    .sort((a, b) => mlxIndex(a) - mlxIndex(b));

  const rows: TopoMatrixRow[] = gpus.map((gpu) => ({
    gpu,
    cells: [
      ...gpus.map((other) => classifyPath(topo, gpu.id, other.id)),
      ...adapters.map((a) => classifyPath(topo, gpu.id, a.id)),
    ],
    cpuAffinity: cpuAffinityForSocket(topo, gpu.numaNode ?? 0),
    numaNode: gpu.numaNode ?? 0,
  }));

  return { gpus, adapters, rows };
}

/** Components worth offering as trace endpoints, grouped for a picker. */
export function traceableComponents(
  topo: DGXInternalTopology,
): Array<{ group: string; nodes: InternalNode[] }> {
  const group = (label: string, nodes: InternalNode[]) => ({
    group: label,
    nodes,
  });
  return [
    group("GPUs", getNodesByKind(topo, "gpu")),
    group(
      "Compute fabric adapters",
      getNodesByKind(topo, "hca").filter((n) => n.role === "compute-fabric"),
    ),
    group(
      "Storage / management adapters",
      getNodesByKind(topo, "hca").filter((n) => n.role !== "compute-fabric"),
    ),
    group("CPU sockets", getNodesByKind(topo, "cpu-socket")),
    group("NVSwitches", getNodesByKind(topo, "nvswitch")),
    group("PCIe switches", getNodesByKind(topo, "pcie-switch")),
    group("Storage", getNodesByKind(topo, "nvme")),
  ].filter((g) => g.nodes.length > 0);
}
