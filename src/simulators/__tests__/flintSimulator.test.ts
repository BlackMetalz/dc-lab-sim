import { describe, it, expect, beforeEach, vi } from "vitest";
import { FlintSimulator } from "../flintSimulator";
import { parse } from "@/utils/commandParser";
import type { CommandContext } from "@/types/commands";
import { useSimulationStore } from "@/store/simulationStore";

vi.mock("@/store/simulationStore");

describe("FlintSimulator", () => {
  let simulator: FlintSimulator;
  let context: CommandContext;

  const run = (cmd: string) => simulator.execute(parse(cmd), context);

  beforeEach(() => {
    simulator = new FlintSimulator();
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
            hostname: "dgx-00",
            dpus: [
              {
                id: 0,
                pciAddress: "0000:a0:00.0",
                devicePath: "/dev/mst/mt41692_pciconf0",
                firmwareVersion: "32.39.1002",
                mode: { mode: "DPU", internalCpuModel: 1, description: "" },
                armOS: "Ubuntu 22.04",
                ovsConfigured: true,
                rshimAvailable: true,
              },
            ],
            hcas: [0, 1].map((i) => ({
              id: i,
              devicePath: `/dev/mst/mt4129_pciconf${i}`,
              caType: "ConnectX-7 HCA",
              firmwareVersion: "28.39.1002",
              ports: [
                {
                  portNumber: 1,
                  state: "Active",
                  physicalState: "LinkUp",
                  rate: 400,
                  lid: 101 + i,
                  guid: `0x0002c90300a1b2c${i}`,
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
            })),
          },
        ],
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
  });

  describe("querying a local adapter", () => {
    it("prints the firmware version, PSID and GUIDs", () => {
      const result = run("flint -d /dev/mst/mt4129_pciconf0 q");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Image type:            FS4");
      expect(result.output).toContain("FW Version:            28.39.1002");
      expect(result.output).toContain("FW Release Date:       28.12.2023");
      expect(result.output).toContain("PSID:                  MT_0000000884");
      expect(result.output).toContain(
        "Base GUID:             0002c90300a1b2c0",
      );
      expect(result.output).toContain("Rom Info:");
    });

    it("derives the MAC from the GUID", () => {
      const result = run("flint -d /dev/mst/mt4129_pciconf1 q");

      expect(result.output).toContain("Base MAC:              0002c9a1b2c1");
    });

    it("accepts the MST device id without the /dev/mst/ prefix", () => {
      const result = run("flint -d mt4129_pciconf1 q");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("FW Version:            28.39.1002");
    });

    it("queries a BlueField DPU with its own PSID", () => {
      const result = run("flint -d /dev/mst/mt41692_pciconf0 q");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("FW Version:            32.39.1002");
      expect(result.output).toContain("PSID:                  MT_0000000965");
    });

    it("runs under its mstflint name too", () => {
      const result = run("mstflint -d /dev/mst/mt4129_pciconf0 q");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("FW Version:            28.39.1002");
    });
  });

  describe("querying a switch over the fabric", () => {
    it("reads a switch addressed by LID", () => {
      const result = run("flint -d lid-20 q");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("FW Version:            31.2012.1024");
      expect(result.output).toContain("PSID:                  MT_0000000838");
      expect(result.output).toContain("Board Name:            MQM9700-NS2F_Ax");
      expect(result.output).toContain("Base GUID:");
    });

    it("omits the rows an InfiniBand-only switch image has no room for", () => {
      const result = run("flint -d lid-10 q");

      expect(result.output).not.toContain("Base MAC");
      expect(result.output).not.toContain("Rom Info");
    });

    it("reports a LID that answers to nothing and lists the ones that do", () => {
      const result = run("flint -d lid-3 q");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("Cannot open device lid-3");
      expect(result.output).toContain("10-13");
      expect(result.output).toContain("ibswitches");
    });

    it("verifies the image on a switch", () => {
      const result = run("flint -d lid-20 v");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("verification succeeded");
    });
  });

  describe("querying an image file", () => {
    it("reads the version out of the image name", () => {
      const result = run("flint -i fw-ConnectX7-rel-28_39_1002.bin q");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("FW Version:            28.39.1002");
      expect(result.output).toContain("PSID:                  MT_0000000884");
      // An image has no device behind it, so there are no burned-in GUIDs.
      expect(result.output).not.toContain("Base GUID");
    });

    it("fails on an image name it cannot open", () => {
      const result = run("flint -i not-a-firmware-image.bin q");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("Cannot open image file");
    });
  });

  describe("guard rails", () => {
    it("declines to burn flash and points at the tools that practise it", () => {
      const result = run("flint -d /dev/mst/mt4129_pciconf0 -y b");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("not simulated");
      expect(result.output).toContain("mlxfwmanager");
    });

    it("asks for a target when given neither -d nor -i", () => {
      const result = run("flint q");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("specify a device");
      expect(result.output).toContain("/dev/mst/mt4129_pciconf0");
      expect(result.output).toContain("In band, by LID");
    });

    it("asks for a command when given only a device", () => {
      const result = run("flint -d /dev/mst/mt4129_pciconf0");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("No command given");
    });

    it("rejects a command it does not implement", () => {
      const result = run("flint -d /dev/mst/mt4129_pciconf0 dc");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("Unknown command: dc");
    });

    it("reports a device that is not on this host", () => {
      const result = run("flint -d /dev/mst/mt9999_pciconf9 q");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("No such device");
    });
  });

  describe("help and version", () => {
    it("documents in-band addressing and the mlxconfig distinction", () => {
      const result = run("flint --help");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("lid-<LID>");
      expect(result.output).toContain("mlxconfig");
    });

    it("prints the MFT version", () => {
      const result = run("flint --version");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("mft 4.37.0");
    });
  });
});
