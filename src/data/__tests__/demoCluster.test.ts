import { describe, it, expect } from "vitest";
import {
  ALL_FABRICS,
  COMPUTE_LEAF_COUNT,
  COMPUTE_RACK_COUNT,
  COMPUTE_SPINE_COUNT,
  DEMO_CLUSTER,
  NODE_COUNT,
  NODES_PER_COMPUTE_RACK,
  NODE_POWER_KW,
  RAIL_COUNT,
  UPLINKS_PER_LEAF_SPINE_PAIR,
  linksPerPort,
} from "../demoCluster";
import { SOURCES } from "../demoClusterSources";
import {
  cableBom,
  fabricHeadroom,
  leafSwapOptions,
  powerGate,
  scalePaths,
  rackHeadroom,
  uniformityNote,
  fabricSummary,
  portBudget,
  raComparison,
  powerSummary,
  tracePath,
  SUGGESTED_TRACES,
  findDevices,
} from "@/utils/demoClusterAnalysis";

const ids = new Set(DEMO_CLUSTER.devices.map((d) => d.id));
const switches = DEMO_CLUSTER.devices.filter((d) => d.kind === "switch");

describe("demo cluster integrity", () => {
  it("has unique device and bundle ids", () => {
    expect(ids.size).toBe(DEMO_CLUSTER.devices.length);
    const bundleIds = new Set(DEMO_CLUSTER.bundles.map((b) => b.id));
    expect(bundleIds.size).toBe(DEMO_CLUSTER.bundles.length);
  });

  it("wires every bundle between devices that exist", () => {
    for (const b of DEMO_CLUSTER.bundles) {
      expect(ids.has(b.from), `${b.id} from ${b.from}`).toBe(true);
      expect(ids.has(b.to), `${b.id} to ${b.to}`).toBe(true);
    }
  });

  it("never leaves a bundle without a link count", () => {
    for (const b of DEMO_CLUSTER.bundles) {
      expect(b.linkCount, b.id).toBeGreaterThan(0);
    }
  });

  it("cites a source for everything it calls documented", () => {
    for (const d of DEMO_CLUSTER.devices) {
      if (d.sourcing === "documented") expect(d.sourceRef, d.id).toBeDefined();
    }
    for (const b of DEMO_CLUSTER.bundles) {
      if (b.sourcing === "documented") expect(b.sourceRef, b.id).toBeDefined();
    }
  });

  it("points every sourceRef at a real entry with a URL", () => {
    const refs = [
      ...DEMO_CLUSTER.devices.map((d) => d.sourceRef),
      ...DEMO_CLUSTER.bundles.map((b) => b.sourceRef),
    ].filter(Boolean);
    for (const ref of refs) {
      const entry = SOURCES[ref as keyof typeof SOURCES];
      expect(entry, ref as string).toBeDefined();
      expect(entry.url.startsWith("https://"), ref as string).toBe(true);
    }
  });

  it("puts every device on at least one fabric it declares", () => {
    for (const d of DEMO_CLUSTER.devices) {
      expect(d.fabrics.length, d.id).toBeGreaterThan(0);
      for (const f of d.fabrics) expect(ALL_FABRICS).toContain(f);
    }
  });
});

describe("switch port budgets match the cables", () => {
  it("derives each switch's link count from the bundles landing on it", () => {
    for (const sw of switches) {
      const fromBundles = DEMO_CLUSTER.bundles
        .filter((b) => b.from === sw.id || b.to === sw.id)
        .reduce((n, b) => n + b.linkCount, 0);
      const declared = sw.ports.reduce((n, p) => n + p.count, 0);
      expect(declared, sw.id).toBe(fromBundles);
    }
  });

  it("keeps every switch inside its chassis", () => {
    for (const sw of switches) {
      const budget = portBudget(sw.id);
      expect(budget, sw.id).toBeDefined();
      expect(budget?.free, `${sw.id} (${sw.model})`).toBeGreaterThanOrEqual(0);
    }
  });

  it("counts a breakout as one chassis port, not four links", () => {
    expect(linksPerPort(800, 100)).toBe(4);
    expect(linksPerPort(800, 400)).toBe(2);
    expect(linksPerPort(800, 800)).toBe(1);
    expect(linksPerPort(400, 800)).toBe(1);

    // Eleven out-of-band access switches uplink into each in-band spine at
    // 100G. Counted as links that is eleven; counted as ports it is three.
    const spine = portBudget("is-01");
    const oobGroup = DEMO_CLUSTER.devices
      .find((d) => d.id === "is-01")
      ?.ports.find((p) => p.fabric === "oob");
    expect(oobGroup?.count).toBe(COMPUTE_RACK_COUNT + 3);
    expect(oobGroup?.portsUsed).toBe(Math.ceil((COMPUTE_RACK_COUNT + 3) / 4));
    expect(spine?.free).toBeGreaterThan(0);
  });

  it("keeps an access switch's uplinks out of its RJ45 budget", () => {
    const budget = portBudget("oob-r01");
    // 4 nodes at 3 ports plus a PDU pair: 14 of 48 RJ45 ports.
    expect(budget?.down).toBe(14);
    expect(budget?.portsUsed).toBe(14);
    // The two 100G uplinks sit in QSFP28 cages and cost no access port.
    expect(budget?.up).toBe(2);
    const uplink = DEMO_CLUSTER.devices
      .find((d) => d.id === "oob-r01")
      ?.ports.find((p) => p.role === "up");
    expect(uplink?.cage).toBe("QSFP28");
    expect(uplink?.portsUsed).toBe(0);
  });

  it("does not charge a switch a data port for its own management port", () => {
    const leaf = DEMO_CLUSTER.devices.find((d) => d.id === "cl-05");
    const mgmt = leaf?.ports.find((p) => p.role === "mgmt");
    expect(mgmt?.cage).toBe("RJ45");
    expect(mgmt?.portsUsed).toBe(0);
    expect(portBudget("cl-05")?.portsUsed).toBe(60);
  });
});

describe("compute fabric", () => {
  it("has one leaf per rail", () => {
    expect(COMPUTE_LEAF_COUNT).toBe(RAIL_COUNT);
    const leaves = switches.filter((s) => s.id.startsWith("cl-"));
    expect(leaves).toHaveLength(RAIL_COUNT);
  });

  it("lands every node on every rail exactly once", () => {
    for (let rail = 0; rail < RAIL_COUNT; rail++) {
      const onRail = DEMO_CLUSTER.bundles.filter(
        (b) => b.fabric === "compute" && b.rail === rail,
      );
      expect(onRail, `rail ${rail}`).toHaveLength(NODE_COUNT);
    }
  });

  it("is non-blocking: downlinks equal uplinks on every leaf", () => {
    for (let i = 1; i <= COMPUTE_LEAF_COUNT; i++) {
      const id = `cl-${String(i).padStart(2, "0")}`;
      const budget = portBudget(id);
      expect(budget?.down, id).toBe(NODE_COUNT);
      expect(budget?.up, id).toBe(
        COMPUTE_SPINE_COUNT * UPLINKS_PER_LEAF_SPINE_PAIR,
      );
      // fnm traffic is management, so the ratio is counted on data ports only
      expect(budget?.downGbps, id).toBeGreaterThanOrEqual(budget?.upGbps ?? 0);
    }
  });

  it("spreads uplinks evenly, which is why the spine count divides 30", () => {
    expect(
      (COMPUTE_SPINE_COUNT * UPLINKS_PER_LEAF_SPINE_PAIR) % COMPUTE_SPINE_COUNT,
    ).toBe(0);
    expect(NODE_COUNT % COMPUTE_SPINE_COUNT).toBe(0);
  });

  it("gives the subnet manager four fabric-management ports on four switches", () => {
    const fnm = DEMO_CLUSTER.bundles.filter((b) => b.id.startsWith("c-ufm"));
    expect(fnm).toHaveLength(4);
    expect(new Set(fnm.map((b) => b.to)).size).toBe(4);
  });
});

describe("storage fabric", () => {
  it("is a single tier, so no switch has an uplink", () => {
    const summary = fabricSummary("storage");
    expect(summary.tiers).toEqual(["leaf"]);
    for (const sw of switches.filter((s) => s.id.startsWith("sl-"))) {
      expect(portBudget(sw.id)?.up, sw.id).toBe(0);
    }
  });

  it("dual-homes every node onto both switches", () => {
    for (let n = 1; n <= NODE_COUNT; n++) {
      const id = `node-${String(n).padStart(2, "0")}`;
      const links = DEMO_CLUSTER.bundles.filter(
        (b) => b.fabric === "storage" && b.from === id,
      );
      expect(links.map((l) => l.to).sort(), id).toEqual(["sl-01", "sl-02"]);
    }
  });
});

describe("in-band and out-of-band", () => {
  it("gives every UFM appliance an Ethernet path, compute pair included", () => {
    for (const ufm of ["ufm-c01", "ufm-c02", "ufm-s01", "ufm-s02"]) {
      const inband = DEMO_CLUSTER.bundles.filter(
        (b) => b.fabric === "in-band" && b.from === ufm,
      );
      expect(inband.length, ufm).toBeGreaterThan(0);
    }
  });

  it("rolls out-of-band up into the in-band spine rather than a core of its own", () => {
    const accessSwitches = switches.filter((s) => s.model === "SN2201");
    for (const sw of accessSwitches) {
      const uplinks = DEMO_CLUSTER.bundles.filter(
        (b) => b.from === sw.id && b.to.startsWith("is-"),
      );
      expect(uplinks, sw.id).toHaveLength(2);
    }
  });

  it("gives every fabric switch a management port on the out-of-band network", () => {
    for (const sw of switches.filter((s) => s.model !== "SN2201")) {
      const mgmt = DEMO_CLUSTER.bundles.find((b) => b.id === `o-${sw.id}-mgmt`);
      expect(mgmt, sw.id).toBeDefined();
    }
  });
});

describe("racks and power", () => {
  it("fills racks in order and leaves the last one short", () => {
    expect(COMPUTE_RACK_COUNT).toBe(
      Math.ceil(NODE_COUNT / NODES_PER_COMPUTE_RACK),
    );
    const last = DEMO_CLUSTER.racks.find(
      (r) => r.id === `rack-c${String(COMPUTE_RACK_COUNT).padStart(2, "0")}`,
    );
    const nodesInLast = (last?.deviceIds ?? []).filter((d) =>
      d.startsWith("node-"),
    );
    expect(nodesInLast).toHaveLength(
      NODE_COUNT % NODES_PER_COMPUTE_RACK || NODES_PER_COMPUTE_RACK,
    );
  });

  it("puts every device in a rack except the corporate core", () => {
    for (const d of DEMO_CLUSTER.devices) {
      if (d.id === "corp-core") continue;
      expect(d.rackId, d.id).toBeDefined();
    }
  });

  it("reports a compute rack that needs real power", () => {
    const power = powerSummary();
    expect(power.computeKw).toBeCloseTo(
      NODE_COUNT * NODE_POWER_KW + COMPUTE_RACK_COUNT * 0.15,
      1,
    );
    expect(power.totalKw).toBeGreaterThan(power.computeKw);
    expect(power.heaviestRackKw).toBeGreaterThan(50);
  });
});

describe("bill of materials", () => {
  it("counts two transceivers per link and one cable", () => {
    const bom = cableBom();
    const transceiverTotal = bom
      .filter((r) => r.kind === "transceiver")
      .reduce((n, r) => n + r.count, 0);
    const expected = DEMO_CLUSTER.bundles
      .filter((b) => b.transceiver)
      .reduce((n, b) => n + b.linkCount * 2, 0);
    expect(transceiverTotal).toBe(expected);
  });

  it("accounts for every compute link", () => {
    const summary = fabricSummary("compute");
    const nodeSide = NODE_COUNT * RAIL_COUNT;
    const leafSpine =
      COMPUTE_LEAF_COUNT * COMPUTE_SPINE_COUNT * UPLINKS_PER_LEAF_SPINE_PAIR;
    expect(summary.linkCount).toBe(nodeSide + leafSpine + 4);
  });
});

describe("path tracing", () => {
  it("keeps rail-aligned traffic off the spine", () => {
    const path = tracePath("node-07", "node-22", DEMO_CLUSTER, "compute");
    expect(path?.hops).toHaveLength(2);
    expect(
      path?.hops.every(
        (h) => h.to.startsWith("cl-") || h.to.startsWith("node-"),
      ),
    ).toBe(true);
  });

  it("reaches storage in two hops because there is no spine", () => {
    const path = tracePath("node-07", "hps-01", DEMO_CLUSTER, "storage");
    expect(path?.hops).toHaveLength(2);
  });

  it("walks a user session through the firewall and the border leaf", () => {
    const path = tracePath("corp-core", "cp-login-01");
    expect(path).toBeDefined();
    const chain = [path!.hops[0].from, ...path!.hops.map((h) => h.to)];
    expect(chain[0]).toBe("corp-core");
    expect(chain.some((id) => id.startsWith("ngfw-"))).toBe(true);
    expect(chain.some((id) => id.startsWith("bl-"))).toBe(true);
    expect(chain.some((id) => id.startsWith("is-"))).toBe(true);
    expect(chain.at(-1)).toBe("cp-login-01");
  });

  it("refuses to route through another host", () => {
    const path = tracePath("node-01", "node-02", DEMO_CLUSTER, "compute");
    const middle = (path?.hops ?? []).slice(0, -1).map((h) => h.to);
    expect(
      middle.every((id) => id.startsWith("cl-") || id.startsWith("cs-")),
    ).toBe(true);
  });

  it("refuses to use out-of-band as a shortcut between data-plane hosts", () => {
    // Every machine has a BMC on the same 1GbE network, so leaving it in the
    // graph offers a three-hop path from the corporate core to a login node
    // that no packet will ever take.
    const sneaky = tracePath("corp-core", "cp-login-01");
    expect(sneaky?.fabrics).not.toContain("oob");

    // Asked for by name, it resolves.
    const bmc = tracePath("node-01", "oob-m01", DEMO_CLUSTER, "oob");
    expect(bmc).toBeDefined();
  });

  it("marks the narrowest hop", () => {
    const path = tracePath("corp-core", "cp-login-01");
    expect(path?.bottleneckIndex).toBeDefined();
  });

  it("offers suggested traces that all resolve", () => {
    for (const t of SUGGESTED_TRACES) {
      expect(tracePath(t.from, t.to), t.label).toBeDefined();
    }
  });
});

describe("headroom", () => {
  it("names the compute leaf as the thing that fills first", () => {
    const rows = fabricHeadroom();
    const bottleneck = rows.filter((r) => r.bottleneck);
    expect(bottleneck).toHaveLength(1);
    expect(bottleneck[0].fabric).toBe("compute");
    expect(bottleneck[0].extraNodes).toBe(1);
    // Sorted tightest first, so the answer is the top row.
    expect(rows[0].fabric).toBe("compute");
  });

  it("measures each fabric at a switch a node actually plugs into", () => {
    // The management access switch is the busiest SN2201 in the cluster, but
    // no node lands on one, so it must not be what sets out-of-band's limit.
    const oob = fabricHeadroom().find((r) => r.fabric === "oob");
    expect(oob?.tightestSwitchId.startsWith("oob-r")).toBe(true);
    expect(oob?.extraNodes).toBeGreaterThan(1);

    for (const row of fabricHeadroom()) {
      const touchesANode = DEMO_CLUSTER.bundles.some(
        (b) =>
          (b.from.startsWith("node-") && b.to === row.tightestSwitchId) ||
          (b.to.startsWith("node-") && b.from === row.tightestSwitchId),
      );
      expect(touchesANode, row.tightestSwitchId).toBe(true);
    }
  });

  it("reports the next symmetrical size as out of reach", () => {
    const note = uniformityNote();
    // Six spines, so tidy sizes are multiples of six.
    expect(note.nextUniformSize % 6).toBe(0);
    expect(note.nextUniformSize).toBe(36);
    // 36 nodes at 1:1 needs 72 data ports plus the FNM port, against 64.
    expect(note.portsNeededPerLeaf).toBeGreaterThan(note.portsAvailablePerLeaf);
    expect(note.reachable).toBe(false);
    // 31 fits the ports but not the arithmetic.
    expect(note.awkwardSizes).toEqual([31]);
  });

  it("separates rack units from rack power", () => {
    const racks = rackHeadroom();
    const full = racks.filter((r) => r.byUnits > 0 && r.byPower === 0);
    expect(full.length, "racks with space but no power").toBeGreaterThan(0);
    const roomy = racks.find((r) => r.byPower > 0);
    expect(roomy?.rackId).toBe(`rack-c0${COMPUTE_RACK_COUNT}`);
    for (const rack of racks) {
      expect(rack.usedUnits + rack.freeUnits).toBe(42);
    }
  });

  it("shows the RA scalable unit as what a larger leaf reaches", () => {
    const options = leafSwapOptions();
    const su = options.find((o) => o.nodes === 72);
    expect(su?.fits).toBe(true);
    expect(su?.portsPerLeaf).toBe(144);
    expect(su?.nodePowerKw).toBe(1080);
    expect(options.every((o) => o.fits)).toBe(true);
  });
});

describe("scale strategy", () => {
  it("offers three ceilings, each reachable without the next switch", () => {
    const paths = scalePaths();
    expect(paths.map((p) => p.ceilingNodes)).toEqual([30, 36, 72]);
    // Staying put is the only path whose ceiling is today's size.
    expect(paths[0].ceilingNodes).toBe(NODE_COUNT);
  });

  it("never proposes a ceiling that breaks spine symmetry", () => {
    for (const path of scalePaths()) {
      expect(
        path.ceilingNodes % path.spineCount,
        `${path.id}: ${path.ceilingNodes} uplinks over ${path.spineCount} spines`,
      ).toBe(0);
    }
  });

  it("never proposes a ceiling the leaf cannot carry at 1:1", () => {
    for (const path of scalePaths()) {
      expect(path.ceilingNodes * 2, path.id).toBeLessThanOrEqual(
        path.leafPorts,
      );
    }
  });

  it("shows the price of leaf headroom as idle ports today", () => {
    const [fixed, headroom] = scalePaths();
    expect(fixed.idleLeafPortsPct).toBeLessThan(10);
    expect(headroom.idleLeafPortsPct).toBeGreaterThan(40);
  });

  it("states the power each ceiling needs, since that gates the rest", () => {
    const gate = powerGate();
    expect(gate.todayKw).toBeGreaterThan(0);
    expect(gate.ceilings.map((c) => c.nodes)).toEqual([30, 36, 72]);
    // Strictly increasing, and the largest is over a megawatt.
    const kw = gate.ceilings.map((c) => c.nodeKw);
    expect(kw).toEqual([...kw].sort((a, b) => a - b));
    expect(kw.at(-1)).toBeGreaterThan(1000);
  });
});

describe("reference architecture comparison", () => {
  it("cites a source for every row", () => {
    const rows = raComparison();
    expect(rows.length).toBeGreaterThan(5);
    for (const row of rows) {
      expect(SOURCES[row.sourceRef], row.item).toBeDefined();
    }
  });
});

describe("search", () => {
  it("finds a switch by name and a node by rack", () => {
    expect(findDevices("Compute-Leaf-03").map((d) => d.id)).toContain("cl-03");
    expect(findDevices("rack-c01").length).toBeGreaterThan(1);
    expect(findDevices("")).toHaveLength(0);
  });
});
