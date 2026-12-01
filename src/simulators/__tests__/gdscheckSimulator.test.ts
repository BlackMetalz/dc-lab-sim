import { describe, it, expect, vi, beforeEach } from "vitest";
import { GdscheckSimulator } from "../gdscheckSimulator";
import { parse } from "@/utils/commandParser";
import type { CommandContext } from "@/types/commands";
import { useSimulationStore } from "@/store/simulationStore";

vi.mock("@/store/simulationStore");

describe("GdscheckSimulator", () => {
  let sim: GdscheckSimulator;
  let context: CommandContext;

  beforeEach(() => {
    sim = new GdscheckSimulator();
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

  it("reports the platform as verified with -p", () => {
    const result = run("gdscheck -p");

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("GDS release version:");
    expect(result.output).toContain("Platform verification succeeded");
  });

  it("prints every documented section banner in order", () => {
    const output = run("gdscheck -p").output;

    const sections = [
      "ENVIRONMENT:",
      "DRIVER CONFIGURATION:",
      "CUFILE CONFIGURATION:",
      "GPU INFO:",
      "PLATFORM INFO:",
    ];
    let cursor = -1;
    for (const section of sections) {
      const at = output.indexOf(section);
      expect(at, section).toBeGreaterThan(cursor);
      cursor = at;
    }
  });

  it("reports which filesystems take the direct path", () => {
    const output = run("gdscheck -p").output;

    expect(output).toContain("NVMe               : Supported");
    expect(output).toContain("NFS                : Unsupported");
    expect(output).toContain("Userspace RDMA     : Unsupported");
  });

  it("prints the compatibility mode properties", () => {
    const output = run("gdscheck -p").output;

    expect(output).toContain("properties.use_compat_mode : true");
    expect(output).toContain("properties.force_compat_mode : false");
  });

  it("enables cufile_stats so gds_stats has counters to report", () => {
    // With profile.cufile_stats at 0 the library keeps no per-process
    // counters, and gds_stats on this cluster does report them.
    expect(run("gdscheck -p").output).toContain("profile.cufile_stats : 3");
  });

  it("lists every GPU as GDS capable", () => {
    const output = run("gdscheck -p").output;

    expect(output).toContain("GPU index 0");
    expect(output).toContain("supports GDS");
    expect(output).toContain("IOMMU State: Disabled");
  });

  it("checks a path with -f and warns when it is not on a GDS filesystem", () => {
    const supported = run("gdscheck -f /mnt/pfs/data.bin");
    expect(supported.output).toContain("GDS supported         : Yes");

    const unsupported = run("gdscheck -f /home/user/data.bin");
    expect(unsupported.output).toContain("GDS supported         : No");
    expect(unsupported.output).toContain("POSIX compatibility mode");
  });

  it("reports versions with -v", () => {
    const result = run("gdscheck -v");

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("nvidia_fs version:");
    expect(result.output).toContain("libcufile version:");
  });

  it("shows usage when given no action", () => {
    const result = run("gdscheck");

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("usage: gdscheck.py");
    expect(result.output).toContain("-p          gds platform check");
  });
});
