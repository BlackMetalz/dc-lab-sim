import { describe, it, expect } from "vitest";
import {
  MANAGEMENT_NETWORKS,
  broadcastAddress,
  buildNodeInterfaces,
  headNodeAddress,
  inBandInterface,
  networkAddress,
  nodeAddress,
  nodeByAddress,
  oobInterface,
  prefixFromNetmask,
} from "../clusterNetworks";
import { createCustomCluster } from "@/utils/clusterFactory";

const cluster = createCustomCluster(4, "DGX-H100");

describe("clusterNetworks - the two management planes", () => {
  it("keeps in-band and out-of-band on different subnets", () => {
    expect(MANAGEMENT_NETWORKS.inBand.cidr).not.toBe(
      MANAGEMENT_NETWORKS.oob.cidr,
    );
    expect(MANAGEMENT_NETWORKS.inBand.plane).toBe("in-band");
    expect(MANAGEMENT_NETWORKS.oob.plane).toBe("out-of-band");
  });

  it("uses Base Command Manager's own internal network for in-band", () => {
    expect(MANAGEMENT_NETWORKS.inBand.name).toBe("internalnet");
    expect(MANAGEMENT_NETWORKS.inBand.cidr).toBe("10.141.0.0/16");
    expect(headNodeAddress(MANAGEMENT_NETWORKS.inBand)).toBe("10.141.0.1");
  });

  it("starts compute nodes after the head node", () => {
    expect(nodeAddress(MANAGEMENT_NETWORKS.inBand, 0)).toBe("10.141.0.2");
    expect(nodeAddress(MANAGEMENT_NETWORKS.inBand, 7)).toBe("10.141.0.9");
  });

  it("keeps the BMC addresses the factory has always written", () => {
    expect(nodeAddress(MANAGEMENT_NETWORKS.oob, 0)).toBe("192.168.0.100");
    expect(MANAGEMENT_NETWORKS.oob.macFor(0)).toBe("b8:ce:f6:00:00:01");
  });
});

describe("clusterNetworks - node addressing", () => {
  it("gives every node one interface per plane", () => {
    for (const node of cluster.nodes) {
      expect(node.networkInterfaces).toHaveLength(2);
      expect(inBandInterface(node)?.name).toBe("bond0");
      expect(oobInterface(node)?.name).toBe("bmc");
    }
  });

  it("gives every node a distinct address on each plane", () => {
    const inBand = cluster.nodes.map((n) => inBandInterface(n)?.ipAddress);
    const oob = cluster.nodes.map((n) => oobInterface(n)?.ipAddress);
    expect(new Set(inBand).size).toBe(cluster.nodes.length);
    expect(new Set(oob).size).toBe(cluster.nodes.length);
  });

  it("keeps the BMC's own address in step with its out-of-band interface", () => {
    // These used to be written in two places and could drift.
    for (const node of cluster.nodes) {
      expect(node.bmc.ipAddress).toBe(oobInterface(node)?.ipAddress);
      expect(node.bmc.macAddress).toBe(oobInterface(node)?.macAddress);
    }
  });

  it("resolves a host from either plane's address", () => {
    const node = cluster.nodes[2];
    expect(nodeByAddress(cluster.nodes, "10.141.0.4")?.id).toBe(node.id);
    expect(nodeByAddress(cluster.nodes, "192.168.0.102")?.id).toBe(node.id);
  });

  it("resolves nothing for an address outside both planes", () => {
    expect(nodeByAddress(cluster.nodes, "127.0.0.1")).toBeUndefined();
  });

  it("falls back cleanly for a node with no interfaces", () => {
    const bare = { ...cluster.nodes[0], networkInterfaces: undefined };
    expect(inBandInterface(bare)).toBeUndefined();
    expect(inBandInterface(undefined)).toBeUndefined();
  });

  it("builds interfaces without needing a node", () => {
    const built = buildNodeInterfaces(5);
    expect(built.map((i) => i.plane)).toEqual(["in-band", "out-of-band"]);
    expect(built[0].ipAddress).toBe("10.141.0.7");
  });
});

describe("clusterNetworks - address arithmetic", () => {
  it("masks an address down to its network", () => {
    expect(networkAddress("10.141.0.9", "255.255.0.0")).toBe("10.141.0.0");
    expect(networkAddress("192.168.0.104", "255.255.255.0")).toBe(
      "192.168.0.0",
    );
  });

  it("computes the broadcast address", () => {
    expect(broadcastAddress("10.141.0.9", "255.255.0.0")).toBe(
      "10.141.255.255",
    );
    expect(broadcastAddress("192.168.0.104", "255.255.255.0")).toBe(
      "192.168.0.255",
    );
  });

  it("converts a netmask to a prefix length", () => {
    expect(prefixFromNetmask("255.255.0.0")).toBe(16);
    expect(prefixFromNetmask("255.255.255.0")).toBe(24);
    expect(prefixFromNetmask("255.255.255.128")).toBe(25);
  });
});
