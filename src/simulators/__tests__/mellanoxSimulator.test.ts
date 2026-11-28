import { describe, it, expect, beforeEach, vi } from "vitest";
import { MellanoxSimulator } from "../mellanoxSimulator";
import { parse } from "@/utils/commandParser";
import type { CommandContext } from "@/types/commands";
import { useSimulationStore } from "@/store/simulationStore";

vi.mock("@/store/simulationStore");

describe("MellanoxSimulator", () => {
  let simulator: MellanoxSimulator;
  let context: CommandContext;

  beforeEach(() => {
    simulator = new MellanoxSimulator();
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

  describe("mlxconfig -d <device> q", () => {
    it("resolves an HCA by its exact device path, not a DPU with a coincidentally matching digit id", () => {
      const result = simulator.execute(
        parse("mlxconfig -d /dev/mst/mt4129_pciconf0 q"),
        context,
      );

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Device type:    ConnectX");
      expect(result.output).toContain(
        "Device:         /dev/mst/mt4129_pciconf0",
      );
    });

    it("resolves a DPU by its exact device path", () => {
      const result = simulator.execute(
        parse("mlxconfig -d /dev/mst/mt41692_pciconf0 q"),
        context,
      );

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Device type:    BlueField2");
      expect(result.output).toContain(
        "Device:         /dev/mst/mt41692_pciconf0",
      );
    });

    it("errors when the device path matches neither a DPU nor an HCA", () => {
      const result = simulator.execute(
        parse("mlxconfig -d /dev/mst/mt9999_pciconf9 q"),
        context,
      );

      expect(result.exitCode).toBe(2);
      expect(result.output).toContain("Device not found");
    });
  });
  describe("mlxlink", () => {
    /** The port object the mocked cluster hands to the simulator. */
    const port = () =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (useSimulationStore.getState() as any).cluster.nodes[0].hcas[0].ports[0];

    it("refuses to run without -d and shows the MST devices to target", () => {
      const result = simulator.execute(parse("mlxlink -c"), context);

      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("-d flag");
      expect(result.output).toContain("/dev/mst/mt4129_pciconf0");
      expect(result.output).toContain("mlxlink -d /dev/mst/mt4129_pciconf0");
    });

    it("explains that a GPU character device is not an MST device", () => {
      const result = simulator.execute(
        parse("mlxlink -c /dev/nvidia0"),
        context,
      );

      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("/dev/nvidia0");
      expect(result.output).toContain("GPU character device");
    });

    it("reports physical counters and BER for a healthy port", () => {
      const result = simulator.execute(
        parse("mlxlink -d /dev/mst/mt4129_pciconf0 -p 1 -c"),
        context,
      );

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Physical Counters and BER Info");
      expect(result.output).toContain("Effective Physical Errors       : 0");
      expect(result.output).toContain(
        "Effective Physical BER          : 15E-255",
      );
      expect(result.output).toContain("Raw Physical BER");
      expect(result.output).toContain("No issue was observed");
      expect(result.output).toContain("Speed                           : NDR");
    });

    it("flags signal integrity when effective physical errors accumulate", () => {
      port().errors.symbolErrors = 1200;

      const result = simulator.execute(
        parse("mlxlink -d /dev/mst/mt4129_pciconf0 -c"),
        context,
      );

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Effective Physical Errors       : 1200");
      expect(result.output).not.toContain("15E-255");
      expect(result.output).toContain("Bad signal integrity");
      expect(result.output).toContain("Reseat the cable/module");
    });

    it("accepts the short IB device name", () => {
      const result = simulator.execute(parse("mlxlink -d mlx5_0"), context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Operational Info");
      expect(result.output).toContain("Link is healthy");
    });

    it("shows the eye opening with -e", () => {
      const result = simulator.execute(
        parse("mlxlink -d /dev/mst/mt4129_pciconf0 -e"),
        context,
      );

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Eye Opening Measurement");
      expect(result.output).toContain("Lane 3:");
    });

    it("errors on a device that is not in the cluster", () => {
      const result = simulator.execute(
        parse("mlxlink -d /dev/mst/mt9999_pciconf9 -c"),
        context,
      );

      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("not found");
    });
  });
});
