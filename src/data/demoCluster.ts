/**
 * A worked example of a cluster that is not the reference architecture.
 *
 * `clusterTopology.ts` derives a graph from whatever cluster the simulator is
 * running, which keeps the Topology tab honest about the machines you are
 * typing commands against, but it can only ever draw a skeleton: four
 * networks, one switch tier each, no racks, no power, no edge.
 *
 * This module is the opposite trade. It is a fixed, hand-sized design for 30
 * HGX B300 nodes, written out far enough that you can cost it: every switch
 * declares its port inventory, every drawn line declares how many fibres it
 * stands for, and every rack declares what it draws from the floor. 30 is
 * deliberately not a round number and not a multiple of the RA's 72-node
 * scalable unit, because real orders are not either, and most of the
 * interesting decisions only appear once the arithmetic stops coming out
 * even.
 *
 * Sourcing follows `dgxInternals.ts`: `documented` means NVIDIA publishes it,
 * `inferred` means this model worked it out. Anything `documented` also
 * carries a `sourceRef` into `demoClusterSources.ts`.
 */

import type { Sourcing } from "@/data/dgxInternals";
import type { SourceRef } from "@/data/demoClusterSources";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type DemoFabricId = "compute" | "storage" | "in-band" | "oob" | "border";

export const ALL_FABRICS: DemoFabricId[] = [
  "compute",
  "storage",
  "in-band",
  "oob",
  "border",
];

export type DemoDeviceKind =
  | "compute-node"
  | "switch"
  | "ufm"
  | "hps-appliance"
  | "nfs"
  | "control-plane"
  | "object-node"
  | "firewall"
  | "bastion"
  | "pdu"
  | "external";

export type PortRole = "down" | "up" | "host" | "mgmt" | "fnm";

export type PortCage =
  | "OSFP"
  | "QSFP112"
  | "QSFP56-DD"
  | "QSFP28"
  | "RJ45"
  | "SFP28";

export interface DemoPortGroup {
  /** Logical links, which is what plugs in at the far end. */
  count: number;
  rateGbs: number;
  role: PortRole;
  cage: PortCage;
  fabric: DemoFabricId;
  /**
   * Chassis ports these links occupy. Lower than `count` wherever a breakout
   * splits one port into several links - the distinction is the whole reason
   * eleven 100G management uplinks cost a spine three ports rather than
   * eleven, and the reason a port budget counted in links comes out wrong.
   */
  portsUsed: number;
}

export interface DemoDevice {
  id: string;
  label: string;
  kind: DemoDeviceKind;
  model: string;
  /** Which fabrics this device appears on, in drawing order. */
  fabrics: DemoFabricId[];
  /** Only switches declare a tier; hosts leave it undefined. */
  tier?: "leaf" | "spine" | "access";
  /**
   * Ports of `primaryCage` the chassis has. Ports of any other cage type are
   * reported separately rather than counted against this.
   */
  chassisPorts?: number;
  primaryCage?: PortCage;
  /** Native line rate of one `primaryCage` port, which sets the breakout ratio. */
  portRateGbs?: number;
  ports: DemoPortGroup[];
  rackId?: string;
  rackUnits?: number;
  powerKw?: number;
  sourcing: Sourcing;
  sourceRef?: SourceRef;
  note?: string;
}

/**
 * One drawn line, standing for one or more physical links.
 *
 * `linkCount` has no default on purpose. An unlabelled leaf-to-spine line is
 * the single most common way a fabric drawing becomes impossible to cost, so
 * the type refuses to let one exist.
 */
export interface DemoBundle {
  id: string;
  fabric: DemoFabricId;
  from: string;
  to: string;
  linkCount: number;
  rateGbs: number;
  /** Compute fabric only: the rail this bundle carries. */
  rail?: number;
  /** Media at each end, counted into the BOM. */
  transceiver?: string;
  cable?: string;
  sourcing: Sourcing;
  sourceRef?: SourceRef;
  note?: string;
}

export interface DemoRack {
  id: string;
  label: string;
  kind: "compute" | "mgmt" | "object" | "network";
  deviceIds: string[];
  /** Nameplate draw of everything in the rack, kW. */
  powerKw: number;
}

export interface DemoVrf {
  name: string;
  carries: string;
  advertised: boolean;
}

export interface DemoFabric {
  id: DemoFabricId;
  label: string;
  medium: "infiniband" | "ethernet";
  topology: string;
  switchModel: string;
  rateGbs: number;
  carries: string;
  sourcing: Sourcing;
  sourceRef?: SourceRef;
}

export interface DemoCluster {
  name: string;
  nodeCount: number;
  gpuCount: number;
  fabrics: DemoFabric[];
  racks: DemoRack[];
  devices: DemoDevice[];
  bundles: DemoBundle[];
  vrfs: DemoVrf[];
  caveats: string[];
}

// ---------------------------------------------------------------------------
// The design, as constants. Change one of these and every panel follows.
// ---------------------------------------------------------------------------

export const NODE_COUNT = 30;
export const GPUS_PER_NODE = 8;
/** One rail per GPU, so one compute leaf per rail. */
export const RAIL_COUNT = 8;
export const NODES_PER_COMPUTE_RACK = 4;

export const COMPUTE_LEAF_COUNT = RAIL_COUNT;
/**
 * 30 uplinks per leaf has to divide evenly across the spines or the fabric is
 * not uniform. 30 factors as 2, 3, 5, 6, 10, 15 - six spines at five links
 * each is the cheapest split that still survives losing a spine without
 * dropping a leaf below 5/6 of its uplink bandwidth.
 */
export const COMPUTE_SPINE_COUNT = 6;
export const UPLINKS_PER_LEAF_SPINE_PAIR = 5;

export const STORAGE_LEAF_COUNT = 2;
export const HPS_APPLIANCE_COUNT = 2;
export const HPS_PORTS_PER_APPLIANCE = 4;
export const CONTROL_PLANE_STORAGE_NODES = 5;

export const INBAND_COMPUTE_LEAF_COUNT = 2;
export const INBAND_SPINE_COUNT = 2;
export const OBJECT_LEAF_COUNT = 2;
export const BORDER_LEAF_COUNT = 2;
export const OBJECT_NODE_COUNT = 8;

export const UFM_COMPUTE_COUNT = 2;
export const UFM_STORAGE_COUNT = 2;

/** Supermicro's 8U air-cooled HGX B300 node, full load. */
export const NODE_POWER_KW = 15;
export const NODE_RACK_UNITS = 8;

const Q3200_PORTS = 64;
const MQM9700_PORTS = 64;
const SN5610_PORTS = 64;
const SN5400_PORTS = 64;
const SN2201_ACCESS_PORTS = 48;

// Media names are descriptive rather than NVIDIA order codes: the RA's part
// numbers are tied to its own cable lengths and cage mix, and quoting them
// against a different floor plan would be a guess wearing a part number.
const MEDIA = {
  xdrNode: "OSFP 800G XDR transceiver (node side)",
  xdrSwitch: "OSFP 800G XDR twin-port transceiver (switch side)",
  xdrFiber: "XDR fibre, leaf-spine",
  ndr: "OSFP 400G NDR transceiver",
  ndrFiber: "NDR fibre",
  eth400: "QSFP112 400GbE transceiver",
  eth800: "OSFP 800GbE transceiver",
  eth100: "QSFP28 100GbE DR1 transceiver",
  split800to4x100: "OSFP 800G to 4x QSFP28 100G breakout",
  split800to2x400: "OSFP 800G to 2x QSFP112 400G breakout",
  rj45: "Cat6A RJ45 patch, 1GbE",
} as const;

const pad = (n: number): string => String(n).padStart(2, "0");

/** Rack a node lands in, filling racks in order rather than spreading evenly. */
export const rackIndexForNode = (nodeIndex: number): number =>
  Math.floor(nodeIndex / NODES_PER_COMPUTE_RACK);

/** 30 over 4 is 7.5, so the last rack is half empty. Real orders do this. */
export const COMPUTE_RACK_COUNT = Math.ceil(
  NODE_COUNT / NODES_PER_COMPUTE_RACK,
);

// ---------------------------------------------------------------------------
// Switch catalogue
//
// Switches declare what they are, never what is plugged into them. Their port
// groups are derived from the bundles below, so a cable added to the design
// cannot quietly fail to show up in the port budget.
// ---------------------------------------------------------------------------

interface SwitchSpec {
  id: string;
  label: string;
  model: string;
  fabrics: DemoFabricId[];
  tier: "leaf" | "spine" | "access";
  chassisPorts: number;
  primaryCage: PortCage;
  portRateGbs: number;
  rackId: string;
  rackUnits: number;
  powerKw: number;
  sourcing: Sourcing;
  sourceRef?: SourceRef;
  note?: string;
}

function switchCatalogue(): SwitchSpec[] {
  const specs: SwitchSpec[] = [];

  for (let i = 0; i < COMPUTE_LEAF_COUNT; i++) {
    specs.push({
      id: `cl-${pad(i + 1)}`,
      label: `Compute-Leaf-${pad(i + 1)}`,
      model: "Q3200-RA",
      fabrics: ["compute"],
      tier: "leaf",
      chassisPorts: Q3200_PORTS,
      primaryCage: "OSFP",
      portRateGbs: 800,
      rackId: `rack-n${pad((i % 2) + 1)}`,
      rackUnits: 2,
      powerKw: 2.5,
      sourcing: "inferred",
      sourceRef: "quantum-x800",
      note: `Carries rail ${i} of every node. One leaf per rail is what makes the fabric rail-optimized, so eight leaves is fixed by the GPU count in a node, not by how many nodes there are.`,
    });
  }
  for (let i = 0; i < COMPUTE_SPINE_COUNT; i++) {
    specs.push({
      id: `cs-${pad(i + 1)}`,
      label: `Compute-Spine-${pad(i + 1)}`,
      model: "Q3200-RA",
      fabrics: ["compute"],
      tier: "spine",
      chassisPorts: Q3200_PORTS,
      primaryCage: "OSFP",
      portRateGbs: 800,
      rackId: `rack-n${pad((i % 2) + 1)}`,
      rackUnits: 2,
      powerKw: 2.5,
      sourcing: "inferred",
      sourceRef: "quantum-x800",
      note: "Only cross-rail and cross-node-pair traffic climbs this far; rail-aligned collectives turn around at the leaf.",
    });
  }
  for (let i = 0; i < STORAGE_LEAF_COUNT; i++) {
    specs.push({
      id: `sl-${pad(i + 1)}`,
      label: `Storage-Leaf-${String.fromCharCode(65 + i)}`,
      model: "MQM9700-NS2R",
      fabrics: ["storage"],
      tier: "leaf",
      chassisPorts: MQM9700_PORTS,
      primaryCage: "OSFP",
      portRateGbs: 400,
      rackId: `rack-n${pad((i % 2) + 1)}`,
      rackUnits: 1,
      powerKw: 1.6,
      sourcing: "inferred",
      note: "Single tier: at 30 nodes every storage endpoint fits on one switch pair, so there is no spine to climb and no leaf-spine ratio to argue about.",
    });
  }
  for (let i = 0; i < INBAND_COMPUTE_LEAF_COUNT; i++) {
    specs.push({
      id: `il-${pad(i + 1)}`,
      label: `Inband-Leaf-${pad(i + 1)}`,
      model: "SN5610",
      fabrics: ["in-band"],
      tier: "leaf",
      chassisPorts: SN5610_PORTS,
      primaryCage: "OSFP",
      portRateGbs: 800,
      rackId: `rack-n${pad((i % 2) + 1)}`,
      rackUnits: 2,
      powerKw: 1.8,
      sourcing: "documented",
      sourceRef: "sn5000-spec",
      note: "VXLAN tunnel endpoint for the node and control-plane segments.",
    });
  }
  for (let i = 0; i < INBAND_SPINE_COUNT; i++) {
    specs.push({
      id: `is-${pad(i + 1)}`,
      label: `Inband-Spine-${pad(i + 1)}`,
      model: "SN5610",
      fabrics: ["in-band", "oob", "border"],
      tier: "spine",
      chassisPorts: SN5610_PORTS,
      primaryCage: "OSFP",
      portRateGbs: 800,
      rackId: `rack-n${pad((i % 2) + 1)}`,
      rackUnits: 2,
      powerKw: 1.8,
      sourcing: "documented",
      sourceRef: "ra-fabrics",
      note: "Also where the out-of-band network rolls up, as its own VXLAN rather than a separate core.",
    });
  }
  for (let i = 0; i < OBJECT_LEAF_COUNT; i++) {
    specs.push({
      id: `ol-${pad(i + 1)}`,
      label: `Object-Leaf-${pad(i + 1)}`,
      model: "SN5610",
      fabrics: ["in-band"],
      tier: "leaf",
      chassisPorts: SN5610_PORTS,
      primaryCage: "OSFP",
      portRateGbs: 800,
      rackId: "rack-o01",
      rackUnits: 2,
      powerKw: 1.8,
      sourcing: "inferred",
      note: "A leaf pair of its own keeps object-store rebuild traffic off the leaves the compute nodes sit on.",
    });
  }
  for (let i = 0; i < BORDER_LEAF_COUNT; i++) {
    specs.push({
      id: `bl-${pad(i + 1)}`,
      label: `Border-Leaf-${pad(i + 1)}`,
      model: "SN5400",
      fabrics: ["border"],
      tier: "leaf",
      chassisPorts: SN5400_PORTS,
      primaryCage: "QSFP56-DD",
      portRateGbs: 400,
      rackId: "rack-m01",
      rackUnits: 2,
      powerKw: 1.4,
      sourcing: "documented",
      sourceRef: "sn5000-spec",
      note: "64x 400GbE in QSFP56-DD cages. The spine above it is OSFP 800G, so the uplink changes cage as well as speed and needs a 2x400G breakout rather than a straight fibre - a detail that only shows up when someone orders the optics.",
    });
  }
  for (let r = 0; r < COMPUTE_RACK_COUNT; r++) {
    specs.push({
      id: `oob-r${pad(r + 1)}`,
      label: `OOB-Rack-${pad(r + 1)}`,
      model: "SN2201",
      fabrics: ["oob"],
      tier: "access",
      chassisPorts: SN2201_ACCESS_PORTS,
      primaryCage: "RJ45",
      portRateGbs: 1,
      rackId: `rack-c${pad(r + 1)}`,
      rackUnits: 1,
      powerKw: 0.15,
      sourcing: "documented",
      sourceRef: "sn2201-spec",
      note: "One per compute rack. 48 RJ45 access ports plus 4 QSFP28 uplinks, which is why the uplink count never competes with the BMC count.",
    });
  }
  specs.push(
    {
      id: "oob-m01",
      label: "OOB-Mgmt-01",
      model: "SN2201",
      fabrics: ["oob"],
      tier: "access",
      chassisPorts: SN2201_ACCESS_PORTS,
      primaryCage: "RJ45",
      portRateGbs: 1,
      rackId: "rack-m01",
      rackUnits: 1,
      powerKw: 0.15,
      sourcing: "documented",
      sourceRef: "sn2201-spec",
      note: "Management ports of every fabric switch in the cluster.",
    },
    {
      id: "oob-m02",
      label: "OOB-Mgmt-02",
      model: "SN2201",
      fabrics: ["oob"],
      tier: "access",
      chassisPorts: SN2201_ACCESS_PORTS,
      primaryCage: "RJ45",
      portRateGbs: 1,
      rackId: "rack-m01",
      rackUnits: 1,
      powerKw: 0.15,
      sourcing: "documented",
      sourceRef: "sn2201-spec",
      note: "Appliance and host side: UFM, control plane, bastions, firewalls, storage and the management-rack PDUs.",
    },
    {
      id: "oob-o01",
      label: "OOB-Object-01",
      model: "SN2201",
      fabrics: ["oob"],
      tier: "access",
      chassisPorts: SN2201_ACCESS_PORTS,
      primaryCage: "RJ45",
      portRateGbs: 1,
      rackId: "rack-o01",
      rackUnits: 1,
      powerKw: 0.15,
      sourcing: "inferred",
      note: "Object-storage rack: node BMCs, the two object leaves and the rack PDUs.",
    },
  );

  return specs;
}

const SWITCH_SPECS = switchCatalogue();
const SWITCH_BY_ID = new Map(SWITCH_SPECS.map((s) => [s.id, s]));
const TIER_RANK: Record<SwitchSpec["tier"], number> = {
  access: 0,
  leaf: 1,
  spine: 2,
};

// ---------------------------------------------------------------------------
// Bundles: the single source of truth for what is wired to what
// ---------------------------------------------------------------------------

function buildBundles(): DemoBundle[] {
  const bundles: DemoBundle[] = [];
  const push = (b: DemoBundle) => bundles.push(b);

  // -- compute: one link per node per rail ----------------------------------
  for (let n = 0; n < NODE_COUNT; n++) {
    for (let rail = 0; rail < RAIL_COUNT; rail++) {
      push({
        id: `c-node${pad(n + 1)}-r${rail}`,
        fabric: "compute",
        from: `node-${pad(n + 1)}`,
        to: `cl-${pad(rail + 1)}`,
        linkCount: 1,
        rateGbs: 800,
        rail,
        transceiver: MEDIA.xdrNode,
        cable: MEDIA.xdrFiber,
        sourcing: "inferred",
      });
    }
  }
  for (let l = 0; l < COMPUTE_LEAF_COUNT; l++) {
    for (let s = 0; s < COMPUTE_SPINE_COUNT; s++) {
      push({
        id: `c-l${pad(l + 1)}-s${pad(s + 1)}`,
        fabric: "compute",
        from: `cl-${pad(l + 1)}`,
        to: `cs-${pad(s + 1)}`,
        linkCount: UPLINKS_PER_LEAF_SPINE_PAIR,
        rateGbs: 800,
        transceiver: MEDIA.xdrSwitch,
        cable: MEDIA.xdrFiber,
        sourcing: "inferred",
        note: `${NODE_COUNT} downlinks and ${COMPUTE_SPINE_COUNT * UPLINKS_PER_LEAF_SPINE_PAIR} uplinks per leaf: non-blocking, 1:1.`,
      });
    }
  }
  // UFM reaches the fabric through FNM ports on four different switches.
  for (let u = 0; u < UFM_COMPUTE_COUNT; u++) {
    for (let p = 0; p < 2; p++) {
      push({
        id: `c-ufm${pad(u + 1)}-p${p + 1}`,
        fabric: "compute",
        from: `ufm-c${pad(u + 1)}`,
        to: `cl-${pad(u * 2 + p + 1)}`,
        linkCount: 1,
        rateGbs: 400,
        transceiver: MEDIA.ndr,
        cable: MEDIA.xdrFiber,
        sourcing: "documented",
        sourceRef: "ra-fabrics",
        note: "Fabric management port. Four of them, on four different switches, so losing one switch does not blind the subnet manager.",
      });
    }
  }

  // -- storage: single tier, everything lands on the same two switches ------
  for (let n = 0; n < NODE_COUNT; n++) {
    for (let l = 0; l < STORAGE_LEAF_COUNT; l++) {
      push({
        id: `s-node${pad(n + 1)}-l${l + 1}`,
        fabric: "storage",
        from: `node-${pad(n + 1)}`,
        to: `sl-${pad(l + 1)}`,
        linkCount: 1,
        rateGbs: 400,
        transceiver: MEDIA.ndr,
        cable: MEDIA.ndrFiber,
        sourcing: "inferred",
        note: "Port 1 of one BlueField-3. Port 2 of the same card carries in-band Ethernet, so the two ports run different link types and mlxconfig has to set LINK_TYPE_P1 and LINK_TYPE_P2 independently.",
      });
    }
  }
  for (let a = 0; a < HPS_APPLIANCE_COUNT; a++) {
    for (let l = 0; l < STORAGE_LEAF_COUNT; l++) {
      push({
        id: `s-hps${pad(a + 1)}-l${l + 1}`,
        fabric: "storage",
        from: `hps-${pad(a + 1)}`,
        to: `sl-${pad(l + 1)}`,
        linkCount: HPS_PORTS_PER_APPLIANCE / STORAGE_LEAF_COUNT,
        rateGbs: 400,
        transceiver: MEDIA.ndr,
        cable: MEDIA.ndrFiber,
        sourcing: "inferred",
        note: "Split across both switches so a switch outage costs half the bandwidth, not the filesystem.",
      });
    }
  }
  for (const cp of CONTROL_PLANE_ON_STORAGE) {
    for (let l = 0; l < STORAGE_LEAF_COUNT; l++) {
      push({
        id: `s-${cp}-l${l + 1}`,
        fabric: "storage",
        from: cp,
        to: `sl-${pad(l + 1)}`,
        linkCount: 1,
        rateGbs: 400,
        transceiver: MEDIA.ndr,
        cable: MEDIA.ndrFiber,
        sourcing: "documented",
        sourceRef: "ra-management",
        note: "The RA puts the Kubernetes management and Slurm login nodes on the storage fabric, not just in-band.",
      });
    }
  }
  for (let u = 0; u < UFM_STORAGE_COUNT; u++) {
    for (let l = 0; l < STORAGE_LEAF_COUNT; l++) {
      push({
        id: `s-ufm${pad(u + 1)}-l${l + 1}`,
        fabric: "storage",
        from: `ufm-s${pad(u + 1)}`,
        to: `sl-${pad(l + 1)}`,
        linkCount: 1,
        rateGbs: 400,
        transceiver: MEDIA.ndr,
        cable: MEDIA.ndrFiber,
        sourcing: "inferred",
        note: "MQM9700 has no fabric-management port, so the storage subnet manager uses ordinary NDR ports.",
      });
    }
  }

  // -- in-band Ethernet -----------------------------------------------------
  for (let n = 0; n < NODE_COUNT; n++) {
    for (let l = 0; l < INBAND_COMPUTE_LEAF_COUNT; l++) {
      push({
        id: `i-node${pad(n + 1)}-l${l + 1}`,
        fabric: "in-band",
        from: `node-${pad(n + 1)}`,
        to: `il-${pad(l + 1)}`,
        linkCount: 1,
        rateGbs: 400,
        transceiver: MEDIA.eth400,
        cable: MEDIA.split800to2x400,
        sourcing: "inferred",
        note: "Port 2 of each BlueField-3, landing two links to an 800G port on the leaf.",
      });
    }
  }
  for (const host of INBAND_HOSTS) {
    for (let l = 0; l < INBAND_COMPUTE_LEAF_COUNT; l++) {
      push({
        id: `i-${host}-l${l + 1}`,
        fabric: "in-band",
        from: host,
        to: `il-${pad(l + 1)}`,
        linkCount: 1,
        rateGbs: 100,
        transceiver: MEDIA.eth100,
        cable: MEDIA.split800to4x100,
        sourcing: host.startsWith("ufm") ? "documented" : "inferred",
        sourceRef: host.startsWith("ufm") ? "ra-components" : undefined,
        note: host.startsWith("ufm")
          ? "Every UFM appliance needs an Ethernet path for its own UI and API, the compute pair included - the RA budgets a UFM-to-in-band transceiver for exactly this."
          : undefined,
      });
    }
  }
  for (const leaf of ["il-01", "il-02", "ol-01", "ol-02"]) {
    for (let s = 0; s < INBAND_SPINE_COUNT; s++) {
      push({
        id: `i-${leaf}-s${pad(s + 1)}`,
        fabric: "in-band",
        from: leaf,
        to: `is-${pad(s + 1)}`,
        linkCount: 4,
        rateGbs: 800,
        transceiver: MEDIA.eth800,
        sourcing: "documented",
        sourceRef: "ra-components",
        note: "Four cables per leaf-spine pair, the same ratio the RA uses.",
      });
    }
  }
  for (let o = 0; o < OBJECT_NODE_COUNT; o++) {
    for (let l = 0; l < OBJECT_LEAF_COUNT; l++) {
      push({
        id: `i-obj${pad(o + 1)}-l${l + 1}`,
        fabric: "in-band",
        from: `obj-${pad(o + 1)}`,
        to: `ol-${pad(l + 1)}`,
        linkCount: 1,
        rateGbs: 100,
        transceiver: MEDIA.eth100,
        cable: MEDIA.split800to4x100,
        sourcing: "inferred",
        note: "One link into each object leaf, bonded with EVPN multihoming.",
      });
    }
  }

  // -- out-of-band ----------------------------------------------------------
  for (let r = 0; r < COMPUTE_RACK_COUNT; r++) {
    const first = r * NODES_PER_COMPUTE_RACK;
    const nodesHere = Math.min(NODES_PER_COMPUTE_RACK, NODE_COUNT - first);
    for (let n = first; n < first + nodesHere; n++) {
      push({
        id: `o-node${pad(n + 1)}`,
        fabric: "oob",
        from: `node-${pad(n + 1)}`,
        to: `oob-r${pad(r + 1)}`,
        linkCount: 3,
        rateGbs: 1,
        cable: MEDIA.rj45,
        sourcing: "inferred",
        note: "Host BMC plus one BMC per BlueField-3.",
      });
    }
  }
  // Every switch hands its own management port to the out-of-band network.
  for (const spec of SWITCH_SPECS) {
    if (spec.model === "SN2201") continue;
    push({
      id: `o-${spec.id}-mgmt`,
      fabric: "oob",
      from: spec.id,
      to: "oob-m01",
      linkCount: 1,
      rateGbs: 1,
      cable: MEDIA.rj45,
      sourcing: "inferred",
      note: "Switch management port. Out-of-band is how you reach a switch whose data plane is the thing that broke.",
    });
  }
  for (const [host, ports] of OOB_MGMT_HOSTS) {
    push({
      id: `o-${host}`,
      fabric: "oob",
      from: host,
      to: "oob-m02",
      linkCount: ports,
      rateGbs: 1,
      cable: MEDIA.rj45,
      sourcing: "inferred",
    });
  }
  for (let o = 0; o < OBJECT_NODE_COUNT; o++) {
    push({
      id: `o-obj${pad(o + 1)}`,
      fabric: "oob",
      from: `obj-${pad(o + 1)}`,
      to: "oob-o01",
      linkCount: 1,
      rateGbs: 1,
      cable: MEDIA.rj45,
      sourcing: "inferred",
    });
  }
  for (const rackId of PDU_RACKS) {
    push({
      id: `o-pdu-${rackId}`,
      fabric: "oob",
      from: `pdu-${rackId}`,
      to: oobSwitchForRack(rackId),
      linkCount: 2,
      rateGbs: 1,
      cable: MEDIA.rj45,
      sourcing: "inferred",
      note: "Two rack PDUs, one per feed.",
    });
  }
  // The out-of-band network has no core of its own: it rides the in-band spine.
  for (const spec of SWITCH_SPECS) {
    if (spec.model !== "SN2201") continue;
    for (let s = 0; s < INBAND_SPINE_COUNT; s++) {
      push({
        id: `o-${spec.id}-up${pad(s + 1)}`,
        fabric: "oob",
        from: spec.id,
        to: `is-${pad(s + 1)}`,
        linkCount: 1,
        rateGbs: 100,
        transceiver: MEDIA.eth100,
        cable: MEDIA.split800to4x100,
        sourcing: "documented",
        sourceRef: "ra-fabrics",
        note: "Rolled up into the in-band spine as a dedicated VXLAN. Four of these 100G links share one 800G spine port, which is why eleven access switches cost the spine three ports and not eleven.",
      });
    }
  }

  // -- border ---------------------------------------------------------------
  for (let f = 0; f < 2; f++) {
    push({
      id: `b-core-ngfw${pad(f + 1)}`,
      fabric: "border",
      from: "corp-core",
      to: `ngfw-${pad(f + 1)}`,
      linkCount: 2,
      rateGbs: 100,
      transceiver: MEDIA.eth100,
      sourcing: "inferred",
      note: "Bonded pair back to the corporate core.",
    });
    for (let l = 0; l < BORDER_LEAF_COUNT; l++) {
      push({
        id: `b-ngfw${pad(f + 1)}-bl${pad(l + 1)}`,
        fabric: "border",
        from: `ngfw-${pad(f + 1)}`,
        to: `bl-${pad(l + 1)}`,
        linkCount: 1,
        rateGbs: 100,
        transceiver: MEDIA.eth100,
        sourcing: "inferred",
      });
      push({
        id: `b-bastion${pad(f + 1)}-bl${pad(l + 1)}`,
        fabric: "border",
        from: `bastion-${pad(f + 1)}`,
        to: `bl-${pad(l + 1)}`,
        linkCount: 1,
        rateGbs: 100,
        transceiver: MEDIA.eth100,
        sourcing: "inferred",
      });
    }
  }
  for (let l = 0; l < BORDER_LEAF_COUNT; l++) {
    for (let s = 0; s < INBAND_SPINE_COUNT; s++) {
      push({
        id: `b-bl${pad(l + 1)}-s${pad(s + 1)}`,
        fabric: "border",
        from: `bl-${pad(l + 1)}`,
        to: `is-${pad(s + 1)}`,
        linkCount: 2,
        rateGbs: 400,
        transceiver: MEDIA.eth400,
        cable: MEDIA.split800to2x400,
        sourcing: "inferred",
        note: "QSFP56-DD at the border leaf, OSFP at the spine: a 2x400G breakout, not a straight fibre.",
      });
    }
  }

  return bundles;
}

// ---------------------------------------------------------------------------
// Hosts
// ---------------------------------------------------------------------------

interface ControlPlaneSpec {
  id: string;
  label: string;
  role: string;
  onStorage: boolean;
  oobPorts: number;
}

const CONTROL_PLANE: ControlPlaneSpec[] = [
  {
    id: "cp-bcm-01",
    label: "bcm-01",
    role: "Base Command Manager head, HA pair",
    onStorage: false,
    oobPorts: 2,
  },
  {
    id: "cp-bcm-02",
    label: "bcm-02",
    role: "Base Command Manager head, HA pair",
    onStorage: false,
    oobPorts: 2,
  },
  {
    id: "cp-k8s-01",
    label: "k8s-mgmt-01",
    role: "Kubernetes management",
    onStorage: true,
    oobPorts: 1,
  },
  {
    id: "cp-k8s-02",
    label: "k8s-mgmt-02",
    role: "Kubernetes management",
    onStorage: true,
    oobPorts: 1,
  },
  {
    id: "cp-k8s-03",
    label: "k8s-mgmt-03",
    role: "Kubernetes management",
    onStorage: true,
    oobPorts: 1,
  },
  {
    id: "cp-login-01",
    label: "slurm-login-01",
    role: "Slurm login",
    onStorage: true,
    oobPorts: 1,
  },
  {
    id: "cp-login-02",
    label: "slurm-login-02",
    role: "Slurm login",
    onStorage: true,
    oobPorts: 1,
  },
];

const CONTROL_PLANE_ON_STORAGE = CONTROL_PLANE.filter((c) => c.onStorage).map(
  (c) => c.id,
);

const INBAND_HOSTS = [
  ...CONTROL_PLANE.map((c) => c.id),
  "nfs-01",
  ...Array.from({ length: UFM_COMPUTE_COUNT }, (_, i) => `ufm-c${pad(i + 1)}`),
  ...Array.from({ length: UFM_STORAGE_COUNT }, (_, i) => `ufm-s${pad(i + 1)}`),
];

/** Hosts whose BMC or management port lands on the management-rack switch. */
const OOB_MGMT_HOSTS: ReadonlyArray<[string, number]> = [
  ...Array.from(
    { length: UFM_COMPUTE_COUNT },
    (_, i) => [`ufm-c${pad(i + 1)}`, 2] as [string, number],
  ),
  ...Array.from(
    { length: UFM_STORAGE_COUNT },
    (_, i) => [`ufm-s${pad(i + 1)}`, 2] as [string, number],
  ),
  ...CONTROL_PLANE.map((c) => [c.id, c.oobPorts] as [string, number]),
  ["bastion-01", 2],
  ["bastion-02", 2],
  ["ngfw-01", 1],
  ["ngfw-02", 1],
  ["hps-01", 4],
  ["hps-02", 4],
  ["nfs-01", 2],
];

const PDU_RACKS = [
  ...Array.from(
    { length: COMPUTE_RACK_COUNT },
    (_, r) => `rack-c${pad(r + 1)}`,
  ),
  "rack-n01",
  "rack-n02",
  "rack-m01",
  "rack-o01",
];

function oobSwitchForRack(rackId: string): string {
  if (rackId.startsWith("rack-c")) return `oob-r${rackId.slice(-2)}`;
  if (rackId === "rack-o01") return "oob-o01";
  return "oob-m02";
}

function buildHosts(): DemoDevice[] {
  const hosts: DemoDevice[] = [];

  for (let i = 0; i < NODE_COUNT; i++) {
    hosts.push({
      id: `node-${pad(i + 1)}`,
      label: `node-${pad(i + 1)}`,
      kind: "compute-node",
      model: "HGX B300 8-GPU, OEM 8U air-cooled",
      fabrics: ["compute", "storage", "in-band", "oob"],
      ports: [
        {
          count: RAIL_COUNT,
          rateGbs: 800,
          role: "host",
          cage: "OSFP",
          fabric: "compute",
          portsUsed: RAIL_COUNT,
        },
        {
          count: 2,
          rateGbs: 400,
          role: "host",
          cage: "OSFP",
          fabric: "storage",
          portsUsed: 2,
        },
        {
          count: 2,
          rateGbs: 400,
          role: "host",
          cage: "QSFP112",
          fabric: "in-band",
          portsUsed: 2,
        },
        {
          count: 3,
          rateGbs: 1,
          role: "mgmt",
          cage: "RJ45",
          fabric: "oob",
          portsUsed: 3,
        },
      ],
      rackId: `rack-c${pad(rackIndexForNode(i) + 1)}`,
      rackUnits: NODE_RACK_UNITS,
      powerKw: NODE_POWER_KW,
      sourcing: "inferred",
      sourceRef: "hgx-b300-smc",
      note: "Eight ConnectX-8 SuperNICs at 800G for the compute fabric, two BlueField-3 split port 1 to storage and port 2 to in-band, three 1GbE out-of-band. HGX is an OEM baseboard rather than a fixed system, so the DPU count, the out-of-band port count and the chassis height all move with the SKU.",
    });
  }

  for (let i = 0; i < UFM_COMPUTE_COUNT; i++) {
    hosts.push({
      id: `ufm-c${pad(i + 1)}`,
      label: `ufm-compute-${pad(i + 1)}`,
      kind: "ufm",
      model: "UFM Enterprise Appliance 3.5",
      fabrics: ["compute", "in-band", "oob"],
      ports: [
        {
          count: 2,
          rateGbs: 400,
          role: "fnm",
          cage: "OSFP",
          fabric: "compute",
          portsUsed: 2,
        },
        {
          count: 2,
          rateGbs: 100,
          role: "host",
          cage: "QSFP28",
          fabric: "in-band",
          portsUsed: 2,
        },
        {
          count: 2,
          rateGbs: 1,
          role: "mgmt",
          cage: "RJ45",
          fabric: "oob",
          portsUsed: 2,
        },
      ],
      rackId: "rack-m01",
      rackUnits: 1,
      powerKw: 0.8,
      sourcing: "documented",
      sourceRef: "ra-fabrics",
      note: "Subnet manager for the compute fabric, active/standby pair.",
    });
  }
  for (let i = 0; i < UFM_STORAGE_COUNT; i++) {
    hosts.push({
      id: `ufm-s${pad(i + 1)}`,
      label: `ufm-storage-${pad(i + 1)}`,
      kind: "ufm",
      model: "UFM Enterprise Appliance 3.5",
      fabrics: ["storage", "in-band", "oob"],
      ports: [
        {
          count: 2,
          rateGbs: 400,
          role: "host",
          cage: "OSFP",
          fabric: "storage",
          portsUsed: 2,
        },
        {
          count: 2,
          rateGbs: 100,
          role: "host",
          cage: "QSFP28",
          fabric: "in-band",
          portsUsed: 2,
        },
        {
          count: 2,
          rateGbs: 1,
          role: "mgmt",
          cage: "RJ45",
          fabric: "oob",
          portsUsed: 2,
        },
      ],
      rackId: "rack-m01",
      rackUnits: 1,
      powerKw: 0.8,
      sourcing: "inferred",
      note: "A UFM instance manages one InfiniBand subnet, so a second fabric wants a second pair. The RA budgets two appliances in total while also listing UFM optics on the storage side - worth settling with the vendor before it turns into an unbudgeted purchase.",
    });
  }

  for (let i = 0; i < HPS_APPLIANCE_COUNT; i++) {
    hosts.push({
      id: `hps-${pad(i + 1)}`,
      label: `hps-${pad(i + 1)}`,
      kind: "hps-appliance",
      model: "Parallel filesystem appliance, vendor to be chosen",
      fabrics: ["storage", "oob"],
      ports: [
        {
          count: HPS_PORTS_PER_APPLIANCE,
          rateGbs: 400,
          role: "host",
          cage: "OSFP",
          fabric: "storage",
          portsUsed: HPS_PORTS_PER_APPLIANCE,
        },
        {
          count: 4,
          rateGbs: 1,
          role: "mgmt",
          cage: "RJ45",
          fabric: "oob",
          portsUsed: 4,
        },
      ],
      rackId: "rack-m01",
      rackUnits: 2,
      powerKw: 3,
      sourcing: "inferred",
      note: "High-performance tier. The reference architecture states a throughput requirement, not a product, so port count and GB/s have to come from whoever supplies the filesystem.",
    });
  }

  for (const cp of CONTROL_PLANE) {
    const ports: DemoPortGroup[] = [];
    if (cp.onStorage) {
      ports.push({
        count: 2,
        rateGbs: 400,
        role: "host",
        cage: "OSFP",
        fabric: "storage",
        portsUsed: 2,
      });
    }
    ports.push(
      {
        count: 2,
        rateGbs: 100,
        role: "host",
        cage: "QSFP28",
        fabric: "in-band",
        portsUsed: 2,
      },
      {
        count: cp.oobPorts,
        rateGbs: 1,
        role: "mgmt",
        cage: "RJ45",
        fabric: "oob",
        portsUsed: cp.oobPorts,
      },
    );
    hosts.push({
      id: cp.id,
      label: cp.label,
      kind: "control-plane",
      model: "x86 control plane node",
      fabrics: cp.onStorage
        ? ["storage", "in-band", "oob"]
        : ["in-band", "oob"],
      ports,
      rackId: "rack-m01",
      rackUnits: 1,
      powerKw: 0.7,
      sourcing: "documented",
      sourceRef: "ra-management",
      note: `${cp.role}. The RA puts the manager heads on in-band plus out-of-band, and the Kubernetes and Slurm nodes on in-band plus storage - one of the few figures that carries over to a 30-node build untouched, because it follows the services rather than the node count.`,
    });
  }

  hosts.push({
    id: "nfs-01",
    label: "nfs-home-01",
    kind: "nfs",
    model: "NFS and home storage",
    fabrics: ["in-band", "oob"],
    ports: [
      {
        count: 2,
        rateGbs: 100,
        role: "host",
        cage: "QSFP28",
        fabric: "in-band",
        portsUsed: 2,
      },
      {
        count: 2,
        rateGbs: 1,
        role: "mgmt",
        cage: "RJ45",
        fabric: "oob",
        portsUsed: 2,
      },
    ],
    rackId: "rack-m01",
    rackUnits: 2,
    powerKw: 1.2,
    sourcing: "documented",
    sourceRef: "ra-fabrics",
    note: "User and home directories sit on the in-band leaf layer, deliberately not on the high-performance fabric.",
  });

  for (let i = 0; i < OBJECT_NODE_COUNT; i++) {
    hosts.push({
      id: `obj-${pad(i + 1)}`,
      label: `obj-${pad(i + 1)}`,
      kind: "object-node",
      model: "Object storage node, vendor to be chosen",
      fabrics: ["in-band", "oob"],
      ports: [
        {
          count: 2,
          rateGbs: 100,
          role: "host",
          cage: "QSFP28",
          fabric: "in-band",
          portsUsed: 2,
        },
        {
          count: 1,
          rateGbs: 1,
          role: "mgmt",
          cage: "RJ45",
          fabric: "oob",
          portsUsed: 1,
        },
      ],
      rackId: "rack-o01",
      rackUnits: 2,
      powerKw: 1.1,
      sourcing: "inferred",
    });
  }

  for (let i = 0; i < 2; i++) {
    hosts.push({
      id: `ngfw-${pad(i + 1)}`,
      label: `ngfw-${pad(i + 1)}`,
      kind: "firewall",
      model: "Next-generation firewall, vendor to be chosen",
      fabrics: ["border", "oob"],
      ports: [
        {
          count: 2,
          rateGbs: 100,
          role: "host",
          cage: "QSFP28",
          fabric: "border",
          portsUsed: 2,
        },
        {
          count: 1,
          rateGbs: 1,
          role: "mgmt",
          cage: "RJ45",
          fabric: "oob",
          portsUsed: 1,
        },
      ],
      rackId: "rack-m01",
      rackUnits: 1,
      powerKw: 0.9,
      sourcing: "inferred",
      note: `${i === 0 ? "Active" : "Standby"} half of an HA pair, so the usable figure is 200G and not 400G. Turning on inspection lowers it again, which matters the first time somebody tries to ingest a dataset through it.`,
    });
    hosts.push({
      id: `bastion-${pad(i + 1)}`,
      label: `bastion-${pad(i + 1)}`,
      kind: "bastion",
      model: "Jump host",
      fabrics: ["border", "oob"],
      ports: [
        {
          count: 2,
          rateGbs: 100,
          role: "host",
          cage: "QSFP28",
          fabric: "border",
          portsUsed: 2,
        },
        {
          count: 2,
          rateGbs: 1,
          role: "mgmt",
          cage: "RJ45",
          fabric: "oob",
          portsUsed: 2,
        },
      ],
      rackId: "rack-m01",
      rackUnits: 1,
      powerKw: 0.4,
      sourcing: "inferred",
      note: "The only way into the out-of-band network. Out-of-band prefixes are never advertised outward, so losing both bastions means a trip to the floor.",
    });
  }

  hosts.push({
    id: "corp-core",
    label: "corp-core",
    kind: "external",
    model: "Corporate core network",
    fabrics: ["border"],
    ports: [
      {
        count: 4,
        rateGbs: 100,
        role: "up",
        cage: "QSFP28",
        fabric: "border",
        portsUsed: 4,
      },
    ],
    sourcing: "inferred",
    note: "Everything outside the cluster: user networks, VPN, directory, DNS and NTP.",
  });

  for (const rackId of PDU_RACKS) {
    hosts.push({
      id: `pdu-${rackId}`,
      label: `pdu pair, ${rackId}`,
      kind: "pdu",
      model: "Rack PDU x2, metered",
      fabrics: ["oob"],
      ports: [
        {
          count: 2,
          rateGbs: 1,
          role: "mgmt",
          cage: "RJ45",
          fabric: "oob",
          portsUsed: 2,
        },
      ],
      rackId,
      rackUnits: 0,
      powerKw: 0,
      sourcing: "inferred",
      note: "Two feeds per rack. Metered PDUs are on the out-of-band network because per-outlet power is the only way to tell a dead node from a dead power supply without walking over.",
    });
  }

  return hosts;
}

// ---------------------------------------------------------------------------
// Switches, derived from the bundles that land on them
// ---------------------------------------------------------------------------

/**
 * Breakout ratios, as cables are sold rather than as lane arithmetic allows.
 *
 * An 800G OSFP port carries eight 100G lanes, so dividing the rates says you
 * could land eight 100G links on it. The reference architecture does not: it
 * budgets 36 800G optics against 138 100G DR1 transceivers, which is four per
 * port. Lane counting would have under-ordered the optics by half, so this
 * table follows the published ratio and falls back to arithmetic only where
 * no standard breakout exists.
 */
const BREAKOUT: ReadonlyArray<[number, number, number]> = [
  [800, 400, 2],
  [800, 200, 4],
  [800, 100, 4],
  [400, 200, 2],
  [400, 100, 4],
];

/**
 * How many links of `linkRate` share one chassis port of `portRate`.
 *
 * This is the arithmetic that makes a port budget honest. Eleven 100G
 * management uplinks into an 800G spine port cost three ports, not eleven,
 * and a design that counts them as eleven will buy a switch it does not need.
 */
export const linksPerPort = (
  portRateGbs: number,
  linkRateGbs: number,
): number => {
  if (linkRateGbs >= portRateGbs) return 1;
  const standard = BREAKOUT.find(
    ([port, link]) => port === portRateGbs && link === linkRateGbs,
  );
  return standard
    ? standard[2]
    : Math.max(1, Math.floor(portRateGbs / linkRateGbs));
};

function buildSwitches(bundles: DemoBundle[]): DemoDevice[] {
  return SWITCH_SPECS.map((spec) => {
    const touching = bundles.filter(
      (b) => b.from === spec.id || b.to === spec.id,
    );

    // Group by what the link is for, then by speed: a port budget that mixes
    // 100G and 800G into one row hides the breakout.
    const groups = new Map<string, DemoPortGroup>();
    for (const bundle of touching) {
      const peerId = bundle.from === spec.id ? bundle.to : bundle.from;
      const peer = SWITCH_BY_ID.get(peerId);
      let role: PortRole;
      if (bundle.id.startsWith("c-ufm")) {
        role = "fnm";
      } else if (spec.tier === "access") {
        // An access switch has exactly one kind of uplink and one kind of
        // access port, and tier rank cannot tell them apart: the fabric
        // switches whose management ports land here outrank it everywhere.
        role = bundle.rateGbs === 1 ? "down" : "up";
      } else if (bundle.rateGbs === 1) {
        // This switch's own management port, handed to an access switch.
        role = "mgmt";
      } else if (peer && TIER_RANK[peer.tier] > TIER_RANK[spec.tier]) {
        role = "up";
      } else {
        role = "down";
      }

      // Cage follows the link, not the chassis: a 1GbE management port is
      // RJ45 on a switch whose data ports are OSFP, and an access switch's
      // uplink is QSFP28 on a chassis whose 48 access ports are RJ45.
      const cage: PortCage =
        bundle.rateGbs === 1
          ? "RJ45"
          : spec.primaryCage === "RJ45"
            ? "QSFP28"
            : spec.primaryCage;
      const key = `${role}:${bundle.rateGbs}:${bundle.fabric}`;
      const existing = groups.get(key);
      if (existing) {
        existing.count += bundle.linkCount;
      } else {
        groups.set(key, {
          count: bundle.linkCount,
          rateGbs: bundle.rateGbs,
          role,
          cage,
          fabric: bundle.fabric,
          portsUsed: 0,
        });
      }
    }

    const ports = [...groups.values()];
    for (const group of ports) {
      // Only ports of the chassis's own cage type count against its budget.
      // A switch's RJ45 management port, and an access switch's QSFP28
      // uplinks, come out of separate cages and never compete with the rest.
      group.portsUsed =
        group.cage === spec.primaryCage
          ? Math.ceil(
              group.count / linksPerPort(spec.portRateGbs, group.rateGbs),
            )
          : 0;
    }
    ports.sort(
      (a, b) =>
        TIER_ROLE_ORDER.indexOf(a.role) - TIER_ROLE_ORDER.indexOf(b.role) ||
        b.rateGbs - a.rateGbs,
    );

    return {
      id: spec.id,
      label: spec.label,
      kind: "switch" as const,
      model: spec.model,
      fabrics: spec.fabrics,
      tier: spec.tier,
      chassisPorts: spec.chassisPorts,
      primaryCage: spec.primaryCage,
      portRateGbs: spec.portRateGbs,
      ports,
      rackId: spec.rackId,
      rackUnits: spec.rackUnits,
      powerKw: spec.powerKw,
      sourcing: spec.sourcing,
      sourceRef: spec.sourceRef,
      note: spec.note,
    };
  });
}

const TIER_ROLE_ORDER: PortRole[] = ["down", "fnm", "host", "up", "mgmt"];

function buildRacks(devices: DemoDevice[]): DemoRack[] {
  const order: Array<{ id: string; label: string; kind: DemoRack["kind"] }> = [
    ...Array.from({ length: COMPUTE_RACK_COUNT }, (_, r) => ({
      id: `rack-c${pad(r + 1)}`,
      label: `Compute rack ${pad(r + 1)}`,
      kind: "compute" as const,
    })),
    { id: "rack-n01", label: "Network rack 01", kind: "network" },
    { id: "rack-n02", label: "Network rack 02", kind: "network" },
    { id: "rack-m01", label: "Management rack 01", kind: "mgmt" },
    { id: "rack-o01", label: "Object storage rack 01", kind: "object" },
  ];

  return order.map(({ id, label, kind }) => {
    const inRack = devices.filter((d) => d.rackId === id);
    return {
      id,
      label,
      kind,
      deviceIds: inRack.map((d) => d.id),
      // Not rounded here: the panel rounds for display, and rounding twelve
      // racks before summing them walks the cluster total off by half a kW.
      powerKw: inRack.reduce((n, d) => n + (d.powerKw ?? 0), 0),
    };
  });
}

// ---------------------------------------------------------------------------
// Fabrics, routing domains, and what this model does not claim to know
// ---------------------------------------------------------------------------

const FABRICS: DemoFabric[] = [
  {
    id: "compute",
    label: "Compute fabric",
    medium: "infiniband",
    topology: "Rail-optimized two-tier fat-tree, 1:1",
    switchModel: "Q3200-RA",
    rateGbs: 800,
    carries: "GPU-to-GPU collectives between nodes",
    sourcing: "inferred",
    sourceRef: "ra-fabrics",
  },
  {
    id: "storage",
    label: "Storage fabric",
    medium: "infiniband",
    topology: "Single tier",
    switchModel: "MQM9700-NS2R",
    rateGbs: 400,
    carries: "Parallel filesystem traffic from nodes and control plane",
    sourcing: "inferred",
  },
  {
    id: "in-band",
    label: "In-band management",
    medium: "ethernet",
    topology: "Leaf and spine, EVPN-VXLAN",
    switchModel: "SN5610",
    rateGbs: 400,
    carries: "Cluster services, user access, home storage, object storage",
    sourcing: "documented",
    sourceRef: "ra-fabrics",
  },
  {
    id: "oob",
    label: "Out-of-band management",
    medium: "ethernet",
    topology: "Access switches rolled up into the in-band spine as a VXLAN",
    switchModel: "SN2201",
    rateGbs: 1,
    carries: "BMCs, Redfish, IPMI, rack PDUs, switch management ports",
    sourcing: "documented",
    sourceRef: "ra-fabrics",
  },
  {
    id: "border",
    label: "Border and access",
    medium: "ethernet",
    topology: "Dedicated border leaf pair behind a firewall pair",
    switchModel: "SN5400",
    rateGbs: 100,
    carries: "Everything entering or leaving the cluster",
    sourcing: "inferred",
  },
];

const VRFS: DemoVrf[] = [
  {
    name: "SVC",
    carries: "Slurm login VIP, Kubernetes API, ingress VIPs, dashboards",
    advertised: true,
  },
  {
    name: "ADMIN",
    carries: "Management UIs and the bastion hosts",
    advertised: true,
  },
  {
    name: "INBAND",
    carries: "Nodes, control plane, home storage, UFM",
    advertised: false,
  },
  {
    name: "OBJ-DATA",
    carries: "Object storage endpoint and its internal rebuild traffic",
    advertised: false,
  },
  {
    name: "OOB",
    carries: "BMCs and PDUs, reachable only from a bastion",
    advertised: false,
  },
];

const CAVEATS: string[] = [
  "30 nodes is not a scalable unit. The reference architecture sizes everything around 72-node units and a 576-node build, so every count here was re-derived and is marked inferred unless the RA states it outright for any size.",
  "Media are described, not ordered. The RA's part numbers belong to its own cable lengths and cage mix; this model names the transceiver type and leaves the order code to the vendor configuration.",
  "HGX B300 is an OEM baseboard rather than a fixed system. The BlueField-3 count, the out-of-band port count and the chassis height all move between vendors; 8U air-cooled at 15 kW is one documented example.",
  "Storage throughput is not sized here. The RA's own pages disagree on whether its I/O figure is per node or per scalable unit, so this model shows port counts and leaves the GB/s target to be settled against the filesystem vendor.",
  "Port counts are chassis ports, not twin-port cages. XDR switches present two 800G ports per OSFP cage, so a cage-level drawing of the same design will show roughly half these numbers.",
  "Rail-optimized means cross-rail traffic climbs to the spine. A GPU reaching a different rail on another node goes node, leaf, spine, leaf, node, which is why leaf uplinks are 1:1 rather than trimmed.",
];

// ---------------------------------------------------------------------------
// The cluster
// ---------------------------------------------------------------------------

function build(): DemoCluster {
  const bundles = buildBundles();
  const devices = [...buildHosts(), ...buildSwitches(bundles)];
  return {
    name: "Demo cluster: 30x HGX B300",
    nodeCount: NODE_COUNT,
    gpuCount: NODE_COUNT * GPUS_PER_NODE,
    fabrics: FABRICS,
    racks: buildRacks(devices),
    devices,
    bundles,
    vrfs: VRFS,
    caveats: CAVEATS,
  };
}

export const DEMO_CLUSTER: DemoCluster = build();
