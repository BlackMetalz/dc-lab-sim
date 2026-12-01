import { describe, it, expect, vi, beforeEach } from "vitest";
import { GdsStatsSimulator } from "../gdsStatsSimulator";
import { parse } from "@/utils/commandParser";
import type { CommandContext } from "@/types/commands";
import { useSimulationStore } from "@/store/simulationStore";

vi.mock("@/store/simulationStore");

describe("GdsStatsSimulator", () => {
  let sim: GdsStatsSimulator;
  let context: CommandContext;

  beforeEach(() => {
    sim = new GdsStatsSimulator();
    context = {
      currentNode: "dgx-00",
      currentPath: "/root",
      environment: {},
      history: [],
    } as unknown as CommandContext;
    vi.mocked(useSimulationStore.getState).mockReturnValue({
      cluster: {
        nodes: [
          {
            id: "dgx-00",
            hostname: "dgx-node01",
            systemType: "DGX-H100",
            healthStatus: "OK",
            gpus: [
              {
                id: 0,
                name: "NVIDIA H100 80GB HBM3",
                type: "H100-SXM",
                uuid: "GPU-1",
                pciAddress: "0000:17:00.0",
                temperature: 45,
                powerDraw: 250,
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
              {
                id: 1,
                name: "NVIDIA H100 80GB HBM3",
                type: "H100-SXM",
                uuid: "GPU-2",
                pciAddress: "0000:18:00.0",
                temperature: 40,
                powerDraw: 70,
                powerLimit: 700,
                memoryTotal: 81920,
                memoryUsed: 0,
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
            ],
            hcas: [],
          },
        ],
      },
    } as unknown as ReturnType<typeof useSimulationStore.getState>);
  });

  const run = (cmd: string) => sim.execute(parse(cmd), context);

  describe("-p", () => {
    it("requires a pid", () => {
      const result = run("gds_stats");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("Usage: gds_stats -p <pid>");
    });

    it("rejects a pid that is not a number", () => {
      const result = run("gds_stats -p python3");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("is not a valid process id");
    });

    it("prints the cuFile counters of a process using the GPU", () => {
      const result = run("gds_stats -p 10000");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("cuFile STATS VERSION : 4");
      expect(result.output).toContain("GLOBAL STATS:");
      expect(result.output).toContain("Total Read Errors : 0");
      expect(result.output).toContain("Read BandWidth (GiB/s):");
      expect(result.output).toContain("Avg Read Latency (us):");
    });

    it("reports no statistics for a pid that is not using cuFile", () => {
      // GPU 1 is idle, so there is no training process behind pid 10001.
      const result = run("gds_stats -p 10001");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("no cuFile statistics for pid 10001");
      expect(result.output).toContain(
        "Processes on this node using cuFile: 10000",
      );
    });

    it("reports no statistics for a pid that does not exist", () => {
      const result = run("gds_stats -p 999");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("no cuFile statistics for pid 999");
    });
  });

  describe("the compatibility-path counters", () => {
    it("prints the per-GPU breakdown with the posix counter", () => {
      const result = run("gds_stats -p 10000");

      expect(result.output).toContain("PER_GPU STATS");
      // posix counts the I/Os that fell back to the POSIX path; a healthy
      // GDS deployment keeps it at zero.
      expect(result.output).toMatch(/GPU 0 Read: .*posix=0 unalign=0/);
      expect(result.output).toMatch(/Write: .*posix=0/);
      expect(result.output).toContain("BufRegister:");
      expect(result.output).toContain("PER_GPU POSIX POOL BUFFER STATS:");
    });

    it("counts unaligned I/O once the GPU is saturated", () => {
      const state = vi.mocked(useSimulationStore.getState)();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (state as any).cluster.nodes[0].gpus[0].utilization = 98;

      const result = run("gds_stats -p 10000");

      expect(result.output).toMatch(/GPU 0 Read: .*unalign=2/);
    });
  });

  describe("-l", () => {
    it("prints only the global summary at level 1", () => {
      const result = run("gds_stats -p 10000 -l 1");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("GLOBAL STATS:");
      expect(result.output).not.toContain("PER_GPU STATS");
      expect(result.output).not.toContain("READ-WRITE SIZE HISTOGRAM");
    });

    it("adds the per-GPU stats at level 2, without the histogram", () => {
      const result = run("gds_stats -p 10000 -l 2");

      expect(result.output).toContain("PER_GPU STATS");
      expect(result.output).not.toContain("READ-WRITE SIZE HISTOGRAM");
      expect(result.output).not.toContain("PER_GPU RDMA STATS");
    });

    it("prints every section at level 3, which is the default", () => {
      const explicit = run("gds_stats -p 10000 -l 3");
      const implicit = run("gds_stats -p 10000");

      for (const section of [
        "READ-WRITE SIZE HISTOGRAM :",
        "PER_GPU STATS",
        "PER_GPU POOL BUFFER STATS:",
        "PER_GPU POSIX POOL BUFFER STATS:",
        "PER_GPU RDMA STATS:",
      ]) {
        expect(explicit.output, section).toContain(section);
        expect(implicit.output, section).toContain(section);
      }
    });

    it("prints all sixteen histogram buckets", () => {
      const result = run("gds_stats -p 10000");

      expect(result.output).toContain("0-4(KiB):");
      expect(result.output).toContain("1024-2048(KiB):");
      expect(result.output).toContain("65536-...(KiB):");
      const buckets = result.output.match(/^\S+\(KiB\): \d+ \d+$/gm);
      expect(buckets).toHaveLength(16);
    });

    it("rejects a level outside 1-3", () => {
      for (const level of ["0", "4", "9", "all"]) {
        const result = run(`gds_stats -p 10000 -l ${level}`);
        expect(result.exitCode, level).not.toBe(0);
        expect(result.output, level).toContain("is not a valid stats level");
      }
    });
  });

  describe("help and version", () => {
    it("explains what the posix counter means", () => {
      const result = run("gds_stats --help");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("gds_stats -p <pid>");
      expect(result.output).toContain("compatibility-path counter");
      expect(result.output).toContain("cufile_stats");
    });

    it("reports a version", () => {
      const result = run("gds_stats --version");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("gds_stats version");
    });
  });

  it("describes the same workload as the GPU it reads from", () => {
    const result = run("gds_stats -p 10000");

    // GPU 0 runs at 75% with 40960 MiB in use; the counters are derived from
    // that, so gds_stats and nvidia-smi cannot tell different stories.
    expect(result.output).toContain("util(%)=75");
    expect(result.output).toContain("Total Read Size (MiB): 61440");
  });
});
