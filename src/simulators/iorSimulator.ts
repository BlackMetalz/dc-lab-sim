/**
 * ior - Interleaved Or Random, the MPI parallel filesystem benchmark
 *
 * IOR is what a shared filesystem is accepted with: every rank writes and
 * reads at once, and the aggregate bandwidth is the number that matters.
 *
 * Modelled on the IOR documentation:
 *   https://ior.readthedocs.io/en/latest/userDoc/options.html
 *   https://ior.readthedocs.io/en/latest/userDoc/tutorial.html
 *
 * The options that decide what is actually measured, and that the simulator
 * therefore models rather than merely accepts:
 *  - -F (filePerProc) gives every rank its own file. That avoids shared-file
 *    locking, so it measures the filesystem rather than the lock manager; a
 *    shared-file run is a different, usually slower, pattern.
 *  - -b (blockSize) is the contiguous bytes each rank writes.
 *  - -t (transferSize) is the size of one I/O call. Small transfers cost
 *    bandwidth because each one is a round trip.
 */
import type {
  CommandResult,
  CommandContext,
  ParsedCommand,
  SimulatorMetadata,
} from "@/types/commands";
import { BaseSimulator } from "./BaseSimulator";

const IOR_VERSION = "4.0.0";

/** APIs the real tool accepts for -a. */
const IOR_APIS = [
  "POSIX",
  "MPIIO",
  "HDF5",
  "HDFS",
  "S3",
  "S3_EMC",
  "NCMPI",
  "IME",
  "MMAP",
  "RADOS",
];

/** Documented defaults. */
const DEFAULT_BLOCK_SIZE = 1048576;
const DEFAULT_TRANSFER_SIZE = 262144;

interface IorConfig {
  api: string;
  blockSize: number;
  transferSize: number;
  segmentCount: number;
  repetitions: number;
  tasks: number;
  filePerProc: boolean;
  testFile: string;
  fsync: boolean;
  keepFile: boolean;
  randomOffset: boolean;
  write: boolean;
  read: boolean;
}

export class IorSimulator extends BaseSimulator {
  getMetadata(): SimulatorMetadata {
    return {
      name: "ior",
      version: IOR_VERSION,
      description: "Parallel filesystem I/O benchmark",
      commands: [
        {
          name: "ior",
          description:
            "Measure aggregate filesystem bandwidth from every MPI rank at once",
          usage: "ior [-a API] [-b blockSize] [-t transferSize] [-F] -o FILE",
          examples: [
            "ior -a POSIX -F -b 4g -t 1m -o /mnt/pfs/ior.test",
            "ior -a POSIX -b 16m -t 1m -s 16 -o /mnt/pfs/ior.test",
            "ior -w -r -F -b 1g -t 4m -i 3 -o /mnt/pfs/ior.test",
          ],
        },
      ],
    };
  }

  execute(parsed: ParsedCommand, context: CommandContext): CommandResult {
    if (this.hasAnyFlag(parsed, ["h", "help"])) {
      return this.createSuccess(this.formatHelp());
    }

    const config = this.parseConfig(parsed);
    if ("error" in config) {
      return this.createError(config.error);
    }

    return this.createSuccess(this.formatRun(config.value, parsed, context));
  }

  /** IOR sizes accept k/m/g suffixes, case-insensitively. */
  private parseSize(value: string): number | null {
    const match = value.trim().match(/^(\d+(?:\.\d+)?)\s*([kmgt]?)b?$/i);
    if (!match) return null;

    const scale: Record<string, number> = {
      "": 1,
      k: 1024,
      m: 1024 ** 2,
      g: 1024 ** 3,
      t: 1024 ** 4,
    };
    return Number(match[1]) * scale[match[2].toLowerCase()];
  }

  private parseConfig(
    parsed: ParsedCommand,
  ): { value: IorConfig } | { error: string } {
    const api = (this.getFlagString(parsed, ["a"]) || "POSIX").toUpperCase();
    if (!IOR_APIS.includes(api)) {
      return {
        error:
          `ior: "${api}" is not a supported API.\n` +
          `Supported: ${IOR_APIS.join(", ")}.`,
      };
    }

    const sizeFlag = (
      flag: string,
      fallback: number,
    ): number | { error: string } => {
      const raw = this.getFlagString(parsed, [flag]);
      if (!raw) return fallback;
      const size = this.parseSize(raw);
      if (size === null || size <= 0) {
        return {
          error: `ior: "${raw}" is not a valid size for -${flag}. Use bytes or a k/m/g suffix, for example 4g.`,
        };
      }
      return size;
    };

    const blockSize = sizeFlag("b", DEFAULT_BLOCK_SIZE);
    if (typeof blockSize === "object") return blockSize;
    const transferSize = sizeFlag("t", DEFAULT_TRANSFER_SIZE);
    if (typeof transferSize === "object") return transferSize;

    if (transferSize > blockSize) {
      return {
        error:
          `ior: transfer size (${this.humanSize(transferSize)}) is larger than block size ` +
          `(${this.humanSize(blockSize)}). Each block is written in whole transfers, so -t must not exceed -b.`,
      };
    }

    const testFile = this.getFlagString(parsed, ["o"]);
    if (!testFile) {
      return {
        error:
          "ior: no test file given.\nUse -o to name the file, for example -o /mnt/pfs/ior.test.",
      };
    }

    const write = this.hasAnyFlag(parsed, ["w"]);
    const read = this.hasAnyFlag(parsed, ["r"]);

    return {
      value: {
        api,
        blockSize,
        transferSize,
        segmentCount: this.getFlagNumber(parsed, ["s"], 1),
        repetitions: this.getFlagNumber(parsed, ["i"], 1),
        tasks: this.getFlagNumber(parsed, ["N"], 8),
        filePerProc: this.hasAnyFlag(parsed, ["F"]),
        testFile,
        fsync: this.hasAnyFlag(parsed, ["e"]),
        keepFile: this.hasAnyFlag(parsed, ["k"]),
        randomOffset: this.hasAnyFlag(parsed, ["z"]),
        // With neither -w nor -r, IOR runs both phases.
        write: write || !read,
        read: read || !write,
      },
    };
  }

  private humanSize(bytes: number): string {
    if (bytes >= 1024 ** 3) return `${bytes / 1024 ** 3} GiB`;
    if (bytes >= 1024 ** 2) return `${bytes / 1024 ** 2} MiB`;
    if (bytes >= 1024) return `${bytes / 1024} KiB`;
    return `${bytes} bytes`;
  }

  /**
   * Bandwidth model. A file-per-process run avoids shared-file locking, and
   * small transfers lose bandwidth to per-call overhead; both are the effects
   * the benchmark is run to expose.
   */
  private bandwidth(config: IorConfig, read: boolean): number {
    const perRankPeak = read ? 3200 : 2600; // MiB/s on a tuned parallel FS
    const sharedFilePenalty = config.filePerProc ? 1 : 0.55;

    // A 1 MiB transfer is the knee; below it each call costs more than it
    // moves, above it there is little left to gain.
    const transferMiB = config.transferSize / 1024 ** 2;
    const transferFactor = Math.min(1, 0.35 + 0.65 * Math.min(1, transferMiB));

    const randomPenalty = config.randomOffset ? 0.4 : 1;
    const fsyncPenalty = !read && config.fsync ? 0.9 : 1;

    return (
      perRankPeak *
      config.tasks *
      sharedFilePenalty *
      transferFactor *
      randomPenalty *
      fsyncPenalty
    );
  }

  private formatRun(
    config: IorConfig,
    parsed: ParsedCommand,
    context: CommandContext,
  ): string {
    const aggregateBytes =
      config.blockSize * config.segmentCount * config.tasks;
    const aggregateMiB = aggregateBytes / 1024 ** 2;

    const writeBw = this.bandwidth(config, false);
    const readBw = this.bandwidth(config, true);
    const writeTime = aggregateMiB / writeBw;
    const readTime = aggregateMiB / readBw;

    const started = new Date();
    const stamp = (d: Date) => d.toUTCString().replace("GMT", "").trim();
    const node = context.currentNode || "dgx-00";

    let out = `IOR-${IOR_VERSION}: MPI Coordinated Test of Parallel I/O\n`;
    out += `Began               : ${stamp(started)}\n`;
    out += `Command line        : ${parsed.raw}\n`;
    out += `Machine             : Linux ${node}\n`;
    out += `TestID              : 0\n`;
    out += `StartTime           : ${stamp(started)}\n`;
    out += `Path                : ${config.testFile}\n`;
    out += `FS                  : 1000.0 TiB   Used FS: 12.3%   Inodes: 1000.0 Mi   Used Inodes: 0.1%\n\n`;

    out += `Options:\n`;
    out += `api                 : ${config.api}\n`;
    out += `apiVersion          : \n`;
    out += `test filename       : ${config.testFile}\n`;
    out += `access              : ${config.filePerProc ? "file-per-process" : "single-shared-file"}\n`;
    out += `type                : independent\n`;
    out += `segments            : ${config.segmentCount}\n`;
    out += `ordering in a file  : ${config.randomOffset ? "random offsets" : "sequential"}\n`;
    out += `ordering inter file : no tasks offsets\n`;
    out += `tasks               : ${config.tasks}\n`;
    out += `clients per node    : ${config.tasks}\n`;
    out += `repetitions         : ${config.repetitions}\n`;
    out += `xfersize            : ${this.humanSize(config.transferSize)}\n`;
    out += `blocksize           : ${this.humanSize(config.blockSize)}\n`;
    out += `aggregate filesize  : ${this.humanSize(aggregateBytes)}\n\n`;

    out += `Results:\n\n`;
    out += `access bw(MiB/s) block(KiB) xfer(KiB) open(s)  wr/rd(s) close(s) total(s) iter\n`;
    out += `------ --------- ---------- --------- -------- -------- -------- -------- ----\n`;

    const blockKiB = (config.blockSize / 1024).toFixed(0);
    const xferKiB = (config.transferSize / 1024).toFixed(2);
    const row = (
      access: string,
      bw: number,
      time: number,
      iter: number,
    ): string =>
      `${access.padEnd(6)} ${bw.toFixed(2).padEnd(9)} ${blockKiB.padEnd(10)} ` +
      `${xferKiB.padEnd(9)} ${(0.004).toFixed(6).padEnd(8)} ` +
      `${time.toFixed(2).padEnd(8)} ${(0.002).toFixed(6).padEnd(8)} ` +
      `${time.toFixed(2).padEnd(8)} ${iter}\n`;

    for (let iter = 0; iter < config.repetitions; iter += 1) {
      if (config.write) out += row("write", writeBw, writeTime, iter);
      if (config.read) out += row("read", readBw, readTime, iter);
      if (!config.keepFile) {
        out += `remove -         -          -         -        -        -        0.002100 ${iter}\n`;
      }
    }

    out += `\n`;
    if (config.write) {
      out += `Max Write: ${writeBw.toFixed(2)} MiB/sec (${(writeBw * 1.048576).toFixed(2)} MB/sec)\n`;
    }
    if (config.read) {
      out += `Max Read:  ${readBw.toFixed(2)} MiB/sec (${(readBw * 1.048576).toFixed(2)} MB/sec)\n`;
    }

    out += `\nSummary of all tests:\n`;
    out += `Operation   Max(MiB)   Min(MiB)  Mean(MiB)     StdDev    Mean(s) Test# #Tasks tPN reps fPP reord reordoff reordrand seed segcnt   blksiz    xsize aggs(MiB)   API RefNum\n`;
    const summary = (op: string, bw: number, time: number) =>
      `${op.padEnd(11)} ${bw.toFixed(2).padStart(9)} ${bw.toFixed(2).padStart(10)} ` +
      `${bw.toFixed(2).padStart(10)} ${(0).toFixed(2).padStart(10)} ` +
      `${time.toFixed(5).padStart(10)} ${String(0).padStart(5)} ` +
      `${String(config.tasks).padStart(6)} ${String(config.tasks).padStart(3)} ` +
      `${String(config.repetitions).padStart(4)} ${config.filePerProc ? 1 : 0} ` +
      `    0        1         0    0 ${String(config.segmentCount).padStart(6)} ` +
      `${config.blockSize} ${config.transferSize} ${aggregateMiB.toFixed(1)} ` +
      `${config.api} 0\n`;
    if (config.write) out += summary("write", writeBw, writeTime);
    if (config.read) out += summary("read", readBw, readTime);

    out += `Finished            : ${stamp(new Date(started.getTime() + (writeTime + readTime) * 1000))}\n`;

    if (!config.filePerProc) {
      out += `\n\x1b[33mNote: this is a single-shared-file run. Every rank contends for the\n`;
      out += `same file, so the number above is below what the filesystem can do.\n`;
      out += `Add -F to give each rank its own file when measuring the filesystem.\x1b[0m\n`;
    }

    return out;
  }

  private formatHelp(): string {
    let out = `\nior - Interleaved Or Random, parallel filesystem benchmark\n\n`;
    out += `Usage: ior [options] -o <testFile>\n\n`;
    out += `Options:\n`;
    out += `  -a S   API for I/O: ${IOR_APIS.join(", ")} (default POSIX)\n`;
    out += `  -b N   blockSize: contiguous bytes to write per task (e.g. 8, 4k, 2m, 1g)\n`;
    out += `  -t N   transferSize: size of a single I/O call (e.g. 8, 4k, 2m, 1g)\n`;
    out += `  -o S   testFile: full name for test\n`;
    out += `  -F     filePerProc: each task reads and writes its own file\n`;
    out += `  -s N   segmentCount: number of segments (default 1)\n`;
    out += `  -i N   repetitions: number of repetitions of test (default 1)\n`;
    out += `  -N N   numTasks: number of tasks that should participate\n`;
    out += `  -w     writeFile: write the file\n`;
    out += `  -r     readFile: read an existing file\n`;
    out += `  -e     fsync: perform fsync upon POSIX write close\n`;
    out += `  -k     keepFile: do not remove the test file on exit\n`;
    out += `  -z     randomOffset: access random, not sequential, offsets\n`;
    out += `  -h     showHelp: display options and help\n\n`;
    out += `Example:\n`;
    out += `  ior -a POSIX -F -b 4g -t 1m -o /mnt/pfs/ior.test\n`;
    return out;
  }
}
