/**
 * gds_stats - GPUDirect Storage per-process cuFile statistics
 *
 * Ships with CUDA as /usr/local/cuda-x.y/tools/gds_stats. It attaches to one
 * running process and prints the cuFile counters that process has accumulated:
 * throughput and latency, the I/O size histogram, and the per-GPU breakdown
 * that shows how many reads took the POSIX compatibility path instead of the
 * direct GPU path.
 *
 * Modelled on the GDS troubleshooting guide, chapter 16:
 *   https://docs.nvidia.com/gpudirect-storage/troubleshooting-guide/displaying-gds-nvidia-fs-driver-statistics.html
 *
 * What matters when reading this output:
 *  - `posix` counts the I/Os that fell back to the POSIX compatibility path.
 *    A healthy GDS deployment keeps it at zero; anything else means those
 *    reads bounced through system memory and GDS bought nothing.
 *  - `unalign` counts unaligned I/Os, which also cost a bounce buffer.
 *  - The tool reads counters the library only keeps when
 *    profile.cufile_stats in /etc/cufile.json is non-zero, so a process
 *    started with stats disabled reports nothing.
 */
import type {
  CommandResult,
  CommandContext,
  ParsedCommand,
  SimulatorMetadata,
} from "@/types/commands";
import { BaseSimulator } from "./BaseSimulator";
import type { DGXNode, GPU } from "@/types/hardware";

const CUFILE_STATS_VERSION = 4;

/** PID of the simulated training process that owns GPU `index`. */
const GPU_PROCESS_PID_BASE = 10000;

/** Size buckets of the cuFile read/write histogram, in the tool's order. */
const SIZE_BUCKETS = [
  "0-4(KiB)",
  "4-8(KiB)",
  "8-16(KiB)",
  "16-32(KiB)",
  "32-64(KiB)",
  "64-128(KiB)",
  "128-256(KiB)",
  "256-512(KiB)",
  "512-1024(KiB)",
  "1024-2048(KiB)",
  "2048-4096(KiB)",
  "4096-8192(KiB)",
  "8192-16384(KiB)",
  "16384-32768(KiB)",
  "32768-65536(KiB)",
  "65536-...(KiB)",
];

interface CuFileProcess {
  pid: number;
  command: string;
  /** GPUs this process has cuFile activity on. */
  gpus: GPU[];
}

export class GdsStatsSimulator extends BaseSimulator {
  getMetadata(): SimulatorMetadata {
    return {
      name: "gds_stats",
      version: "1.9.1",
      description: "GPUDirect Storage per-process cuFile statistics",
      commands: [
        {
          name: "gds_stats",
          description:
            "Print the cuFile counters of a running process, including the POSIX compatibility-path counters",
          usage: "gds_stats -p <pid> [-l <level>]",
          examples: [
            "gds_stats -p 10000",
            "gds_stats -p 10000 -l 3",
            "gds_stats -p 10000 -l 1",
          ],
        },
      ],
    };
  }

  execute(parsed: ParsedCommand, context: CommandContext): CommandResult {
    if (this.hasAnyFlag(parsed, ["h", "help"])) {
      return this.createSuccess(this.formatHelp());
    }

    if (this.hasAnyFlag(parsed, ["v", "version"])) {
      return this.createSuccess(
        `gds_stats version ${this.getMetadata().version}\n`,
      );
    }

    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    const pidValue = this.getFlagString(parsed, ["p", "pid"]);
    if (!pidValue) {
      return this.createError(this.formatUsage());
    }

    if (!/^\d+$/.test(pidValue)) {
      return this.createError(
        `gds_stats: "${pidValue}" is not a valid process id.\n` +
          this.formatUsage(),
      );
    }

    const level = this.parseLevel(parsed);
    if ("error" in level) {
      return this.createError(level.error);
    }

    const pid = Number(pidValue);
    const process = this.findCuFileProcess(node, pid);
    if (!process) {
      return this.createError(this.formatNoProcessError(node, pid));
    }

    return this.createSuccess(this.formatStats(process, level.value));
  }

  private getNode(context: CommandContext): DGXNode | undefined {
    return this.resolveNode(context);
  }

  /**
   * The guide only ever shows -l 3. Levels below it drop sections, matching
   * the profile.cufile_stats setting the library reads them from: 1 is the
   * summary, 2 adds the per-GPU breakdown, 3 adds the per-size histogram and
   * the buffer/RDMA pools.
   */
  private parseLevel(
    parsed: ParsedCommand,
  ): { value: number } | { error: string } {
    const raw = this.getFlagString(parsed, ["l", "level"]);
    if (!raw) return { value: 3 };

    if (!/^[123]$/.test(raw)) {
      return {
        error:
          `gds_stats: "${raw}" is not a valid stats level.\n` +
          `Levels are 1 (summary), 2 (adds per-GPU stats) and 3 (adds the size histogram and pools).`,
      };
    }

    return { value: Number(raw) };
  }

  /**
   * cuFile counters only exist for a process that opened files through the
   * library. In this cluster that is the training process on a busy GPU, the
   * same one `ps aux` lists as python3 train.py.
   */
  private findCuFileProcess(
    node: DGXNode,
    pid: number,
  ): CuFileProcess | undefined {
    const index = pid - GPU_PROCESS_PID_BASE;
    const gpu = node.gpus.find((g) => g.id === index);
    if (!gpu || gpu.utilization <= 10) return undefined;

    return {
      pid,
      command: `python3 train.py --gpus ${index}`,
      gpus: [gpu],
    };
  }

  private formatNoProcessError(node: DGXNode, pid: number): string {
    const candidates = node.gpus
      .filter((gpu) => gpu.utilization > 10)
      .map((gpu) => GPU_PROCESS_PID_BASE + gpu.id);

    let output = `gds_stats: no cuFile statistics for pid ${pid}.\n`;
    output +=
      "The process is not running, or it never opened a file through cuFile.\n";

    if (candidates.length > 0) {
      output += `\nProcesses on this node using cuFile: ${candidates.join(", ")}\n`;
      output += `Use 'ps aux' to see what each pid is running.\n`;
    } else {
      output +=
        "\nNo process on this node is currently driving GPU I/O. Start a workload first.\n";
    }

    return output;
  }

  /**
   * Counters are derived from the GPU's own utilization and memory use so that
   * gds_stats, nvidia-smi and ps describe the same workload.
   */
  private formatStats(process: CuFileProcess, level: number): string {
    const gpu = process.gpus[0];
    const readMiB = Math.round(gpu.memoryUsed * 1.5);
    const reads = Math.max(1, Math.round(readMiB / 8));
    const bandwidth = (gpu.utilization / 100) * 6.4;
    const latency = Math.round(900 + (100 - gpu.utilization) * 12);
    const writeMiB = Math.round(readMiB * 0.1);
    const writes = Math.max(1, Math.round(writeMiB / 8));

    let output = `cuFile STATS VERSION : ${CUFILE_STATS_VERSION}\n`;
    output += "GLOBAL STATS:\n";
    output += `Total Files: 1\n`;
    output += `Total Read Errors : 0\n`;
    output += `Total Read Size (MiB): ${readMiB}\n`;
    output += `Read BandWidth (GiB/s): ${bandwidth.toFixed(6)}\n`;
    output += `Avg Read Latency (us): ${latency}\n`;
    output += `Total Write Errors : 0\n`;
    output += `Total Write Size (MiB): ${writeMiB}\n`;
    output += `Write BandWidth (GiB/s): ${(bandwidth * 0.1).toFixed(6)}\n`;
    output += `Avg Write Latency (us): ${Math.round(latency * 1.2)}\n`;

    if (level >= 3) {
      output += "READ-WRITE SIZE HISTOGRAM :\n";
      output += this.formatHistogram(reads, writes);
    }

    if (level >= 2) {
      output += "PER_GPU STATS\n";
      output += this.formatPerGpu(process, {
        readMiB,
        reads,
        writeMiB,
        writes,
        bandwidth,
      });
    }

    if (level >= 3) {
      output += "PER_GPU POOL BUFFER STATS:\n";
      output += `GPU : ${gpu.id} pool_size_MiB : 7 usage : 1/7 used_MiB : 1\n`;
      output += "PER_GPU POSIX POOL BUFFER STATS:\n";
      output += `GPU ${gpu.id} 4(KiB) :0/0 1024(KiB) :0/0 16384(KiB) :0/0\n`;
      output += "PER_GPU RDMA STATS:\n";
      output += `GPU ${gpu.pciAddress} :\n`;
      output += "RDMA MRSTATS:\n";
      output += "peer name        nr_mrs      mr_size(MiB)\n";
    }

    return output;
  }

  /** The workload reads in 1-2 MiB chunks, so the histogram peaks there. */
  private formatHistogram(reads: number, writes: number): string {
    return SIZE_BUCKETS.map((bucket) => {
      const isReadBucket = bucket === "1024-2048(KiB)";
      const isWriteBucket = bucket === "512-1024(KiB)";
      return `${bucket}: ${isReadBucket ? reads : 0} ${isWriteBucket ? writes : 0}\n`;
    }).join("");
  }

  private formatPerGpu(
    process: CuFileProcess,
    totals: {
      readMiB: number;
      reads: number;
      writeMiB: number;
      writes: number;
      bandwidth: number;
    },
  ): string {
    let output = "";

    for (const gpu of process.gpus) {
      // Unaligned I/O is the one thing that still bounces through a buffer on
      // an otherwise healthy GDS path, so it tracks the compatibility counter.
      const unaligned = gpu.utilization > 90 ? 2 : 0;

      output += `GPU ${gpu.id} `;
      output +=
        `Read: bw=${totals.bandwidth.toFixed(6)} util(%)=${Math.round(gpu.utilization)} ` +
        `n=${totals.reads} posix=0 unalign=${unaligned} dr=0 r_sparse=0 r_inline=0 err=0 ` +
        `MiB=${totals.readMiB} `;
      output +=
        `Write: bw=${(totals.bandwidth * 0.1).toFixed(6)} util(%)=${Math.round(gpu.utilization / 10)} ` +
        `n=${totals.writes} posix=0 unalign=0 dr=0 err=0 MiB=${totals.writeMiB} `;
      output += `BufRegister: n=${totals.reads} err=0 free=0 MiB=${totals.readMiB}\n`;
    }

    return output;
  }

  private formatUsage(): string {
    return (
      "Usage: gds_stats -p <pid> [-l <level>]\n" +
      "  -p, --pid     process id to read cuFile statistics from (required)\n" +
      "  -l, --level   1 summary, 2 adds per-GPU stats, 3 adds the size histogram and pools (default 3)\n"
    );
  }

  private formatHelp(): string {
    let output = "\n\x1b[1mgds_stats\x1b[0m - GPUDirect Storage statistics\n\n";
    output +=
      "Prints the cuFile counters a running process has accumulated: throughput,\n" +
      "latency, the I/O size histogram and the per-GPU breakdown. The `posix`\n" +
      "counter in the per-GPU line is the compatibility-path counter: every I/O it\n" +
      "counts went through POSIX instead of the direct GPU path.\n\n";
    output += this.formatUsage();
    output += "\nExamples:\n";
    output += "  gds_stats -p 10000          # all sections for that process\n";
    output += "  gds_stats -p 10000 -l 1     # the global summary only\n";
    output +=
      "\nCounters only exist when profile.cufile_stats is non-zero in /etc/cufile.json.\n";
    return output;
  }
}
