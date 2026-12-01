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
                migMode: true,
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
                migMode: true,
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

describe("nvidia-smi mig listings", () => {
  const sim = new NvidiaSmiSimulator();
  const context = {
    currentNode: "dgx-00",
    currentPath: "/root",
    environment: {},
    history: [],
  } as unknown as CommandContext;
  const run = (cmd: string) => sim.execute(parse(cmd), context);

  it("lists the GPU instance profiles once MIG mode is on", () => {
    const result = run("nvidia-smi mig -lgip -i 0");

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("GPU instance profiles:");
    // Every documented profile for an 80GB Hopper board.
    for (const name of [
      "MIG 1g.10gb",
      "MIG 1g.10gb+me",
      "MIG 1g.20gb",
      "MIG 2g.20gb",
      "MIG 3g.40gb",
      "MIG 4g.40gb",
      "MIG 7g.80gb",
    ]) {
      expect(result.output, name).toContain(name);
    }
  });

  it("prints the documented profile ids and instance counts", () => {
    const output = run("nvidia-smi mig -lgip -i 0").output;

    expect(output).toMatch(/MIG 1g\.10gb\s+19\s+7\/7/);
    expect(output).toMatch(/MIG 1g\.10gb\+me\s+20\s+1\/1/);
    expect(output).toMatch(/MIG 1g\.20gb\s+15\s+4\/4/);
    expect(output).toMatch(/MIG 2g\.20gb\s+14\s+3\/3/);
    expect(output).toMatch(/MIG 3g\.40gb\s+9\s+2\/2/);
    expect(output).toMatch(/MIG 4g\.40gb\s+5\s+1\/1/);
    expect(output).toMatch(/MIG 7g\.80gb\s+0\s+1\/1/);
  });

  it("keeps every line inside the table border", () => {
    const output = run("nvidia-smi mig -lgip -i 0").output;
    const lines = output.trim().split("\n");
    const width = lines[0].length;

    for (const line of lines) {
      expect(line.length, line).toBe(width);
      expect(line[0], line).toMatch(/[+|]/);
      expect(line[line.length - 1], line).toMatch(/[+|]/);
    }
  });

  it("gives each profile a second line with CE, JPEG and OFA", () => {
    const output = run("nvidia-smi mig -lgip -i 0").output;

    // 7g has 8 copy engines, 7 JPEG and 1 OFA on Hopper.
    const sevenG = output.slice(output.indexOf("MIG 7g.80gb"));
    const [first, second] = sevenG.split("\n");
    expect(first).toContain("126"); // SM
    expect(second.replace(/[|\s]+/g, " ").trim()).toBe("8 7 1");
  });

  it("lists the placements each profile can occupy", () => {
    const result = run("nvidia-smi mig -lgipp -i 0");

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("GPU instance profile placements:");
    expect(result.output).toContain("{0,1,2,3,4,5,6}:1");
    expect(result.output).toContain("{0,2,4,6}:2");
    expect(result.output).toContain("{0,2,4}:2");
    expect(result.output).toContain("{0,4}:4");
    expect(result.output).toContain("{0}:8");
  });

  it("reports no instances before any are created", () => {
    const result = run("nvidia-smi mig -lgi -i 0");

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("GPU instances:");
    expect(result.output).toContain("No MIG devices found");
  });

  it("rejects a GPU index that does not exist", () => {
    const result = run("nvidia-smi mig -lgip -i 9");

    expect(result.exitCode).not.toBe(0);
  });
});
