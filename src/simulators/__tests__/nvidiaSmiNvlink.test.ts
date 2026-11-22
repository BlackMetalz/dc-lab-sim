import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  formatNvlinkBridgeCheck,
  formatNvlinkCapabilities,
  formatNvlinkCrcErrorCounters,
  formatNvlinkErrorCounters,
  formatNvlinkInfo,
  formatNvlinkPciBusId,
  formatNvlinkRemoteLinkInfo,
  formatNvlinkStatus,
  formatNvlinkThroughput,
  defaultNvlinkSettings,
  lanesPerLink,
  type NvlinkSelection,
} from "../nvidiaSmiNvlink";
import { NvidiaSmiSimulator } from "../nvidiaSmiSimulator";
import { parse } from "@/utils/commandParser";
import type { CommandContext } from "@/types/commands";
import type { GPU } from "@/types/hardware";
import { useSimulationStore } from "@/store/simulationStore";

/** GPU with 12 NVLinks, the first `downLinks` of them failed */
function makeGpu(id: number, downLinks = 0): GPU {
  return {
    id,
    uuid: `GPU-0000000${id}`,
    name: "NVIDIA A100-SXM4-80GB",
    type: "A100-80GB",
    pciAddress: `00000000:${(0x10 + id).toString(16)}:00.0`,
    temperature: 40,
    powerDraw: 100,
    powerLimit: 400,
    memoryTotal: 81920,
    memoryUsed: 0,
    utilization: 0,
    clocksSM: 1410,
    clocksMem: 1593,
    eccEnabled: true,
    eccErrors: {
      singleBit: 0,
      doubleBit: 0,
      aggregated: { singleBit: 0, doubleBit: 0 },
    },
    migMode: false,
    migInstances: [],
    nvlinks: Array.from({ length: 12 }, (_, i) => ({
      linkId: i,
      status: i < downLinks ? ("Down" as const) : ("Active" as const),
      speed: 600,
      txErrors: i < downLinks ? 3 : 0,
      rxErrors: i < downLinks ? 7 : 0,
      replayErrors: i < downLinks ? 2 : 0,
    })),
    healthStatus: "OK",
    xidErrors: [],
    persistenceMode: true,
  } as GPU;
}

const updateGPU = vi.fn();

vi.mock("@/store/simulationStore", () => ({
  useSimulationStore: {
    getState: vi.fn(),
  },
}));

function mockCluster(gpus: GPU[]) {
  vi.mocked(useSimulationStore.getState).mockReturnValue({
    cluster: {
      nodes: [
        {
          id: "dgx-00",
          hostname: "dgx-00",
          systemType: "DGX-A100",
          healthStatus: "OK",
          nvidiaDriverVersion: "535.129.03",
          cudaVersion: "12.2",
          gpus,
          hcas: [],
        },
      ],
    },
    currentNode: "dgx-00",
    updateGPU,
  } as never);
}

describe("NVLink report formatters", () => {
  const selection: NvlinkSelection = {
    gpus: [makeGpu(0), makeGpu(1, 2)],
    systemType: "DGX-A100",
  };

  it("should report per-link status for every selected GPU", () => {
    const output = formatNvlinkStatus(selection);

    expect(output).toContain("GPU 0: NVIDIA A100-SXM4-80GB");
    expect(output).toContain("GPU 1: NVIDIA A100-SXM4-80GB");
    expect(output).toContain("Link 0: Active (600 GB/s)");
    expect(
      output.split("\n").filter((l) => l.includes("Link 0:")),
    ).toHaveLength(2);
  });

  it("should restrict output to a single link when one is selected", () => {
    const output = formatNvlinkStatus({ ...selection, linkId: 3 });

    expect(output).toContain("Link 3:");
    expect(output).not.toContain("Link 4:");
  });

  it("should mark capabilities unsupported on a down link", () => {
    const output = formatNvlinkCapabilities({
      gpus: [makeGpu(1, 2)],
      linkId: 0,
      systemType: "DGX-A100",
    });

    expect(output).toContain("Link 0, P2P is supported: false");
    expect(output).toContain("Link 0, Link is supported: false");
  });

  it("should report a remote NVSwitch PCI bus id per link", () => {
    const output = formatNvlinkPciBusId({
      gpus: [makeGpu(0)],
      linkId: 3,
      systemType: "DGX-A100",
    });

    expect(output).toContain("Link 3: Remote Device PCI Bus ID: 0000:0a:00.0");
  });

  it("should name the remote switch and port for active links only", () => {
    const active = formatNvlinkRemoteLinkInfo({
      gpus: [makeGpu(0)],
      linkId: 0,
      systemType: "DGX-A100",
    });
    const down = formatNvlinkRemoteLinkInfo({
      gpus: [makeGpu(1, 2)],
      linkId: 0,
      systemType: "DGX-A100",
    });

    expect(active).toContain("Remote Device: NVSwitch 0");
    expect(down).toContain("Remote Device: <unavailable>");
  });

  it("should total CRC and replay errors per link", () => {
    const output = formatNvlinkErrorCounters({
      gpus: [makeGpu(1, 1)],
      systemType: "DGX-A100",
    });

    expect(output).toContain("NVLink Error Counters:");
    expect(output).toContain("Link 0: CRC Errors: 10, Replay Errors: 2");
    expect(output).toContain("Link 1: CRC Errors: 0, Replay Errors: 0");
  });

  it("should spread CRC errors across the lanes of a link", () => {
    const output = formatNvlinkCrcErrorCounters({
      gpus: [makeGpu(1, 1)],
      linkId: 0,
      systemType: "DGX-A100",
    });

    // 10 errors over 4 A100 lanes: remainder lands on lane 0
    expect(output).toContain("Link 0: Lane 0: 4");
    expect(output).toContain("Link 0: Lane 1: 2");
    expect(output).toContain("Link 0: Lane 3: 2");
  });

  it("should report higher raw than payload throughput, and none when down", () => {
    const base = { gpus: [makeGpu(0)], linkId: 0, systemType: "DGX-A100" };
    const payload = formatNvlinkThroughput(base, false);
    const raw = formatNvlinkThroughput(base, true);
    const down = formatNvlinkThroughput(
      { gpus: [makeGpu(1, 1)], linkId: 0, systemType: "DGX-A100" },
      false,
    );

    expect(payload).toContain("Link 0: Data Tx: 131072 KiB");
    expect(raw).toContain("Link 0: Raw Tx: 141558 KiB");
    expect(down).toContain("Link 0: Data Tx: 0 KiB");
  });

  it("should be deterministic across repeated calls", () => {
    const base = { gpus: [makeGpu(0)], systemType: "DGX-A100" };

    expect(formatNvlinkThroughput(base, false)).toBe(
      formatNvlinkThroughput(base, false),
    );
  });

  it("should summarize fabric details and degraded bandwidth in -info", () => {
    const healthy = formatNvlinkInfo({
      gpus: [makeGpu(0)],
      systemType: "DGX-A100",
    });
    const degraded = formatNvlinkInfo({
      gpus: [makeGpu(1, 6)],
      systemType: "DGX-A100",
    });

    expect(healthy).toContain("NVLink version: 3.0");
    expect(healthy).toContain("Active links: 12");
    expect(healthy).toContain("Aggregate bandwidth: 600 GB/s of 600 GB/s");
    expect(healthy).toContain("Fabric: 6 x NVSwitch (2nd Gen)");
    expect(degraded).toContain("Aggregate bandwidth: 300 GB/s of 600 GB/s");
  });

  it("should explain that DGX links are switched, not bridged", () => {
    const output = formatNvlinkBridgeCheck({
      gpus: [makeGpu(0)],
      systemType: "DGX-A100",
    });

    expect(output).toContain("NVLink bridge: Not present");
    expect(output).toContain("NVSwitch");
  });

  it("should use the lane count of the NVLink generation", () => {
    expect(lanesPerLink("DGX-A100")).toBe(4);
    expect(lanesPerLink("DGX-H100")).toBe(2);
    expect(defaultNvlinkSettings("DGX-A100")).toEqual({
      bwMode: "FULL",
      lowPowerThreshold: 16,
      linkWidth: 4,
    });
  });
});

describe("nvidia-smi nvlink command", () => {
  let simulator: NvidiaSmiSimulator;
  let context: CommandContext;

  const run = (cmd: string) => simulator.execute(parse(cmd), context);

  beforeEach(() => {
    updateGPU.mockClear();
    mockCluster([makeGpu(0), makeGpu(1, 2), makeGpu(2)]);
    simulator = new NvidiaSmiSimulator();
    context = {
      currentNode: "dgx-00",
      currentPath: "/root",
      environment: {},
      history: [],
    };
  });

  it("should report every GPU by default", () => {
    const result = run("nvidia-smi nvlink --status");

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("GPU 0:");
    expect(result.output).toContain("GPU 1:");
    expect(result.output).toContain("GPU 2:");
  });

  it("should narrow output with -i", () => {
    const result = run("nvidia-smi nvlink -s -i 1");

    expect(result.output).toContain("GPU 1:");
    expect(result.output).not.toContain("GPU 0:");
    expect(result.output).not.toContain("GPU 2:");
  });

  it("should narrow output with -l", () => {
    const result = run("nvidia-smi nvlink -s -i 0 -l 2");

    expect(result.output).toContain("Link 2:");
    expect(result.output).not.toContain("Link 3:");
  });

  it("should reject an unknown GPU or link", () => {
    expect(run("nvidia-smi nvlink -s -i 9").exitCode).toBe(1);
    expect(run("nvidia-smi nvlink -s -l 99").output).toContain(
      "Valid link ids: 0-11",
    );
    expect(run("nvidia-smi nvlink -s -l x").output).toContain(
      "Expected numeric value",
    );
  });

  it("should hide a GPU that has fallen off the bus", () => {
    const offBus = makeGpu(1);
    offBus.xidErrors = [
      {
        code: 79,
        timestamp: new Date().toISOString(),
        message: "GPU has fallen off the bus",
        gpuId: 1,
        severity: "critical",
      },
    ] as GPU["xidErrors"];
    mockCluster([makeGpu(0), offBus]);
    simulator = new NvidiaSmiSimulator();

    const result = run("nvidia-smi nvlink --status");

    expect(result.output).toContain("GPU 0:");
    expect(result.output).not.toContain("GPU 1:");
  });

  it("should answer every documented query mode", () => {
    const modes = [
      ["nvidia-smi nvlink --capabilities -i 0", "P2P is supported"],
      ["nvidia-smi nvlink --pcibusid -i 0", "Remote Device PCI Bus ID"],
      ["nvidia-smi nvlink --remotelinkinfo -i 0", "Remote Device:"],
      ["nvidia-smi nvlink --errorcounters -i 0", "NVLink Error Counters:"],
      ["nvidia-smi nvlink -ec -i 0", "Lane 0:"],
      ["nvidia-smi nvlink -gt d -i 0", "Data Tx:"],
      ["nvidia-smi nvlink -gt r -i 0", "Raw Tx:"],
      ["nvidia-smi nvlink -info -i 0", "NVLink version:"],
      ["nvidia-smi nvlink -gLowPwrInfo -i 0", "Low power threshold:"],
      ["nvidia-smi nvlink -gBwMode -i 0", "Current NVLink bandwidth mode:"],
      ["nvidia-smi nvlink -gLWidth -i 0", "Active link width:"],
      ["nvidia-smi nvlink -cBridge -i 0", "NVLink bridge:"],
    ];

    for (const [cmd, expected] of modes) {
      const result = run(cmd);
      expect(result.exitCode, cmd).toBe(0);
      expect(result.output, cmd).toContain(expected);
    }
  });

  it("should require a counter type for -gt", () => {
    const result = run("nvidia-smi nvlink -gt x -i 0");

    expect(result.exitCode).toBe(1);
    expect(result.output).toContain("d (payload data) or r (raw)");
  });

  it("should clear error counters with -re", () => {
    run("nvidia-smi nvlink -re -i 1");

    expect(updateGPU).toHaveBeenCalledTimes(1);
    const [nodeId, gpuId, updates] = updateGPU.mock.calls[0];
    expect(nodeId).toBe("dgx-00");
    expect(gpuId).toBe(1);
    expect(
      updates.nvlinks.every(
        (link: { txErrors: number; rxErrors: number; replayErrors: number }) =>
          link.txErrors === 0 && link.rxErrors === 0 && link.replayErrors === 0,
      ),
    ).toBe(true);
  });

  it("should reset only the selected link", () => {
    run("nvidia-smi nvlink -re -i 1 -l 0");

    const updates = updateGPU.mock.calls[0][2];
    expect(updates.nvlinks[0].rxErrors).toBe(0);
    expect(updates.nvlinks[1].rxErrors).toBe(7);
  });

  it("should persist a bandwidth mode set with -sBwMode", () => {
    expect(run("nvidia-smi nvlink -sBwMode half -i 0").exitCode).toBe(0);
    expect(run("nvidia-smi nvlink -gBwMode -i 0").output).toContain("HALF");
    // Other GPUs keep the default
    expect(run("nvidia-smi nvlink -gBwMode -i 2").output).toContain("FULL");
  });

  it("should reject an unknown bandwidth mode", () => {
    const result = run("nvidia-smi nvlink -sBwMode turbo -i 0");

    expect(result.exitCode).toBe(1);
    expect(result.output).toContain("FULL, OFF, MIN, HALF, 3QUARTER");
  });

  it("should persist a low power threshold set with -sLowPwrThres", () => {
    run("nvidia-smi nvlink -sLowPwrThres 8 -i 0");

    expect(run("nvidia-smi nvlink -gLowPwrInfo -i 0 -l 0").output).toContain(
      "Low power threshold: 8",
    );
    expect(run("nvidia-smi nvlink -sLowPwrThres 0 -i 0").exitCode).toBe(1);
  });

  it("should persist a link width within the lane count", () => {
    run("nvidia-smi nvlink -sLWidth 2 -i 0");

    expect(run("nvidia-smi nvlink -gLWidth -i 0 -l 0").output).toContain(
      "Active link width: 2",
    );
    expect(run("nvidia-smi nvlink -sLWidth 9 -i 0").output).toContain(
      "between 1 and 4",
    );
  });

  it("should point at --help when no option is given", () => {
    const result = run("nvidia-smi nvlink");

    expect(result.exitCode).toBe(1);
    expect(result.output).toContain("--status");
    expect(result.output).toContain("--help");
  });
});
