import { describe, it, expect } from "vitest";
import {
  SU_FABRIC_TABLE,
  SU_SIZE,
  buildClusterTopology,
  componentsOnNetwork,
  isSwitch,
  leafForRail,
  linksOnNetwork,
  pathBetween,
  railPath,
  sharesRail,
  suCountForNodes,
  type ClusterSwitch,
  type ClusterTopology,
  type FabricNetworkId,
} from "../clusterTopology";
import { buildFabricSwitches } from "@/utils/fabricInventory";
import { createCustomCluster } from "@/utils/clusterFactory";

const cluster = createCustomCluster(8, "DGX-H100");
const topo: ClusterTopology = buildClusterTopology(cluster);

const switches = (t: ClusterTopology, network: FabricNetworkId) =>
  t.components.filter(
    (c): c is ClusterSwitch => isSwitch(c) && c.network === network,
  );

const NETWORKS: FabricNetworkId[] = ["compute", "storage", "in-band", "oob"];

describe("clusterTopology - the four networks", () => {
  it("models exactly the four networks the reference architecture names", () => {
    expect(topo.networks.map((n) => n.id)).toEqual(NETWORKS);
  });

  it("puts compute and storage on InfiniBand and management on Ethernet", () => {
    const medium = Object.fromEntries(
      topo.networks.map((n) => [n.id, n.medium]),
    );
    expect(medium.compute).toBe("infiniband");
    expect(medium.storage).toBe("infiniband");
    expect(medium["in-band"]).toBe("ethernet");
    expect(medium.oob).toBe("ethernet");
  });

  it("uses the documented switch models", () => {
    const model = Object.fromEntries(
      topo.networks.map((n) => [n.id, n.switchModel]),
    );
    expect(model.compute).toBe("QM9700");
    expect(model["in-band"]).toBe("SN4600C");
    expect(model.oob).toBe("SN2201");
  });

  it("runs the out-of-band network at 1 Gb/s and in-band at 100", () => {
    const rate = Object.fromEntries(
      topo.networks.map((n) => [n.id, n.rateGbs]),
    );
    expect(rate.oob).toBe(1);
    expect(rate["in-band"]).toBe(100);
    expect(rate.compute).toBe(400);
  });

  it("keeps the storage fabric separate from the compute fabric", () => {
    const computeSwitchIds = new Set(
      switches(topo, "compute").map((s) => s.id),
    );
    for (const link of linksOnNetwork(topo, "storage")) {
      expect(computeSwitchIds.has(link.from)).toBe(false);
      expect(computeSwitchIds.has(link.to)).toBe(false);
    }
  });
});

describe("clusterTopology - compute fabric", () => {
  it("reuses the switches ibswitches reports, LIDs and GUIDs included", () => {
    const fromInventory = buildFabricSwitches(cluster.nodes);
    const fromGraph = switches(topo, "compute");
    expect(fromGraph).toHaveLength(fromInventory.length);
    for (const sw of fromInventory) {
      const match = fromGraph.find((g) => g.label === sw.name);
      expect(match).toBeDefined();
      expect(match?.lid).toBe(sw.lid);
      expect(match?.guid).toBe(sw.guid);
    }
  });

  it("gives every node one link per rail", () => {
    const perNode = linksOnNetwork(topo, "compute").filter(
      (l) => l.from === "dgx-00",
    );
    expect(perNode).toHaveLength(cluster.nodes[0].hcas.length);
    expect(new Set(perNode.map((l) => l.rail)).size).toBe(perNode.length);
  });

  it("puts a rail on exactly one leaf across every node", () => {
    // This is what rail-optimized means, and the reason same-rail traffic is
    // one hop between any two nodes in the scalable unit.
    for (let rail = 0; rail < cluster.nodes[0].hcas.length; rail++) {
      const leaves = new Set(
        linksOnNetwork(topo, "compute")
          .filter((l) => l.rail === rail)
          .map((l) => l.to),
      );
      expect(leaves.size).toBe(1);
    }
    expect(sharesRail(topo, "dgx-00", "dgx-07", 3)).toBe(true);
  });

  it("does not put two different rails on one leaf", () => {
    const railsByLeaf = new Map<string, Set<number>>();
    for (const link of linksOnNetwork(topo, "compute")) {
      if (link.rail === undefined) continue;
      if (!railsByLeaf.has(link.to)) railsByLeaf.set(link.to, new Set());
      railsByLeaf.get(link.to)?.add(link.rail);
    }
    for (const rails of railsByLeaf.values()) expect(rails.size).toBe(1);
  });

  it("uplinks every leaf to every spine", () => {
    const leaves = switches(topo, "compute").filter((s) => s.tier === "leaf");
    const spines = switches(topo, "compute").filter((s) => s.tier === "spine");
    const uplinks = linksOnNetwork(topo, "compute").filter(
      (l) => l.rail === undefined && l.from.includes("leaf"),
    );
    expect(uplinks).toHaveLength(leaves.length * spines.length);
  });

  it("routes same-rail node to node in one switch hop", () => {
    const path = pathBetween(topo, "dgx-00", "dgx-01", "compute");
    expect(path).toHaveLength(3);
    expect(path?.[1]).toContain("leaf");
  });

  it("routes node to node across rails through a spine", () => {
    // Crossing rails is the case the spine layer exists for.
    const leaf0 = switches(topo, "compute").find(
      (s) => s.tier === "leaf" && s.index === 0,
    );
    const leaf1 = switches(topo, "compute").find(
      (s) => s.tier === "leaf" && s.index === 1,
    );
    const path = pathBetween(topo, leaf0!.id, leaf1!.id, "compute");
    expect(path).toHaveLength(3);
    expect(path?.[1]).toContain("spine");
  });

  it("attaches UFM to the compute fabric", () => {
    const ufm = topo.components.filter((c) => c.kind === "ufm");
    expect(ufm.length).toBeGreaterThan(0);
    for (const appliance of ufm) {
      expect(
        pathBetween(topo, appliance.id, "dgx-00", "compute"),
      ).not.toBeNull();
    }
  });
});

describe("clusterTopology - storage", () => {
  it("gives every node two storage ports", () => {
    for (const node of cluster.nodes) {
      const links = linksOnNetwork(topo, "storage").filter(
        (l) => l.from === node.id,
      );
      expect(links).toHaveLength(2);
    }
  });

  it("splits the two storage ports across different switches", () => {
    const links = linksOnNetwork(topo, "storage").filter(
      (l) => l.from === "dgx-00",
    );
    expect(new Set(links.map((l) => l.to)).size).toBe(2);
  });

  it("reaches the storage appliances from every node", () => {
    const appliances = topo.components.filter((c) => c.kind === "storage");
    expect(appliances.length).toBeGreaterThan(0);
    for (const appliance of appliances) {
      expect(
        pathBetween(topo, "dgx-00", appliance.id, "storage"),
      ).not.toBeNull();
    }
  });

  it("does not reach storage over the compute fabric", () => {
    const appliance = topo.components.find((c) => c.kind === "storage");
    expect(pathBetween(topo, "dgx-00", appliance!.id, "compute")).toBeNull();
  });
});

describe("clusterTopology - management planes", () => {
  it("bonds every node to both in-band switches", () => {
    const links = linksOnNetwork(topo, "in-band").filter(
      (l) => l.from === "dgx-00",
    );
    expect(links).toHaveLength(2);
    expect(new Set(links.map((l) => l.to)).size).toBe(2);
  });

  it("puts the BCM head nodes on the in-band network", () => {
    const heads = topo.components.filter((c) => c.kind === "management");
    expect(heads).toHaveLength(2);
    for (const head of heads) {
      expect(pathBetween(topo, head.id, "dgx-00", "in-band")).not.toBeNull();
    }
  });

  it("names the head nodes from the cluster's own HA config", () => {
    const heads = topo.components.filter((c) => c.kind === "management");
    expect(heads.map((h) => h.label)).toEqual([
      cluster.bcmHA.primary,
      cluster.bcmHA.secondary,
    ]);
  });

  it("reaches the management port of every device over out-of-band", () => {
    const oobSwitchIds = switches(topo, "oob").map((s) => s.id);
    const reached = new Set(
      linksOnNetwork(topo, "oob").map((l) =>
        oobSwitchIds.includes(l.from) ? l.to : l.from,
      ),
    );
    for (const component of topo.components) {
      if (oobSwitchIds.includes(component.id)) continue;
      expect(reached.has(component.id)).toBe(true);
    }
  });

  it("uplinks out-of-band into in-band, which is documented", () => {
    const uplinks = linksOnNetwork(topo, "in-band").filter((l) =>
      l.from.startsWith("oob-"),
    );
    expect(uplinks.length).toBeGreaterThan(0);
    for (const link of uplinks) expect(link.sourcing).toBe("documented");
  });

  it("carries no BMC traffic on the compute fabric", () => {
    const oobOnCompute = linksOnNetwork(topo, "compute").filter(
      (l) => l.from.startsWith("oob-") || l.to.startsWith("oob-"),
    );
    expect(oobOnCompute).toHaveLength(0);
  });
});

describe("clusterTopology - honesty about sourcing", () => {
  it("never claims per-port wiring is documented", () => {
    for (const link of linksOnNetwork(topo, "compute")) {
      if (link.rail !== undefined) expect(link.sourcing).toBe("inferred");
    }
  });

  it("marks the modelled switch counts as inferred", () => {
    for (const network of ["storage", "in-band", "oob"] as FabricNetworkId[]) {
      for (const sw of switches(topo, network)) {
        expect(sw.sourcing).toBe("inferred");
        expect(sw.note).toBeTruthy();
      }
    }
  });

  it("keeps the compute switches documented, since they come from the RA", () => {
    for (const sw of switches(topo, "compute")) {
      expect(sw.sourcing).toBe("documented");
    }
  });

  it("surfaces caveats, including the one about sub-SU sizing", () => {
    expect(topo.caveats.length).toBeGreaterThan(0);
    expect(topo.caveats.join(" ")).toMatch(/scalable unit/i);
  });

  it("does not claim a vendor for the storage appliances", () => {
    for (const appliance of topo.components.filter(
      (c) => c.kind === "storage",
    )) {
      expect(appliance.sourcing).toBe("inferred");
      expect(appliance.note).toMatch(/names no vendor/i);
    }
  });
});

describe("clusterTopology - scalable units", () => {
  it("counts a small cluster as one scalable unit", () => {
    expect(SU_SIZE).toBe(32);
    expect(topo.suCount).toBe(1);
    expect(suCountForNodes(8)).toBe(1);
    expect(suCountForNodes(32)).toBe(1);
    expect(suCountForNodes(33)).toBe(2);
    expect(suCountForNodes(127)).toBe(4);
  });

  it("publishes the reference architecture's per-SU switch counts", () => {
    expect(SU_FABRIC_TABLE).toHaveLength(4);
    expect(SU_FABRIC_TABLE[0]).toEqual({
      su: 1,
      nodes: 31,
      leaf: 8,
      spine: 4,
    });
    // 4 SU is 127 nodes, not 128: one DGX makes room for UFM connectivity.
    expect(SU_FABRIC_TABLE[3].nodes).toBe(127);
  });

  it("warns when a cluster is modelled below the fabric it spans", () => {
    const big = buildClusterTopology(createCustomCluster(64, "DGX-H100"));
    expect(big.suCount).toBe(2);
    expect(big.caveats.join(" ")).toMatch(/modelled at one SU/i);
  });
});

describe("clusterTopology - graph integrity", () => {
  it("has unique component ids", () => {
    const ids = topo.components.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("has unique link ids", () => {
    const ids = topo.links.map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("has no link pointing at a missing component", () => {
    const ids = new Set(topo.components.map((c) => c.id));
    for (const link of topo.links) {
      expect(ids.has(link.from)).toBe(true);
      expect(ids.has(link.to)).toBe(true);
    }
  });

  it("leaves no component unconnected", () => {
    const connected = new Set(topo.links.flatMap((l) => [l.from, l.to]));
    for (const component of topo.components) {
      expect(connected.has(component.id)).toBe(true);
    }
  });

  it("has no self-link", () => {
    for (const link of topo.links) expect(link.from).not.toBe(link.to);
  });

  it("lists every network's own components", () => {
    for (const network of NETWORKS) {
      expect(componentsOnNetwork(topo, network).length).toBeGreaterThan(0);
    }
  });

  it("never routes through a host, only through switches", () => {
    // Two leaves share every node, so an unrestricted search cheerfully
    // hops leaf -> DGX -> leaf. No packet takes that route.
    const leaves = topo.components
      .filter(isSwitch)
      .filter((s) => s.network === "compute" && s.tier === "leaf");
    const path = pathBetween(topo, leaves[0].id, leaves[1].id, "compute");
    const hosts = new Set(
      topo.components.filter((c) => !isSwitch(c)).map((c) => c.id),
    );
    for (const hop of path ?? []) expect(hosts.has(hop)).toBe(false);
    expect(path?.[1]).toContain("spine");
  });

  it("returns null for a path to an unknown component", () => {
    expect(pathBetween(topo, "dgx-00", "nope", "compute")).toBeNull();
  });

  it("returns a single-element path for a component to itself", () => {
    expect(pathBetween(topo, "dgx-00", "dgx-00", "compute")).toEqual([
      "dgx-00",
    ]);
  });

  it("builds a usable graph for an empty cluster", () => {
    const empty = buildClusterTopology({ ...cluster, nodes: [] });
    expect(empty.nodeCount).toBe(0);
    expect(empty.networks).toHaveLength(4);
    expect(empty.links.every((l) => l.from !== l.to)).toBe(true);
  });
});

describe("clusterTopology - railPath", () => {
  it("keeps a same-rail pair on one leaf, never touching a spine", () => {
    const path = railPath(topo, "dgx-00", 2, "dgx-05", 2);
    expect(path).toEqual(["dgx-00", "compute-leaf-2", "dgx-05"]);
  });

  it("sends a cross-rail pair up through a spine", () => {
    const path = railPath(topo, "dgx-00", 0, "dgx-05", 3);
    expect(path).toHaveLength(5);
    expect(path?.[1]).toBe("compute-leaf-0");
    expect(path?.[2]).toContain("spine");
    expect(path?.[3]).toBe("compute-leaf-3");
  });

  it("is why hop count depends on the ports, not just the machines", () => {
    // pathBetween says two machines are always two hops apart, because every
    // node has a port on every leaf. A trace between named ports does not.
    const machines = pathBetween(topo, "dgx-00", "dgx-05", "compute");
    expect(machines).toHaveLength(3);
    expect(railPath(topo, "dgx-00", 0, "dgx-05", 3)).toHaveLength(5);
  });

  it("returns a single entry for a port tracing to itself", () => {
    expect(railPath(topo, "dgx-00", 1, "dgx-00", 1)).toEqual(["dgx-00"]);
  });

  it("returns null for a rail the fabric does not have", () => {
    expect(railPath(topo, "dgx-00", 99, "dgx-01", 0)).toBeNull();
  });

  it("agrees with leafForRail", () => {
    for (let rail = 0; rail < 8; rail++) {
      expect(leafForRail(topo, "dgx-00", rail)).toBe(`compute-leaf-${rail}`);
    }
    expect(leafForRail(topo, "dgx-00", 99)).toBeNull();
  });
});
