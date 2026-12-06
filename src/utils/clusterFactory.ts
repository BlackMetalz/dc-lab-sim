import type {
  ClusterConfig,
  DGXNode,
  GPU,
  GPUType,
  BlueFieldDPU,
  InfiniBandHCA,
  BMC,
  NVLinkConnection,
  InfiniBandPort,
  BMCSensor,
} from "@/types/hardware";
import {
  getHardwareSpecs,
  type SystemType,
  type HardwareSpec,
} from "@/data/hardwareSpecs";
import {
  MANAGEMENT_NETWORKS,
  buildNodeInterfaces,
  nodeAddress,
} from "@/data/clusterNetworks";

const GPU_TYPE_MAP: Record<SystemType, GPUType> = {
  "DGX-A100": "A100-80GB",
  "DGX-H100": "H100-SXM",
  "DGX-H200": "H200-SXM",
  "DGX-B200": "B200",
  "DGX-GB200": "B200",
  "DGX-VR200": "R200",
};

// MIG profiles for A100/H100
export const MIG_PROFILES = [
  {
    id: 19,
    name: "1g.5gb",
    memory: 4.75,
    computeSlices: 14,
    gpuInstances: 1,
    maxInstances: 7,
  },
  {
    id: 20,
    name: "1g.10gb",
    memory: 9.62,
    computeSlices: 14,
    gpuInstances: 1,
    maxInstances: 4,
  },
  {
    id: 14,
    name: "2g.10gb",
    memory: 9.62,
    computeSlices: 28,
    gpuInstances: 2,
    maxInstances: 3,
  },
  {
    id: 9,
    name: "3g.20gb",
    memory: 19.5,
    computeSlices: 42,
    gpuInstances: 3,
    maxInstances: 2,
  },
  {
    id: 5,
    name: "4g.20gb",
    memory: 19.5,
    computeSlices: 56,
    gpuInstances: 4,
    maxInstances: 1,
  },
  {
    id: 0,
    name: "7g.40gb",
    memory: 39.25,
    computeSlices: 98,
    gpuInstances: 7,
    maxInstances: 1,
  },
];

function generateUUID(): string {
  const uuid = "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
  return `GPU-${uuid}`;
}

function createNVLinkConnections(specs: HardwareSpec): NVLinkConnection[] {
  return Array.from({ length: specs.nvlink.linksPerGpu }, (_, i) => ({
    linkId: i,
    status: "Active" as const,
    speed: specs.nvlink.totalBandwidthGBs,
    txErrors: 0,
    rxErrors: 0,
    replayErrors: 0,
  }));
}

function createGPU(id: number, specs: HardwareSpec): GPU {
  return {
    id,
    uuid: generateUUID(),
    name: specs.gpu.model,
    type: GPU_TYPE_MAP[specs.system.type] || "A100-80GB",
    pciAddress: `00000000:${(0x10 + id).toString(16).padStart(2, "0")}:00.0`,
    temperature: 30 + Math.random() * 10,
    powerDraw:
      specs.gpu.tdpWatts * 0.6 + Math.random() * specs.gpu.tdpWatts * 0.2,
    powerLimit: specs.gpu.tdpWatts,
    memoryTotal: specs.gpu.memoryMiB,
    memoryUsed: 0,
    utilization: 0,
    clocksSM: specs.gpu.boostClockMHz,
    clocksMem: specs.gpu.memoryClockMHz,
    eccEnabled: true,
    eccErrors: {
      singleBit: 0,
      doubleBit: 0,
      aggregated: {
        singleBit: 0,
        doubleBit: 0,
      },
    },
    migMode: false,
    migInstances: [],
    nvlinks: createNVLinkConnections(specs),
    healthStatus: "OK",
    xidErrors: [],
    persistenceMode: true,
  };
}

function createBlueFieldDPU(id: number, systemType: SystemType): BlueFieldDPU {
  // BF-2 (mt41686) for Ampere; BF-3 (mt41692) for Hopper+
  const isBF3 = systemType !== "DGX-A100";
  const deviceId = isBF3 ? "mt41692" : "mt41686";
  const firmwareVersion = isBF3 ? "24.35.2000" : "24.26.1610";
  return {
    id,
    pciAddress: `0000:${(0xa0 + id).toString(16)}:00.0`,
    devicePath: `/dev/mst/${deviceId}_pciconf${id}`,
    firmwareVersion,
    mode: {
      mode: "DPU",
      internalCpuModel: 1,
      description: "DPU mode - Arm cores own NIC resources",
    },
    ipAddress: `192.168.100.${10 + id}`,
    armOS: "Ubuntu 22.04.3 LTS",
    ovsConfigured: true,
    rshimAvailable: true,
  };
}

/**
 * Lowest LID handed to a host port. Switch LIDs live below this, at 10-13
 * for spines and 20 upwards for leaves (see `fabricInventory`), so the two
 * ranges never collide.
 */
const HOST_LID_BASE = 100;

/** Mellanox OUI, the prefix of every ConnectX port GUID. */
const HCA_GUID_PREFIX = 0x0002c903;

/**
 * A LID identifies a port within an InfiniBand subnet, so it has to be
 * unique across the whole cluster, not just within a node. Numbering by node
 * and HCA index is what lets a tool resolve a LID back to a specific port on
 * a specific host -- which is the whole premise of addressing anything in
 * band, and of tracing a route between two nodes.
 */
function createInfiniBandPort(
  portNum: number,
  specs: HardwareSpec,
  nodeId: number,
  hcaIndex: number,
): InfiniBandPort {
  const portIndex = nodeId * specs.network.hcaCount + hcaIndex;
  return {
    portNumber: portNum,
    state: "Active",
    physicalState: "LinkUp",
    rate: specs.network.portRateGbs as 100 | 200 | 400 | 800,
    lid: HOST_LID_BASE + portIndex,
    // Derived rather than random, so the same cluster reloads with the same
    // GUIDs and a GUID printed by one tool is the one another tool accepts.
    guid: `0x${HCA_GUID_PREFIX.toString(16).padStart(8, "0")}${portIndex
      .toString(16)
      .padStart(6, "0")}${portNum.toString(16).padStart(2, "0")}`,
    linkLayer: "InfiniBand",
    errors: {
      symbolErrors: 0,
      linkDowned: 0,
      portRcvErrors: 0,
      portXmitDiscards: 0,
      portXmitWait: 0,
    },
  };
}

function createInfiniBandHCA(
  id: number,
  specs: HardwareSpec,
  nodeId: number,
): InfiniBandHCA {
  const hcaDeviceIds: Record<string, string> = {
    "ConnectX-6": "mt4123",
    "ConnectX-7": "mt4129",
    "ConnectX-8": "mt4131",
    "ConnectX-9": "mt4133",
  };
  const deviceId = hcaDeviceIds[specs.network.hcaModel] || "mt4123";
  return {
    id,
    devicePath: `/dev/mst/${deviceId}_pciconf${id}`,
    caType: `${specs.network.hcaModel} HCA`,
    firmwareVersion:
      specs.network.hcaModel === "ConnectX-9"
        ? "34.42.1000"
        : specs.network.hcaModel === "ConnectX-8"
          ? "40.48.1000"
          : specs.network.hcaModel === "ConnectX-7"
            ? "28.39.1002"
            : "20.35.1012",
    ports: [createInfiniBandPort(1, specs, nodeId, id)],
  };
}

function createBMCSensors(): BMCSensor[] {
  return [
    {
      name: "CPU1 Temp",
      reading: 45,
      unit: "°C",
      status: "OK",
      upperCritical: 95,
      upperWarning: 85,
    },
    {
      name: "CPU2 Temp",
      reading: 47,
      unit: "°C",
      status: "OK",
      upperCritical: 95,
      upperWarning: 85,
    },
    {
      name: "Inlet Temp",
      reading: 22,
      unit: "°C",
      status: "OK",
      upperCritical: 45,
      upperWarning: 40,
    },
    {
      name: "Exhaust Temp",
      reading: 35,
      unit: "°C",
      status: "OK",
      upperCritical: 70,
      upperWarning: 65,
    },
    {
      name: "PSU1 Input",
      reading: 230,
      unit: "V",
      status: "OK",
      lowerCritical: 180,
      upperCritical: 264,
    },
    {
      name: "PSU2 Input",
      reading: 229,
      unit: "V",
      status: "OK",
      lowerCritical: 180,
      upperCritical: 264,
    },
    {
      name: "PSU1 Power",
      reading: 850,
      unit: "W",
      status: "OK",
      upperCritical: 3000,
    },
    {
      name: "PSU2 Power",
      reading: 840,
      unit: "W",
      status: "OK",
      upperCritical: 3000,
    },
    {
      name: "Fan1",
      reading: 5200,
      unit: "RPM",
      status: "OK",
      lowerCritical: 1000,
    },
    {
      name: "Fan2",
      reading: 5150,
      unit: "RPM",
      status: "OK",
      lowerCritical: 1000,
    },
    {
      name: "Fan3",
      reading: 5300,
      unit: "RPM",
      status: "OK",
      lowerCritical: 1000,
    },
    {
      name: "Fan4",
      reading: 5180,
      unit: "RPM",
      status: "OK",
      lowerCritical: 1000,
    },
  ];
}

/**
 * The BMC's address comes from the out-of-band network definition rather
 * than a literal here, so `ipmitool lan print` and anything that resolves a
 * BMC by address cannot disagree with the node's own interface list.
 */
function createBMC(nodeId: number): BMC {
  const oob = MANAGEMENT_NETWORKS.oob;
  return {
    ipAddress: nodeAddress(oob, nodeId),
    macAddress: oob.macFor(nodeId),
    firmwareVersion: "3.47.00",
    manufacturer: "NVIDIA",
    sensors: createBMCSensors(),
    powerState: "On",
  };
}

export function createDGXNode(
  id: number,
  systemType: SystemType = "DGX-A100",
): DGXNode {
  const specs = getHardwareSpecs(systemType);
  const cpu = specs.system.cpu;

  // Driver/CUDA versions appropriate to generation
  const driverVersions: Record<string, { driver: string; cuda: string }> = {
    Ampere: { driver: "535.129.03", cuda: "12.2" },
    Hopper: { driver: "550.54.15", cuda: "12.4" },
    Blackwell: { driver: "560.35.03", cuda: "12.6" },
    "Blackwell Ultra": { driver: "565.57.01", cuda: "12.7" },
    Rubin: { driver: "570.86.15", cuda: "12.8" },
  };
  const versions =
    driverVersions[specs.system.generation] || driverVersions["Ampere"];

  return {
    id: `dgx-${id.toString().padStart(2, "0")}`,
    hostname: `dgx-${id.toString().padStart(2, "0")}.cluster.local`,
    systemType,
    gpus: Array.from({ length: specs.gpu.count }, (_, i) =>
      createGPU(i, specs),
    ),
    dpus: Array.from({ length: 2 }, (_, i) =>
      createBlueFieldDPU(i, systemType),
    ),
    hcas: Array.from({ length: specs.network.hcaCount }, (_, i) =>
      createInfiniBandHCA(i, specs, id),
    ),
    bmc: createBMC(id),
    networkInterfaces: buildNodeInterfaces(id),
    cpuModel: `${cpu.model} ${cpu.coresPerSocket}-Core Processor`,
    cpuCount: cpu.sockets * cpu.coresPerSocket,
    ramTotal: specs.system.systemMemoryGB,
    ramUsed: 128,
    osVersion: "Ubuntu 22.04.3 LTS",
    kernelVersion: "5.15.0-91-generic",
    nvidiaDriverVersion: versions.driver,
    cudaVersion: versions.cuda,
    healthStatus: "OK",
    slurmState: "idle",
  };
}

/**
 * Validates that an unknown value has the structural shape of a ClusterConfig
 * with non-null nodes that each carry an id and a gpus array. Used on persist
 * rehydrate to reject corrupted/partial localStorage blobs before they reach
 * components that iterate nodes/gpus unguarded.
 */
export function isValidCluster(value: unknown): value is ClusterConfig {
  if (!value || typeof value !== "object") return false;
  const c = value as Partial<ClusterConfig>;
  if (!Array.isArray(c.nodes) || c.nodes.length === 0) return false;
  return c.nodes.every(
    (n) =>
      !!n &&
      typeof n === "object" &&
      typeof n.id === "string" &&
      Array.isArray(n.gpus) &&
      n.gpus.every((g) => !!g && typeof g === "object"),
  );
}

export function createDefaultCluster(): ClusterConfig {
  return {
    name: "DGX SuperPOD",
    nodes: Array.from({ length: 8 }, (_, i) => createDGXNode(i)),
    fabricTopology: "FatTree",
    bcmHA: {
      enabled: true,
      primary: "mgmt-node0",
      secondary: "mgmt-node1",
      state: "Active",
    },
    slurmConfig: {
      controlMachine: "mgmt-node0",
      partitions: ["batch", "interactive", "gpu"],
    },
  };
}

export function createCustomCluster(
  nodeCount: number,
  systemType: SystemType,
): ClusterConfig {
  const nodes = Array.from({ length: nodeCount }, (_, i) =>
    createDGXNode(i, systemType),
  );

  return {
    name: `${systemType} Cluster`,
    nodes,
    fabricTopology: "FatTree",
    bcmHA: {
      enabled: true,
      primary: "mgmt-node0",
      secondary: "mgmt-node1",
      state: "Active",
    },
    slurmConfig: {
      controlMachine: "mgmt-node0",
      partitions: ["batch", "interactive", "gpu"],
    },
  };
}

export type { SystemType };
