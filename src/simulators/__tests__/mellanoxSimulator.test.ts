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
      expect(result.output).toContain("Device type:    ConnectX7");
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
      // mt41692 is BlueField-3 silicon, not BlueField-2.
      expect(result.output).toContain("Device type:    BlueField3");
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

    it("shows FEC capabilities with --show_fec, not the link state", () => {
      const result = simulator.execute(
        parse("mlxlink -d /dev/mst/mt4129_pciconf0 -p 1 --show_fec"),
        context,
      );

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("FEC Capabilities");
      expect(result.output).toContain(
        "Supported FEC                   : No-FEC, RS-FEC, FC-FEC",
      );
      expect(result.output).toContain(
        "Active FEC                      : RS-FEC",
      );
      expect(result.output).toContain("FEC Override                    : Auto");
      // --show_fec is the capability view; the counters live behind -c.
      expect(result.output).not.toContain("Physical Counters and BER Info");
      expect(result.output).not.toContain("Operational Info");
    });

    it("shows the transceiver with -m", () => {
      const result = simulator.execute(
        parse("mlxlink -d /dev/mst/mt4129_pciconf0 -p 1 -m"),
        context,
      );

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Module Info");
      expect(result.output).toContain(
        "Vendor name                     : Mellanox",
      );
      expect(result.output).toContain(
        "Vendor OUI                      : 0x0002c9",
      );
      expect(result.output).toContain("Temperature                     : 32 C");
      expect(result.output).not.toContain("Operational Info");
    });

    it("reports module temperature consistently with mlxcables", () => {
      const module = simulator.execute(
        parse("mlxlink -d /dev/mst/mt4129_pciconf0 -m"),
        context,
      );
      const cables = simulator.execute(parse("mlxcables --DDM"), context);

      expect(module.output).toContain("32 C");
      expect(cables.output).toContain("32°C");
    });

    it("says so for options it does not implement, instead of printing the link state", () => {
      for (const flag of [
        "--json",
        "-a",
        "--cable",
        "--pcie",
        "--show_serdes_tx",
      ]) {
        const result = simulator.execute(
          parse(`mlxlink -d /dev/mst/mt4129_pciconf0 -p 1 ${flag}`),
          context,
        );

        expect(result.exitCode, flag).not.toBe(0);
        expect(result.output, flag).toContain("is not implemented");
        expect(result.output, flag).not.toContain("Operational Info");
      }
    });

    it("still accepts the views it does implement", () => {
      for (const cmd of [
        "mlxlink -d /dev/mst/mt4129_pciconf0",
        "mlxlink -d /dev/mst/mt4129_pciconf0 -p 1",
        "mlxlink -d /dev/mst/mt4129_pciconf0 -p 1 -c",
        "mlxlink -d /dev/mst/mt4129_pciconf0 -p 1 --show_counters",
        "mlxlink -d /dev/mst/mt4129_pciconf0 -p 1 -e",
        "mlxlink -d /dev/mst/mt4129_pciconf0 -p 1 -m",
        "mlxlink -d /dev/mst/mt4129_pciconf0 -p 1 --show_fec",
      ]) {
        expect(simulator.execute(parse(cmd), context).exitCode, cmd).toBe(0);
      }
    });
  });
  describe("mlxconfig parameter filtering", () => {
    const dpu = "/dev/mst/mt41692_pciconf0";
    const hca = "/dev/mst/mt4129_pciconf0";

    const run = (cmd: string) => simulator.execute(parse(cmd), context);

    it("prints only the parameter that was asked for", () => {
      const result = run(`mlxconfig -d ${dpu} q INTERNAL_CPU_OFFLOAD_ENGINE`);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("INTERNAL_CPU_OFFLOAD_ENGINE");
      expect(result.output).not.toContain("INTERNAL_CPU_MODEL");
      expect(result.output).not.toContain("SRIOV_EN");
    });

    it("prints several named parameters in the order given", () => {
      const result = run(
        `mlxconfig -d ${dpu} q INTERNAL_CPU_OFFLOAD_ENGINE INTERNAL_CPU_MODEL`,
      );

      const offload = result.output.indexOf("INTERNAL_CPU_OFFLOAD_ENGINE");
      const model = result.output.indexOf("INTERNAL_CPU_MODEL");
      expect(offload).toBeGreaterThan(-1);
      expect(model).toBeGreaterThan(offload);
    });

    it("prints the whole table when no parameter is named", () => {
      const result = run(`mlxconfig -d ${dpu} q`);

      expect(result.output).toContain("INTERNAL_CPU_MODEL");
      expect(result.output).toContain("INTERNAL_CPU_OFFLOAD_ENGINE");
      expect(result.output).toContain("SRIOV_EN");
    });

    it("reads DPU mode as ENABLED(0) on the offload engine", () => {
      // The mocked BlueField is in DPU mode, which the offload engine
      // reports as ENABLED(0) -- the opposite number to INTERNAL_CPU_MODEL.
      const result = run(`mlxconfig -d ${dpu} q INTERNAL_CPU_OFFLOAD_ENGINE`);

      expect(result.output).toContain("ENABLED(0)");
      expect(result.output).not.toContain("DISABLED(1)");
    });

    it("rejects a parameter the device does not have", () => {
      const result = run(`mlxconfig -d ${dpu} q LINK_TYPE_P1`);

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain(
        'The configuration parameter "LINK_TYPE_P1" is not supported',
      );
    });

    it("gives a ConnectX its own parameters, with no embedded CPU ones", () => {
      const result = run(`mlxconfig -d ${hca} q`);

      expect(result.output).toContain("LINK_TYPE_P1");
      expect(result.output).not.toContain("INTERNAL_CPU");
    });

    it("rejects an embedded-CPU parameter on a ConnectX", () => {
      const result = run(`mlxconfig -d ${hca} q INTERNAL_CPU_OFFLOAD_ENGINE`);

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("is not supported");
    });
  });
});
