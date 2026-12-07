import { describe, it, expect } from "vitest";
import {
  DGX_H100_INTERNALS,
  getInternalTopology,
  isInternalTopologyAvailable,
  getNode,
  getNodesByKind,
  pathBetween,
  classifyPath,
  cpuAffinityForSocket,
  pairedAdapterForGpu,
  findComponents,
  physicalChainForGpu,
  socketForBus,
  explainTopoCode,
  describePath,
  buildTopoMatrix,
  traceableComponents,
  NDR_LANE_RATE_GBS,
  LANES_PER_ENGINE,
  OSFP_LANES_PER_CAGE,
  MPO_STRANDS_USED,
  ADAPTERS_PER_CAGE,
  PCIE_X16_GBS,
  PORT_RATE_GBS,
  injectionBandwidthGBs,
} from "../dgxInternals";
import { getHardwareSpecs } from "../hardwareSpecs";

const topo = DGX_H100_INTERNALS;

describe("NVMe NUMA affinity is not claimed", () => {
  const topo = getInternalTopology("DGX-H100")!;
  const drives = topo.nodes.filter((n) => n.kind === "nvme");

  it("models both drive groups", () => {
    expect(drives.map((d) => d.id).sort()).toEqual(["nvme-data", "nvme-os"]);
  });

  it("gives them no NUMA node, because no PCI address is published", () => {
    // Every other NUMA assignment in this model comes from a bus number the
    // user guide prints. Carrying one here would put a core-affinity range
    // and a "documented" badge on a guess.
    for (const drive of drives) {
      expect(drive.numaNode, drive.id).toBeUndefined();
    }
  });

  it("keeps the CPU 0 attachment marked as inferred", () => {
    const edges = topo.edges.filter((e) =>
      drives.some((d) => d.id === e.to || d.id === e.from),
    );
    expect(edges.length).toBeGreaterThan(0);
    for (const edge of edges) {
      expect(edge.sourcing, edge.id).toBe("inferred");
    }
  });

  it("says why the node is documented but its placement is not", () => {
    for (const drive of drives) {
      expect(drive.sourcing, drive.id).toBe("documented");
      expect(drive.note, drive.id).toMatch(/does not publish a PCI address/);
    }
  });

  it("never lets a component claim a NUMA node without a documented bus", () => {
    // The guard that would have caught this: anything carrying a NUMA node
    // has to be something the model can place from an address.
    for (const node of topo.nodes) {
      if (node.numaNode === undefined) continue;
      const placeable =
        node.pciAddress !== undefined ||
        [
          "cpu-socket",
          "gpu",
          "hca",
          "dpu",
          "pcie-switch",
          "osfp-cage",
          "fabric-port",
        ].includes(node.kind);
      expect(
        placeable,
        `${node.id} (${node.kind}) claims NUMA ${node.numaNode}`,
      ).toBe(true);
    }
  });
});

describe("dgxInternals - DGX H100 inventory", () => {
  it("has 8 GPUs", () => {
    expect(getNodesByKind(topo, "gpu")).toHaveLength(8);
  });

  it("has 2 CPU sockets of 56 cores", () => {
    expect(getNodesByKind(topo, "cpu-socket")).toHaveLength(2);
    expect(topo.coresPerSocket).toBe(56);
    expect(topo.socketCount).toBe(2);
  });

  it("has 4 NVSwitches", () => {
    expect(getNodesByKind(topo, "nvswitch")).toHaveLength(4);
  });

  it("has 8 compute-fabric adapters, one per GPU", () => {
    const compute = getNodesByKind(topo, "hca").filter(
      (n) => n.role === "compute-fabric",
    );
    expect(compute).toHaveLength(8);
  });

  it("has 6 storage/management adapter ports (3 dual-port cards)", () => {
    const service = getNodesByKind(topo, "hca").filter(
      (n) => n.role === "storage" || n.role === "management",
    );
    expect(service).toHaveLength(6);
  });

  it("keeps the storage ports off the GPU fabric and out of any pairing", () => {
    // mlx5_7 and mlx5_8 sit between the compute NICs in device order, which
    // makes them look like GPU adapters. They are ports of a slot card.
    const gpus = getNodesByKind(topo, "gpu");
    for (const dev of ["mlx5_7", "mlx5_8"]) {
      const nic = topo.nodes.find((n) => n.deviceName === dev);
      expect(nic?.role).toBe("storage");
      expect(nic?.zone).toBe("motherboard");
      expect(gpus.some((g) => g.pairedAdapterId === nic?.id)).toBe(false);
    }
  });

  it("numbers every mlx5 device in PCI bus order", () => {
    // This is why the slot cards interrupt the compute NIC numbering.
    const mlx = topo.nodes
      .filter((n) => n.deviceName?.startsWith("mlx5_"))
      .map((n) => ({
        index: Number(n.deviceName?.slice("mlx5_".length)),
        bus: Number.parseInt(n.pciAddress?.split(":")[1] ?? "", 16),
      }))
      .sort((a, b) => a.index - b.index);
    expect(mlx).toHaveLength(12);
    for (let i = 1; i < mlx.length; i++) {
      expect(mlx[i].bus).toBeGreaterThanOrEqual(mlx[i - 1].bus);
    }
  });

  it("ships no BlueField DPU in the standard configuration", () => {
    // The current user guide and 2024 datasheet list dual-port ConnectX-7 for
    // storage; BlueField-3 is a configuration option, not a fixed part.
    expect(getNodesByKind(topo, "dpu")).toHaveLength(0);
    expect(topo.caveats.join(" ")).toMatch(/BlueField/);
  });

  it("agrees with hardwareSpecs on GPU and NVSwitch counts", () => {
    const specs = getHardwareSpecs("DGX-H100");
    expect(getNodesByKind(topo, "gpu")).toHaveLength(specs.gpu.count);
    expect(getNodesByKind(topo, "nvswitch")).toHaveLength(
      specs.nvlink.nvSwitchCount,
    );
    expect(
      getNodesByKind(topo, "hca").filter((n) => n.role === "compute-fabric"),
    ).toHaveLength(specs.network.hcaCount);
  });
});

describe("dgxInternals - documented GPU/adapter pairing", () => {
  // Straight from Table 6 of the NVIDIA DGX H100/H200 user guide.
  const documented: Array<[number, string, string]> = [
    [0, "mlx5_0", "ibp24s0"],
    [1, "mlx5_3", "ibp64s0"],
    [2, "mlx5_4", "ibp79s0"],
    [3, "mlx5_5", "ibp94s0"],
    [4, "mlx5_6", "ibp154s0"],
    [5, "mlx5_9", "ibp192s0"],
    [6, "mlx5_10", "ibp206s0"],
    [7, "mlx5_11", "ibp220s0"],
  ];

  it.each(documented)(
    "pairs GPU %i with %s (%s)",
    (gpu, device, interfaceName) => {
      const adapter = pairedAdapterForGpu(topo, `gpu${gpu}`);
      expect(adapter?.deviceName).toBe(device);
      expect(adapter?.interfaceName).toBe(interfaceName);
    },
  );

  it("places GPUs 0-3 on socket 0 and GPUs 4-7 on socket 1", () => {
    for (let i = 0; i < 8; i++) {
      expect(getNode(topo, `gpu${i}`)?.numaNode).toBe(i < 4 ? 0 : 1);
    }
  });

  it("derives socket affinity from PCI bus number", () => {
    expect(socketForBus(0x18)).toBe(0);
    expect(socketForBus(0x7f)).toBe(0);
    expect(socketForBus(0x80)).toBe(1);
    expect(socketForBus(0xdc)).toBe(1);
  });

  it("gives every GPU a bus address 3 above its paired adapter", () => {
    for (let i = 0; i < 8; i++) {
      const gpuBus = parseInt(
        getNode(topo, `gpu${i}`)!.pciAddress!.split(":")[1],
        16,
      );
      const nicBus = parseInt(
        pairedAdapterForGpu(topo, `gpu${i}`)!.pciAddress!.split(":")[1],
        16,
      );
      expect(gpuBus - nicBus).toBe(3);
    }
  });
});

describe("dgxInternals - path finding", () => {
  it("returns a zero-length path for a node to itself", () => {
    const p = pathBetween(topo, "gpu0", "gpu0");
    expect(p).toEqual({ nodes: ["gpu0"], edges: [] });
  });

  it("returns null for an unknown node", () => {
    expect(pathBetween(topo, "gpu0", "nope")).toBeNull();
    expect(pathBetween(topo, "nope", "gpu0")).toBeNull();
  });

  it("routes GPU to GPU over NVLink, not back through PCIe", () => {
    const p = pathBetween(topo, "gpu0", "gpu7");
    expect(p).not.toBeNull();
    expect(p!.edges.every((e) => e.kind === "nvlink")).toBe(true);
    expect(p!.nodes).toHaveLength(3); // gpu -> nvswitch -> gpu
    expect(getNode(topo, p!.nodes[1])?.kind).toBe("nvswitch");
  });

  it("routes a GPU to its paired adapter through one PCIe switch", () => {
    const p = pathBetween(topo, "gpu0", "hca-mlx5_0");
    expect(p!.nodes).toEqual(["gpu0", "pcie-sw0", "hca-mlx5_0"]);
  });

  it("routes across sockets via the UPI link", () => {
    const p = pathBetween(topo, "gpu0", "hca-mlx5_7");
    expect(p!.edges.some((e) => e.kind === "upi")).toBe(true);
  });

  it("produces symmetric paths", () => {
    const a = pathBetween(topo, "gpu2", "hca-mlx5_9");
    const b = pathBetween(topo, "hca-mlx5_9", "gpu2");
    expect(a!.nodes).toEqual([...b!.nodes].reverse());
  });
});

describe("dgxInternals - topo -m classification", () => {
  it("reports X for self", () => {
    expect(classifyPath(topo, "gpu3", "gpu3")).toBe("X");
  });

  it("reports NV18 between any two GPUs", () => {
    for (let i = 0; i < 8; i++) {
      for (let j = 0; j < 8; j++) {
        if (i === j) continue;
        expect(classifyPath(topo, `gpu${i}`, `gpu${j}`)).toBe("NV18");
      }
    }
  });

  it("reports PXB from a GPU to its own paired adapter", () => {
    for (let i = 0; i < 8; i++) {
      const adapter = pairedAdapterForGpu(topo, `gpu${i}`)!;
      expect(classifyPath(topo, `gpu${i}`, adapter.id)).toBe("PXB");
    }
  });

  it("reports SYS across sockets", () => {
    // GPU0 is on socket 0; mlx5_11 serves GPU7 on socket 1.
    expect(classifyPath(topo, "gpu0", "hca-mlx5_11")).toBe("SYS");
    expect(classifyPath(topo, "gpu7", "hca-mlx5_0")).toBe("SYS");
  });

  it("does not report SYS for a same-socket adapter", () => {
    expect(classifyPath(topo, "gpu0", "hca-mlx5_4")).not.toBe("SYS");
  });

  it("is symmetric", () => {
    expect(classifyPath(topo, "gpu0", "hca-mlx5_5")).toBe(
      classifyPath(topo, "hca-mlx5_5", "gpu0"),
    );
  });
});

describe("dgxInternals - CPU affinity", () => {
  it("splits 112 physical cores across two sockets with HT siblings", () => {
    expect(cpuAffinityForSocket(topo, 0)).toBe("0-55,112-167");
    expect(cpuAffinityForSocket(topo, 1)).toBe("56-111,168-223");
  });
});

describe("dgxInternals - component search", () => {
  it("returns nothing for an empty query", () => {
    expect(findComponents(topo, "   ")).toEqual([]);
  });

  it("finds adapters by device name", () => {
    const hits = findComponents(topo, "mlx5_0");
    expect(hits.map((n) => n.deviceName)).toContain("mlx5_0");
  });

  it("finds every NVSwitch by kind", () => {
    expect(findComponents(topo, "nvswitch")).toHaveLength(4);
  });

  it("is case-insensitive", () => {
    expect(findComponents(topo, "XEON").length).toBeGreaterThan(0);
  });

  it("answers 'where is BlueField' with nothing on an H100", () => {
    expect(findComponents(topo, "bluefield")).toEqual([]);
  });
});

describe("dgxInternals - registry", () => {
  it("serves H100 and H200", () => {
    expect(isInternalTopologyAvailable("DGX-H100")).toBe(true);
    expect(isInternalTopologyAvailable("DGX-H200")).toBe(true);
  });

  it("returns null for architectures not modelled yet", () => {
    expect(getInternalTopology("DGX-A100")).toBeNull();
    expect(getInternalTopology("DGX-B200")).toBeNull();
    expect(isInternalTopologyAvailable("DGX-GB200")).toBe(false);
  });

  it("gives H200 the same interconnect but relabelled GPUs", () => {
    const h200 = getInternalTopology("DGX-H200")!;
    expect(h200.edges).toEqual(topo.edges);
    expect(getNodesByKind(h200, "gpu")[0].label).toContain("H200");
    expect(getNodesByKind(h200, "gpu")[0].label).toContain("141GB");
  });
});

describe("dgxInternals - graph integrity", () => {
  it("has unique node ids", () => {
    const ids = topo.nodes.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("has unique edge ids", () => {
    const ids = topo.edges.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("has no edge pointing at a missing node", () => {
    for (const e of topo.edges) {
      expect(getNode(topo, e.from), `${e.id} from`).toBeDefined();
      expect(getNode(topo, e.to), `${e.id} to`).toBeDefined();
    }
  });

  it("leaves no node orphaned", () => {
    const connected = new Set(topo.edges.flatMap((e) => [e.from, e.to]));
    for (const n of topo.nodes) {
      expect(connected.has(n.id), `${n.id} is orphaned`).toBe(true);
    }
  });

  it("gives every GPU 18 NVLinks, matching the NV18 label", () => {
    const specs = getHardwareSpecs("DGX-H100");
    for (let i = 0; i < 8; i++) {
      const links = topo.edges
        .filter(
          (e) =>
            e.kind === "nvlink" && (e.from === `gpu${i}` || e.to === `gpu${i}`),
        )
        .reduce((sum, e) => sum + (e.linkCount ?? 0), 0);
      expect(links).toBe(18);
      expect(specs.nvlink.nvLinkLabel).toBe(`NV${links}`);
    }
  });

  it("connects every GPU to every NVSwitch", () => {
    for (let g = 0; g < 8; g++) {
      for (let s = 0; s < 4; s++) {
        const found = topo.edges.some(
          (e) =>
            e.kind === "nvlink" &&
            ((e.from === `gpu${g}` && e.to === `nvsw${s}`) ||
              (e.to === `gpu${g}` && e.from === `nvsw${s}`)),
        );
        expect(found, `gpu${g} <-> nvsw${s}`).toBe(true);
      }
    }
  });

  it("marks every inferred node and edge as inferred", () => {
    // PCIe switches are not published by NVIDIA and must never be presented
    // as documented fact.
    for (const sw of getNodesByKind(topo, "pcie-switch")) {
      expect(sw.sourcing).toBe("inferred");
    }
    expect(topo.nodes.every((n) => n.sourcing !== undefined)).toBe(true);
    expect(topo.edges.every((e) => e.sourcing !== undefined)).toBe(true);
  });

  it("marks the documented adapters as documented", () => {
    for (const hca of getNodesByKind(topo, "hca")) {
      expect(hca.sourcing).toBe("documented");
    }
  });
});

describe("dgxInternals - topo code explanations", () => {
  it("expands NV codes with the bonded link count", () => {
    expect(explainTopoCode("NV18")).toContain("18 NVLinks");
    expect(explainTopoCode("NV4")).toContain("4 NVLinks");
  });

  it.each([
    ["X", /self/i],
    ["PIX", /at most a single PCIe bridge/i],
    ["PXB", /multiple PCIe bridges/i],
    ["PHB", /PCIe Host Bridge/i],
    ["NODE", /within a NUMA node/i],
    ["SYS", /between NUMA nodes/i],
  ] as const)("explains %s", (code, pattern) => {
    expect(explainTopoCode(code)).toMatch(pattern);
  });
});

describe("dgxInternals - describePath", () => {
  it("returns null for an unknown endpoint", () => {
    expect(describePath(topo, "gpu0", "nope")).toBeNull();
  });

  it("walks GPU to its paired adapter through the shared switch", () => {
    const d = describePath(topo, "gpu0", "hca-mlx5_0")!;
    expect(d.hops.map((h) => h.node.id)).toEqual([
      "gpu0",
      "pcie-sw0",
      "hca-mlx5_0",
    ]);
    expect(d.code).toBe("PXB");
    expect(d.meaning).toMatch(/multiple PCIe bridges/i);
    expect(d.sameNuma).toBe(true);
    expect(d.allNvlink).toBe(false);
  });

  it("gives the first hop no inbound edge and the rest one each", () => {
    const d = describePath(topo, "gpu0", "gpu7")!;
    expect(d.hops[0].via).toBeUndefined();
    expect(d.hops.slice(1).every((h) => h.via !== undefined)).toBe(true);
  });

  it("marks a GPU-to-GPU route as all NVLink", () => {
    const d = describePath(topo, "gpu1", "gpu6")!;
    expect(d.allNvlink).toBe(true);
    expect(d.code).toBe("NV18");
    expect(d.sameNuma).toBe(false);
  });

  it("reports a cross-socket adapter route as SYS", () => {
    const d = describePath(topo, "gpu0", "hca-mlx5_11")!;
    expect(d.code).toBe("SYS");
    expect(d.meaning).toMatch(/between NUMA nodes/i);
    expect(d.hops.some((h) => h.via?.kind === "upi")).toBe(true);
  });
});

describe("dgxInternals - buildTopoMatrix", () => {
  const matrix = buildTopoMatrix(topo);

  it("has one row per GPU", () => {
    expect(matrix.rows).toHaveLength(8);
    expect(matrix.gpus).toHaveLength(8);
  });

  it("lists every mlx5 adapter, storage ones included, in device order", () => {
    expect(matrix.adapters.map((a) => a.deviceName)).toEqual([
      "mlx5_0",
      "mlx5_1",
      "mlx5_2",
      "mlx5_3",
      "mlx5_4",
      "mlx5_5",
      "mlx5_6",
      "mlx5_7",
      "mlx5_8",
      "mlx5_9",
      "mlx5_10",
      "mlx5_11",
    ]);
  });

  it("omits adapters that are not mlx5 devices", () => {
    expect(matrix.adapters.map((a) => a.deviceName)).not.toContain("irdma0");
  });

  it("has a cell for every GPU and every adapter", () => {
    for (const row of matrix.rows) {
      expect(row.cells).toHaveLength(
        matrix.gpus.length + matrix.adapters.length,
      );
    }
  });

  it("puts X down the diagonal", () => {
    matrix.rows.forEach((row, i) => {
      expect(row.cells[i]).toBe("X");
    });
  });

  it("reports NV18 for every off-diagonal GPU pair", () => {
    matrix.rows.forEach((row, i) => {
      row.cells.slice(0, 8).forEach((cell, j) => {
        if (i !== j) expect(cell).toBe("NV18");
      });
    });
  });

  it("marks each GPU's own paired adapter PXB", () => {
    matrix.rows.forEach((row) => {
      const paired = pairedAdapterForGpu(topo, row.gpu.id)!;
      const col = matrix.adapters.findIndex((a) => a.id === paired.id);
      expect(row.cells[matrix.gpus.length + col]).toBe("PXB");
    });
  });

  it("reports a same-socket storage adapter as PHB, not SYS", () => {
    // mlx5_1 is a storage port on socket 0, reached through the host bridge.
    const row = matrix.rows[0];
    const col = matrix.adapters.findIndex((a) => a.deviceName === "mlx5_1");
    expect(row.cells[matrix.gpus.length + col]).toBe("PHB");
  });

  it("marks cross-socket adapters SYS", () => {
    matrix.rows.forEach((row) => {
      matrix.adapters.forEach((adapter, j) => {
        if (adapter.numaNode !== row.numaNode) {
          expect(row.cells[matrix.gpus.length + j]).toBe("SYS");
        }
      });
    });
  });

  it("carries the real per-socket CPU affinity, not a fixed range", () => {
    expect(matrix.rows[0].cpuAffinity).toBe("0-55,112-167");
    expect(matrix.rows[7].cpuAffinity).toBe("56-111,168-223");
    expect(new Set(matrix.rows.map((r) => r.cpuAffinity)).size).toBe(2);
  });

  it("splits NUMA affinity across the two sockets", () => {
    expect(matrix.rows.map((r) => r.numaNode)).toEqual([
      0, 0, 0, 0, 1, 1, 1, 1,
    ]);
  });
});

describe("dgxInternals - traceableComponents", () => {
  const groups = traceableComponents(topo);

  it("offers no empty group", () => {
    expect(groups.every((g) => g.nodes.length > 0)).toBe(true);
  });

  it("leads with GPUs", () => {
    expect(groups[0].group).toBe("GPUs");
    expect(groups[0].nodes).toHaveLength(8);
  });

  it("separates compute adapters from storage and management ones", () => {
    const compute = groups.find((g) => g.group === "Compute fabric adapters")!;
    const service = groups.find(
      (g) => g.group === "Storage / management adapters",
    )!;
    expect(compute.nodes).toHaveLength(8);
    expect(service.nodes).toHaveLength(6);
  });

  it("leaves out only the BMC and the rear panel", () => {
    const offered = new Set(groups.flatMap((g) => g.nodes.map((n) => n.id)));
    const skipped = topo.nodes.filter((n) => !offered.has(n.id));
    // The BMC is not part of the data path. The rear panel is reachable, but
    // `pathBetween` cannot route through it on purpose, so offering a cage as
    // a trace endpoint would render an empty panel; it has its own surface.
    for (const n of skipped) {
      expect(["bmc", "osfp-cage", "fabric-port"]).toContain(
        n.kind === "bmc" ? "bmc" : n.kind,
      );
    }
    expect(skipped.some((n) => n.id === "bmc")).toBe(true);
  });

  it("still reaches every rear-panel component through some surface", () => {
    // The property the list above was really protecting: nothing modelled is
    // unreachable by any part of the UI.
    const offered = new Set(groups.flatMap((g) => g.nodes.map((n) => n.id)));
    const viaChain = new Set(
      getNodesByKind(topo, "gpu").flatMap(
        (g) => physicalChainForGpu(topo, g.id)?.nodes.map((n) => n.id) ?? [],
      ),
    );
    const unreachable = topo.nodes.filter(
      (n) => !offered.has(n.id) && !viaChain.has(n.id),
    );
    expect(unreachable.map((n) => n.id)).toEqual(["bmc"]);
  });
});

// ---------------------------------------------------------------------------
// Physical / cabling layer
// ---------------------------------------------------------------------------

const CAGES = getNodesByKind(topo, "osfp-cage");
const PORTS = getNodesByKind(topo, "fabric-port");
const CABLES = topo.edges.filter((e) => e.kind === "cabling");
const COMPUTE_NICS = getNodesByKind(topo, "hca").filter(
  (n) => n.role === "compute-fabric",
);

describe("dgxInternals - the rear panel", () => {
  it("has four twin-port OSFP cages and eight fabric ports", () => {
    expect(CAGES).toHaveLength(4);
    expect(PORTS).toHaveLength(8);
  });

  it("gives every compute adapter exactly one cable to a cage", () => {
    for (const nic of COMPUTE_NICS) {
      const out = CABLES.filter((e) => e.from === nic.id);
      expect(out).toHaveLength(1);
      expect(getNode(topo, out[0].to)!.kind).toBe("osfp-cage");
    }
  });

  it("gives every cage two adapters in and two fibers out, one per engine", () => {
    for (const cage of CAGES) {
      const incoming = CABLES.filter((e) => e.to === cage.id);
      const outgoing = CABLES.filter((e) => e.from === cage.id);
      expect(incoming).toHaveLength(ADAPTERS_PER_CAGE);
      expect(outgoing).toHaveLength(ADAPTERS_PER_CAGE);
      expect(incoming.map((e) => e.engine).sort()).toEqual([0, 1]);
      expect(outgoing.map((e) => e.engine).sort()).toEqual([0, 1]);
    }
  });

  it("lands each rail 0-7 exactly once", () => {
    expect(PORTS.map((p) => p.rail).sort((a, b) => a! - b!)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7,
    ]);
  });

  it("splits eight cage lanes into two four-lane engines", () => {
    expect(OSFP_LANES_PER_CAGE).toBe(LANES_PER_ENGINE * 2);
    for (const cage of CAGES) {
      expect(cage.lanes).toBe(OSFP_LANES_PER_CAGE);
      expect(cage.laneRateGbs).toBe(NDR_LANE_RATE_GBS);
      expect(cage.engineCount).toBe(2);
    }
    for (const e of CABLES) expect(e.lanes).toBe(LANES_PER_ENGINE);
  });

  it("derives the port rate from the lane rate, and agrees with hardwareSpecs", () => {
    expect(PORT_RATE_GBS).toBe(LANES_PER_ENGINE * NDR_LANE_RATE_GBS);
    expect(PORT_RATE_GBS).toBe(
      getHardwareSpecs("DGX-H100").network.portRateGbs,
    );
    for (const e of CABLES) expect(e.rateGbs).toBe(PORT_RATE_GBS);
  });

  it("computes 400 GB/s of injection bandwidth rather than restating it", () => {
    // The other side of the datasheet's 3.2 Tb/s.
    expect(injectionBandwidthGBs("DGX-H100")).toBe(400);
  });

  it("knows Gen5 x16 carries a 400G port and Gen4 x16 does not", () => {
    const needed = PORT_RATE_GBS / 8; // Gb/s -> GB/s
    expect(needed).toBe(50);
    expect(PCIE_X16_GBS.Gen5).toBeGreaterThanOrEqual(needed);
    expect(PCIE_X16_GBS.Gen4).toBeLessThan(needed);
  });

  it("lights 8 of the 12 MPO strands and says which", () => {
    expect(MPO_STRANDS_USED).toBe(8);
    const fibers = CABLES.filter(
      (e) => getNode(topo, e.to)!.kind === "fabric-port",
    );
    expect(fibers).toHaveLength(8);
    for (const f of fibers) {
      expect(f.media).toMatch(/MPO-12\/APC/);
      expect(f.media).toMatch(/8 of 12 strands/);
      expect(f.media).toMatch(/4 TX \+ 4 RX/);
    }
  });

  it("marks every DGX-side cage flat-top, and nothing finned-top", () => {
    for (const cage of CAGES) expect(cage.cageProfile).toBe("flat-top");
    expect(topo.nodes.some((n) => n.cageProfile === "finned-top")).toBe(false);
  });

  it("calls the cages documented but every cabling guess inferred", () => {
    // NVIDIA publishes the four twin-port cages and the two Cedar-7 modules.
    // Which adapter lands in which cage, and which leaf port the fiber
    // reaches, it does not -- so the edges and the ports are inferred.
    for (const cage of CAGES) expect(cage.sourcing).toBe("documented");
    for (const port of PORTS) expect(port.sourcing).toBe("inferred");
    for (const e of CABLES) expect(e.sourcing).toBe("inferred");
    expect(CABLES).toHaveLength(16);
  });

  it("names the artifact and the BasePOD difference in the caveats", () => {
    const text = topo.caveats.join(" ");
    expect(text).toMatch(/artifact of two independent guesses/i);
    expect(text).toMatch(/BasePOD/);
    expect(text).toMatch(/flat-top/);
    // The caveats test elsewhere does getByText(/BlueField/), which throws on
    // more than one match, so nothing added here may mention it.
    expect(topo.caveats.filter((c) => /BlueField/.test(c))).toHaveLength(1);
  });
});

describe("dgxInternals - the rear panel cannot move topo -m", () => {
  // Frozen before the cabling layer existed. If any of these cells change,
  // the physical layer has leaked into the routing and the terminal's
  // `nvidia-smi topo -m` is now lying.
  const FROZEN: string[][] = [
    [
      "X",
      "NV18",
      "NV18",
      "NV18",
      "NV18",
      "NV18",
      "NV18",
      "NV18",
      "PXB",
      "PHB",
      "PHB",
      "PXB",
      "PHB",
      "PHB",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
    ],
    [
      "NV18",
      "X",
      "NV18",
      "NV18",
      "NV18",
      "NV18",
      "NV18",
      "NV18",
      "PXB",
      "PHB",
      "PHB",
      "PXB",
      "PHB",
      "PHB",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
    ],
    [
      "NV18",
      "NV18",
      "X",
      "NV18",
      "NV18",
      "NV18",
      "NV18",
      "NV18",
      "PHB",
      "PHB",
      "PHB",
      "PHB",
      "PXB",
      "PXB",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
    ],
    [
      "NV18",
      "NV18",
      "NV18",
      "X",
      "NV18",
      "NV18",
      "NV18",
      "NV18",
      "PHB",
      "PHB",
      "PHB",
      "PHB",
      "PXB",
      "PXB",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
    ],
    [
      "NV18",
      "NV18",
      "NV18",
      "NV18",
      "X",
      "NV18",
      "NV18",
      "NV18",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
      "PXB",
      "PHB",
      "PHB",
      "PXB",
      "PHB",
      "PHB",
    ],
    [
      "NV18",
      "NV18",
      "NV18",
      "NV18",
      "NV18",
      "X",
      "NV18",
      "NV18",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
      "PXB",
      "PHB",
      "PHB",
      "PXB",
      "PHB",
      "PHB",
    ],
    [
      "NV18",
      "NV18",
      "NV18",
      "NV18",
      "NV18",
      "NV18",
      "X",
      "NV18",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
      "PHB",
      "PHB",
      "PHB",
      "PHB",
      "PXB",
      "PXB",
    ],
    [
      "NV18",
      "NV18",
      "NV18",
      "NV18",
      "NV18",
      "NV18",
      "NV18",
      "X",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
      "SYS",
      "PHB",
      "PHB",
      "PHB",
      "PHB",
      "PXB",
      "PXB",
    ],
  ];

  it("produces exactly the matrix it did before the cabling layer", () => {
    const m = buildTopoMatrix(topo);
    expect(m.rows).toHaveLength(8);
    expect(m.adapters.map((a) => a.deviceName)).toEqual([
      "mlx5_0",
      "mlx5_1",
      "mlx5_2",
      "mlx5_3",
      "mlx5_4",
      "mlx5_5",
      "mlx5_6",
      "mlx5_7",
      "mlx5_8",
      "mlx5_9",
      "mlx5_10",
      "mlx5_11",
    ]);
    expect(m.rows.map((r) => r.cells)).toEqual(FROZEN);
  });

  it("never routes a GPU-to-adapter path through the rear panel", () => {
    const physical = new Set([...CAGES, ...PORTS].map((n) => n.id));
    for (const gpu of getNodesByKind(topo, "gpu")) {
      for (const nic of getNodesByKind(topo, "hca")) {
        const path = pathBetween(topo, gpu.id, nic.id);
        if (!path) continue;
        for (const id of path.nodes) expect(physical.has(id)).toBe(false);
      }
    }
  });

  it("routes two adapters through the PCIe tree, never through their cage", () => {
    // mlx5_0 and mlx5_3 share both pcie-sw0 and OSFP cage 0, so this is the
    // pair a transit cage would short-circuit. The route must stay inside the
    // chassis.
    const path = pathBetween(topo, "hca-mlx5_0", "hca-mlx5_3")!;
    expect(path.nodes).toEqual(["hca-mlx5_0", "pcie-sw0", "hca-mlx5_3"]);
  });

  it("never routes any adapter pair through the rear panel", () => {
    const physical = new Set([...CAGES, ...PORTS].map((n) => n.id));
    const nics = getNodesByKind(topo, "hca");
    for (const a of nics) {
      for (const b of nics) {
        if (a.id === b.id) continue;
        const path = pathBetween(topo, a.id, b.id);
        if (!path) continue;
        for (const id of path.nodes) expect(physical.has(id)).toBe(false);
      }
    }
  });

  it("treats a cage as an endpoint, so nothing passes through one", () => {
    for (const cage of CAGES) {
      const through = getNodesByKind(topo, "gpu").some((g) =>
        getNodesByKind(topo, "fabric-port").some((p) => {
          const path = pathBetween(topo, g.id, p.id);
          return path !== null;
        }),
      );
      // A GPU cannot reach any rail by routing: the adapter in between is an
      // endpoint. The rail is reached through physicalChainForGpu instead.
      expect(through).toBe(false);
      expect(cage.kind).toBe("osfp-cage");
    }
  });
});

describe("dgxInternals - physicalChainForGpu", () => {
  it("walks GPU -> PCIe switch -> ConnectX-7 -> cage -> rail for every GPU", () => {
    for (let n = 0; n < 8; n++) {
      const chain = physicalChainForGpu(topo, `gpu${n}`)!;
      expect(chain).not.toBeNull();
      expect(chain.nodes.map((x) => x.id)).toEqual([
        `gpu${n}`,
        `pcie-sw${Math.floor(n / 2)}`,
        chain.adapter.id,
        `osfp${Math.floor(n / ADAPTERS_PER_CAGE)}`,
        `rail${n}`,
      ]);
      expect(chain.engine).toBe(n % ADAPTERS_PER_CAGE);
      expect(chain.moduleIndex).toBe(n < 4 ? 0 : 1);
      expect(chain.rail).toBe(n);
      expect(chain.edges.map((e) => e.kind)).toEqual([
        "pcie",
        "pcie",
        "cabling",
        "cabling",
      ]);
    }
  });

  it("marks both cabling segments inferred and explains the Gen5 floor", () => {
    const chain = physicalChainForGpu(topo, "gpu0")!;
    const cabling = chain.segments.filter((s) => s.edge.kind === "cabling");
    expect(cabling).toHaveLength(2);
    for (const seg of cabling) expect(seg.sourcing).toBe("inferred");
    const gen5 = chain.segments.find((s) => s.label === "PCIe Gen5 x16")!;
    expect(gen5.detail).toMatch(/64 GB\/s/);
    expect(gen5.detail).toMatch(/50 GB\/s/);
    expect(gen5.detail).toMatch(/Gen4 x16 carries 32 GB\/s/);
  });

  it("returns null for anything that is not a GPU", () => {
    expect(physicalChainForGpu(topo, "hca-mlx5_0")).toBeNull();
    expect(physicalChainForGpu(topo, "osfp0")).toBeNull();
    expect(physicalChainForGpu(topo, "nope")).toBeNull();
  });
});

describe("dgxInternals - searching the rear panel", () => {
  it("finds the cages by the part name the label does not use", () => {
    expect(findComponents(topo, "cedar").map((n) => n.id)).toEqual([
      "osfp0",
      "osfp1",
      "osfp2",
      "osfp3",
    ]);
    expect(findComponents(topo, "osfp")).toHaveLength(4);
    expect(findComponents(topo, "transceiver")).toHaveLength(4);
    expect(findComponents(topo, "mpo")).toHaveLength(4);
  });

  it("answers 'finned' with nothing, because this chassis has no finned cage", () => {
    // The flat-top vs finned-top pitfall is about the switch end, which this
    // graph does not contain. It is taught as a search hint, not a component.
    expect(findComponents(topo, "finned")).toEqual([]);
  });

  it("still finds exactly four NVSwitches after the aliases landed", () => {
    expect(findComponents(topo, "nvswitch")).toHaveLength(4);
  });
});
