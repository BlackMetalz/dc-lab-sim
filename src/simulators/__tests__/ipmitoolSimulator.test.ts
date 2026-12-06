import { describe, it, expect, beforeEach, vi } from "vitest";
import { IpmitoolSimulator } from "../ipmitoolSimulator";
import { parse } from "@/utils/commandParser";
import type {
  CommandContext,
  CommandResult,
  CommandStream,
} from "@/types/commands";
import { useSimulationStore } from "@/store/simulationStore";

// Mock the store
vi.mock("@/store/simulationStore");

describe("IpmitoolSimulator", () => {
  let simulator: IpmitoolSimulator;
  let context: CommandContext;

  beforeEach(() => {
    simulator = new IpmitoolSimulator();
    context = {
      currentNode: "dgx-00",
      currentPath: "/root",
      environment: {},
      history: [],
    };

    // Setup default mock with BMC data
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
            ],
            hcas: [],
            bmc: {
              powerState: "On",
              sensors: [
                {
                  name: "CPU Temp",
                  type: "Temperature",
                  reading: 45,
                  unit: "degrees C",
                  status: "ok",
                  lowerCritical: 0,
                  lowerNonCritical: 10,
                  upperNonCritical: 80,
                  upperCritical: 95,
                },
                {
                  name: "Fan1",
                  type: "Fan",
                  reading: 5000,
                  unit: "RPM",
                  status: "ok",
                  lowerCritical: 1000,
                  lowerNonCritical: 2000,
                  upperNonCritical: 10000,
                  upperCritical: 12000,
                },
              ],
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

  describe("Basic Commands", () => {
    it("should show help with --help", () => {
      const parsed = parse("ipmitool --help");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("ipmitool");
      expect(result.output).toContain("sensor");
    });

    it("should show version with --version", () => {
      const parsed = parse("ipmitool --version");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("ipmitool version");
    });

    it("should handle sensor list command", () => {
      const parsed = parse("ipmitool sensor list");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
    });
  });

  describe("CommandDefinitionRegistry Integration", () => {
    it("should have definition registry initialized after construction", async () => {
      // Await the registry initialization directly
      await simulator["initializeDefinitionRegistry"]();
      expect(simulator["definitionRegistry"]).not.toBeNull();
    });

    it("should validate flags using registry", () => {
      const parsed = parse("ipmitool sensor list");
      const result = simulator.execute(parsed, context);

      // Valid command should succeed
      expect(result.exitCode).toBe(0);
    });
  });

  describe("Help from JSON definitions", () => {
    it("ipmitool help should return registry-based help", async () => {
      await simulator["initializeDefinitionRegistry"]();

      const parsed = parse("ipmitool help");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("ipmitool");
    });
  });

  describe("Power command", () => {
    it("ipmitool power status should return chassis power state", () => {
      const parsed = parse("ipmitool power status");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toBe("Chassis Power is on");
    });

    it("ipmitool power on should return power control message", () => {
      const parsed = parse("ipmitool power on");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toBe("Chassis Power Control: On");
    });

    it("ipmitool power cycle should return power control message", () => {
      const parsed = parse("ipmitool power cycle");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toBe("Chassis Power Control: Cycle");
    });

    it("ipmitool power with no args should default to status", () => {
      const parsed = parse("ipmitool power");
      const result = simulator.execute(parsed, context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toBe("Chassis Power is on");
    });
  });

  // ---------------------------------------------------------------------------
  // chassis power cycle remediation (Task 4)
  // ---------------------------------------------------------------------------
  describe("chassis power cycle remediation", () => {
    /**
     * Build a mock store state with a faulted node (XID 79 = off-bus GPU) and
     * an `updateGPU` spy.  Returns the spy so callers can assert on it.
     */
    function buildFaultedNodeWithSpy(
      nodeOverrides: { slurmState?: string } = {},
    ) {
      const updateGPU = vi.fn();
      const state = {
        cluster: {
          nodes: [
            {
              id: "dgx-00",
              hostname: "dgx-node01",
              systemType: "DGX-H100",
              healthStatus: "Critical",
              slurmState: nodeOverrides.slurmState ?? "idle",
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
                  // XID 79 = off-bus fault, resolved by power-cycle
                  nvlinks: [],
                  healthStatus: "Critical",
                  xidErrors: [
                    {
                      code: 79,
                      timestamp: new Date(),
                      description: "GPU fell off the PCIe bus",
                      severity: "Critical" as const,
                    },
                  ],
                  persistenceMode: true,
                },
              ],
              hcas: [],
              bmc: {
                powerState: "On",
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
        updateGPU,
      };
      vi.mocked(useSimulationStore.getState).mockReturnValue(state as never);
      return { updateGPU };
    }

    it("recovers an off-the-bus GPU on power cycle (chassis subcommand)", () => {
      const { updateGPU } = buildFaultedNodeWithSpy({ slurmState: "idle" });

      const result = simulator.execute(
        parse("ipmitool chassis power cycle"),
        context,
      );

      expect(result.exitCode).toBe(0);
      expect(result.output).toMatch(/Cycle/);
      expect(updateGPU).toHaveBeenCalledWith(
        "dgx-00",
        0,
        expect.objectContaining({ xidErrors: [], healthStatus: "OK" }),
      );
    });

    it("is blocked when the node is allocated (chassis subcommand)", () => {
      const { updateGPU } = buildFaultedNodeWithSpy({ slurmState: "alloc" });

      const result = simulator.execute(
        parse("ipmitool chassis power cycle"),
        context,
      );

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toMatch(/drain/i);
      expect(updateGPU).not.toHaveBeenCalled();
    });

    it("recovers an off-the-bus GPU on power cycle (power shortcut)", () => {
      const { updateGPU } = buildFaultedNodeWithSpy({ slurmState: "idle" });

      const result = simulator.execute(parse("ipmitool power cycle"), context);

      expect(result.exitCode).toBe(0);
      expect(result.output).toMatch(/Cycle/);
      expect(updateGPU).toHaveBeenCalledWith(
        "dgx-00",
        0,
        expect.objectContaining({ xidErrors: [], healthStatus: "OK" }),
      );
    });

    it("is blocked when the node is allocated (power shortcut)", () => {
      const { updateGPU } = buildFaultedNodeWithSpy({ slurmState: "alloc" });

      const result = simulator.execute(parse("ipmitool power cycle"), context);

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toMatch(/drain/i);
      expect(updateGPU).not.toHaveBeenCalled();
    });
  });
  describe("Serial-over-LAN (sol)", () => {
    /** The lanplus form is the only one that carries a SOL payload. */
    const OOB = "ipmitool -I lanplus -H 10.0.0.1 -U admin -P pw";

    beforeEach(async () => {
      // -I lanplus only parses as a flag once the JSON definitions are loaded.
      await simulator["initializeDefinitionRegistry"]();
    });

    const run = (cmd: string, stream?: CommandStream) =>
      simulator.execute(parse(cmd), stream ? { ...context, stream } : context);

    const recorder = () => {
      const written: string[] = [];
      let aborted = false;
      const stream: CommandStream = {
        write: (text: string) => written.push(text),
        get aborted() {
          return aborted;
        },
        sleep: () => Promise.resolve(),
      };
      return { written, stream, abort: () => (aborted = true) };
    };

    /** Replace the mocked cluster with a single node carrying these fields. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mockNode = (overrides: Record<string, any>) => {
      vi.mocked(useSimulationStore.getState).mockReturnValue({
        cluster: {
          nodes: [
            {
              id: "dgx-00",
              hostname: "dgx-00",
              osVersion: "Ubuntu 22.04.3 LTS",
              kernelVersion: "5.15.0-91-generic",
              healthStatus: "OK",
              slurmState: "idle",
              gpus: [],
              hcas: [],
              bmc: {
                ipAddress: "10.0.0.1",
                macAddress: "aa:bb:cc:dd:ee:ff",
                firmwareVersion: "1.2.3",
                manufacturer: "NVIDIA",
                powerState: "On",
                sensors: [],
              },
              ...overrides,
            },
          ],
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any);
    };

    describe("sol info", () => {
      it("reports the SOL payload configuration", () => {
        const result = run("ipmitool sol info");

        expect(result).not.toBeInstanceOf(Promise);
        const output = (result as CommandResult).output;
        expect((result as CommandResult).exitCode).toBe(0);
        // Labels are padded to 32 columns, the way ipmitool prints them.
        expect(output).toContain(
          "Set in progress                 : set-complete",
        );
        expect(output).toContain("Enabled                         : true");
        expect(output).toContain("Character Accumulate Level (ms) : 20");
        expect(output).toContain("Retry Interval (ms)             : 100");
        expect(output).toContain("Payload Channel                 : 1 (0x01)");
        expect(output).toContain("Payload Port                    : 623");
      });

      it("rejects a channel outside the IPMI ranges", () => {
        const result = run("ipmitool sol info 99") as CommandResult;

        expect(result.exitCode).not.toBe(0);
        expect(result.output).toContain("Given Channel number '99'");
        expect(result.output).toContain("<0x0..0xB>, <0xE..0xF>");
      });
    });

    describe("sol activate", () => {
      it("refuses to run over anything but the lanplus interface", async () => {
        const result = await run("ipmitool sol activate");

        expect(result.exitCode).not.toBe(0);
        expect(result.output).toContain(
          "This command is only available over the lanplus interface",
        );
      });

      it("attaches to the console of a healthy node", async () => {
        mockNode({});

        const result = await run(`${OOB} sol activate`);

        expect(result.exitCode).toBe(0);
        expect(result.output).toContain(
          "[SOL Session operational.  Use ~? for help]",
        );
        expect(result.output).toContain("Ubuntu 22.04.3 LTS dgx-00 ttyS1");
        expect(result.output).toContain("dgx-00 login:");
      });

      it("shows the crash on the console when a GPU took the node down", async () => {
        mockNode({
          healthStatus: "Critical",
          gpus: [
            {
              id: 0,
              uuid: "GPU-12345678-1234-1234-1234-123456789012",
              pciAddress: "0000:17:00.0",
              xidErrors: [
                {
                  code: 79,
                  timestamp: new Date(),
                  description: "GPU has fallen off the bus",
                  severity: "Critical",
                },
              ],
            },
          ],
        });

        const result = await run(`${OOB} sol activate`);

        expect(result.output).toContain(
          "NVRM: Xid (PCI:0000:17:00): 79, pid=0, GPU has fallen off the bus",
        );
        expect(result.output).toContain("5.15.0-91-generic");
      });

      it("shows a wedged node's hung-task output", async () => {
        mockNode({ healthStatus: "Critical" });

        const result = await run(`${OOB} sol activate`);

        expect(result.output).toContain("soft lockup");
      });

      it("shows nothing but the banner when the host is powered off", async () => {
        mockNode({
          bmc: { powerState: "Off", ipAddress: "10.0.0.1", sensors: [] },
        });

        const result = await run(`${OOB} sol activate`);

        expect(result.exitCode).toBe(0);
        expect(result.output).toBe(
          "[SOL Session operational.  Use ~? for help]",
        );
      });

      it("refuses a second session while the payload is held", async () => {
        mockNode({});
        await run(`${OOB} sol activate`);

        const result = await run(`${OOB} sol activate`);

        expect(result.exitCode).not.toBe(0);
        expect(result.output).toContain(
          "Info: SOL payload already active on another session",
        );
        expect(result.output).toContain("sol deactivate");
      });

      it("refuses when the SOL payload has been disabled", async () => {
        mockNode({});
        run("ipmitool sol set enabled false");

        const result = await run(`${OOB} sol activate`);

        expect(result.exitCode).not.toBe(0);
        expect(result.output).toBe("Info: SOL payload disabled");
      });

      it("streams the console and warns that the payload is still held", async () => {
        mockNode({});
        const { written, stream, abort } = recorder();

        const result = await run(`${OOB} sol activate`, stream);
        abort();

        expect(result.exitCode).toBe(0);
        const text = written.join("");
        expect(text).toContain("[SOL Session operational.  Use ~? for help]");
        expect(text).toContain("dgx-00 login:");
        expect(text).toContain("sol deactivate");
      });
    });

    describe("sol deactivate", () => {
      it("releases a held payload silently", async () => {
        mockNode({});
        await run(`${OOB} sol activate`);

        const result = run(`${OOB} sol deactivate`) as CommandResult;

        expect(result.exitCode).toBe(0);
        expect(result.output).toBe("");
      });

      it("reports when there is nothing to release", () => {
        // The cluster has to exist for -H to resolve to a BMC on it.
        mockNode({});

        const result = run(`${OOB} sol deactivate`) as CommandResult;

        expect(result.exitCode).not.toBe(0);
        expect(result.output).toBe("Info: SOL payload already de-activated");
      });

      it("lets a new session attach once the payload is released", async () => {
        mockNode({});
        await run(`${OOB} sol activate`);
        run(`${OOB} sol deactivate`);

        const result = await run(`${OOB} sol activate`);

        expect(result.exitCode).toBe(0);
        expect(result.output).toContain("[SOL Session operational.");
      });
    });

    describe("sol set", () => {
      it("applies a parameter silently and reports it in sol info", () => {
        const set = run("ipmitool sol set retry-count 3") as CommandResult;

        expect(set.exitCode).toBe(0);
        expect(set.output).toBe("");
        expect((run("ipmitool sol info") as CommandResult).output).toContain(
          "Retry Count                     : 3",
        );
      });

      it("converts the privilege level to the form sol info reports", () => {
        run("ipmitool sol set privilege-level admin");

        expect((run("ipmitool sol info") as CommandResult).output).toContain(
          "Privilege Level                 : ADMINISTRATOR",
        );
      });

      it("rejects an unknown parameter", () => {
        const result = run("ipmitool sol set bogus 1") as CommandResult;

        expect(result.exitCode).not.toBe(0);
        expect(result.output).toContain("Error: invalid SOL parameter bogus");
      });

      it("rejects a numeric value outside the BMC's range", () => {
        const result = run("ipmitool sol set retry-count 9") as CommandResult;

        expect(result.exitCode).not.toBe(0);
        expect(result.output).toContain(
          "Invalid value 9 for parameter retry-count",
        );
        expect(result.output).toContain("Valid values are 0-7");
      });

      it("rejects an unsupported bit rate", () => {
        const result = run(
          "ipmitool sol set volatile-bit-rate 12",
        ) as CommandResult;

        expect(result.exitCode).not.toBe(0);
        expect(result.output).toContain(
          'Invalid value "12" for parameter "volatile-bit-rate"',
        );
      });

      it("shows the set usage when arguments are missing", () => {
        const result = run("ipmitool sol set enabled") as CommandResult;

        expect(result.exitCode).not.toBe(0);
        expect(result.output).toContain("SOL set parameters and values:");
        expect(result.output).toContain("character-accumulate-level");
      });
    });

    describe("sol payload", () => {
      it("reports payload access for the default user and channel", () => {
        const result = run("ipmitool sol payload status") as CommandResult;

        expect(result.exitCode).toBe(0);
        expect(result.output).toBe("User 1 on channel 14 is enabled");
      });

      it("disables payload access for a user on a channel", () => {
        run("ipmitool sol payload disable 1 2");

        expect(
          (run("ipmitool sol payload status 1 2") as CommandResult).output,
        ).toBe("User 2 on channel 1 is disabled");
      });

      it("rejects a user ID outside the valid range", () => {
        const result = run("ipmitool sol payload status 1 99") as CommandResult;

        expect(result.exitCode).not.toBe(0);
        expect(result.output).toContain("User ID is limited to range <1..63>.");
      });
    });

    describe("sol usage", () => {
      it("lists the SOL commands when none is given", () => {
        const result = run("ipmitool sol") as CommandResult;

        expect(result.exitCode).toBe(0);
        expect(result.output).toContain(
          "SOL Commands: info [<channel number>]",
        );
        expect(result.output).toContain("activate");
        expect(result.output).toContain("deactivate");
      });

      it("fails with the usage on an unknown SOL command", () => {
        const result = run("ipmitool sol bogus") as CommandResult;

        expect(result.exitCode).not.toBe(0);
        expect(result.output).toContain("SOL Commands:");
      });
    });
  });
  describe("Numeric arguments", () => {
    /**
     * The parser routes a bare number to positionalArgs, so a handler that
     * read its arguments out of parsed.subcommands lost the user ID and
     * everything after it.
     */
    beforeEach(async () => {
      await simulator["initializeDefinitionRegistry"]();
    });

    const run = (cmd: string) =>
      simulator.execute(parse(cmd), context) as CommandResult;

    it("sets a BMC user password", () => {
      const result = run("ipmitool user set password 2 s3cret");

      expect(result.exitCode).toBe(0);
      expect(result.output).toBe(
        "Set User Password command successful (user 2)",
      );
    });

    it("sets a BMC user name", () => {
      const result = run("ipmitool user set name 2 admin");

      expect(result.exitCode).toBe(0);
      expect(result.output).toBe("Set User Name command successful (user 2)");
    });

    it("asks for the password inline, since the terminal cannot prompt", () => {
      const result = run("ipmitool user set password 2");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("Missing password");
    });

    it("rejects a user ID the BMC table cannot hold", () => {
      const result = run("ipmitool user set password 99 s3cret");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("User ID is limited to range <1..63>.");
    });

    it("rejects an unknown set action", () => {
      const result = run("ipmitool user set bogus 2 x");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("Missing or invalid action");
    });

    it("sets a user privilege level", () => {
      const result = run("ipmitool user priv 2 4");

      expect(result.exitCode).toBe(0);
      expect(result.output).toBe(
        "Set Privilege Level command successful (user 2)",
      );
    });

    it("rejects an unknown privilege level", () => {
      const result = run("ipmitool user priv 2 9");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("Missing or invalid privilege level");
    });

    it("sets a LAN parameter past the numeric channel", () => {
      const result = run("ipmitool lan set 1 ipaddr 192.168.1.100");

      expect(result.exitCode).toBe(0);
      expect(result.output).toBe(
        'Setting LAN parameter "ipaddr" to "192.168.1.100"',
      );
    });
  });
  describe("No command", () => {
    beforeEach(async () => {
      await simulator["initializeDefinitionRegistry"]();
    });

    it("reports that connection flags alone are not a command", () => {
      const result = simulator.execute(
        parse("ipmitool -I lanplus -H 127.0.0.1 -U admin -P admin"),
        context,
      ) as CommandResult;

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("No command provided!");
      expect(result.output).toContain("sol");
      expect(result.output).toContain("chassis");
    });
  });
});
