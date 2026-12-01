import { describe, it, expect, beforeEach } from "vitest";
import { IorSimulator } from "../iorSimulator";
import { parse } from "@/utils/commandParser";
import type { CommandContext } from "@/types/commands";

describe("IorSimulator", () => {
  let simulator: IorSimulator;
  let context: CommandContext;

  beforeEach(() => {
    simulator = new IorSimulator();
    context = {
      currentNode: "dgx-00",
      currentPath: "/root",
      environment: {},
      history: [],
    } as unknown as CommandContext;
  });

  const run = (cmd: string) => simulator.execute(parse(cmd), context);

  it("runs the documented example", () => {
    const result = run("ior -a POSIX -F -b 4g -t 1m -o /mnt/pfs/ior.test");

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("IOR-4.0.0");
    expect(result.output).toContain("access bw(MiB/s) block(KiB) xfer(KiB)");
    expect(result.output).toContain("Max Write:");
    expect(result.output).toContain("Max Read:");
    expect(result.output).toContain("Summary of all tests:");
  });

  it("reports -b as the block size and -t as the transfer size", () => {
    const result = run("ior -F -b 4g -t 1m -o /mnt/pfs/ior.test");

    expect(result.output).toContain("blocksize           : 4 GiB");
    expect(result.output).toContain("xfersize            : 1 MiB");
    // aggregate = blockSize * segments * tasks
    expect(result.output).toContain("aggregate filesize  : 32 GiB");
  });

  it("-F selects file-per-process and shared-file is the slower default", () => {
    const perProc = run("ior -F -b 1g -t 1m -o /mnt/pfs/f");
    const shared = run("ior -b 1g -t 1m -o /mnt/pfs/f");

    expect(perProc.output).toContain("access              : file-per-process");
    expect(shared.output).toContain("access              : single-shared-file");
    expect(shared.output).toContain("Add -F to give each rank its own file");

    const bw = (output: string) =>
      Number(output.match(/Max Write: ([\d.]+)/)?.[1]);
    expect(bw(perProc.output)).toBeGreaterThan(bw(shared.output));
  });

  it("loses bandwidth to small transfers", () => {
    const big = run("ior -F -b 1g -t 1m -o /mnt/pfs/f");
    const small = run("ior -F -b 1g -t 4k -o /mnt/pfs/f");

    const bw = (output: string) =>
      Number(output.match(/Max Write: ([\d.]+)/)?.[1]);
    expect(bw(small.output)).toBeLessThan(bw(big.output));
  });

  it("accepts k, m and g suffixes in either case", () => {
    for (const size of ["1048576", "1m", "1M", "1024k"]) {
      const result = run(`ior -F -b 4g -t ${size} -o /mnt/pfs/f`);
      expect(result.exitCode, size).toBe(0);
      expect(result.output, size).toContain("xfersize            : 1 MiB");
    }
  });

  it("requires -o", () => {
    const result = run("ior -F -b 1g -t 1m");

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("no test file given");
  });

  it("rejects a transfer larger than the block", () => {
    const result = run("ior -F -b 1m -t 4m -o /mnt/pfs/f");

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("larger than block size");
  });

  it("rejects an API it does not support", () => {
    const result = run("ior -a NFS -b 1g -t 1m -o /mnt/pfs/f");

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("is not a supported API");
    expect(result.output).toContain("POSIX");
  });

  it("rejects a size it cannot parse", () => {
    const result = run("ior -F -b big -t 1m -o /mnt/pfs/f");

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("is not a valid size");
  });

  it("runs both phases by default and one phase when asked", () => {
    expect(run("ior -F -b 1g -t 1m -o /f").output).toContain("Max Write:");
    expect(run("ior -F -b 1g -t 1m -o /f").output).toContain("Max Read:");

    const writeOnly = run("ior -w -F -b 1g -t 1m -o /f");
    expect(writeOnly.output).toContain("Max Write:");
    expect(writeOnly.output).not.toContain("Max Read:");
  });

  it("repeats the result row once per repetition", () => {
    const result = run("ior -F -b 1g -t 1m -i 3 -o /f");

    // Count only the rows of the Results table, not the summary below it.
    const table = result.output.slice(
      result.output.indexOf("Results:"),
      result.output.indexOf("Max Write:"),
    );
    const writes = table.match(/^write /gm) ?? [];
    expect(writes).toHaveLength(3);
  });

  it("keeps the file with -k", () => {
    expect(run("ior -F -b 1g -t 1m -k -o /f").output).not.toContain("remove");
    expect(run("ior -F -b 1g -t 1m -o /f").output).toContain("remove");
  });

  it("documents -F, -b and -t in its help", () => {
    const result = run("ior -h");

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain(
      "-b N   blockSize: contiguous bytes to write per task",
    );
    expect(result.output).toContain(
      "-t N   transferSize: size of a single I/O call",
    );
    expect(result.output).toContain("-F     filePerProc");
  });
});
