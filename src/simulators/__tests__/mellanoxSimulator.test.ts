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
      expect(result.output).toContain("EYE Opening Info");
      // Four lanes on one row, not a block each.
      expect(result.output).toMatch(/Lane +: .*0,.*1,.*2,.*3/);
    });

    it("errors on a device that is not in the cluster", () => {
      const result = simulator.execute(
        parse("mlxlink -d /dev/mst/mt9999_pciconf9 -c"),
        context,
      );

      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("not found");
    });

    it("accepts the MST device id without the /dev/mst/ prefix", () => {
      const result = simulator.execute(
        parse("mlxlink -d mt4129_pciconf0 -c"),
        context,
      );

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Physical Counters and BER Info");
    });

    it("errors on an out-of-range short name instead of answering for HCA 0", () => {
      const result = simulator.execute(parse("mlxlink -d mlx5_99 -c"), context);

      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("not found");
      expect(result.output).not.toContain("Physical Counters and BER Info");
    });

    it("errors on a device name it cannot resolve at all", () => {
      const result = simulator.execute(
        parse("mlxlink -d switch-01 -m"),
        context,
      );

      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("not found");
      expect(result.output).not.toContain("Module Info");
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
        "Vendor Name                     : Mellanox",
      );
      expect(result.output).toContain(
        "OUI                             : Mellanox",
      );
      expect(result.output).toContain(
        "Temperature [C]                 : 32 [-10..80]",
      );
      expect(result.output).not.toContain("Operational Info");
    });

    it("reports module temperature consistently with mlxcables", () => {
      const module = simulator.execute(
        parse("mlxlink -d /dev/mst/mt4129_pciconf0 -m"),
        context,
      );
      const cables = simulator.execute(parse("mlxcables --DDM"), context);

      expect(module.output).toContain("Temperature [C]                 : 32");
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
  describe("in-band LID addressing", () => {
    const run = (cmd: string) => simulator.execute(parse(cmd), context);

    it("opens a leaf switch by LID and reports the port", () => {
      const result = run("mlxlink -d lid-20 -p 5 -c");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Querying QM9700");
      expect(result.output).toContain("lid-20 port 5");
      expect(result.output).toContain("Physical Counters and BER Info");
    });

    it("accepts the hex form of a LID", () => {
      const result = run("mlxlink -d lid-0x14 -p 5 -c");

      expect(result.exitCode).toBe(0);
      // 0x14 is LID 20, the same leaf switch -- echoed as the user typed it.
      expect(result.output).toContain("Querying QM9700");
      expect(result.output).toContain("lid-0x14 port 5");
    });

    it("requires -p on a switch, which has 64 ports and no obvious default", () => {
      const result = run("mlxlink -d lid-20");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("-p is required");
      expect(result.output).toContain("Ports 1..64");
    });

    it("rejects a switch port outside the port count", () => {
      const result = run("mlxlink -d lid-20 -p 99 -c");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("Port 99 is not available");
    });

    it("resolves a LID that belongs to a local HCA port", () => {
      const result = run("mlxlink -d lid-101 -c");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Querying ConnectX-7 HCA");
      expect(result.output).toContain("Physical Counters and BER Info");
    });

    it("reports a LID that answers to nothing and lists the ones that do", () => {
      const result = run("mlxlink -d lid-3 -p 1 -m");

      expect(result.exitCode).toBe(1);
      expect(result.output).toContain(
        "No device in the fabric answers to LID 3",
      );
      expect(result.output).toContain("10-13");
      expect(result.output).toContain("ibswitches");
      expect(result.output).not.toContain("Module Info");
    });

    it("reports a switch eye with the FOM the Quantum-2 SerDes measures", () => {
      const result = run("mlxlink -d lid-20 -p 5 -e");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("EYE Opening Info");
      expect(result.output).toContain("SLRG_FOM_MODE_EYEO");
    });

    it("queries switch configuration with mlxconfig, which shows no firmware version", () => {
      const result = run("mlxconfig -d lid-20 q");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Device type:    Quantum2");
      expect(result.output).toContain("Device:         lid-20");
      expect(result.output).toContain("SPLIT_MODE");
      // The point of the distinction: mlxconfig reads configuration, so the
      // firmware version a switch inventory needs is not in this output.
      expect(result.output).not.toContain("FW Version");
      expect(result.output).not.toContain("PSID");
    });

    it("names an unsupported switch parameter instead of printing the whole table", () => {
      const result = run("mlxconfig -d lid-20 q LINK_TYPE_P1");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("LINK_TYPE_P1");
      expect(result.output).toContain("is not supported");
    });

    it("declines to set switch configuration over the fabric", () => {
      const result = run("mlxconfig -d lid-20 s SPLIT_MODE=1");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("not simulated");
    });

    it("errors on an unknown LID from mlxconfig too", () => {
      const result = run("mlxconfig -d lid-3 q");

      expect(result.exitCode).toBe(2);
      expect(result.output).toContain(
        "No device in the fabric answers to LID 3",
      );
    });
  });

  describe("mlxlink -m / -e output format", () => {
    const hca = "/dev/mst/mt4129_pciconf0";

    const run = (cmd: string) => simulator.execute(parse(cmd), context);

    it("lays Module Info out the way mlxlink does", () => {
      const result = run(`mlxlink -d ${hca} -p 1 -m`);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("\nModule Info\n-----------\n");
      // The rule is exactly as long as the title.
      expect(result.output).toMatch(/^Module Info\n-{11}$/m);
      // Labels are padded to a fixed column, values follow ": ".
      expect(result.output).toContain("Vendor Part Number              : ");
      expect(result.output).toContain("Identifier                      : ");
      // Monitored readings carry their alarm range.
      expect(result.output).toMatch(/Temperature \[C\] +: \d+ \[-10\.\.80\]/);
    });

    it("uses the field names the real tool prints", () => {
      const result = run(`mlxlink -d ${hca} -p 1 -m`);

      expect(result.output).toContain("Vendor Name");
      expect(result.output).toContain("Vendor Serial Number");
      expect(result.output).toContain("Cable Technology");
      // Not the abbreviations the block used to carry.
      expect(result.output).not.toContain("Vendor PN");
      expect(result.output).not.toContain("Module type");
    });

    it("reports the figure of merit on ConnectX-7 silicon", () => {
      // 7nm SerDes report a FOM rather than a measured eye.
      const result = run(`mlxlink -d ${hca} -p 1 -e`);

      expect(result.exitCode).toBe(0);
      expect(result.output).toMatch(/^EYE Opening Info\n-{16}$/m);
      expect(result.output).toContain("FOM Mode");
      expect(result.output).toContain("Initial FOM");
      expect(result.output).toContain("Last FOM");
      expect(result.output).not.toContain("Physical Grade");
    });

    it("prints per-lane readings comma-joined and right-aligned", () => {
      const result = run(`mlxlink -d ${hca} -p 1 -e`);

      // Label padded to column 32, then ": ", then each lane right-aligned
      // to width 6 and joined with a comma.
      expect(result.output).toMatch(/^Lane {28}: {6}0(?:, {5}\d){3}$/m);
    });

    it("prints no pass or fail word in the eye block", () => {
      const result = run(`mlxlink -d ${hca} -p 1 -e`);

      // mlxlink prints numbers here; its verdict lives in Troubleshooting
      // Info, which -c prints.
      expect(result.output).not.toMatch(/Good|Marginal|Poor|\u2713|\u26a0/);
      expect(result.output).not.toContain("/100");
    });
  });
});
