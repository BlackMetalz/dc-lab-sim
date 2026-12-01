import { describe, it, expect, beforeEach, vi } from "vitest";
import { DcgmiSimulator } from "../dcgmiSimulator";
import { parse } from "@/utils/commandParser";
import type { CommandContext } from "@/types/commands";
import { useSimulationStore } from "@/store/simulationStore";

// Mock the store
vi.mock("@/store/simulationStore");

describe("dcgmi diag options", () => {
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

  const run = (cmd: string) => simulator.execute(parse(cmd), context);

  describe("--run", () => {
    it("is required", () => {
      const result = run("dcgmi diag");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("--run is required");
    });

    it("accepts the --run long form, not just -r", () => {
      const result = run("dcgmi diag --run 3");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Running level 3 diagnostic");
    });

    it("accepts level 4, which the help text advertises", () => {
      const result = run("dcgmi diag -r 4");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Running level 4 diagnostic");
      // Level 4 adds the extended hardware tests.
      expect(result.output).toContain("Memtest");
      expect(result.output).toContain("Targeted Power");
      expect(result.output).toContain("NVBandwidth");
    });

    it("accepts the documented suite aliases", () => {
      for (const [alias, level] of [
        ["quick", 1],
        ["short", 1],
        ["medium", 2],
        ["long", 3],
        ["xlong", 4],
      ] as const) {
        const result = run(`dcgmi diag -r ${alias}`);
        expect(result.exitCode, alias).toBe(0);
        expect(result.output, alias).toContain(
          `Running level ${level} diagnostic`,
        );
      }
    });

    it("runs production_testing without memtest or pulse_test", () => {
      const result = run("dcgmi diag -r production_testing");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Running production_testing diagnostic");
      expect(result.output).toContain("Targeted Power");
      expect(result.output).not.toContain("Memtest");
      expect(result.output).not.toContain("Pulse Test");
    });

    it("runs an explicit comma separated test list", () => {
      const result = run("dcgmi diag -r pcie,diagnostic");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("PCIe");
      expect(result.output).toContain("Diagnostic");
      // Not part of the requested tests.
      expect(result.output).not.toContain("Memory Bandwidth");
      expect(result.output).not.toContain("Pulse Test");
      // Software checks still run first.
      expect(result.output).toContain("NVML Library");
    });

    it("rejects a level or test name that does not exist", () => {
      const result = run("dcgmi diag -r 5");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain(
        '"5" is not a valid test suite or test name',
      );
      expect(result.output).toContain("production_testing");
    });
  });

  describe("--expectedNumEntities", () => {
    it("fails before testing when the GPU count does not match", () => {
      const result = run("dcgmi diag -r 3 -n 300");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("Expected 300 GPU(s) but found 2");
      expect(result.output).not.toContain("Successfully ran diagnostic");
    });

    it("runs when the count matches, in gpu:N form", () => {
      const result = run("dcgmi diag -r 1 -n gpu:2");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Successfully ran diagnostic");
    });

    it("rejects a value that is not a count", () => {
      const result = run("dcgmi diag -r 1 -n all");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("Use the form gpu:N");
    });
  });

  describe("--timeout and --parameters", () => {
    it("accepts -t as a timeout in seconds", () => {
      const result = run("dcgmi diag -r 3 -t 300");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Successfully ran diagnostic");
    });

    it("accepts a test.parameter=value assignment", () => {
      const result = run('dcgmi diag -r 3 -p "diagnostic.test_duration=300"');

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Successfully ran diagnostic");
    });

    it("requires the test_duration sum to stay below the timeout", () => {
      const result = run(
        'dcgmi diag -r 3 -p "diagnostic.test_duration=300" -t 240',
      );

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("must be less than the --timeout");
    });

    it("allows an explicit test_duration when no timeout is set", () => {
      // --timeout defaults to 0, which means unlimited.
      const result = run('dcgmi diag -r 3 -p "diagnostic.test_duration=300"');

      expect(result.exitCode).toBe(0);
    });

    it("accepts semicolon separated assignments in one argument", () => {
      const result = run(
        'dcgmi diag -r 3 -p "diagnostic.test_duration=30;pcie.test_duration=30" -t 120',
      );

      expect(result.exitCode).toBe(0);
    });

    it("rejects a parameter that names no test", () => {
      const result = run('dcgmi diag -r 3 -p "test_duration=300"');

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("test.parameter");
    });

    it("rejects a parameter for a test that does not exist", () => {
      const result = run('dcgmi diag -r 3 -p "bogus.test_duration=300"');

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain('"bogus" is not a valid test name');
    });

    it("rejects the same parameter twice", () => {
      const result = run(
        'dcgmi diag -r 3 -p "diagnostic.test_duration=30;diagnostic.test_duration=40"',
      );

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("defined more than once");
    });
  });

  describe("target selection and removed options", () => {
    it("rejects --group combined with --entity-id", () => {
      const result = run("dcgmi diag -r 3 -g 0 -i gpu:0");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("Do not combine --group");
    });

    it("accepts a list of entity ids", () => {
      const result = run("dcgmi diag -r 1 -i gpu:0,gpu:1");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Successfully ran diagnostic");
    });

    it("rejects an entity id that is not present", () => {
      const result = run("dcgmi diag -r 1 -i gpu:7");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("GPU 7 not found");
    });

    it("rejects --train, which DCGM removed", () => {
      const result = run("dcgmi diag -r 3 --train");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("Training mode has been removed");
    });

    it("requires --fail-early for --check-interval", () => {
      expect(run("dcgmi diag -r 3 --check-interval 10").output).toContain(
        "--check-interval requires --fail-early",
      );
      expect(
        run("dcgmi diag -r 3 --fail-early --check-interval 10").exitCode,
      ).toBe(0);
    });

    it("rejects --iterations of zero", () => {
      const result = run("dcgmi diag -r 1 --iterations 0");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("greater than zero");
    });
  });

  describe("unknown subcommand flags (registry loaded)", () => {
    // Flag validation needs the JSON definitions, which load asynchronously.
    beforeEach(async () => {
      await vi.waitFor(
        () => {
          expect(simulator["definitionRegistry"]).not.toBeNull();
        },
        { timeout: 5000 },
      );
    });

    it("rejects an option the subcommand does not have", () => {
      const result = run("dcgmi diag -r 3 --bogus");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("unrecognized option");
      expect(result.output).not.toContain("Successfully ran diagnostic");
    });

    it("rejects --mode, which is not a dcgmi option", () => {
      const result = run("dcgmi diag --mode 1");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("unrecognized option");
    });

    it("still accepts every documented diag option", () => {
      for (const cmd of [
        "dcgmi diag -r 1 -j",
        "dcgmi diag -r 1 -v",
        "dcgmi diag -r 1 --iterations 2",
        "dcgmi diag -r 1 --statsonfail",
        "dcgmi diag -r 1 -t 60",
        "dcgmi diag -r 1 -n gpu:2",
      ]) {
        expect(run(cmd).output, cmd).not.toContain("unrecognized option");
      }
    });

    it("leaves other subcommands working", () => {
      expect(run("dcgmi discovery -l").exitCode).toBe(0);
      expect(run("dcgmi health -s a").exitCode).toBe(0);
    });
  });
});
