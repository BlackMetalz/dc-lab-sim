import { describe, it, expect, beforeEach, vi } from "vitest";
import { BenchmarkSimulator } from "../benchmarkSimulator";
import { parse } from "@/utils/commandParser";
import type { CommandContext } from "@/types/commands";
import { useSimulationStore } from "@/store/simulationStore";
import { createDGXNode } from "@/utils/clusterFactory";
import type { SystemType } from "@/data/hardwareSpecs";
import type { DGXNode } from "@/types/hardware";

// Mock the store
vi.mock("@/store/simulationStore");

// ---------------------------------------------------------------------------
// Interconnect benchmark helpers
// ---------------------------------------------------------------------------

interface MockClusterOptions {
  systemType?: SystemType;
  gpuCount?: number;
  /** GPUs whose every NVLink is down, so they lose peer access entirely. */
  downLinks?: number[];
  /** A GPU with only some of its NVLinks down, so it degrades but stays up. */
  degradedLinks?: { gpu: number; down: number };
}

/**
 * Point the mocked store at a freshly built node, so NVLink state is populated
 * and can be degraded per GPU.
 */
function mockCluster(options: MockClusterOptions = {}): DGXNode {
  const {
    systemType = "DGX-H100",
    gpuCount = 2,
    downLinks = [],
    degradedLinks,
  } = options;

  const node = createDGXNode(0, systemType);
  node.gpus = node.gpus.slice(0, gpuCount);

  for (const index of downLinks) {
    const gpu = node.gpus[index];
    if (gpu) {
      gpu.nvlinks = gpu.nvlinks.map((link) => ({
        ...link,
        status: "Down" as const,
      }));
    }
  }

  if (degradedLinks) {
    const gpu = node.gpus[degradedLinks.gpu];
    if (gpu) {
      gpu.nvlinks = gpu.nvlinks.map((link, index) =>
        index < degradedLinks.down
          ? { ...link, status: "Down" as const }
          : link,
      );
    }
  }

  vi.mocked(useSimulationStore.getState).mockReturnValue({
    cluster: { nodes: [node] },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);

  return node;
}

/** Matrix data rows, with N/A cells as null. Header rows hold bare integers. */
function matrixRows(output: string): (number | null)[][] {
  return output
    .split("\n")
    .filter((line) => /^\s*\d+\s+(N\/A|\d+\.\d\d)/.test(line))
    .map((line) =>
      line
        .trim()
        .split(/\s+/)
        .slice(1)
        .map((cell) => (cell === "N/A" ? null : Number(cell))),
    );
}

/** Every measured value in a single-matrix output. */
function extractNumbers(output: string): number[] {
  return matrixRows(output)
    .flat()
    .filter((value): value is number => value !== null);
}

/**
 * Rows of the one matrix that follows `title`. Stops at the first line that is
 * not a data row, so a latency matrix yields its GPU section only.
 */
function bandwidthMatrixRows(output: string, title: string): number[][] {
  const lines = output.slice(output.indexOf(title)).split("\n").slice(1);
  const rows: number[][] = [];
  for (const line of lines) {
    if (/^\s*\d+\s+\d+\.\d\d/.test(line)) {
      rows.push(line.trim().split(/\s+/).slice(1).map(Number));
    } else if (rows.length > 0) {
      break;
    }
  }
  return rows;
}

describe("BenchmarkSimulator", () => {
  let simulator: BenchmarkSimulator;
  let context: CommandContext;

  beforeEach(() => {
    simulator = new BenchmarkSimulator();
    context = {
      currentNode: "dgx-00",
      currentPath: "/root",
      environment: {},
      history: [],
    };

    // Setup default mock
    vi.mocked(useSimulationStore.getState).mockReturnValue({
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
                memoryUsed: 2048,
                utilization: 50,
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
          },
        ],
      },
      updateGPU: vi.fn(),
      addXIDError: vi.fn(),
      updateNodeHealth: vi.fn(),
      setMIGMode: vi.fn(),
      setSlurmState: vi.fn(),
      allocateGPUsForJob: vi.fn(),
      deallocateGPUsForJob: vi.fn(),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
  });

  describe("NCCL Tests", () => {
    it("should run regular NCCL test", () => {
      const parsed = parse("nccl-test");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("nccl-tests");
      expect(result.output).toContain("all_reduce");
      expect(result.output).toContain("Using devices");
    });

    it("should run NCCL test with custom operation", () => {
      const parsed = parse("nccl-test --operation broadcast");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("broadcast");
    });

    it("should run burn-in test with --burn-in flag", () => {
      const parsed = parse("nccl-test --burn-in");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("NCCL Burn-in Test");
      expect(result.output).toContain("Iterations: 1000");
      expect(result.output).toContain("Running NCCL AllReduce burn-in");
      expect(result.output).toContain("Burn-in Status: PASSED");
      expect(result.output).toContain("Average Bandwidth:");
      expect(result.output).toContain("Min Bandwidth:");
      expect(result.output).toContain("Max Bandwidth:");
      expect(result.output).toContain("Failures: 0");
    });

    it("should run burn-in test with --burnin flag (alias)", () => {
      const parsed = parse("nccl-test --burnin");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("NCCL Burn-in Test");
    });

    it("should run burn-in test with custom iterations", () => {
      const parsed = parse("nccl-test --burn-in --iterations 500");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Iterations: 500");
      expect(result.output).toContain("NCCL Burn-in Test");
    });

    it("should show only first 10 iterations for large burn-in tests", () => {
      const parsed = parse("nccl-test --burn-in --iterations 2000");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Iteration 10/2000");
      expect(result.output).toContain("... (1990 more iterations)");
    });

    it("should show all iterations for small burn-in tests", () => {
      const parsed = parse("nccl-test --burn-in --iterations 5");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Iteration 1/5");
      expect(result.output).toContain("Iteration 5/5");
      expect(result.output).not.toContain("more iterations");
    });

    it("should report bandwidth within expected range (280-300 GB/s)", () => {
      const parsed = parse("nccl-test --burn-in --iterations 10");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);

      // Extract bandwidth values from output
      const bandwidthMatches = result.output.matchAll(
        /Iteration \d+\/\d+: (\d+\.\d+) GB\/s/g,
      );
      const bandwidths = Array.from(bandwidthMatches).map((match) =>
        parseFloat(match[1]),
      );

      // Verify all bandwidths are in range
      bandwidths.forEach((bw) => {
        expect(bw).toBeGreaterThanOrEqual(280);
        expect(bw).toBeLessThanOrEqual(300);
      });
    });

    it("should calculate correct statistics", () => {
      const parsed = parse("nccl-test --burn-in --iterations 10");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);

      // Extract statistics
      const avgMatch = result.output.match(
        /Average Bandwidth: (\d+\.\d+) GB\/s/,
      );
      const minMatch = result.output.match(/Min Bandwidth: (\d+\.\d+) GB\/s/);
      const maxMatch = result.output.match(/Max Bandwidth: (\d+\.\d+) GB\/s/);

      expect(avgMatch).toBeTruthy();
      expect(minMatch).toBeTruthy();
      expect(maxMatch).toBeTruthy();

      if (avgMatch && minMatch && maxMatch) {
        const avg = parseFloat(avgMatch[1]);
        const min = parseFloat(minMatch[1]);
        const max = parseFloat(maxMatch[1]);

        // Min should be less than or equal to average
        expect(min).toBeLessThanOrEqual(avg);
        // Max should be greater than or equal to average
        expect(max).toBeGreaterThanOrEqual(avg);
        // All should be in expected range
        expect(min).toBeGreaterThanOrEqual(280);
        expect(max).toBeLessThanOrEqual(300);
      }
    });
  });

  describe("HPL Tests", () => {
    it("should run HPL benchmark", () => {
      const parsed = parse("hpl");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("HPLinpack 2.3");
      expect(result.output).toContain(
        "T/V                N    NB     P     Q               Time                 Gflops",
      );
      expect(result.output).toContain("End of Tests.");
    });

    it("prints the result line and the residual check as two separate things", () => {
      const result = simulator.execute(parse("hpl"), context);

      // The result line carries the problem parameters and the measured rate.
      const resultLine = result.output
        .split("\n")
        .find((line) => line.startsWith("WR11C2R4"));
      expect(resultLine).toBeDefined();
      expect(resultLine).toMatch(
        /WR11C2R4\s+\d+\s+256\s+\d+\s+\d+\s+[\d.]+\s+[\d.]+e[+-]\d+/,
      );

      // The residual line is the validity check, and it is what PASSED refers to.
      expect(result.output).toContain(
        "||Ax-b||_oo/(eps*(||A||_oo*||x||_oo+||b||_oo)*N)=",
      );
      expect(result.output).toContain("...... ");
      expect(result.output).toContain("PASSED");
      expect(result.output).toContain(
        "1 tests completed and passed residual checks,",
      );
    });

    it("explains the parameters HPL itself documents", () => {
      const result = simulator.execute(parse("hpl"), context);

      for (const line of [
        "T/V    : Wall time / encoded variant.",
        "N      : The order of the coefficient matrix A.",
        "NB     : The partitioning blocking factor.",
        "P      : The number of process rows.",
        "Q      : The number of process columns.",
        "Gflops : Rate of execution for solving the linear system.",
      ]) {
        expect(result.output, line).toContain(line);
      }
      expect(result.output).toContain(
        "Computational tests pass if scaled residuals are less than                16.0",
      );
    });

    it("keeps the theoretical peak out of HPL's own report", () => {
      const result = simulator.execute(parse("hpl"), context);

      const report = result.output.slice(
        0,
        result.output.indexOf("[simulator]"),
      );
      // HPL never prints a peak or an efficiency; those belong to the note.
      expect(report).not.toContain("Theoretical Peak");
      expect(report).not.toContain("Efficiency");
      expect(result.output).toContain(
        "PASSED above is the scaled residual check",
      );
    });

    it("builds a process grid that covers every rank", () => {
      const result = simulator.execute(
        parse("hpl --nodes 2 --gpus-per-node 8"),
        context,
      );

      // 16 ranks -> the most square grid with P <= Q.
      expect(result.output).toMatch(/^P {6}: {7}4 $/m);
      expect(result.output).toMatch(/^Q {6}: {7}4 $/m);
    });

    it("fails the residual check when a GPU has uncorrectable ECC errors", () => {
      const state = vi.mocked(useSimulationStore.getState)();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (state as any).cluster.nodes[0].gpus[0].eccErrors = {
        singleBit: 0,
        doubleBit: 4,
        aggregated: { singleBit: 0, doubleBit: 4 },
      };

      const result = simulator.execute(parse("hpl"), context);

      expect(result.output).toContain("FAILED");
      expect(result.output).toContain(
        "1 tests completed and failed residual checks,",
      );
    });

    it("hpl --help should print global usage and not run a benchmark", () => {
      const result = simulator.execute(parse("hpl --help"), context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Usage: benchmark-tools");
      expect(result.output).not.toContain(
        "HPL - High-Performance Linpack Benchmark",
      );
      expect(result.output).not.toContain("RESULTS");
    });

    it("should run burn-in test with --burn-in flag", () => {
      const parsed = parse("hpl --burn-in");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("HPL Burn-in Test");
      expect(result.output).toContain("Iterations: 100");
      expect(result.output).toContain("Problem Size (N): 90000");
      expect(result.output).toContain(
        "Running High-Performance Linpack burn-in",
      );
      expect(result.output).toContain(
        "Each iteration takes approximately 2-3 minutes",
      );
      expect(result.output).toContain("Burn-in Results:");
      expect(result.output).toContain("Status: PASSED");
      expect(result.output).toContain("Average Performance:");
      expect(result.output).toContain("Min Performance:");
      expect(result.output).toContain("Max Performance:");
      expect(result.output).toContain("Std Deviation:");
      expect(result.output).toContain("Failures: 0");
    });

    it("should run burn-in test with --burnin flag (alias)", () => {
      const parsed = parse("hpl --burnin");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("HPL Burn-in Test");
    });

    it("should run burn-in test with custom iterations", () => {
      const parsed = parse("hpl --burn-in --iterations 50");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Iterations: 50");
      expect(result.output).toContain("HPL Burn-in Test");
    });

    it("should run burn-in test with custom problem size using --N flag", () => {
      const parsed = parse("hpl --burn-in --N 100000");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Problem Size (N): 100000");
    });

    it("should run burn-in test with custom problem size using --problem-size flag", () => {
      const parsed = parse("hpl --burn-in --problem-size 80000");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Problem Size (N): 80000");
    });

    it("should show only first 5 iterations for large burn-in tests", () => {
      const parsed = parse("hpl --burn-in --iterations 100");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Iteration 5/100");
      expect(result.output).toContain("... (95 more iterations)");
    });

    it("should show all iterations for small burn-in tests", () => {
      const parsed = parse("hpl --burn-in --iterations 3");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Iteration 1/3");
      expect(result.output).toContain("Iteration 3/3");
      expect(result.output).not.toContain("more iterations");
    });

    it("should report performance within expected range for system type", () => {
      const parsed = parse("hpl --burn-in --iterations 10");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);

      // Extract TFLOPS values from output
      const tflopsMatches = result.output.matchAll(
        /Iteration \d+\/\d+: (\d+\.\d+) TFLOPS/g,
      );
      const tflopsValues = Array.from(tflopsMatches).map((match) =>
        parseFloat(match[1]),
      );

      // DGX-H100 baseline is 240 TFLOPS; range is 90-100% of baseline
      tflopsValues.forEach((tf) => {
        expect(tf).toBeGreaterThanOrEqual(200);
        expect(tf).toBeLessThanOrEqual(260);
      });
    });

    it("should calculate correct statistics", () => {
      const parsed = parse("hpl --burn-in --iterations 10");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);

      // Extract statistics
      const avgMatch = result.output.match(
        /Average Performance: (\d+\.\d+) TFLOPS/,
      );
      const minMatch = result.output.match(
        /Min Performance: (\d+\.\d+) TFLOPS/,
      );
      const maxMatch = result.output.match(
        /Max Performance: (\d+\.\d+) TFLOPS/,
      );
      const stdDevMatch = result.output.match(
        /Std Deviation: (\d+\.\d+) TFLOPS/,
      );

      expect(avgMatch).toBeTruthy();
      expect(minMatch).toBeTruthy();
      expect(maxMatch).toBeTruthy();
      expect(stdDevMatch).toBeTruthy();

      if (avgMatch && minMatch && maxMatch && stdDevMatch) {
        const avg = parseFloat(avgMatch[1]);
        const min = parseFloat(minMatch[1]);
        const max = parseFloat(maxMatch[1]);
        const stdDev = parseFloat(stdDevMatch[1]);

        // Min should be less than or equal to average
        expect(min).toBeLessThanOrEqual(avg);
        // Max should be greater than or equal to average
        expect(max).toBeGreaterThanOrEqual(avg);
        // DGX-H100 baseline 240 TFLOPS at 90-100%
        expect(min).toBeGreaterThanOrEqual(200);
        expect(max).toBeLessThanOrEqual(260);
        // Std deviation should be positive
        expect(stdDev).toBeGreaterThan(0);
      }
    });
  });

  describe("GPU Burn Tests", () => {
    it("should run GPU burn test", () => {
      const parsed = parse("gpu-burn 60");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("gpu-burn 60");
      expect(result.output).toMatch(/Gflop\/s/);
    });
  });

  describe("all_reduce_perf Tests", () => {
    it("should run default all_reduce_perf benchmark", () => {
      const parsed = parse("all_reduce_perf");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("nThread 1 nGpus 1");
      expect(result.output).toContain("Using devices");
      expect(result.output).toContain("Rank");
      expect(result.output).toContain("float");
      expect(result.output).toContain("busbw");
      expect(result.output).toContain("Avg bus bandwidth");
    });

    it("should respect -b and -e flags for message sizes", () => {
      const parsed = parse("all_reduce_perf -b 8 -e 128M");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("minBytes 8");
      expect(result.output).toContain("maxBytes 134217728");
    });

    it("should show GPU device information from node", () => {
      const parsed = parse("all_reduce_perf");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("NVIDIA H100 80GB HBM3");
    });

    it("should include out-of-place and in-place columns", () => {
      const parsed = parse("all_reduce_perf -b 8 -e 128M");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("out-of-place");
      expect(result.output).toContain("in-place");
      expect(result.output).toContain("Out of bounds values : 0 OK");
    });

    it("should match validation patterns reduce|perf|bandwidth", () => {
      const parsed = parse("all_reduce_perf -b 8 -e 128M");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      // The output should match all validation patterns used in scenarios
      expect(result.output).toMatch(/reduce|perf|bandwidth/i);
    });
  });

  describe("mpirun Tests", () => {
    it("should error when no executable is specified", () => {
      const parsed = parse("mpirun");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("no executable specified");
    });

    it("should wrap all_reduce_perf output", () => {
      const parsed = parse("mpirun -np 16 all_reduce_perf");
      // Manually set np flag since parser may treat -np differently
      parsed.flags.set("np", "16");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("mpirun: launching 16 process(es)");
      expect(result.output).toContain("Avg bus bandwidth");
      expect(result.output).toContain("all 16 process(es) completed");
    });

    it("should wrap HPL output when executable is hpl", () => {
      const parsed = parse("mpirun -np 8 ./hpl");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("mpirun: launching 8 process(es)");
      expect(result.output).toContain("HPL");
      expect(result.output).toContain("Gflops");
      expect(result.output).toContain("all 8 process(es) completed");
    });

    it("should show hosts when -H flag is provided", () => {
      const parsed = parse("mpirun -np 16 -H node1,node2 all_reduce_perf");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("hosts: node1,node2");
    });

    it("should handle generic wrapped command", () => {
      const parsed = parse("mpirun -np 4 my_benchmark");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Executing: my_benchmark");
      expect(result.output).toContain("Process 0 completed successfully");
      expect(result.output).toContain("all 4 process(es) completed");
    });

    it("should match validation patterns for NCCL scenario", () => {
      const parsed = parse("mpirun -np 16 -H node1,node2 all_reduce_perf");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      // Validation pattern: "all_reduce|perf|node"
      expect(result.output).toMatch(/reduce|perf|node/i);
    });

    it("should match validation patterns for HPL scenario", () => {
      const parsed = parse("mpirun -np 8 ./hpl");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      // Validation pattern: "HPL|Gflops"
      expect(result.output).toMatch(/HPL|Gflops/);
    });
  });

  describe("NCCL collective commands (PR #77)", () => {
    it.each([
      ["reduce_perf", "reduce"],
      ["broadcast_perf", "broadcast"],
      ["all_gather_perf", "all_gather"],
      ["reduce_scatter_perf", "reduce_scatter"],
      ["sendrecv_perf", "sendrecv"],
      ["scatter_perf", "scatter"],
      ["gather_perf", "gather"],
    ])("%s should run successfully with the default operation", (command) => {
      const result = simulator.execute(parse(command), context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("nccl-tests");
    });

    it("scatter_perf should respect an explicit -b/-e size range", () => {
      const result = simulator.execute(
        parse("scatter_perf -b 8 -e 128M"),
        context,
      );

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("minBytes 8");
      expect(result.output).toContain("maxBytes 134217728");
    });
  });

  describe("nvbandwidth", () => {
    it("--help prints the upstream usage block and runs nothing", () => {
      const result = simulator.execute(parse("nvbandwidth --help"), context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Usage: nvbandwidth [options]");
      expect(result.output).toContain("-l, --list");
      expect(result.output).not.toContain("Running");
    });

    it("--version prints the release string and runs nothing", () => {
      const result = simulator.execute(parse("nvbandwidth --version"), context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("nvbandwidth Version:");
      expect(result.output).not.toContain("Running");
    });

    it("--list numbers every testcase so -t can select it by index", () => {
      const result = simulator.execute(parse("nvbandwidth --list"), context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Index, Name:");
      expect(result.output).toContain("0, host_to_device_memcpy_ce:");
      expect(result.output).toContain("4, device_to_device_memcpy_read_ce:");
      expect(result.output).toContain("device_local_copy:");
    });

    it("renders a device-to-device matrix with upstream's label and geometry", () => {
      const result = simulator.execute(
        parse("nvbandwidth -t device_to_device_memcpy_write_ce"),
        context,
      );

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain(
        "Running device_to_device_memcpy_write_ce.",
      );
      // A write test reports GPU(row) <- GPU(column).
      expect(result.output).toContain(
        "memcpy CE GPU(row) <- GPU(column) bandwidth (GB/s)",
      );
      // Upstream skips peer == src, leaving the diagonal unset and printed N/A.
      expect(result.output).toContain("N/A");
      expect(result.output).toContain("SUM device_to_device_memcpy_write_ce ");
      expect(result.output).toContain(
        "COEFFICIENT_OF_VARIATION device_to_device_memcpy_write_ce ",
      );
    });

    it("reports a read test as GPU(row) -> GPU(column)", () => {
      const result = simulator.execute(
        parse("nvbandwidth -t device_to_device_memcpy_read_ce"),
        context,
      );

      expect(result.output).toContain(
        "memcpy CE GPU(row) -> GPU(column) bandwidth (GB/s)",
      );
    });

    it("selects a testcase by its --list index", () => {
      const result = simulator.execute(parse("nvbandwidth -t 0"), context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Running host_to_device_memcpy_ce.");
      expect(result.output).toContain(
        "memcpy CE CPU(row) -> GPU(column) bandwidth (GB/s)",
      );
    });

    it("runs every testcase matching -p", () => {
      const result = simulator.execute(
        parse("nvbandwidth -p device_local"),
        context,
      );

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Running device_local_copy.");
      expect(result.output).toContain("Running device_local_read_sm.");
      expect(result.output).toContain(
        "memcpy SM local GPU(column) read-only bandwidth (GB/s)",
      );
    });

    it("rejects an unknown testcase name", () => {
      const result = simulator.execute(
        parse("nvbandwidth -t not_a_testcase"),
        context,
      );

      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("not_a_testcase");
    });

    it("rejects an output format it cannot produce", () => {
      const result = simulator.execute(
        parse("nvbandwidth --format json"),
        context,
      );

      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("--format text only");
    });

    it("rejects a non-numeric sample count", () => {
      const result = simulator.execute(
        parse("nvbandwidth --testSamples abc"),
        context,
      );

      expect(result.exitCode).toBe(1);
    });

    it("scales host bandwidth to the node's PCIe generation", () => {
      // The fixture is a DGX-H100, so the host link is PCIe Gen5 x16 and
      // host-to-device lands near the 55.63 GB/s measured in NVIDIA's
      // nvbandwidth sample output, not the Gen4 figure of ~26 GB/s.
      const result = simulator.execute(
        parse("nvbandwidth -t host_to_device_memcpy_ce"),
        context,
      );

      const values = extractNumbers(result.output);
      expect(values.length).toBeGreaterThan(0);
      values.forEach((value) => {
        expect(value).toBeGreaterThan(54);
        expect(value).toBeLessThan(57);
      });
    });

    it("scales peer bandwidth to the node's NVLink generation", () => {
      // H100 NVLink 4.0: 900 GB/s bidirectional, so 450 GB/s one-way aggregate,
      // of which a single pair reaches ~88.5% per NVIDIA's published sample.
      const result = simulator.execute(
        parse("nvbandwidth -t device_to_device_memcpy_read_ce"),
        context,
      );

      const values = extractNumbers(result.output);
      expect(values.length).toBeGreaterThan(0);
      values.forEach((value) => {
        expect(value).toBeGreaterThan(390);
        expect(value).toBeLessThan(406);
      });
    });

    it("emits three matrices for a bidirectional testcase, with Total as the sum", () => {
      const result = simulator.execute(
        parse("nvbandwidth -t device_to_device_bidirectional_memcpy_read_ce"),
        context,
      );

      expect(result.output).toContain(
        "memcpy CE GPU(row) <-> GPU(column) Read1 bandwidth (GB/s)",
      );
      expect(result.output).toContain(
        "memcpy CE GPU(row) <-> GPU(column) Read2 bandwidth (GB/s)",
      );
      expect(result.output).toContain(
        "memcpy CE GPU(row) <-> GPU(column) Total bandwidth (GB/s)",
      );

      const sums = [...result.output.matchAll(/^SUM \S+ ([\d.]+)$/gm)].map(
        (m) => Number(m[1]),
      );
      expect(sums).toHaveLength(3);
      expect(sums[2]).toBeCloseTo(sums[0] + sums[1], 1);
    });

    it("runs TMA testcases on Hopper", () => {
      const result = simulator.execute(
        parse("nvbandwidth -t device_to_device_memcpy_read_tma"),
        context,
      );

      expect(result.output).toContain(
        "Running device_to_device_memcpy_read_tma.",
      );
      expect(result.output).not.toContain("Waived");
    });

    it("waives TMA testcases on Ampere, quoting the compute capability", () => {
      mockCluster({ systemType: "DGX-A100" });

      const result = simulator.execute(
        parse("nvbandwidth -t device_to_device_memcpy_read_tma"),
        context,
      );

      expect(result.output).toContain(
        "Waived device_to_device_memcpy_read_tma: TMA requires compute capability 9.0+ (Hopper or later), device 0 has 8.x",
      );
    });

    it("waives peer testcases on a single-GPU node", () => {
      mockCluster({ gpuCount: 1 });

      const result = simulator.execute(
        parse("nvbandwidth -t device_to_device_memcpy_read_ce"),
        context,
      );

      expect(result.output).toContain(
        "Waived device_to_device_memcpy_read_ce: requires at least 2 GPUs",
      );
    });

    it("waives peer testcases when every NVLink is down", () => {
      mockCluster({ downLinks: [0, 1] });

      const result = simulator.execute(
        parse("nvbandwidth -t device_to_device_memcpy_read_ce"),
        context,
      );

      expect(result.output).toContain(
        "Waived device_to_device_memcpy_read_ce: no accessible peer GPU pairs (P2P not supported between any devices)",
      );
    });

    it("reports N/A for a pair that lost its NVLinks, not a bandwidth figure", () => {
      mockCluster({ gpuCount: 3, downLinks: [2] });

      const result = simulator.execute(
        parse("nvbandwidth -t device_to_device_memcpy_read_ce"),
        context,
      );

      expect(result.output).toContain(
        "Running device_to_device_memcpy_read_ce.",
      );
      // GPU 2 is unreachable, so its whole row and column read N/A, leaving
      // only the 0<->1 pair measured.
      const rows = matrixRows(result.output);
      expect(rows).toHaveLength(3);
      expect(rows[2].every((cell) => cell === null)).toBe(true);
      expect(rows[0][2]).toBeNull();
      expect(rows[0][1]).not.toBeNull();
    });

    it("halves peer bandwidth when half of a GPU's NVLinks are down", () => {
      mockCluster({ degradedLinks: { gpu: 1, down: 9 } });

      const result = simulator.execute(
        parse("nvbandwidth -t device_to_device_memcpy_read_ce"),
        context,
      );

      const rows = matrixRows(result.output);
      // 9 of 18 links left on GPU 1, so the 0<->1 pair reports about half.
      expect(rows[0][1]).toBeGreaterThan(190);
      expect(rows[0][1]).toBeLessThan(210);
    });

    it("errors when the node has no GPUs", () => {
      mockCluster({ gpuCount: 0 });

      const result = simulator.execute(parse("nvbandwidth"), context);

      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("No GPUs found on this node");
    });
  });

  describe("p2pBandwidthLatencyTest", () => {
    it("--help prints usage and runs nothing", () => {
      const result = simulator.execute(
        parse("p2pBandwidthLatencyTest --help"),
        context,
      );

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Usage: p2pBandwidthLatencyTest");
      expect(result.output).not.toContain("P2P Connectivity Matrix");
    });

    it("prints every block the CUDA sample prints, in order", () => {
      const result = simulator.execute(
        parse("p2pBandwidthLatencyTest"),
        context,
      );

      expect(result.exitCode).toBe(0);
      const expectedOrder = [
        "[P2P (Peer-to-Peer) GPU Bandwidth Latency Test]",
        "Device: 0, ",
        "Device=0 CAN Access Peer Device=1",
        "***NOTE: In case a device doesn't have P2P access to other one",
        "P2P Connectivity Matrix",
        "Unidirectional P2P=Disabled Bandwidth Matrix (GB/s)",
        "Unidirectional P2P=Enabled Bandwidth (P2P Writes) Matrix (GB/s)",
        "Bidirectional P2P=Disabled Bandwidth Matrix (GB/s)",
        "Bidirectional P2P=Enabled Bandwidth Matrix (GB/s)",
        "P2P=Disabled Latency Matrix (us)",
        "P2P=Enabled Latency (P2P Writes) Matrix (us)",
        "NOTE: The CUDA Samples are not meant for performance measurements.",
      ];

      let cursor = -1;
      for (const marker of expectedOrder) {
        const index = result.output.indexOf(marker, cursor + 1);
        expect(index, `missing or out of order: ${marker}`).toBeGreaterThan(
          cursor,
        );
        cursor = index;
      }
    });

    it("prints a GPU and a CPU section in each latency matrix", () => {
      const result = simulator.execute(
        parse("p2pBandwidthLatencyTest"),
        context,
      );

      expect(result.output).toContain("   GPU     0      1 ");
      expect(result.output).toContain("   CPU     0      1 ");
    });

    it("omits the P2P read matrices unless --p2p_read is given", () => {
      const withoutFlag = simulator.execute(
        parse("p2pBandwidthLatencyTest"),
        context,
      );
      const withFlag = simulator.execute(
        parse("p2pBandwidthLatencyTest --p2p_read"),
        context,
      );

      expect(withoutFlag.output).not.toContain("(P2P Reads)");
      expect(withFlag.output).toContain(
        "Unidirectional P2P=Enabled Bandwidth (P2P Reads) Matrix (GB/s)",
      );
      expect(withFlag.output).toContain(
        "P2P=Enabled Latency (P2P Reads) Matrix (us)",
      );
    });

    it("derives the device-local diagonal from the node's HBM bandwidth", () => {
      // DGX-H100: 3.35 TB/s HBM3, so the self-copy figure is ~2546 GB/s, well
      // above the A100 value this simulator used to hardcode.
      const result = simulator.execute(
        parse("p2pBandwidthLatencyTest"),
        context,
      );

      const diagonal = bandwidthMatrixRows(
        result.output,
        "Unidirectional P2P=Disabled Bandwidth Matrix (GB/s)",
      )[0][0];
      expect(diagonal).toBeGreaterThan(2500);
      expect(diagonal).toBeLessThan(2600);
    });

    it("drops to the host-staged fallback when a GPU loses every NVLink", () => {
      mockCluster({ gpuCount: 3, downLinks: [2] });

      const result = simulator.execute(
        parse("p2pBandwidthLatencyTest"),
        context,
      );

      expect(result.output).toContain("Device=0 CANNOT Access Peer Device=2");
      expect(result.output).toContain("Device=0 CAN Access Peer Device=1");

      const enabled = bandwidthMatrixRows(
        result.output,
        "Unidirectional P2P=Enabled Bandwidth (P2P Writes) Matrix (GB/s)",
      );
      // GPU 1 is still on NVLink; GPU 2 falls back to a staged host copy.
      expect(enabled[0][1]).toBeGreaterThan(300);
      expect(enabled[0][2]).toBeLessThan(60);
    });

    it("marks a GPU that lost every NVLink as unreachable in the connectivity matrix", () => {
      mockCluster({ gpuCount: 3, downLinks: [2] });

      const result = simulator.execute(
        parse("p2pBandwidthLatencyTest"),
        context,
      );

      const connectivity = result.output
        .slice(result.output.indexOf("P2P Connectivity Matrix"))
        .split("\n")
        .slice(2, 5)
        .map((line) => line.split("\t")[1].trim().split(/\s+/).map(Number));

      // Diagonal is reported as 1 unconditionally by the sample.
      expect(connectivity[0]).toEqual([1, 1, 0]);
      expect(connectivity[2]).toEqual([0, 0, 1]);
    });

    it("raises peer latency to the no-P2P range when NVLinks are down", () => {
      mockCluster({ gpuCount: 3, downLinks: [2] });

      const result = simulator.execute(
        parse("p2pBandwidthLatencyTest"),
        context,
      );

      const latency = bandwidthMatrixRows(
        result.output,
        "P2P=Enabled Latency (P2P Writes) Matrix (us)",
      );
      // NVLink peer latency stays at a few microseconds; a host-staged copy is
      // an order of magnitude slower.
      expect(latency[0][1]).toBeLessThan(5);
      expect(latency[0][2]).toBeGreaterThan(20);
    });

    it("errors when the node has no GPUs", () => {
      mockCluster({ gpuCount: 0 });

      const result = simulator.execute(
        parse("p2pBandwidthLatencyTest"),
        context,
      );

      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("No GPUs found on this node");
    });
  });
});
