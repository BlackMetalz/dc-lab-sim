/**
 * The switch half of the simulated InfiniBand fabric.
 *
 * The cluster state in the store models hosts only: nodes, HCAs and HCA
 * ports. The switches between them are derived, and several tools have to
 * agree on what they are -- ibswitches lists them, and the MFT tools address
 * them in band by LID. Keeping that derivation here means a LID printed by
 * ibswitches is a LID `flint -d lid-<LID>` can open.
 *
 * Topology: a rail-optimised fat tree. Four spines, one leaf (rail) switch
 * per HCA rail.
 */
import type { DGXNode, InfiniBandHCA, InfiniBandPort } from "@/types/hardware";

/** Lowest LID handed to a spine switch; spines take SPINE_LID_BASE + index. */
const SPINE_LID_BASE = 10;
/** Lowest LID handed to a leaf (rail) switch. */
const LEAF_LID_BASE = 20;
/** GUID prefixes, built on the Mellanox OUI e4:1d:2d. */
const SPINE_GUID_BASE = 0xe41d2d030010;
const LEAF_GUID_BASE = 0xe41d2d030020;

const SPINE_COUNT = 4;
const DEFAULT_LEAF_COUNT = 8;
const SWITCH_PORT_COUNT = 64;

/** Highest valid unicast LID in IBA; above this is the multicast range. */
const MAX_UNICAST_LID = 0xbfff;

export interface SwitchSpec {
  /** Silicon name as mlxconfig prints it under "Device type". */
  asic: string;
  /** Board name as flint prints it. */
  boardName: string;
  firmwareVersion: string;
  firmwareReleaseDate: string;
  psid: string;
}

/**
 * One entry per switch model the fabric can be built from. Firmware versions
 * track the 27.x (Quantum) and 31.x (Quantum-2) streams the real switches
 * run.
 */
const SWITCH_SPECS: Record<string, SwitchSpec> = {
  QM8700: {
    asic: "Quantum",
    boardName: "MQM8700-HS2F_Ax",
    firmwareVersion: "27.2010.3118",
    firmwareReleaseDate: "15.6.2023",
    psid: "MT_0000000063",
  },
  QM8790: {
    asic: "Quantum",
    boardName: "MQM8790-HS2F_Ax",
    firmwareVersion: "27.2010.3118",
    firmwareReleaseDate: "15.6.2023",
    psid: "MT_0000000064",
  },
  QM9700: {
    asic: "Quantum2",
    boardName: "MQM9700-NS2F_Ax",
    firmwareVersion: "31.2012.1024",
    firmwareReleaseDate: "8.11.2023",
    psid: "MT_0000000838",
  },
  QM9790: {
    asic: "Quantum2",
    boardName: "MQM9790-NS2F_Ax",
    firmwareVersion: "31.2012.1024",
    firmwareReleaseDate: "8.11.2023",
    psid: "MT_0000000839",
  },
};

export interface FabricSwitch {
  role: "spine" | "leaf";
  /** Position within its role, 0-based. */
  index: number;
  model: string;
  /** Node description, e.g. "QM9700/Rail-3". */
  name: string;
  lid: number;
  /** Node GUID, "0x" + 16 hex digits. */
  guid: string;
  portCount: number;
  /** Port rate in Gb/s, taken from the HCA ports it serves. */
  rate: InfiniBandPort["rate"];
  spec: SwitchSpec;
}

/**
 * The switch model that matches a given port rate. A fabric is only as fast
 * as the switches in it, so the rate the HCAs negotiated picks the model.
 */
export function getSwitchModel(portRate: number): string {
  if (portRate >= 800) return "QM9790";
  if (portRate >= 400) return "QM9700";
  if (portRate >= 200) return "QM8790";
  return "QM8700";
}

export function getSwitchSpec(model: string): SwitchSpec {
  return SWITCH_SPECS[model] ?? SWITCH_SPECS.QM9700;
}

/** Format a number as a GUID: "0x" followed by 16 hex digits. */
function formatGuid(value: number): string {
  return `0x${value.toString(16).padStart(16, "0")}`;
}

/**
 * Every switch in the fabric, spines first, in LID order.
 */
export function buildFabricSwitches(nodes: DGXNode[]): FabricSwitch[] {
  const firstPort = nodes[0]?.hcas?.[0]?.ports?.[0];
  const rate = (firstPort?.rate ?? 400) as InfiniBandPort["rate"];
  const model = getSwitchModel(rate);
  const spec = getSwitchSpec(model);
  const leafCount = nodes[0]?.hcas?.length || DEFAULT_LEAF_COUNT;

  const switches: FabricSwitch[] = [];

  for (let i = 0; i < SPINE_COUNT; i++) {
    switches.push({
      role: "spine",
      index: i,
      model,
      name: `${model}/Spine-${i}`,
      lid: SPINE_LID_BASE + i,
      guid: formatGuid(SPINE_GUID_BASE + i),
      portCount: SWITCH_PORT_COUNT,
      rate,
      spec,
    });
  }

  for (let i = 0; i < leafCount; i++) {
    switches.push({
      role: "leaf",
      index: i,
      model,
      name: `${model}/Rail-${i}`,
      lid: LEAF_LID_BASE + i,
      guid: formatGuid(LEAF_GUID_BASE + i),
      portCount: SWITCH_PORT_COUNT,
      rate,
      spec,
    });
  }

  return switches;
}

/**
 * Read the LID out of an in-band device argument. MFT accepts `lid-<LID>` in
 * decimal or hex, so `lid-20` and `lid-0x14` name the same switch. Returns
 * null when the argument is not in-band at all, which leaves the caller free
 * to treat it as an MST path.
 */
export function parseLidDevice(device: string): number | null {
  const match = /^lid-(0x[0-9a-f]+|\d+)$/i.exec(device.trim());
  if (!match) return null;

  const raw = match[1];
  const lid = raw.toLowerCase().startsWith("0x")
    ? parseInt(raw.slice(2), 16)
    : parseInt(raw, 10);

  if (!Number.isFinite(lid) || lid < 1 || lid > MAX_UNICAST_LID) return null;
  return lid;
}

export type FabricTarget =
  | { kind: "switch"; sw: FabricSwitch }
  | {
      kind: "hca";
      hca: InfiniBandHCA;
      port: InfiniBandPort;
      /** The host the port belongs to; may be remote. */
      node: DGXNode;
    };

/**
 * Find whatever answers to a LID: a switch, or an HCA port on any host.
 *
 * A LID identifies a port within the subnet, so it resolves cluster-wide.
 * The local node is searched first all the same, because that is the common
 * case and it keeps the answer stable when a caller only cares about its own
 * ports.
 */
export function resolveFabricLid(
  nodes: DGXNode[],
  localNode: DGXNode | undefined,
  lid: number,
): FabricTarget | undefined {
  const search = [
    ...(localNode ? [localNode] : []),
    ...nodes.filter((n) => n.id !== localNode?.id),
  ];
  for (const node of search) {
    for (const hca of node.hcas ?? []) {
      const port = hca.ports.find((p) => p.lid === lid);
      if (port) return { kind: "hca", hca, port, node };
    }
  }

  const sw = buildFabricSwitches(nodes).find((s) => s.lid === lid);
  return sw ? { kind: "switch", sw } : undefined;
}

/** Render a LID range like "10-13", or "10" for a single entry. */
function formatRange(lids: number[]): string {
  if (lids.length === 0) return "";
  const first = lids[0];
  const last = lids[lids.length - 1];
  return first === last ? `${first}` : `${first}-${last}`;
}

/**
 * What a user should be told when the LID they asked for answers to nothing.
 * Listing the LIDs that do exist turns a dead end into the next command to
 * run.
 */
export function describeFabricLids(
  nodes: DGXNode[],
  localNode: DGXNode | undefined,
): string {
  const switches = buildFabricSwitches(nodes);
  const spines = switches.filter((s) => s.role === "spine");
  const leaves = switches.filter((s) => s.role === "leaf");
  const model = switches[0]?.model ?? "QM9700";

  const lines = ["LIDs in this fabric:"];
  if (spines.length > 0) {
    lines.push(
      `  ${formatRange(spines.map((s) => s.lid)).padEnd(10)}${model} spine switches`,
    );
  }
  if (leaves.length > 0) {
    lines.push(
      `  ${formatRange(leaves.map((s) => s.lid)).padEnd(10)}${model} rail (leaf) switches`,
    );
  }

  const localLids = (localNode?.hcas ?? [])
    .flatMap((hca) => hca.ports.map((p) => p.lid))
    .sort((a, b) => a - b);
  if (localLids.length > 0) {
    lines.push(
      `  ${formatRange(localLids).padEnd(10)}HCA ports on ${localNode?.hostname ?? localNode?.id ?? "this host"}`,
    );
  }

  // Host LIDs are unique across the subnet, so the ports on other hosts are
  // addressable from here too and worth listing.
  const otherNodes = nodes.filter((n) => n.id !== localNode?.id);
  const remoteLids = otherNodes
    .flatMap((n) => n.hcas ?? [])
    .flatMap((hca) => hca.ports.map((p) => p.lid))
    .sort((a, b) => a - b);
  if (remoteLids.length > 0) {
    const plural = otherNodes.length === 1 ? "host" : "hosts";
    const who = localNode
      ? `the other ${otherNodes.length} ${plural}`
      : `${otherNodes.length} ${plural}`;
    lines.push(`  ${formatRange(remoteLids).padEnd(10)}HCA ports on ${who}`);
  }

  lines.push("Run ibswitches or ibnetdiscover to discover the fabric.");
  return lines.join("\n");
}

/**
 * A switch port, shaped like an HCA port so the mlxlink renderers can print
 * it. Switch ports are not in the store; they are derived from the switch and
 * the rate its rail runs at.
 */
export function buildSwitchPort(
  sw: FabricSwitch,
  portNumber: number,
): InfiniBandPort {
  return {
    portNumber,
    state: "Active",
    physicalState: "LinkUp",
    rate: sw.rate,
    lid: sw.lid,
    guid: `0x${(BigInt(sw.guid) + BigInt(portNumber)).toString(16).padStart(16, "0")}`,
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
