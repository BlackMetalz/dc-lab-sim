import { describe, it, expect, beforeEach, vi } from "vitest";
import { NvidiaSmiSimulator } from "../nvidiaSmiSimulator";
import { parse } from "@/utils/commandParser";
import type { CommandContext } from "@/types/commands";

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
    })),
  },
}));

describe("nvidia-smi CSV query options", () => {
  let simulator: NvidiaSmiSimulator;
  let context: CommandContext;

  beforeEach(() => {
    simulator = new NvidiaSmiSimulator();
    context = {
      currentNode: "dgx-00",
      currentPath: "/root",
      environment: {},
      history: [],
    } as unknown as CommandContext;
  });

  const run = (cmd: string) => simulator.execute(parse(cmd), context);

  describe("--format validation", () => {
    it("rejects --format=json instead of printing CSV", () => {
      const result = run(
        "nvidia-smi --query-gpu=index,name,uuid --format=json",
      );

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("Invalid combination of input arguments");
      expect(result.output).not.toContain("GPU-12345678");
    });

    it("rejects any --format value that is not csv", () => {
      for (const value of ["xml", "CSV2", "csv,xml", "noheader", "yaml"]) {
        const result = run(`nvidia-smi --query-gpu=index --format=${value}`);
        expect(result.exitCode, value).not.toBe(0);
      }
    });

    it("rejects a query with no --format at all", () => {
      expect(run("nvidia-smi --query-gpu=name").exitCode).not.toBe(0);
      expect(run("nvidia-smi --query-gpu=name --format").exitCode).not.toBe(0);
    });

    it("accepts csv with noheader and nounits in any order", () => {
      for (const value of [
        "csv",
        "csv,noheader",
        "csv,nounits",
        "csv,noheader,nounits",
        "nounits,csv",
        "CSV,NoHeader",
      ]) {
        const result = run(`nvidia-smi --query-gpu=index --format=${value}`);
        expect(result.exitCode, value).toBe(0);
      }
    });
  });

  describe("--query-gpu CSV output", () => {
    it("echoes the requested field names as the header", () => {
      const result = run(
        "nvidia-smi --query-gpu=index,name,temperature.gpu --format=csv",
      );

      expect(result.exitCode).toBe(0);
      expect(result.output.split("\n")[0]).toBe("index, name, temperature.gpu");
    });

    it("annotates numeric headers with their unit and repeats it on values", () => {
      const result = run(
        "nvidia-smi --query-gpu=memory.total,utilization.gpu,power.draw,clocks.current.sm --format=csv -i 0",
      );

      const [header, row] = result.output.split("\n");
      expect(header).toBe(
        "memory.total [MiB], utilization.gpu [%], power.draw [W], clocks.current.sm [MHz]",
      );
      expect(row).toBe("81920 MiB, 0 %, 250.00 W, 1980 MHz");
    });

    it("omits the header for noheader", () => {
      const result = run(
        "nvidia-smi --query-gpu=index,name --format=csv,noheader",
      );

      expect(result.output).not.toContain("index, name");
      expect(result.output.split("\n")[0]).toContain("NVIDIA H100");
    });

    it("strips units from values but keeps them in the header for nounits", () => {
      const result = run(
        "nvidia-smi --query-gpu=memory.total,memory.used,memory.free --format=csv,nounits -i 1",
      );

      const [header, row] = result.output.split("\n");
      expect(header).toBe(
        "memory.total [MiB], memory.used [MiB], memory.free [MiB]",
      );
      expect(row).toBe("81920, 40960, 40960");
    });

    it("prints one row per GPU and honours -i", () => {
      const all = run("nvidia-smi --query-gpu=index --format=csv,noheader");
      expect(all.output.trim().split("\n")).toEqual(["0", "1"]);

      const one = run(
        "nvidia-smi --query-gpu=index --format=csv,noheader -i 1",
      );
      expect(one.output.trim().split("\n")).toEqual(["1"]);
    });

    it("keeps count at the number of GPUs in the system when -i is used", () => {
      const result = run(
        "nvidia-smi --query-gpu=count --format=csv,noheader -i 0",
      );

      expect(result.output.trim()).toBe("2");
    });

    it("prints the hardware installation record fields", () => {
      const result = run(
        "nvidia-smi --query-gpu=serial,board_part_number,pci.bus_id --format=csv",
      );

      expect(result.exitCode).toBe(0);
      const [header, firstRow] = result.output.trim().split("\n");
      expect(header).toBe("serial, board_part_number, pci.bus_id");
      // One row per GPU, each carrying the board it was installed as.
      expect(firstRow).toMatch(/^[^,]+, 692-[\dA-Z]+-\d+-\d+, 0000:/);
    });

    it("reports a board id derived from the PCI bus", () => {
      const result = run(
        "nvidia-smi --query-gpu=board_id --format=csv,noheader -i 0",
      );

      expect(result.exitCode).toBe(0);
      expect(result.output.trim()).toMatch(/^0x[0-9a-f]{2}00$/);
    });

    it("rejects an unknown field by name", () => {
      const result = run("nvidia-smi --query-gpu=bogus_field --format=csv");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain(
        'Field "bogus_field" is not a valid field to query.',
      );
    });

    it("keeps the exam distractor fields invalid", () => {
      for (const field of [
        "throttle.status",
        "memory.ecc",
        "retired_pages.count",
      ]) {
        expect(
          run(`nvidia-smi --query-gpu=${field} --format=csv`).exitCode,
          field,
        ).not.toBe(0);
      }
    });

    it("resolves every field it advertises to a real value", () => {
      // Guards the old split between the validator whitelist and the value
      // lookup, which advertised fields that then printed [Not Supported].
      const help = run("nvidia-smi --help-query-gpu").output;
      const fields = [...help.matchAll(/^"([^"]+)"/gm)].map((m) => m[1]);

      expect(fields.length).toBeGreaterThan(80);
      for (const field of fields) {
        const result = run(
          `nvidia-smi --query-gpu=${field} --format=csv,noheader -i 0`,
        );
        expect(result.exitCode, field).toBe(0);
        expect(result.output, field).not.toContain("[Not Supported]");
        expect(result.output.trim(), field).not.toBe("");
      }
    });

    it("supports the pcie.link fields the scenario data uses", () => {
      const result = run(
        "nvidia-smi --query-gpu=pcie.link.gen.current,pcie.link.width.current --format=csv,noheader -i 0",
      );

      expect(result.exitCode).toBe(0);
      expect(result.output.trim()).toBe("4, 16");
    });

    it("reports clock throttle reasons consistently with -q -d PERFORMANCE", () => {
      // GPU 1 runs at 75% utilization, so it is not idle.
      const result = run(
        "nvidia-smi --query-gpu=clocks_throttle_reasons.active,clocks_throttle_reasons.gpu_idle --format=csv,noheader -i 1",
      );

      expect(result.output.trim()).toBe("0x0000000000000000, Not Active");

      // GPU 0 is idle at 0% utilization.
      const idle = run(
        "nvidia-smi --query-gpu=clocks_throttle_reasons.gpu_idle --format=csv,noheader -i 0",
      );
      expect(idle.output.trim()).toBe("Active");
    });

    it("accepts the driver 580 clocks_event_reasons spelling", () => {
      const result = run(
        "nvidia-smi --query-gpu=clocks_event_reasons.active --format=csv,noheader -i 0",
      );

      expect(result.exitCode).toBe(0);
      expect(result.output.trim()).toBe("0x0000000000000001");
    });
  });

  describe("other query options", () => {
    it("--query-compute-apps prints its own header, not the GPU table", () => {
      const result = run(
        "nvidia-smi --query-compute-apps=pid,process_name,used_memory --format=csv",
      );

      expect(result.exitCode).toBe(0);
      expect(result.output.trim()).toBe("pid, process_name, used_memory [MiB]");
      expect(result.output).not.toContain("NVIDIA-SMI");
    });

    it("--query-compute-apps enforces the same --format contract", () => {
      expect(
        run("nvidia-smi --query-compute-apps=pid --format=json").exitCode,
      ).not.toBe(0);
      expect(run("nvidia-smi --query-compute-apps=pid").exitCode).not.toBe(0);
    });

    it("--query-remapped-rows reports the row remapper record", () => {
      const result = run(
        "nvidia-smi --query-remapped-rows=remapped_rows.uncorrectable,remapped_rows.pending --format=csv -i 1",
      );

      expect(result.exitCode).toBe(0);
      expect(result.output.split("\n")[0]).toBe(
        "remapped_rows.uncorrectable, remapped_rows.pending",
      );
      expect(result.output.split("\n")[1]).toBe("0, No");
    });

    it("--query-remapped-rows with no field list reports every field", () => {
      const result = run("nvidia-smi --query-remapped-rows --format=csv -i 0");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("remapped_rows.correctable");
      expect(result.output).toContain("remapped_rows.failure");
    });

    it("says so for query options it does not implement", () => {
      for (const option of [
        "--query-supported-clocks=gr",
        "--query-accounted-apps=pid",
        "--query-retired-pages=gpu_uuid",
      ]) {
        const result = run(`nvidia-smi ${option} --format=csv`);
        expect(result.exitCode, option).not.toBe(0);
        expect(result.output, option).toContain("not implemented");
        expect(result.output, option).not.toContain("NVIDIA-SMI");
      }
    });

    it("rejects two query options at once", () => {
      const result = run(
        "nvidia-smi --query-gpu=index --query-compute-apps=pid --format=csv",
      );

      expect(result.exitCode).not.toBe(0);
    });
  });

  describe("--help-query-gpu", () => {
    it("lists the queryable fields with descriptions", () => {
      const result = run("nvidia-smi --help-query-gpu");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain(
        'List of valid properties to query for the switch "--query-gpu"',
      );
      expect(result.output).toContain('"memory.total"');
      expect(result.output).toContain('"uuid"');
      expect(result.output).toContain('Alias for "uuid"');
      expect(result.output).toContain("--format=csv");
    });
  });
});
