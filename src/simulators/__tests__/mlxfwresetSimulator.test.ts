import { describe, it, expect, beforeEach, vi } from "vitest";
import { MlxfwresetSimulator } from "../mlxfwresetSimulator";
import { parse } from "@/utils/commandParser";
import type { CommandContext } from "@/types/commands";
import { useSimulationStore } from "@/store/simulationStore";

vi.mock("@/store/simulationStore");

describe("MlxfwresetSimulator", () => {
  let simulator: MlxfwresetSimulator;
  let context: CommandContext;

  beforeEach(() => {
    simulator = new MlxfwresetSimulator();
    context = {
      currentNode: "dgx-00",
      currentPath: "/root",
      environment: {},
      history: [],
    };

    vi.mocked(useSimulationStore.getState).mockReturnValue({
      cluster: {
        nodes: [
          {
            id: "dgx-00",
            dpus: [
              {
                id: 0,
                pciAddress: "0000:a0:00.0",
                devicePath: "/dev/mst/mt41692_pciconf0",
                firmwareVersion: "24.35.2000",
                mode: {
                  mode: "DPU",
                  internalCpuModel: 1,
                  description: "DPU mode - Arm cores own NIC resources",
                },
                armOS: "Ubuntu 22.04",
                ovsConfigured: true,
                rshimAvailable: true,
              },
            ],
            hcas: [
              {
                id: 0,
                devicePath: "/dev/mst/mt4129_pciconf0",
                caType: "ConnectX-7 HCA",
                firmwareVersion: "28.39.1002",
                ports: [
                  {
                    portNumber: 1,
                    state: "Active",
                    physicalState: "LinkUp",
                    rate: 400,
                    lid: 101,
                    guid: "0x0002c90300a1b2c3",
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
          },
        ],
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
  });

  const run = (cmd: string) => simulator.execute(parse(cmd), context);
  const DEV = "/dev/mst/mt4129_pciconf0";

  it("requires a device", () => {
    const result = run("mlxfwreset query");

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("-d flag");
    expect(result.output).toContain("Available MST devices");
  });

  it("rejects a device that is not present", () => {
    const result = run("mlxfwreset -d /dev/mst/mt9999_pciconf9 query");

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("not found");
  });

  it("query lists the reset levels, types and sync owners", () => {
    const result = run(`mlxfwreset -d ${DEV} query`);

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("Reset-levels:");
    expect(result.output).toContain(
      "Reset-types (relevant only for reset-levels 1,3,4):",
    );
    expect(result.output).toContain(
      "Reset-sync (relevant only for reset-level 3):",
    );
    expect(result.output).toContain("Driver restart and PCI reset");
    expect(result.output).toContain("Warm Reboot");
  });

  it("marks level 3 supported and the default, and level 0 unsupported", () => {
    const output = run(`mlxfwreset -d ${DEV} q`).output;

    expect(output).toMatch(
      /3: Driver restart and PCI reset\s+-Supported\s+\(default\)/,
    );
    expect(output).toMatch(/0: Driver, PCI link[^\n]*-Not Supported/);
  });

  it("resets at level 3 by default and warns about the PCI rescan", () => {
    const result = run(`mlxfwreset -d ${DEV} -y reset`);

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("3: Driver restart and PCI reset");
    expect(result.output).toContain("-I- Stopping Driver              -Done");
    expect(result.output).toContain("-I- Sending Reset Command To Fw  -Done");
    expect(result.output).toContain("-I- FW was loaded successfully.");
    expect(result.output).toContain(
      "-W- PCI rescan is required after device reset.",
    );
  });

  it("level 4 sends a reboot instead of restarting the driver", () => {
    const result = run(`mlxfwreset -d ${DEV} -l 4 -y r`);

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("Requested reset level for device");
    expect(result.output).toContain("4: Warm Reboot");
    expect(result.output).toContain("-I- Sending reboot command to machine");
    expect(result.output).not.toContain("Stopping Driver");
  });

  it("refuses a reset level the device does not support", () => {
    const result = run(`mlxfwreset -d ${DEV} -l 0 -y reset`);

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("Reset level 0 is not supported");
    expect(result.output).toContain("query");
  });

  it("refuses a reset level that does not exist", () => {
    const result = run(`mlxfwreset -d ${DEV} -l 2 -y reset`);

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("not a valid reset level");
  });

  it("refuses an unsupported reset type", () => {
    const result = run(`mlxfwreset -d ${DEV} -t 1 -y reset`);

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("Reset type 1 is not supported");
  });

  it("does not reset without -y", () => {
    const result = run(`mlxfwreset -d ${DEV} reset`);

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("Continue with reset?[y/N]");
    expect(result.output).toContain("Re-run with -y");
    expect(result.output).not.toContain("FW was loaded successfully");
  });

  it("explains when to run it", () => {
    const result = run("mlxfwreset -h");

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("flint or mlxconfig");
    expect(result.output).toContain("-l|--level <0,1,3,4>");
  });
});
