/**
 * Everything the Demo Cluster tab can work out from the dataset.
 *
 * Kept apart from `src/data/demoCluster.ts` for the same reason
 * `fabricInventory.ts` is kept apart from `clusterTopology.ts`: the dataset
 * states the design, this states what follows from it. If a panel shows a
 * number, that number is computed here and tested here, never typed into a
 * diagram twice.
 */

import {
  ALL_FABRICS,
  DEMO_CLUSTER,
  COMPUTE_LEAF_COUNT,
  COMPUTE_SPINE_COUNT,
  NODE_COUNT,
  NODE_POWER_KW,
  NODE_RACK_UNITS,
  RAIL_COUNT,
  UPLINKS_PER_LEAF_SPINE_PAIR,
  linksPerPort,
  type DemoBundle,
  type DemoCluster,
  type DemoDevice,
  type DemoFabricId,
} from "@/data/demoCluster";
import type { SourceRef } from "@/data/demoClusterSources";
import { RACK_UNITS } from "@/utils/demoClusterLayout";

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------

const byId = new Map(DEMO_CLUSTER.devices.map((d) => [d.id, d]));

export const deviceById = (id: string): DemoDevice | undefined => byId.get(id);

export const devicesOnFabric = (
  fabric: DemoFabricId,
  cluster: DemoCluster = DEMO_CLUSTER,
): DemoDevice[] => cluster.devices.filter((d) => d.fabrics.includes(fabric));

export const bundlesOnFabric = (
  fabric: DemoFabricId,
  cluster: DemoCluster = DEMO_CLUSTER,
): DemoBundle[] => cluster.bundles.filter((b) => b.fabric === fabric);

/** Free-text search over the things a reader would actually type. */
export function findDevices(
  query: string,
  cluster: DemoCluster = DEMO_CLUSTER,
): DemoDevice[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return cluster.devices.filter((d) =>
    [d.id, d.label, d.model, d.kind, d.rackId ?? "", d.note ?? ""]
      .join(" ")
      .toLowerCase()
      .includes(q),
  );
}

// ---------------------------------------------------------------------------
// Port budget
// ---------------------------------------------------------------------------

export interface PortBudget {
  deviceId: string;
  label: string;
  model: string;
  /** Undefined for hosts, which have no chassis budget to run out of. */
  chassisPorts?: number;
  /** Logical links, by what the link is for. */
  down: number;
  up: number;
  host: number;
  fnm: number;
  mgmt: number;
  /** Chassis ports consumed, which breakout makes smaller than the link count. */
  portsUsed: number;
  free?: number;
  /** Down bandwidth over up bandwidth. Undefined when there is no uplink. */
  oversubscription?: number;
  downGbps: number;
  upGbps: number;
}

export function portBudget(
  deviceId: string,
  cluster: DemoCluster = DEMO_CLUSTER,
): PortBudget | undefined {
  const device =
    cluster === DEMO_CLUSTER
      ? byId.get(deviceId)
      : cluster.devices.find((d) => d.id === deviceId);
  if (!device) return undefined;

  const links = (role: string) =>
    device.ports
      .filter((p) => p.role === role)
      .reduce((n, p) => n + p.count, 0);
  const bandwidth = (...roles: string[]) =>
    device.ports
      .filter((p) => roles.includes(p.role))
      .reduce((n, p) => n + p.count * p.rateGbs, 0);

  const portsUsed = device.ports.reduce((n, p) => n + p.portsUsed, 0);
  // Fabric-management ports carry the subnet manager, not job traffic, so
  // they sit outside the oversubscription sum even though they cost a port.
  const downGbps = bandwidth("down", "host");
  const upGbps = bandwidth("up");

  return {
    deviceId: device.id,
    label: device.label,
    model: device.model,
    chassisPorts: device.chassisPorts,
    down: links("down"),
    up: links("up"),
    host: links("host"),
    fnm: links("fnm"),
    mgmt: links("mgmt"),
    portsUsed,
    free:
      device.chassisPorts === undefined
        ? undefined
        : device.chassisPorts - portsUsed,
    oversubscription: upGbps === 0 ? undefined : downGbps / upGbps,
    downGbps,
    upGbps,
  };
}

export interface FabricSummary {
  fabric: DemoFabricId;
  label: string;
  switchCount: number;
  deviceCount: number;
  /** Physical links, not drawn lines. */
  linkCount: number;
  totalTbps: number;
  tiers: string[];
  /** Worst oversubscription of any switch on the fabric, or undefined. */
  worstOversubscription?: number;
}

export function fabricSummary(
  fabric: DemoFabricId,
  cluster: DemoCluster = DEMO_CLUSTER,
): FabricSummary {
  const devices = devicesOnFabric(fabric, cluster);
  const bundles = bundlesOnFabric(fabric, cluster);
  const switches = devices.filter((d) => d.kind === "switch");
  const tiers = [
    ...new Set(switches.map((s) => s.tier).filter(Boolean)),
  ] as string[];

  let worst: number | undefined;
  for (const s of switches) {
    const b = portBudget(s.id, cluster);
    if (b?.oversubscription !== undefined) {
      worst =
        worst === undefined
          ? b.oversubscription
          : Math.max(worst, b.oversubscription);
    }
  }

  return {
    fabric,
    label: cluster.fabrics.find((f) => f.id === fabric)?.label ?? fabric,
    switchCount: switches.length,
    deviceCount: devices.length,
    linkCount: bundles.reduce((n, b) => n + b.linkCount, 0),
    totalTbps:
      Math.round(
        (bundles.reduce((n, b) => n + b.linkCount * b.rateGbs, 0) / 1000) * 10,
      ) / 10,
    tiers,
    worstOversubscription: worst,
  };
}

export const allFabricSummaries = (
  cluster: DemoCluster = DEMO_CLUSTER,
): FabricSummary[] => ALL_FABRICS.map((f) => fabricSummary(f, cluster));

// ---------------------------------------------------------------------------
// Cable and optics BOM
// ---------------------------------------------------------------------------

export interface BomRow {
  part: string;
  kind: "transceiver" | "cable";
  count: number;
  fabrics: DemoFabricId[];
}

/**
 * A transceiver sits at each end of a link, a cable spans it. Counting them
 * the same way is the classic way to come up half an order short, so this
 * doubles transceivers and does not double cable.
 */
export function cableBom(cluster: DemoCluster = DEMO_CLUSTER): BomRow[] {
  const rows = new Map<string, BomRow>();
  const bump = (
    part: string,
    kind: BomRow["kind"],
    count: number,
    fabric: DemoFabricId,
  ) => {
    const key = `${kind}:${part}`;
    const row = rows.get(key) ?? { part, kind, count: 0, fabrics: [] };
    row.count += count;
    if (!row.fabrics.includes(fabric)) row.fabrics.push(fabric);
    rows.set(key, row);
  };

  for (const b of cluster.bundles) {
    if (b.transceiver)
      bump(b.transceiver, "transceiver", b.linkCount * 2, b.fabric);
    if (b.cable) bump(b.cable, "cable", b.linkCount, b.fabric);
  }

  return [...rows.values()].sort(
    (a, b) => b.count - a.count || a.part.localeCompare(b.part),
  );
}

// ---------------------------------------------------------------------------
// Path tracing
// ---------------------------------------------------------------------------

export interface PathHop {
  from: string;
  to: string;
  bundleId: string;
  fabric: DemoFabricId;
  rateGbs: number;
  linkCount: number;
  rail?: number;
}

export interface TracedPath {
  from: string;
  to: string;
  hops: PathHop[];
  /** Index into `hops` of the narrowest aggregate bandwidth. */
  bottleneckIndex?: number;
  fabrics: DemoFabricId[];
}

/**
 * Devices that forward someone else's traffic. A bastion is deliberately not
 * one: you log into it, you do not route through it, and a search that treats
 * it as transit invents paths the firewall policy forbids.
 */
const TRANSIT_KINDS = new Set(["switch", "firewall"]);

/**
 * Shortest path by hop count, with two rules: only forwarding devices
 * forward, and the out-of-band network is only walked when it is asked for. Without
 * it the search happily routes a node through another node's second NIC,
 * which is a path the hardware will never take.
 */
export function tracePath(
  fromId: string,
  toId: string,
  cluster: DemoCluster = DEMO_CLUSTER,
  fabric?: DemoFabricId,
): TracedPath | undefined {
  if (fromId === toId) return undefined;
  const lookup = new Map(cluster.devices.map((d) => [d.id, d]));
  if (!lookup.has(fromId) || !lookup.has(toId)) return undefined;

  const edges = new Map<string, DemoBundle[]>();
  for (const b of cluster.bundles) {
    if (fabric && b.fabric !== fabric) continue;
    // The out-of-band network is its own routing domain: its prefixes are not
    // advertised anywhere, and a firewall's management port does not forward
    // anyone's traffic. Left in the graph it offers a one-gigabit shortcut
    // between any two machines in the cluster, which is a path that exists in
    // cabling and in no other sense. To walk it, ask for it by name.
    if (!fabric && b.fabric === "oob") continue;
    for (const [a, z] of [
      [b.from, b.to],
      [b.to, b.from],
    ]) {
      const list = edges.get(a) ?? [];
      list.push({ ...b, from: a, to: z });
      edges.set(a, list);
    }
  }

  const prev = new Map<string, { node: string; bundle: DemoBundle }>();
  const seen = new Set([fromId]);
  const queue = [fromId];

  while (queue.length) {
    const current = queue.shift() as string;
    if (current === toId) break;
    // Only a switch forwards; everything else is an endpoint.
    if (
      current !== fromId &&
      !TRANSIT_KINDS.has(lookup.get(current)?.kind ?? "")
    )
      continue;
    for (const bundle of edges.get(current) ?? []) {
      if (seen.has(bundle.to)) continue;
      seen.add(bundle.to);
      prev.set(bundle.to, { node: current, bundle });
      queue.push(bundle.to);
    }
  }

  if (!prev.has(toId)) return undefined;

  const hops: PathHop[] = [];
  let cursor = toId;
  while (cursor !== fromId) {
    const step = prev.get(cursor);
    if (!step) return undefined;
    hops.unshift({
      from: step.node,
      to: cursor,
      bundleId: step.bundle.id,
      fabric: step.bundle.fabric,
      rateGbs: step.bundle.rateGbs,
      linkCount: step.bundle.linkCount,
      rail: step.bundle.rail,
    });
    cursor = step.node;
  }

  let bottleneckIndex: number | undefined;
  let narrowest = Infinity;
  hops.forEach((hop, i) => {
    const capacity = hop.rateGbs * hop.linkCount;
    if (capacity < narrowest) {
      narrowest = capacity;
      bottleneckIndex = i;
    }
  });

  return {
    from: fromId,
    to: toId,
    hops,
    bottleneckIndex,
    fabrics: [...new Set(hops.map((h) => h.fabric))],
  };
}

/** Endpoint pairs worth starting from, so the panel opens on something real. */
export const SUGGESTED_TRACES: ReadonlyArray<{
  label: string;
  from: string;
  to: string;
  why: string;
}> = [
  {
    label: "node-07 to node-22, same rail",
    from: "node-07",
    to: "node-22",
    why: "Rail-aligned traffic is one leaf hop in each direction and never touches a spine.",
  },
  {
    label: "node-07 to hps-01",
    from: "node-07",
    to: "hps-01",
    why: "Storage is a single tier, so a read is two hops with no spine in between.",
  },
  {
    label: "corp-core to slurm-login-01",
    from: "corp-core",
    to: "cp-login-01",
    why: "A user session crosses the firewall, the border leaf, the spine and the in-band leaf before it reaches a prompt.",
  },
  {
    label: "node-07 to obj-03",
    from: "node-07",
    to: "obj-03",
    why: "Object reads leave the node on Ethernet and climb to the spine to reach the object leaf pair.",
  },
];

// ---------------------------------------------------------------------------
// Comparison against the reference architecture
// ---------------------------------------------------------------------------

export interface RaComparisonRow {
  item: string;
  demo: string;
  ra: string;
  /** Why the two differ, or why they agree. */
  reading: string;
  sourceRef: SourceRef;
}

export function raComparison(): RaComparisonRow[] {
  return [
    {
      item: "Cluster size",
      demo: `${NODE_COUNT} nodes, ${NODE_COUNT * 8} GPUs`,
      ra: "72 nodes per scalable unit, 576 nodes at 8 units",
      reading:
        "30 is under half a scalable unit, so no per-unit figure in the RA transfers without being re-derived.",
      sourceRef: "ra-fabrics",
    },
    {
      item: "Compute leaf switches",
      demo: `${COMPUTE_LEAF_COUNT} x Q3200-RA, ${NODE_COUNT} down and ${COMPUTE_SPINE_COUNT * UPLINKS_PER_LEAF_SPINE_PAIR} up each`,
      ra: "64 x Q3400-RA across 8 units, 8 per unit",
      reading:
        "Eight leaves is fixed by the eight rails, not by node count. What changes with 30 nodes is the port count per leaf, which drops far enough that the 64-port Q3200 replaces the 144-port Q3400.",
      sourceRef: "ra-components",
    },
    {
      item: "Compute spine switches",
      demo: `${COMPUTE_SPINE_COUNT} x Q3200-RA, ${UPLINKS_PER_LEAF_SPINE_PAIR} links per leaf-spine pair`,
      ra: "36 x Q3400-RA, 72 leaf-spine cables per leaf",
      reading:
        "Both are 1:1. The spine count follows from uplinks per leaf, and 30 uplinks divides evenly by six but not by four, which is why six and not four.",
      sourceRef: "ra-components",
    },
    {
      item: "Storage fabric tiers",
      demo: "Single tier, 2 x MQM9700",
      ra: "Two tier: 16 node-side leaves, 8 storage-side leaves, 8 spines",
      reading:
        "The RA splits the tiers because 576 nodes will not fit on one switch pair. At 30 nodes every endpoint fits, and a spine layer would add cost, latency and four more switches to patch.",
      sourceRef: "ra-components",
    },
    {
      item: "Storage oversubscription",
      demo: "Not applicable: no uplink layer",
      ra: "Storage at 1:1, node side near 4:3",
      reading:
        "The RA's 4:3 is a node-side-to-uplink ratio. With one tier there is no uplink to be short of, and the real limit becomes the appliance port count.",
      sourceRef: "ra-fabrics",
    },
    {
      item: "In-band Ethernet",
      demo: "6 x SN5610 leaf, 2 x SN5610 spine, 2 x SN5400 border leaf",
      ra: "6 leaf, 2 spine",
      reading:
        "The leaf count matches by coincidence, not by scale: the RA spends all six on nodes, this spends two on nodes, two on object storage and two on the border.",
      sourceRef: "ra-components",
    },
    {
      item: "Out-of-band",
      demo: "11 x SN2201, 2 x 100G uplink each into the in-band spine",
      ra: "69 x SN2201, 138 x 100G DR1",
      reading:
        "Two uplinks per switch is the same ratio the RA uses. Both roll the out-of-band network into the spine layer as its own VXLAN rather than giving it a separate core.",
      sourceRef: "ra-components",
    },
    {
      item: "Control plane",
      demo: "7 nodes: 2 BCM, 3 Kubernetes management, 2 Slurm login",
      ra: "7 nodes, same split",
      reading:
        "Unchanged. Control plane sizing follows the services, not the node count, so this is one of the few RA figures that carries over untouched.",
      sourceRef: "ra-management",
    },
    {
      item: "UFM",
      demo: "2 for compute plus 2 for storage, all four on in-band Ethernet",
      ra: "2 appliances, 4 FNM ports, 2 in-band transceivers",
      reading:
        "The RA budgets two appliances while also listing UFM optics on the storage fabric. A UFM instance manages one subnet, so two fabrics want two pairs; worth settling before it becomes an unbudgeted purchase.",
      sourceRef: "ra-components",
    },
    {
      item: "Rails per node",
      demo: `${RAIL_COUNT} x ConnectX-8 SuperNIC at 800G`,
      ra: "Compute fabric ports on the compute tray, access to all eight GPUs",
      reading:
        "The RA describes the tray rather than naming the adapter, so the eight-at-800G figure here comes from the platform datasheet, not from the RA.",
      sourceRef: "hgx-b300-smc",
    },
  ];
}

// ---------------------------------------------------------------------------
// Power
// ---------------------------------------------------------------------------

export interface PowerSummary {
  totalKw: number;
  computeKw: number;
  heaviestRackKw: number;
  heaviestRackId: string;
}

export function powerSummary(
  cluster: DemoCluster = DEMO_CLUSTER,
): PowerSummary {
  const racks = cluster.racks;
  const heaviest = racks.reduce((a, b) => (b.powerKw > a.powerKw ? b : a));
  return {
    totalKw: Math.round(racks.reduce((n, r) => n + r.powerKw, 0) * 10) / 10,
    computeKw:
      Math.round(
        racks
          .filter((r) => r.kind === "compute")
          .reduce((n, r) => n + r.powerKw, 0) * 10,
      ) / 10,
    heaviestRackKw: heaviest.powerKw,
    heaviestRackId: heaviest.id,
  };
}

// ---------------------------------------------------------------------------
// Headroom
// ---------------------------------------------------------------------------

export interface FabricHeadroom {
  fabric: DemoFabricId;
  label: string;
  /** The switch that fills first, and therefore sets the limit. */
  tightestSwitchId: string;
  tightestModel: string;
  freePorts: number;
  /** Extra nodes this fabric alone would allow. */
  extraNodes: number;
  /** True for the fabric that runs out before any other. */
  bottleneck: boolean;
  reason: string;
}

/**
 * Chassis ports one more node costs each fabric, per switch it lands on.
 *
 * A node puts one link on every compute leaf, because it has one rail each.
 * It puts one on each storage leaf and one on each in-band leaf. The in-band
 * link is 400G on an 800G port, so two nodes share a port there - which is
 * why in-band has far more room than its free-port count suggests.
 */
function portsPerExtraNode(
  fabric: DemoFabricId,
  sw: DemoDevice,
): number | undefined {
  switch (fabric) {
    case "compute":
      // One downlink. At 1:1 the uplink has to follow, so two ports.
      return 2;
    case "storage":
      return 1;
    case "in-band":
      return 1 / linksPerPort(sw.portRateGbs ?? 800, 400);
    case "oob":
      // Three 1GbE management ports per node, on the rack's access switch.
      return 3;
    default:
      return undefined;
  }
}

export function fabricHeadroom(
  cluster: DemoCluster = DEMO_CLUSTER,
): FabricHeadroom[] {
  const rows: FabricHeadroom[] = [];

  // A switch only limits node growth if a node actually plugs into it.
  // Derived from the cabling rather than from a list of id prefixes, so a
  // rewired design cannot leave this reading the wrong switch: the
  // management access switches are busy but no node ever lands on one, and
  // counting their free ports made the out-of-band network look four times
  // tighter than it is.
  const nodeFacing = new Set(
    cluster.bundles
      .filter((b) => b.from.startsWith("node-") || b.to.startsWith("node-"))
      .flatMap((b) => [b.from, b.to]),
  );

  for (const fabric of ALL_FABRICS) {
    const switches = devicesOnFabric(fabric, cluster).filter(
      (d) => d.kind === "switch" && nodeFacing.has(d.id),
    );
    if (switches.length === 0) continue;

    let tightest: { sw: DemoDevice; free: number; extra: number } | undefined;
    for (const sw of switches) {
      const budget = portBudget(sw.id, cluster);
      const cost = portsPerExtraNode(fabric, sw);
      if (!budget || budget.free === undefined || cost === undefined) continue;
      // Spines and border leaves do not gain a port per node, so they never
      // set the limit; only the tier a node actually plugs into does.
      if (sw.tier === "spine") continue;
      const extra = Math.floor(budget.free / cost);
      if (!tightest || extra < tightest.extra) {
        tightest = { sw, free: budget.free, extra };
      }
    }
    if (!tightest) continue;

    rows.push({
      fabric,
      label: cluster.fabrics.find((f) => f.id === fabric)?.label ?? fabric,
      tightestSwitchId: tightest.sw.id,
      tightestModel: tightest.sw.model,
      freePorts: tightest.free,
      extraNodes: tightest.extra,
      bottleneck: false,
      reason:
        fabric === "compute"
          ? "One rail per leaf, and a matching uplink to stay non-blocking: two ports per node."
          : fabric === "oob"
            ? "Three 1GbE management ports per node on its rack's access switch."
            : fabric === "in-band"
              ? "One 400G link per leaf, two of them to an 800G port."
              : "One link per leaf.",
    });
  }

  const least = Math.min(...rows.map((r) => r.extraNodes));
  for (const row of rows) row.bottleneck = row.extraNodes === least;
  return rows.sort((a, b) => a.extraNodes - b.extraNodes);
}

export interface UniformityNote {
  /** Nodes the fabric can take while every leaf-spine pair stays equal. */
  nextUniformSize: number;
  portsNeededPerLeaf: number;
  portsAvailablePerLeaf: number;
  reachable: boolean;
  /** Sizes between here and there that fit but break the symmetry. */
  awkwardSizes: number[];
}

/**
 * The next cluster size that keeps every leaf-spine pair carrying the same
 * number of links.
 *
 * Port count is only half the question. Uplinks have to divide evenly across
 * the spines or one pair ends up carrying more than its neighbours, which
 * adaptive routing cannot even out. With six spines the clean sizes are
 * multiples of six, and whether the leaf has ports for the next one is a
 * different question from whether it has ports for one more node.
 */
export function uniformityNote(
  cluster: DemoCluster = DEMO_CLUSTER,
): UniformityNote {
  const leaf = cluster.devices.find((d) => d.id === "cl-01");
  const available = leaf?.chassisPorts ?? 0;
  const fnm =
    leaf?.ports
      .filter((p) => p.role === "fnm")
      .reduce((n, p) => n + p.count, 0) ?? 0;

  const next =
    (Math.floor(NODE_COUNT / COMPUTE_SPINE_COUNT) + 1) * COMPUTE_SPINE_COUNT;
  // At 1:1 a leaf needs one port down and one up per node, plus its FNM port.
  const needed = next * 2 + fnm;

  const awkward: number[] = [];
  for (let n = NODE_COUNT + 1; n < next; n++) {
    if (n * 2 + fnm <= available) awkward.push(n);
  }

  return {
    nextUniformSize: next,
    portsNeededPerLeaf: needed,
    portsAvailablePerLeaf: available,
    reachable: needed <= available,
    awkwardSizes: awkward,
  };
}

export interface LeafSwapOption {
  nodes: number;
  portsPerLeaf: number;
  leafPorts: number;
  fits: boolean;
  spinesQ3400: number;
  spinesQ3200: number;
  nodePowerKw: number;
}

/**
 * What a larger leaf would buy, at sizes worth asking about.
 *
 * 72 is on the list because it is the reference architecture's own scalable
 * unit: reaching it means landing on a design NVIDIA has published rather
 * than one improvised here.
 */
export function leafSwapOptions(leafPorts = 144): LeafSwapOption[] {
  return [NODE_COUNT, 48, 72].map((nodes) => {
    const portsPerLeaf = nodes * 2;
    const spinePortsNeeded = COMPUTE_LEAF_COUNT * nodes;
    return {
      nodes,
      portsPerLeaf,
      leafPorts,
      fits: portsPerLeaf <= leafPorts,
      spinesQ3400: Math.ceil(spinePortsNeeded / 144),
      spinesQ3200: Math.ceil(spinePortsNeeded / 64),
      nodePowerKw: nodes * NODE_POWER_KW,
    };
  });
}

export interface RackHeadroom {
  rackId: string;
  label: string;
  usedUnits: number;
  freeUnits: number;
  powerKw: number;
  /** Nodes that physically fit in the spare rack units. */
  byUnits: number;
  /** Nodes that fit without passing the heaviest rack's current draw. */
  byPower: number;
  powerIfFilled: number;
}

/**
 * Space against power, per rack.
 *
 * Nine spare rack units look like room for a node until the kilowatts are
 * put beside them. The half-empty rack is the one with real room, and it is
 * the one a capacity plan drawn in rack units would overlook.
 */
export function rackHeadroom(
  cluster: DemoCluster = DEMO_CLUSTER,
): RackHeadroom[] {
  const byId = new Map(cluster.devices.map((d) => [d.id, d]));
  const compute = cluster.racks.filter((r) => r.kind === "compute");
  const budgetKw = Math.max(...compute.map((r) => r.powerKw));

  return compute.map((rack) => {
    const usedUnits = rack.deviceIds.reduce(
      (n, id) => n + (byId.get(id)?.rackUnits ?? 0),
      0,
    );
    const freeUnits = RACK_UNITS - usedUnits;
    const byUnits = Math.floor(freeUnits / NODE_RACK_UNITS);
    const byPower = Math.max(
      0,
      Math.floor((budgetKw - rack.powerKw) / NODE_POWER_KW),
    );
    return {
      rackId: rack.id,
      label: rack.label,
      usedUnits,
      freeUnits,
      powerKw: Math.round(rack.powerKw * 10) / 10,
      byUnits,
      byPower,
      powerIfFilled:
        Math.round((rack.powerKw + byUnits * NODE_POWER_KW) * 10) / 10,
    };
  });
}

// ---------------------------------------------------------------------------
// Scale strategy
// ---------------------------------------------------------------------------

export interface ScalePath {
  id: "fixed" | "leaf-headroom" | "full-su";
  title: string;
  /** The decision this path represents, in one line. */
  stance: string;
  leafModel: string;
  leafPorts: number;
  spineModel: string;
  spineCount: number;
  /** Nodes reachable without replacing or adding a switch. */
  ceilingNodes: number;
  /** Leaf ports sitting idle at today's size, as a percentage. */
  idleLeafPortsPct: number;
  /** Node power at the ceiling, before any infrastructure. */
  ceilingNodePowerKw: number;
  outgrowCost: string;
  chooseIf: string;
}

const SWITCH_PORTS = { "Q3200-RA": 64, "Q3400-RA": 144 } as const;

/**
 * The three honest answers to "how big will this get", costed.
 *
 * The decision is forced now whether or not anyone makes it, because the
 * leaf layer is where every node cable lands: changing it later means
 * re-pulling the fibre from every node in every rack. The spine, by
 * contrast, only has leaf cables on it, so growing that is a re-patch
 * inside the network racks. Headroom is worth paying for on the leaf and
 * rarely worth paying for on the spine.
 */
export function scalePaths(): ScalePath[] {
  const atCeiling = (leafPorts: number, spinePorts: number, spines: number) => {
    // 1:1 means a leaf spends half its ports down and half up, and the
    // spine layer has to have somewhere for all those uplinks to land.
    const byLeaf = Math.floor(leafPorts / 2);
    const bySpine = Math.floor((spinePorts * spines) / COMPUTE_LEAF_COUNT);
    // Uplinks have to divide evenly across the spines, so round down to a
    // multiple of the spine count - 31 nodes over 6 spines is not a fabric.
    const raw = Math.min(byLeaf, bySpine);
    return Math.max(0, raw - (raw % spines));
  };

  const idlePct = (leafPorts: number) =>
    Math.round(((leafPorts - NODE_COUNT * 2) / leafPorts) * 100);

  return [
    {
      id: "fixed",
      title: `Build for ${NODE_COUNT} and stop`,
      stance:
        "The size is settled. Buy the switch that fits it and spend nothing on a future that is not funded.",
      leafModel: "Q3200-RA",
      leafPorts: SWITCH_PORTS["Q3200-RA"],
      spineModel: "Q3200-RA",
      spineCount: COMPUTE_SPINE_COUNT,
      ceilingNodes: NODE_COUNT,
      idleLeafPortsPct: idlePct(SWITCH_PORTS["Q3200-RA"]),
      ceilingNodePowerKw: NODE_COUNT * NODE_POWER_KW,
      outgrowCost:
        "Replace all eight leaves, then re-pull 240 node fibres and 240 leaf-spine fibres. The Q3200s have no second life in this fabric, so the whole leaf spend is written off.",
      chooseIf:
        "The node count is contractual, or the room cannot power more than it already does.",
    },
    {
      id: "leaf-headroom",
      title: "Oversize the leaf, right-size the spine",
      stance:
        "Growth is likely but unscheduled. Pay for headroom only where replacing it later would be expensive.",
      leafModel: "Q3400-RA",
      leafPorts: SWITCH_PORTS["Q3400-RA"],
      spineModel: "Q3400-RA",
      spineCount: 2,
      ceilingNodes: atCeiling(SWITCH_PORTS["Q3400-RA"], 144, 2),
      idleLeafPortsPct: idlePct(SWITCH_PORTS["Q3400-RA"]),
      ceilingNodePowerKw:
        atCeiling(SWITCH_PORTS["Q3400-RA"], 144, 2) * NODE_POWER_KW,
      outgrowCost:
        "Add spines and re-patch the leaf uplinks, all of it inside the two network racks. No cable in a compute rack is touched.",
      chooseIf:
        "You expect to grow but cannot say when or how far - which is the usual case.",
    },
    {
      id: "full-su",
      title: "Build one scalable unit",
      stance:
        "The 72-node build is the plan. Cable it once, at the size the reference architecture describes.",
      leafModel: "Q3400-RA",
      leafPorts: SWITCH_PORTS["Q3400-RA"],
      spineModel: "Q3400-RA",
      spineCount: 4,
      ceilingNodes: atCeiling(SWITCH_PORTS["Q3400-RA"], 144, 4),
      idleLeafPortsPct: idlePct(SWITCH_PORTS["Q3400-RA"]),
      ceilingNodePowerKw:
        atCeiling(SWITCH_PORTS["Q3400-RA"], 144, 4) * NODE_POWER_KW,
      outgrowCost:
        "Nothing, up to 72. Past that it is a second scalable unit, which is a new design rather than a bigger one.",
      chooseIf:
        "The growth is funded and the facility can already deliver the power it needs.",
    },
  ];
}

export interface PowerGate {
  todayKw: number;
  /** Node power alone at each path's ceiling. */
  ceilings: Array<{ nodes: number; nodeKw: number }>;
}

/**
 * The constraint that decides whether any of this matters.
 *
 * Switch headroom is cheap to argue about and slow to matter. Power is the
 * opposite: a plan to reach 72 nodes is a plan to find another 630 kW of
 * node draw, and if the room cannot do that then paying for leaf headroom
 * is buying a future that cannot happen.
 */
export function powerGate(cluster: DemoCluster = DEMO_CLUSTER): PowerGate {
  const paths = scalePaths();
  const seen = new Set<number>();
  const ceilings: PowerGate["ceilings"] = [];
  for (const p of paths) {
    if (seen.has(p.ceilingNodes)) continue;
    seen.add(p.ceilingNodes);
    ceilings.push({ nodes: p.ceilingNodes, nodeKw: p.ceilingNodePowerKw });
  }
  return {
    todayKw: Math.round(powerSummary(cluster).totalKw),
    ceilings: ceilings.sort((a, b) => a.nodes - b.nodes),
  };
}
