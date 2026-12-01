import { describe, it, expect, beforeEach, vi } from "vitest";
import { InfiniBandSimulator } from "../infinibandSimulator";
import { parse } from "@/utils/commandParser";
import type { CommandContext } from "@/types/commands";
import { useSimulationStore } from "@/store/simulationStore";

// Mock the store
vi.mock("@/store/simulationStore");

describe("ibdiagnet counters and counts", () => {
  let simulator: InfiniBandSimulator;
  let context: CommandContext;

  beforeEach(() => {
    simulator = new InfiniBandSimulator();
    context = {
      currentNode: "dgx-00",
      currentPath: "/root",
      environment: {},
      history: [],
    };

    // Setup default mock with HCA data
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
            gpus: [],
            hcas: [
              {
                caType: "mlx5_0",
                firmwareVersion: "20.35.1012",
                ports: [
                  {
                    portNumber: 1,
                    state: "Active",
                    physicalState: "LinkUp",
                    rate: "200",
                    lid: 123,
                    guid: "0x506b4b0300ab1234",
                    linkLayer: "InfiniBand",
                    errors: {
                      symbolErrors: 0,
                      linkDowned: 0,
                      portRcvErrors: 0,
                      portXmitDiscards: 0,
                      portXmitWait: 0,
                    },
                  },
                ],
              },
            ],
            bmc: {
              sensors: [],
              systemPower: "on",
              chassisStatus: {
                powerOn: true,
                powerFault: false,
                interlock: false,
                overload: false,
                cooling: "ok",
              },
              sel: [],
              fru: {
                chassisType: "Rack Mount Chassis",
                chassisSerial: "DGX-001",
                boardMfg: "NVIDIA",
                boardProduct: "DGX H100",
                boardSerial: "PGX001234",
                productMfg: "NVIDIA",
                productName: "DGX H100",
                productSerial: "DGX-H100-001",
              },
            },
          },
        ],
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
  });

  const run = (cmd: string) => simulator.executeIbdiagnet(parse(cmd), context);
  const runSwitches = (cmd: string) =>
    simulator.executeIbswitches(parse(cmd), context);

  it("counts the same switches ibswitches lists", () => {
    const diagnet = run("ibdiagnet").output;
    const switches = runSwitches("ibswitches").output;

    const listed = (switches.match(/^Switch/gm) ?? []).length;
    expect(listed).toBeGreaterThan(0);
    expect(diagnet).toContain(`# of switches: ${listed}`);
    // The old output hardcoded zero while ibswitches listed a dozen.
    expect(diagnet).not.toContain("# of switches: 0");
  });

  it("counts CAs and nodes consistently", () => {
    const output = run("ibdiagnet").output;

    const cas = Number(output.match(/# of CAs: (\d+)/)?.[1]);
    const switches = Number(output.match(/# of switches: (\d+)/)?.[1]);
    const nodes = Number(output.match(/# of nodes: (\d+)/)?.[1]);

    expect(cas).toBeGreaterThan(0);
    expect(nodes).toBe(cas + switches);
  });

  it("prints the stages status report", () => {
    const output = run("ibdiagnet").output;

    expect(output).toContain("-I- Stages Status Report:");
    expect(output).toContain(
      "STAGE                                    Errors Warnings",
    );
    expect(output).toContain("Port Counters");
    expect(output).toContain("ibdiagnet2.log");
    expect(output).toContain("-I- Done. Run time was");
  });

  it("reports the counter work --pc asks for", () => {
    const output = run("ibdiagnet --pc").output;

    expect(output).toContain("-I- Clearing performance counters");
    expect(output).toContain("-I- Reading performance counters");
  });

  it("waits the --pm_pause_time before reading counters", () => {
    const output = run("ibdiagnet --pc --pm_pause_time 60").output;

    expect(output).toContain("-I- Waiting 60 seconds before reading counters");
    expect(output).toContain("Run time was 62 seconds");
  });

  it("does not mention counters without --pc", () => {
    const output = run("ibdiagnet").output;

    expect(output).not.toContain("Clearing performance counters");
  });
});
