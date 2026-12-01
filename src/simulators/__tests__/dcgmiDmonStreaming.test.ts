import { describe, it, expect, beforeEach, vi } from "vitest";
import { DcgmiSimulator } from "../dcgmiSimulator";
import { parse } from "@/utils/commandParser";
import type { CommandContext } from "@/types/commands";
import { useSimulationStore } from "@/store/simulationStore";

// Mock the store
vi.mock("@/store/simulationStore");

describe("dcgmi dmon streaming", () => {
  let simulator: DcgmiSimulator;
  let context: CommandContext;

  beforeEach(() => {
    simulator = new DcgmiSimulator();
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
            systemType: "H100",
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
            hcas: [],
          },
        ],
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
  });

  /** A stream that records what a command writes, like the terminal does. */
  const recordingStream = () => {
    const lines: string[] = [];
    let aborted = false;
    return {
      lines,
      abort: () => {
        aborted = true;
      },
      stream: {
        write: (text: string) => {
          if (!aborted) lines.push(text);
        },
        get aborted() {
          return aborted;
        },
        sleep: () => Promise.resolve(),
      },
    };
  };

  it("streams one sample per interval instead of one blob", async () => {
    const recorder = recordingStream();
    const result = await simulator.execute(
      parse("dcgmi dmon -e 150,155 -c 3 -d 1"),
      { ...context, stream: recorder.stream },
    );

    expect(result.exitCode).toBe(0);
    // Everything went to the stream; nothing is returned to be printed again.
    expect(result.output).toBe("");
    // One header write plus one write per sample.
    expect(recorder.lines).toHaveLength(4);
    expect(recorder.lines[0]).toContain("#Entity");
    expect(recorder.lines[1]).toContain("GPU 0");
  });

  it("uses CRLF so each sample starts at the left margin", async () => {
    const recorder = recordingStream();
    await simulator.execute(parse("dcgmi dmon -e 203 -c 2"), {
      ...context,
      stream: recorder.stream,
    });

    for (const line of recorder.lines) {
      expect(line).toContain("\r\n");
    }
  });

  it("runs until interrupted when no count is given", async () => {
    const recorder = recordingStream();
    // Stop it once a few samples have landed, as Ctrl+C would.
    const stopAfter = 5;
    const stream = {
      write: (text: string) => {
        recorder.lines.push(text);
        if (recorder.lines.length >= stopAfter) recorder.abort();
      },
      get aborted() {
        return recorder.stream.aborted;
      },
      sleep: () => Promise.resolve(),
    };

    const result = await simulator.execute(parse("dcgmi dmon -e 203"), {
      ...context,
      stream,
    });

    expect(result.exitCode).toBe(0);
    expect(recorder.lines.length).toBe(stopAfter);
  });

  it("still emits samples when there is nothing to stream into", async () => {
    const result = await simulator.execute(
      parse("dcgmi dmon -e 203 -c 2"),
      context,
    );

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("#Entity");
    expect(result.output.trim().split("\n").length).toBeGreaterThan(2);
  });
});
