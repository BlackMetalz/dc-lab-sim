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

import { getHardwareSpecs, type SystemType } from "./hardwareSpecs";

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
  | "bmc"
  | "osfp-cage" // rear-panel twin-port OSFP receptacle
  | "fabric-port"; // this node's port on one rail, where the fiber lands

export type InternalEdgeKind =
  | "nvlink" // GPU <-> NVSwitch
  | "pcie" // anything <-> PCIe switch / root port
  | "upi" // CPU socket <-> CPU socket
  | "cabling"; // adapter ASIC -> OSFP cage, and cage -> rail

/** What a network adapter is wired up to do in this chassis. */
export type AdapterRole = "compute-fabric" | "storage" | "management";

export type Sourcing = "documented" | "inferred";

export interface InternalNode {
  id: string;
  kind: InternalNodeKind;
  label: string;
  /** Rendering/grouping hint: which physical area of the chassis this sits in. */
  zone:
    | "cpu-tray"
    | "gpu-tray"
    | "network-module"
    | "storage"
    | "motherboard"
    | "rear-panel"
    | "off-chassis";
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
  /** For an OSFP cage: electrical lanes into the cage. Eight on an NDR cage. */
  lanes?: number;
  /** For an OSFP cage: the rate of one of those lanes, in Gb/s. */
  laneRateGbs?: number;
  /**
   * For an OSFP cage: how many independent optical engines the twin-port
   * module splits those lanes into. Two, each its own InfiniBand port with its
   * own LID and GUID -- this is packaging, not bandwidth sharing.
   */
  engineCount?: number;
  /**
   * For an OSFP cage: flat-top on a DGX, finned-top on a QM9700 switch. Same
   * fiber, two transceiver variants, and a finned-top module will not seat in
   * a DGX cage.
   */
  cageProfile?: "flat-top" | "finned-top";
  /** For a fabric port: which rail of the compute fabric it joins. */
  rail?: number;
  /** Extra search terms, for parts the label does not spell out. */
  aliases?: string[];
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
  /** For cabling edges: which optical engine of the twin-port cage. */
  engine?: 0 | 1;
  /** For cabling edges: lanes carried, four per engine. */
  lanes?: number;
  /**
   * For cabling edges: line rate in Gb/s. Deliberately a different field from
   * `bandwidthGBs` (GB/s) rather than a converted value: a 400 Gb/s port and
   * NVLink's 900 GB/s differ by a factor of eight in units alone, and
   * collapsing them into one number is exactly the mistake this layer exists
   * to prevent. The unit is in each field's name.
   */
  rateGbs?: number;
  /** For cabling edges: what the signal travels over. */
  media?: string;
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

// ---------------------------------------------------------------------------
// Physical layer constants
// ---------------------------------------------------------------------------

/**
 * One NDR electrical lane, PAM4 signalling. Every rate below is derived from
 * this rather than written out, so there is one place the physical layer is
 * described and the teaching copy cannot drift from the model.
 */
export const NDR_LANE_RATE_GBS = 100;

/** Lanes one optical engine takes: 4 x 100 = 400 Gb/s = one InfiniBand port. */
export const LANES_PER_ENGINE = 4;

/** Electrical lanes into one twin-port OSFP cage: two engines' worth. */
export const OSFP_LANES_PER_CAGE = LANES_PER_ENGINE * 2;

/** Strands of the MPO-12 ribbon actually lit: 4 TX + 4 RX, 4 spare. */
export const MPO_STRANDS_USED = 8;

/** Compute adapters sharing one twin-port cage, one per optical engine. */
export const ADAPTERS_PER_CAGE = 2;

/**
 * PCIe x16 bandwidth per direction, in GB/s. A 400 Gb/s port needs 50 GB/s,
 * so Gen5 carries one and Gen4 cannot -- which is why the compute adapters
 * sit behind Gen5 switches.
 */
export const PCIE_X16_GBS = { Gen4: 32, Gen5: 64 } as const;

/** One InfiniBand port's line rate in Gb/s, derived from the lane rate. */
export const PORT_RATE_GBS = LANES_PER_ENGINE * NDR_LANE_RATE_GBS;

/**
 * Total injection bandwidth per direction in GB/s: every compute adapter's
 * share of the fabric added up. Read from `hardwareSpecs` rather than restated
 * so the two cannot disagree. For a DGX H100 this is 8 x 50 = 400 GB/s, the
 * other side of the "3.2 Tb/s" figure in the datasheet.
 */
export function injectionBandwidthGBs(systemType: SystemType): number {
  const { network } = getHardwareSpecs(systemType);
  return network.hcaCount * network.interNodeBandwidthGBs;
}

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
  // Capacities are documented; socket affinity is not. Every other NUMA
  // assignment in this model comes from a PCI bus number the user guide
  // prints, and the drives are the one component it gives no address for.
  // Carrying `numaNode` here would put a core range and a "documented"
  // badge on the inspector for something nothing in the model supports.
  const NVME_NUMA_NOTE =
    "NVIDIA does not publish a PCI address for the drives, so this model " +
    "cannot say which socket they hang off. Every other NUMA assignment " +
    "here is derived from a documented bus number; this one would be a " +
    "guess, so the drives carry no NUMA node at all. On real hardware, " +
    "cat /sys/bus/pci/devices/<addr>/numa_node settles it in one command.";

  nodes.push({
    id: "nvme-os",
    kind: "nvme",
    label: "2 x 1.92TB NVMe M.2 (RAID 1, OS)",
    zone: "storage",
    sourcing: "documented",
    note: NVME_NUMA_NOTE,
  });
  nodes.push({
    id: "nvme-data",
    kind: "nvme",
    label: "8 x 3.84TB NVMe U.2 (RAID 0, data cache)",
    zone: "storage",
    sourcing: "documented",
    note: NVME_NUMA_NOTE,
  });
  // Drawn to CPU 0 so the drives are not floating, and dashed because the
  // attachment is this model's assumption. Eight U.2 drives at x4 is 32
  // lanes on a socket already carrying four GPUs, four ConnectX-7 and two
  // storage adapters, so a 4/4 split across both sockets is at least as
  // likely - which is precisely why it is not asserted.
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

  // --- Rear panel: OSFP cages and the handoff to each rail ---------------
  //
  // Four twin-port OSFP cages on the back of the chassis. Each takes eight
  // 100 Gb/s PAM4 lanes (800 Gb/s) and a twin-port transceiver splits them
  // into two independent 400 Gb/s optical engines, each with its own LID and
  // GUID. The fabric sees eight 400G ports on this node, not four 800G ones.
  //
  // Which adapter lands in which cage, and which engine carries which rail,
  // is NOT published. The model assumes adapter i -> cage floor(i/2),
  // engine i mod 2: the simplest assumption, and the one that makes the
  // 8 adapters / 4 cages / 2 modules nesting legible. Every edge and every
  // fabric port below is marked inferred because of it. Note that this makes
  // each cage serve the same two columns as one PCIe switch -- an artifact of
  // two independent guesses, not a documented relationship.
  const cageCount = Math.ceil(H100_GPU_NIC_PAIRS.length / ADAPTERS_PER_CAGE);
  for (let k = 0; k < cageCount; k++) {
    const moduleIndex = Math.floor(k / 2);
    nodes.push({
      id: `osfp${k}`,
      kind: "osfp-cage",
      label: `OSFP cage ${k} - twin-port`,
      zone: "rear-panel",
      numaNode: moduleIndex,
      lanes: OSFP_LANES_PER_CAGE,
      laneRateGbs: NDR_LANE_RATE_GBS,
      engineCount: 2,
      cageProfile: "flat-top",
      aliases: [
        "cedar",
        "cedar-7",
        "twin-port",
        "transceiver",
        "osfp",
        "mpo",
        "800g",
      ],
      sourcing: "documented",
      note: `${OSFP_LANES_PER_CAGE} electrical lanes of ${NDR_LANE_RATE_GBS} Gb/s PAM4 arrive here, ${OSFP_LANES_PER_CAGE * NDR_LANE_RATE_GBS} Gb/s in total. A twin-port transceiver splits them into two optical engines of ${LANES_PER_ENGINE} lanes each, ${PORT_RATE_GBS} Gb/s per engine, and each engine is a separate InfiniBand port with its own LID and GUID. Twin-port is packaging, not bandwidth sharing. The cage on a DGX is flat-top; the cage on a QM9700 switch is finned-top, so order the -FLT transceiver variant for this end.`,
    });
  }

  for (const pair of H100_GPU_NIC_PAIRS) {
    const i = pair.gpu;
    const cage = `osfp${Math.floor(i / ADAPTERS_PER_CAGE)}`;
    const engine = (i % ADAPTERS_PER_CAGE) as 0 | 1;

    nodes.push({
      id: `rail${i}`,
      kind: "fabric-port",
      label: `Rail ${i} - NDR ${PORT_RATE_GBS} to the rail-${i} leaf`,
      zone: "off-chassis",
      rail: i,
      sourcing: "inferred",
      note: `Rail optimisation is documented as the design: adapter ${pair.device} on every node lands on the leaf that serves rail ${i}, so a GPU ${i} all-reduce never leaves its rail. Which physical leaf port it lands on is not published. On a DGX SuperPOD all eight links go to eight separate leaves; on a BasePOD they are dual-homed four and four to two QM9700s, so rails share a leaf. The eight links are identical either way -- what differs is on the far side of the fiber.`,
    });

    // ASIC -> cage: four electrical lanes across the Cedar-7 board.
    pushEdge({
      id: `cable-${pair.device}-${cage}`,
      kind: "cabling",
      from: `hca-${pair.device}`,
      to: cage,
      engine,
      lanes: LANES_PER_ENGINE,
      rateGbs: PORT_RATE_GBS,
      media: `${LANES_PER_ENGINE} electrical lanes across Cedar-7 module ${pair.module}`,
      sourcing: "inferred",
    });

    // Cage -> rail: one MPO-12 ribbon out of one optical engine.
    pushEdge({
      id: `fiber-${cage}-e${engine}`,
      kind: "cabling",
      from: cage,
      to: `rail${i}`,
      engine,
      lanes: LANES_PER_ENGINE,
      rateGbs: PORT_RATE_GBS,
      media: `MPO-12/APC - ${MPO_STRANDS_USED} of 12 strands used: ${LANES_PER_ENGINE} TX + ${LANES_PER_ENGINE} RX`,
      sourcing: "inferred",
    });
  }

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
      "The NVMe drives have no NUMA node in this model. Socket affinity everywhere else is derived from a PCI bus number the user guide prints, and no such address is published for the drives. They are drawn attached to CPU 0 as a dashed, inferred edge purely so they are not floating; 32 lanes of U.2 on one socket is a strong enough claim that it should be measured rather than assumed.",
      "Connection codes follow the definitions in the `nvidia-smi topo -m` legend. GPU-to-GPU (NV18), GPU-to-paired-adapter (PXB) and cross-socket (SYS) are confident; the code for a cross-switch, same-socket pair should be checked against real hardware output before it is relied on.",
      "Cage and engine assignment is this model's, not NVIDIA's. The four twin-port OSFP cages and the two four-ASIC Cedar-7 modules are documented; which adapter lands in which cage, and which engine carries which rail, is not. Adapter i is drawn on cage floor(i/2), engine i mod 2. One consequence: each cage ends up serving the same two columns as one PCIe switch, so the cage boundary lines up with the dashed PCIe bracket. That alignment is an artifact of two independent guesses -- a PCIe domain and an OSFP cage are unrelated groupings.",
      "Rail n of this node is drawn landing on the leaf that serves rail n. Rail optimisation is documented as the design; the physical leaf port is not. The cluster-level model marks the same link inferred for the same reason.",
      "A DGX SuperPOD gives all eight links to eight separate leaves, which is true rail alignment. A BasePOD dual-homes them, four to each of two QM9700s, so rails share a leaf. The eight links out of the chassis are identical either way; what differs is on the far side of the fiber, and this diagram stops at the chassis.",
      "The transceiver itself is not modelled as a component. The cage on a DGX H100 is flat-top and the cage on a QM9700 is finned-top (order the -FLT variant for the DGX end), but nothing inside this chassis distinguishes the two -- the mismatch only shows up when the module will not seat.",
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
 *
 * The rear panel is deliberately absent, and `hca` must stay absent too. An
 * OSFP cage hangs off adapters only, so if an adapter could forward, Dijkstra
 * would find `gpu -> switch -> hca -> cage -> hca` and `classifyPath` would
 * label a route that leaves the chassis as PIX -- "at most a single PCIe
 * bridge". That would be a lie printed in the trace panel and in
 * `nvidia-smi topo -m`.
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
    case "cabling":
      // Deliberately above UPI. Nothing inside the chassis should ever be
      // routed through the rear panel; if a future change makes an adapter a
      // transit node, this keeps an in-chassis route from winning via a cage.
      return 1000;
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
 * Matches label, device name, interface name, kind and any explicit aliases.
 */
export function findComponents(
  topo: DGXInternalTopology,
  query: string,
): InternalNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return topo.nodes.filter((n) =>
    [
      n.label,
      n.deviceName,
      n.interfaceName,
      n.kind,
      n.role,
      n.pciAddress,
      ...(n.aliases ?? []),
    ]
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

/**
 * One leg of the physical path off this node.
 */
export interface ChainSegment {
  from: InternalNode;
  to: InternalNode;
  edge: InternalEdge;
  /** The medium, short enough for a table cell: "PCIe Gen5 x16", "MPO-12/APC". */
  label: string;
  detail: string;
  sourcing: Sourcing;
}

/**
 * The whole run from one GPU to the rail it talks over: GPU -> PCIe switch ->
 * ConnectX-7 -> Cedar-7 -> OSFP cage -> fiber -> rail n.
 *
 * This is the rear panel's own derivation, in place of the generic trace.
 * `pathBetween` deliberately cannot route through the rear panel (see
 * `isTransitNode`), so offering a cage as a trace endpoint would render an
 * empty panel; this walks the documented relations instead.
 */
export interface PhysicalChain {
  gpu: InternalNode;
  adapter: InternalNode;
  cage: InternalNode;
  port: InternalNode;
  /** Which optical engine of the twin-port cage carries this rail. */
  engine: 0 | 1;
  /** Which Cedar-7 module the adapter ASIC sits on. */
  moduleIndex: number;
  rail: number;
  nodes: InternalNode[];
  edges: InternalEdge[];
  segments: ChainSegment[];
}

/**
 * The physical chain for a GPU, or null when this topology has no cabling
 * layer -- so an architecture that has not been modelled to the rear panel
 * degrades instead of throwing.
 */
export function physicalChainForGpu(
  topo: DGXInternalTopology,
  gpuId: string,
): PhysicalChain | null {
  const gpu = getNode(topo, gpuId);
  if (!gpu || gpu.kind !== "gpu") return null;
  const adapter = pairedAdapterForGpu(topo, gpuId);
  if (!adapter) return null;

  const toCage = topo.edges.find(
    (e) =>
      e.kind === "cabling" &&
      e.from === adapter.id &&
      getNode(topo, e.to)?.kind === "osfp-cage",
  );
  if (!toCage) return null;
  const cage = getNode(topo, toCage.to);
  if (!cage) return null;

  // The same engine on the far side of the cage: a twin-port cage carries two
  // rails, and the engine is what tells them apart.
  const toRail = topo.edges.find(
    (e) =>
      e.kind === "cabling" &&
      e.from === cage.id &&
      e.engine === toCage.engine &&
      getNode(topo, e.to)?.kind === "fabric-port",
  );
  if (!toRail) return null;
  const port = getNode(topo, toRail.to);
  if (!port || port.rail === undefined) return null;

  // Take the in-chassis leg from the graph rather than describing it again,
  // so the Gen5 x16 hop is the real modelled edge.
  const inChassis = pathBetween(topo, gpu.id, adapter.id);
  if (!inChassis) return null;

  const nodeFor = (id: string) => getNode(topo, id)!;
  const segments: ChainSegment[] = [];

  inChassis.edges.forEach((edge, i) => {
    const from = nodeFor(inChassis.nodes[i]);
    const to = nodeFor(inChassis.nodes[i + 1]);
    segments.push({
      from,
      to,
      edge,
      label: edge.pcieLink ? `PCIe ${edge.pcieLink}` : edge.kind,
      detail:
        edge.pcieLink === "Gen5 x16"
          ? `${PCIE_X16_GBS.Gen5} GB/s per direction, which is what one ${PORT_RATE_GBS} Gb/s port needs (${PORT_RATE_GBS / 8} GB/s). Gen4 x16 carries ${PCIE_X16_GBS.Gen4} GB/s and would not.`
          : "",
      sourcing: edge.sourcing,
    });
  });

  segments.push({
    from: adapter,
    to: cage,
    edge: toCage,
    label: `${LANES_PER_ENGINE} x ${NDR_LANE_RATE_GBS} Gb/s PAM4`,
    detail: toCage.media ?? "",
    sourcing: toCage.sourcing,
  });
  segments.push({
    from: cage,
    to: port,
    edge: toRail,
    label: "MPO-12/APC",
    detail: toRail.media ?? "",
    sourcing: toRail.sourcing,
  });

  return {
    gpu,
    adapter,
    cage,
    port,
    engine: (toCage.engine ?? 0) as 0 | 1,
    moduleIndex: cage.numaNode ?? 0,
    rail: port.rail,
    nodes: [...inChassis.nodes.map(nodeFor), cage, port],
    edges: [...inChassis.edges, toCage, toRail],
    segments,
  };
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
