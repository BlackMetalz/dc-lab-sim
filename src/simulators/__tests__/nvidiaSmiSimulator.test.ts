import { describe, it, expect, beforeEach, vi } from "vitest";
import { NvidiaSmiSimulator } from "../nvidiaSmiSimulator";
import { parse } from "@/utils/commandParser";
import type { CommandContext } from "@/types/commands";
import { useSimulationStore } from "@/store/simulationStore";

// Mock the store
vi.mock("@/store/simulationStore", () => ({
  useSimulationStore: {
    getState: vi.fn(() => ({
      cluster: {
        nodes: [
          {
            id: "dgx-00",
            hostname: "dgx-node01",
            systemType: "DGX-H100",
            healthStatus: "OK",
            nvidiaDriverVersion: "535.129.03",
            cudaVersion: "12.2",
            gpus: [
              {
                id: 0,
                name: "NVIDIA H100 80GB HBM3",
                type: "H100-SXM",
                uuid: "GPU-12345678-1234-1234-1234-123456789012",
                pciAddress: "0000:17:00.0",
                temperature: 45,
                powerDraw: 250,
                powerLimit: 700,
                memoryTotal: 81920,
                memoryUsed: 1024,
                utilization: 0,
                clocksSM: 1980,
                clocksMem: 2619,
                eccEnabled: true,
                eccErrors: {
                  singleBit: 0,
                  doubleBit: 0,
                  aggregated: { singleBit: 0, doubleBit: 0 },
                },
                migMode: false,
                migInstances: [],
                nvlinks: [],
                healthStatus: "OK",
                xidErrors: [],
                persistenceMode: true,
              },
              {
                id: 1,
                name: "NVIDIA H100 80GB HBM3",
                type: "H100-SXM",
                uuid: "GPU-12345678-1234-1234-1234-123456789013",
                pciAddress: "0000:18:00.0",
                temperature: 50,
                powerDraw: 300,
                powerLimit: 700,
                memoryTotal: 81920,
                memoryUsed: 40960,
                utilization: 75,
                clocksSM: 1980,
                clocksMem: 2619,
                eccEnabled: true,
                eccErrors: {
                  singleBit: 0,
                  doubleBit: 0,
                  aggregated: { singleBit: 0, doubleBit: 0 },
                },
                migMode: false,
                migInstances: [],
                nvlinks: [],
                healthStatus: "OK",
                xidErrors: [],
                persistenceMode: true,
              },
            ],
            hcas: [],
          },
        ],
      },
    })),
  },
}));

describe("NvidiaSmiSimulator", () => {
  let simulator: NvidiaSmiSimulator;
  let context: CommandContext;

  beforeEach(() => {
    simulator = new NvidiaSmiSimulator();
    context = {
      currentNode: "dgx-00",
      currentPath: "/root",
      environment: {},
      history: [],
    };
  });

  describe("Basic Command", () => {
    it("should execute nvidia-smi without flags", () => {
      const parsed = parse("nvidia-smi");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("NVIDIA-SMI");
      expect(result.output).toContain("H100");
      expect(result.output).toContain("Driver Version");
      expect(result.output).toContain("CUDA Version");
    });

    it("should display GPU table with correct format", () => {
      const parsed = parse("nvidia-smi");
      const result = simulator.execute(parsed, context);

      expect(result.output).toContain("No running processes found"); // Processes section
      expect(result.output).toContain("GPU  Name");
      expect(result.output).toContain("Persistence-M");
    });
  });

  describe("List GPUs (-L flag)", () => {
    it("should list all GPUs with -L flag", () => {
      const parsed = parse("nvidia-smi -L");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("GPU 0:");
      expect(result.output).toContain("GPU 1:");
      expect(result.output).toContain("H100 80GB HBM3");
      expect(result.output).toContain("UUID: GPU-");
    });

    it("should show correct UUID format", () => {
      const parsed = parse("nvidia-smi -L");
      const result = simulator.execute(parsed, context);

      expect(result.output).toMatch(
        /UUID: GPU-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
      );
    });
  });

  describe("Query Command (-q flag)", () => {
    it("should show detailed info with -q flag", () => {
      const parsed = parse("nvidia-smi -q");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("GPU 00000000"); // Actual format
      expect(result.output).toContain("Product Name");
      expect(result.output).toContain("GPU Current Temp"); // Actual key name
      expect(result.output).toContain("Power Draw");
      expect(result.output).toContain("FB Memory Usage");
    });

    it("should show memory details with -q -d MEMORY", () => {
      const parsed = parse("nvidia-smi -q -d MEMORY");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("FB Memory Usage");
      expect(result.output).toContain("Total");
      expect(result.output).toContain("Used");
      expect(result.output).toContain("Free");
      expect(result.output).toMatch(/\d+ MiB/);
    });

    it("rejects an unknown display type instead of logging it per GPU", () => {
      const result = simulator.execute(parse("nvidia-smi -q -d XID"), context);

      // The real tool checks -d before it reads any GPU, so nothing of the
      // normal log is printed.
      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("Unknown display type: XID");
      expect(result.output).not.toContain("NVSMI LOG");
      expect(result.output).not.toContain("Attached GPUs");
    });

    it("names the valid display types and where XIDs actually live", () => {
      const result = simulator.execute(parse("nvidia-smi -q -d XID"), context);

      expect(result.output).toContain("MEMORY");
      expect(result.output).toContain("ROW_REMAPPER");
      expect(result.output).toContain("dmesg | grep -i xid");
    });

    it("rejects the whole list when one type of several is unknown", () => {
      const result = simulator.execute(
        parse("nvidia-smi -q -d MEMORY,XID"),
        context,
      );

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("Unknown display type: XID");
      expect(result.output).not.toContain("FB Memory Usage");
    });

    it("should show specific GPU with -q -i 0", () => {
      const parsed = parse("nvidia-smi -q -i 0");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("GPU 00000000"); // Actual format
      expect(result.output).not.toContain("GPU 00000001"); // Second GPU
    });

    it("should handle invalid GPU ID", () => {
      const parsed = parse("nvidia-smi -q -i 99");
      const result = simulator.execute(parsed, context);

      // Simulator validates GPU IDs and returns error for invalid index
      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("GPU not found");
    });

    it("should reject a negative GPU index cleanly (F4)", () => {
      // -5 is now consumed as the value of -i (not misparsed as option --5)
      const parsed = parse("nvidia-smi -q -i -5");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("Invalid GPU index '-5'");
      expect(result.output).not.toContain("unrecognized option");
    });
  });

  describe("Help and Version", () => {
    it("should show help with --help", () => {
      const parsed = parse("nvidia-smi --help");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("nvidia-smi");
      expect(result.output.length).toBeGreaterThan(0);
    });

    it("should show version with --version", () => {
      const parsed = parse("nvidia-smi --version");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("NVIDIA-SMI version"); // Actual format
      expect(result.output).toContain("NVML version"); // Note: lowercase 'v'
    });
  });

  describe("GPU State Integration", () => {
    it("should reflect GPU utilization", () => {
      const parsed = parse("nvidia-smi");
      const result = simulator.execute(parsed, context);

      // GPU 0 has 0% utilization, GPU 1 has 75%
      expect(result.output).toContain("0%"); // GPU 0
      expect(result.output).toContain("75%"); // GPU 1
    });

    it("should show correct memory usage", () => {
      const parsed = parse("nvidia-smi");
      const result = simulator.execute(parsed, context);

      // GPU 0: 1024 MiB used, GPU 1: 40960 MiB used (values already in MiB)
      expect(result.output).toContain("1024MiB");
      expect(result.output).toContain("40960MiB");
    });

    it("should show temperature values", () => {
      const parsed = parse("nvidia-smi -q");
      const result = simulator.execute(parsed, context);

      expect(result.output).toMatch(/GPU Current Temp\s+:\s+45 C/);
      expect(result.output).toMatch(/GPU Current Temp\s+:\s+50 C/);
    });

    it("should show power usage", () => {
      const parsed = parse("nvidia-smi");
      const result = simulator.execute(parsed, context);

      expect(result.output).toContain("250W");
      expect(result.output).toContain("300W");
    });
  });

  describe("Edge Cases", () => {
    it("should handle no GPUs gracefully", () => {
      // Mock empty GPU list
      vi.mocked(useSimulationStore.getState).mockReturnValueOnce({
        cluster: {
          nodes: [
            {
              id: "dgx-00",
              hostname: "dgx-node01",
              systemType: "DGX-H100",
              healthStatus: "OK",
              nvidiaDriverVersion: "535.129.03",
              cudaVersion: "12.2",
              gpus: [],
              hcas: [],
            },
          ],
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any);

      const parsed = parse("nvidia-smi");
      const result = simulator.execute(parsed, context);

      // Returns success with empty GPU listing
      expect(result.exitCode).toBe(0);
    });

    it("should handle unknown flags gracefully", () => {
      const parsed = parse("nvidia-smi --unknown-flag");
      const result = simulator.execute(parsed, context);

      // Simulator validates flags using fuzzy matching and returns error for unknown flags
      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("unrecognized option");
    });

    it("should handle conflicting flags", () => {
      const parsed = parse("nvidia-smi -L -q");
      const result = simulator.execute(parsed, context);

      // Should handle gracefully (typically one takes precedence)
      expect(result.exitCode).toBe(0);
    });
  });

  describe("Output Format", () => {
    it("should maintain consistent column alignment", () => {
      const parsed = parse("nvidia-smi");
      const result = simulator.execute(parsed, context);

      const lines = result.output.split("\n");
      const headerLines = lines.filter((line) => line.includes("GPU  Name"));
      expect(headerLines.length).toBeGreaterThan(0);

      // Check for consistent separator lines
      const separators = lines.filter((line) => line.includes("======="));
      expect(separators.length).toBeGreaterThan(0);
    });

    it("should produce table output", () => {
      const parsed = parse("nvidia-smi");
      const result = simulator.execute(parsed, context);

      // Verify table structure
      expect(result.output).toContain("+-------");
      expect(result.output).toContain("|");
    });
  });

  describe("CommandDefinitionRegistry Integration", () => {
    it("should have definition registry initialized after construction", async () => {
      // Wait for async initialization (lazy-loaded JSON imports may take longer)
      await vi.waitFor(
        () => {
          expect(simulator["definitionRegistry"]).not.toBeNull();
        },
        { timeout: 5000 },
      );
    });

    it("should validate flags using registry", () => {
      // Valid flag should not error
      const parsed = parse("nvidia-smi -q");
      const result = simulator.execute(parsed, context);
      expect(result.exitCode).toBe(0);
    });
  });

  describe("Help from JSON definitions", () => {
    it("nvidia-smi --help should return registry-based help", async () => {
      // Wait for lazy-loaded JSON definitions to be available
      await vi.waitFor(
        () => {
          expect(simulator["definitionRegistry"]).not.toBeNull();
        },
        { timeout: 5000 },
      );

      const parsed = parse("nvidia-smi --help");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("nvidia-smi");
      expect(result.output).toContain("Description:");
      expect(result.output).toContain("Options:");
    });

    it("nvidia-smi nvlink --help should document the nvlink options", async () => {
      await vi.waitFor(
        () => {
          expect(simulator["definitionRegistry"]).not.toBeNull();
        },
        { timeout: 5000 },
      );

      const parsed = parse("nvidia-smi nvlink --help");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("nvidia-smi nvlink");
      expect(result.output).toContain("--status");
      // Subcommand help replaces the command-level help, not repeats it
      expect(result.output).not.toContain("--query-gpu");
    });
  });

  describe("NVLink subcommand", () => {
    it("should report link status for --status and -s", () => {
      for (const cmd of [
        "nvidia-smi nvlink --status",
        "nvidia-smi nvlink -s",
      ]) {
        const result = simulator.execute(parse(cmd), context);
        expect(result.exitCode).toBe(0);
        expect(result.output).toContain("GPU 0:");
      }
    });

    it("should report error counters for every advertised flag form", () => {
      const forms = [
        "nvidia-smi nvlink -e",
        "nvidia-smi nvlink --error-counters",
        "nvidia-smi nvlink --errorcounters",
      ];

      for (const cmd of forms) {
        const result = simulator.execute(parse(cmd), context);
        expect(result.exitCode).toBe(0);
        expect(result.output).toContain("NVLink Error Counters:");
      }
    });

    it("should error when no option is given", () => {
      const result = simulator.execute(parse("nvidia-smi nvlink"), context);

      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("--status");
    });
  });

  describe("Topology Matrix", () => {
    it("should show uniform NVLink count for DGX NVSwitch topology", () => {
      const parsed = parse("nvidia-smi topo -m");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      // In a DGX H100 with NVSwitch, all GPU pairs should show NV18
      const lines = result.output
        .split("\n")
        .filter((l) => l.startsWith("GPU"));
      for (const line of lines) {
        // Should NOT contain "NV6" for a full NVSwitch system
        expect(line).not.toContain("NV6");
        // Should contain NV18 for H100
        expect(line).toContain("NV18");
      }
    });

    it("lists every mlx5 adapter on a mapped system, not just two", () => {
      const result = simulator.execute(parse("nvidia-smi topo -m"), context);
      const header = result.output.split("\n")[0];
      // The DGX H100 has 8 compute adapters plus 4 storage/management ports.
      for (let i = 0; i <= 11; i++) {
        expect(header).toContain(`mlx5_${i}`);
      }
      expect(header).toContain("CPU Affinity");
      expect(header).toContain("NUMA Affinity");
    });

    it("reports real per-socket CPU affinity instead of a fixed range", () => {
      const result = simulator.execute(parse("nvidia-smi topo -m"), context);
      const rows = result.output.split("\n").filter((l) => /^GPU\d/.test(l));
      // Xeon 8480C: 56 cores a socket, hyperthread siblings from 112.
      expect(rows[0]).toContain("0-55,112-167");
      expect(rows[7]).toContain("56-111,168-223");
      expect(rows[0]).not.toContain("0-63");
    });

    it("splits NUMA affinity across both sockets", () => {
      const result = simulator.execute(parse("nvidia-smi topo -m"), context);
      const numa = result.output
        .split("\n")
        .filter((l) => /^GPU\d/.test(l))
        .map((l) => l.trim().split("\t").pop());
      expect(numa).toEqual(["0", "0", "0", "0", "1", "1", "1", "1"]);
    });

    it("distinguishes paired, same-socket and cross-socket adapters", () => {
      const result = simulator.execute(parse("nvidia-smi topo -m"), context);
      const lines = result.output.split("\n");
      const header = lines[0].split("\t");
      const gpu0 = lines.find((l) => l.startsWith("GPU0"))!.split("\t");
      const cell = (device: string) => gpu0[header.indexOf(device)];

      // GPU0 is paired with mlx5_0 behind a shared PCIe switch.
      expect(cell("mlx5_0")).toBe("PXB");
      // mlx5_1 is a storage port on the same socket, via the host bridge.
      expect(cell("mlx5_1")).toBe("PHB");
      // mlx5_11 serves GPU7 on the other socket.
      expect(cell("mlx5_11")).toBe("SYS");
    });

    it("still prints the legend", () => {
      const result = simulator.execute(parse("nvidia-smi topo -m"), context);
      expect(result.output).toContain("Legend:");
      for (const code of ["X", "SYS", "NODE", "PHB", "PXB", "PIX", "NV#"]) {
        expect(result.output).toContain(`  ${code}`);
      }
    });

    it("should show X for self-connections", () => {
      const parsed = parse("nvidia-smi topo -m");
      const result = simulator.execute(parsed, context);

      const lines = result.output
        .split("\n")
        .filter((l) => l.startsWith("GPU"));
      // GPU0 line should have X in position 0, GPU1 line should have X in position 1, etc.
      expect(lines[0]).toMatch(/GPU0\s+X/);
      expect(lines[1]).toMatch(/GPU1\s+NV18\s+X/);
    });
  });

  describe("Schema-aware parsing", () => {
    it("should treat -q as a boolean flag and not consume the next token", () => {
      // Regression: before parseWithSchema(), `nvidia-smi -q` could mis-parse
      // if a subcommand followed, because -q eagerly consumed the next token.
      const parsed = parse("nvidia-smi -q");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      // -q should produce query output containing GPU details
      expect(result.output).toContain("GPU");
      expect(result.output).toContain("Product Name");
    });

    it("should treat -L as a boolean flag", () => {
      const parsed = parse("nvidia-smi -L");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("GPU 0:");
      expect(result.output).toContain("UUID: GPU-");
    });

    it("should allow -i to consume the next token as its value", () => {
      // -i is a value flag, so `nvidia-smi -q -i 0` should parse -i with value "0"
      const parsed = parse("nvidia-smi -q -i 0");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      // Should show only GPU 0, not GPU 1
      expect(result.output).toContain("GPU 00000000");
      expect(result.output).not.toContain("GPU 00000001");
    });

    it("should correctly parse -q followed by -d as separate flags", () => {
      // -q is boolean, so -d should not be swallowed as -q's value
      const parsed = parse("nvidia-smi -q -d MEMORY");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("FB Memory Usage");
      expect(result.output).toContain("Total");
    });
  });

  describe("Bug Fixes: Driver Version, Architecture, and Memory", () => {
    it("should show numeric driver version in -q output, not GPU name", () => {
      const parsed = parse("nvidia-smi -q");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      // Should show the node's driver version string, not the GPU name
      expect(result.output).toContain(
        "Driver Version                            : 535.129.03",
      );
      expect(result.output).not.toContain(
        "Driver Version                            : NVIDIA H100 80GB HBM3",
      );
      // Should also show CUDA version
      expect(result.output).toContain(
        "CUDA Version                              : 12.2",
      );
    });

    it("should show Hopper architecture for H100 GPUs in -q output", () => {
      const parsed = parse("nvidia-smi -q");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain(
        "Product Architecture                      : Hopper",
      );
      expect(result.output).not.toContain(
        "Product Architecture                      : Ampere",
      );
    });

    it("should not exceed hardware TDP for max power limit on SXM GPUs", () => {
      const parsed = parse("nvidia-smi -q");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      // H100 SXM max power = 700W, should NOT show 770W (which was 700 * 1.1)
      expect(result.output).not.toContain("770");
      const lines = result.output.split("\n");
      const maxPowerLine = lines.find((l) => l.includes("Max Power Limit"));
      if (maxPowerLine) {
        const value = parseFloat(maxPowerLine.match(/(\d+\.?\d*)/)?.[1] || "0");
        expect(value).toBeLessThanOrEqual(700);
      }
    });

    it("should display memory in MiB without dividing by 1024 in default view", () => {
      const parsed = parse("nvidia-smi");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      // GPU memory values are already in MiB (81920 MiB = 80 GB for H100)
      // Should show 81920MiB, not 80MiB (which was the result of dividing by 1024)
      expect(result.output).toContain("81920MiB");
      expect(result.output).not.toContain("80MiB");
    });
  });
});

describe("remediation routing", () => {
  let simulator: NvidiaSmiSimulator;
  let context: CommandContext;

  beforeEach(() => {
    simulator = new NvidiaSmiSimulator();
    context = {
      currentNode: "dgx-00",
      currentPath: "/root",
      environment: {},
      history: [],
    };
  });

  afterEach(() => vi.clearAllMocks());

  // A faulted node with an updateGPU spy, returned by a local getState mock.
  function buildContextWithSpy(
    gpu: Partial<import("@/types/hardware").GPU>,
    nodeOverrides: Partial<import("@/types/hardware").DGXNode> = {},
  ) {
    const baseGpu = {
      id: 0,
      uuid: "GPU-x",
      name: "NVIDIA H100 80GB HBM3",
      type: "H100-SXM",
      pciAddress: "0000:17:00.0",
      temperature: 45,
      powerDraw: 250,
      powerLimit: 700,
      memoryTotal: 81920,
      memoryUsed: 1024,
      utilization: 0,
      clocksSM: 1980,
      clocksMem: 2619,
      eccEnabled: true,
      eccErrors: {
        singleBit: 0,
        doubleBit: 0,
        aggregated: { singleBit: 0, doubleBit: 0 },
      },
      migMode: false,
      migInstances: [],
      nvlinks: [],
      healthStatus: "OK",
      xidErrors: [],
      persistenceMode: true,
      ...gpu,
    };
    const updateGPU = vi.fn();
    const state = {
      cluster: {
        nodes: [
          {
            id: "dgx-00",
            hostname: "n",
            systemType: "DGX-H100",
            healthStatus: "OK",
            slurmState: "idle",
            gpus: [baseGpu],
            hcas: [],
            ...nodeOverrides,
          },
        ],
      },
      updateGPU,
    };
    vi.mocked(useSimulationStore.getState).mockReturnValue(state as never);
    return { updateGPU };
  }

  it("--gpu-reset clears a critical XID and reports success", () => {
    const { updateGPU } = buildContextWithSpy({
      xidErrors: [
        {
          code: 43,
          timestamp: new Date(),
          description: "x",
          severity: "Critical",
        },
      ],
      healthStatus: "Critical",
    });
    const result = simulator.execute(
      parse("nvidia-smi --gpu-reset -i 0"),
      context,
    );
    expect(result.exitCode).toBe(0);
    expect(updateGPU).toHaveBeenCalledWith(
      "dgx-00",
      0,
      expect.objectContaining({ xidErrors: [], healthStatus: "OK" }),
    );
  });

  it("--gpu-reset refuses an off-the-bus GPU (XID 79)", () => {
    const { updateGPU } = buildContextWithSpy({
      xidErrors: [
        {
          code: 79,
          timestamp: new Date(),
          description: "x",
          severity: "Critical",
        },
      ],
      healthStatus: "Critical",
    });
    const result = simulator.execute(
      parse("nvidia-smi --gpu-reset -i 0"),
      context,
    );
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toMatch(/power-cycle/i);
    expect(updateGPU).not.toHaveBeenCalled();
  });

  it("--gpu-reset is blocked while the node is allocated", () => {
    const { updateGPU } = buildContextWithSpy(
      {
        xidErrors: [
          {
            code: 43,
            timestamp: new Date(),
            description: "x",
            severity: "Critical",
          },
        ],
        healthStatus: "Critical",
      },
      { slurmState: "alloc" },
    );
    const result = simulator.execute(
      parse("nvidia-smi --gpu-reset -i 0"),
      context,
    );
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toMatch(/drain/i);
    expect(updateGPU).not.toHaveBeenCalled();
  });

  it("--reset-ecc-errors clears double-bit ECC", () => {
    const { updateGPU } = buildContextWithSpy({
      eccErrors: {
        singleBit: 0,
        doubleBit: 5,
        aggregated: { singleBit: 0, doubleBit: 5 },
      },
      healthStatus: "Critical",
    });
    const result = simulator.execute(
      parse("nvidia-smi -i 0 --reset-ecc-errors"),
      context,
    );
    expect(result.exitCode).toBe(0);
    expect(updateGPU).toHaveBeenCalledWith(
      "dgx-00",
      0,
      expect.objectContaining({
        eccErrors: {
          singleBit: 0,
          doubleBit: 0,
          aggregated: { singleBit: 0, doubleBit: 0 },
        },
        healthStatus: "OK",
      }),
    );
  });

  it("-p (short form of --reset-ecc-errors) clears double-bit ECC", () => {
    const { updateGPU } = buildContextWithSpy({
      eccErrors: {
        singleBit: 0,
        doubleBit: 5,
        aggregated: { singleBit: 0, doubleBit: 5 },
      },
      healthStatus: "Critical",
    });
    const result = simulator.execute(parse("nvidia-smi -i 0 -p"), context);
    expect(result.exitCode).toBe(0);
    expect(updateGPU).toHaveBeenCalledWith(
      "dgx-00",
      0,
      expect.objectContaining({
        eccErrors: {
          singleBit: 0,
          doubleBit: 0,
          aggregated: { singleBit: 0, doubleBit: 0 },
        },
        healthStatus: "OK",
      }),
    );
  });

  it("-pl resolves a thermal fault while setting the limit", () => {
    const { updateGPU } = buildContextWithSpy({
      temperature: 85,
      healthStatus: "Warning",
    });
    const result = simulator.execute(parse("nvidia-smi -i 0 -pl 500"), context);
    expect(result.exitCode).toBe(0);
    expect(updateGPU).toHaveBeenCalledWith(
      "dgx-00",
      0,
      expect.objectContaining({
        powerLimit: 500,
        temperature: 65,
        healthStatus: "OK",
      }),
    );
  });
});
