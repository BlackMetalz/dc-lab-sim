/**
 * The management networks a DGX node has an address on.
 *
 * Addressing used to be invented wherever it was printed: the BMC address in
 * the cluster factory, the in-band address inside cmsh, the bond0 address in
 * the linux utilities, each on a different unrelated subnet. Nothing could
 * agree, and nothing could answer "which host is 10.141.0.4".
 *
 * These definitions are the one place a management subnet is described. The
 * factory stamps an address onto every node from them, and the tools read
 * the node rather than making one up.
 */

import type {
  DGXNode,
  ManagementPlane,
  NodeNetworkInterface,
} from "@/types/hardware";

export interface ManagementNetworkSpec {
  /** Base Command Manager's name for the network. */
  name: string;
  plane: ManagementPlane;
  cidr: string;
  netmask: string;
  gateway: string;
  /** The interface as the OS or the BMC names it. */
  interfaceName: string;
  /** Host octet of the first DGX node; lower addresses are infrastructure. */
  firstHostOctet: number;
  /** The MAC node `index` carries on this network. */
  macFor: (index: number) => string;
  description: string;
}

/**
 * In-band is the 100GbE network that carries provisioning, Base Command
 * Manager, Slurm, home directories and user access. Out-of-band is the 1GbE
 * network that carries BMC traffic and nothing a user needs.
 *
 * 10.141.0.0/16 is Base Command Manager's own default for the internal
 * network, and the head node takes 10.141.0.1, so compute nodes start at .2.
 */
export const MANAGEMENT_NETWORKS = {
  inBand: {
    name: "internalnet",
    plane: "in-band",
    cidr: "10.141.0.0/16",
    netmask: "255.255.0.0",
    gateway: "10.141.255.254",
    interfaceName: "bond0",
    firstHostOctet: 2,
    macFor: (index: number) =>
      `fa:16:3e:c4:28:${index.toString(16).padStart(2, "0")}`,
    description:
      "Provisioning, BCM, Slurm, home filesystem, NGC registry and user access. Bonded 100GbE.",
  },
  oob: {
    name: "ipminet",
    plane: "out-of-band",
    cidr: "192.168.0.0/24",
    netmask: "255.255.255.0",
    gateway: "192.168.0.1",
    interfaceName: "bmc",
    firstHostOctet: 100,
    // Kept as the cluster factory has always written it, so a BMC MAC that
    // was shown to a user does not change under them.
    macFor: (index: number) =>
      `b8:ce:f6:${index.toString(16).padStart(2, "0")}:00:01`,
    description:
      "BMC only, on 1GbE copper. Nothing a cluster user needs to reach.",
  },
} as const satisfies Record<string, ManagementNetworkSpec>;

/** The head node's address on a management network. */
export function headNodeAddress(spec: ManagementNetworkSpec): string {
  const prefix = spec.cidr.split(".").slice(0, 3).join(".");
  return `${prefix}.1`;
}

/** The address node `index` takes on a management network. */
export function nodeAddress(
  spec: ManagementNetworkSpec,
  index: number,
): string {
  const prefix = spec.cidr.split(".").slice(0, 3).join(".");
  return `${prefix}.${spec.firstHostOctet + index}`;
}

/** Every management interface a node should have, in plane order. */
export function buildNodeInterfaces(index: number): NodeNetworkInterface[] {
  return Object.values(MANAGEMENT_NETWORKS).map((spec) => ({
    network: spec.name,
    plane: spec.plane,
    name: spec.interfaceName,
    ipAddress: nodeAddress(spec, index),
    netmask: spec.netmask,
    gateway: spec.gateway,
    macAddress: spec.macFor(index),
  }));
}

/** A node's interface on one plane, if it has one. */
export function interfaceOnPlane(
  node: DGXNode | undefined,
  plane: ManagementPlane,
): NodeNetworkInterface | undefined {
  return node?.networkInterfaces?.find((i) => i.plane === plane);
}

export const inBandInterface = (node: DGXNode | undefined) =>
  interfaceOnPlane(node, "in-band");

export const oobInterface = (node: DGXNode | undefined) =>
  interfaceOnPlane(node, "out-of-band");

/** The node that answers to an address on either management plane. */
export function nodeByAddress(
  nodes: DGXNode[],
  address: string,
): DGXNode | undefined {
  const wanted = address.trim();
  return nodes.find(
    (n) =>
      n.networkInterfaces?.some((i) => i.ipAddress === wanted) ||
      n.bmc?.ipAddress === wanted,
  );
}

/**
 * The node that answers to an address on one plane only.
 *
 * Which plane matters: a BMC is reachable out of band and nowhere else, so
 * pointing ipmitool at a host's in-band address has to fail rather than
 * quietly find the same machine by another route.
 */
export function nodeByAddressOnPlane(
  nodes: DGXNode[],
  address: string,
  plane: ManagementPlane,
): DGXNode | undefined {
  const wanted = address.trim();
  return nodes.find((n) => {
    const onPlane = n.networkInterfaces?.filter((i) => i.plane === plane);
    if (onPlane?.length) return onPlane.some((i) => i.ipAddress === wanted);
    // A node from an older import has no interface list; its BMC address is
    // still the out-of-band one.
    return plane === "out-of-band" && n.bmc?.ipAddress === wanted;
  });
}

/** The CIDR prefix length, for printing an address as 10.141.0.2/16. */
export function prefixLength(spec: ManagementNetworkSpec): number {
  return Number.parseInt(spec.cidr.split("/")[1] ?? "24", 10);
}

const octets = (address: string): number[] =>
  address.split(".").map((part) => Number.parseInt(part, 10) || 0);

/** The network address of `ip` under `netmask`, e.g. 10.141.0.0. */
export function networkAddress(ip: string, netmask: string): string {
  const a = octets(ip);
  const m = octets(netmask);
  return a.map((part, i) => part & m[i]).join(".");
}

/** The broadcast address of `ip` under `netmask`, e.g. 10.141.255.255. */
export function broadcastAddress(ip: string, netmask: string): string {
  const a = octets(ip);
  const m = octets(netmask);
  return a.map((part, i) => (part & m[i]) | (~m[i] & 0xff)).join(".");
}

/** Prefix length implied by a dotted netmask, e.g. 255.255.0.0 -> 16. */
export function prefixFromNetmask(netmask: string): number {
  return octets(netmask).reduce(
    (bits, part) => bits + part.toString(2).split("1").length - 1,
    0,
  );
}
