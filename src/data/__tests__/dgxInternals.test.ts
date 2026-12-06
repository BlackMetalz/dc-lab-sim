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
  socketForBus,
  explainTopoCode,
  describePath,
  buildTopoMatrix,
  traceableComponents,
} from "../dgxInternals";
import { getHardwareSpecs } from "../hardwareSpecs";

const topo = DGX_H100_INTERNALS;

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

  it("covers every component that has a connection", () => {
    const offered = new Set(groups.flatMap((g) => g.nodes.map((n) => n.id)));
    const skipped = topo.nodes.filter((n) => !offered.has(n.id));
    // Only the BMC is left out; it is not part of the data path.
    expect(skipped.map((n) => n.id)).toEqual(["bmc"]);
  });
});
