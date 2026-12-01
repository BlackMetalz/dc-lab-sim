/**
 * Benchmark Simulator
 *
 * Simulates performance benchmarking tools:
 * - HPL (High-Performance Linpack) - CPU/GPU compute performance
 * - NCCL Tests - GPU collective communication performance
 * - GPU-Burn - GPU stress testing and thermal validation
 */

import { BaseSimulator } from "./BaseSimulator";
import type { CommandContext, CommandResult } from "@/types/commands";
import type { ParsedCommand } from "@/utils/commandParser";
import type { GPU, DGXNode } from "@/types/hardware";
import { getHardwareSpecs } from "@/data/hardwareSpecs";
import type { SystemType } from "@/data/hardwareSpecs";
import {
  createNvbRunContext,
  NVBANDWIDTH_USAGE,
  NVBANDWIDTH_VERSION,
  renderRun,
  renderTestcaseList,
} from "./nvbandwidthFormatters";
import {
  findTestcase,
  findTestcasesByPrefix,
  NVBANDWIDTH_TESTCASES,
  type NvbTestcase,
} from "./nvbandwidthTestcases";
import {
  createP2pRunContext,
  P2P_USAGE,
  renderP2pRun,
} from "./p2pBandwidthFormatters";

const ncclBaselineBandwidthGBs: Record<SystemType, number> = {
  "DGX-A100": 240,
  "DGX-H100": 380,
  "DGX-H200": 380,
  "DGX-B200": 760,
  "DGX-GB200": 760,
  "DGX-VR200": 1520,
};

const hplBaselineTflops: Record<SystemType, number> = {
  "DGX-A100": 135,
  "DGX-H100": 240,
  "DGX-H200": 240,
  "DGX-B200": 312,
  "DGX-GB200": 312,
  "DGX-VR200": 500,
};

export class BenchmarkSimulator extends BaseSimulator {
  constructor() {
    super();
    this.initializeDefinitionRegistry();

    this.registerCommand("hpl", this.handleHPL.bind(this), {
      name: "hpl",
      description: "High-Performance Linpack benchmark for measuring FLOPS",
      usage: "hpl [--burn-in] [--iterations N] [--nodes N] [--gpus-per-node N]",
      flags: [
        {
          long: "nodes",
          description: "Number of nodes to use (default: 1)",
          takesValue: true,
        },
        {
          long: "gpus-per-node",
          description: "GPUs per node (default: 8)",
          takesValue: true,
        },
        {
          long: "problem-size",
          description: "Problem size N (default: auto)",
          takesValue: true,
        },
        {
          long: "N",
          description: "Problem size N (alias for --problem-size)",
          takesValue: true,
        },
        {
          long: "burn-in",
          description: "Run extended burn-in test",
          takesValue: false,
        },
        {
          long: "burnin",
          description: "Run extended burn-in test (alias)",
          takesValue: false,
        },
        {
          long: "iterations",
          description: "Number of burn-in iterations (default: 100)",
          takesValue: true,
        },
      ],
      examples: [
        "hpl",
        "hpl --nodes 4 --gpus-per-node 8",
        "hpl --problem-size 100000",
        "hpl --burn-in --iterations 100",
        "hpl --burn-in --N 90000 --iterations 50",
      ],
    });

    this.registerCommand("nccl-test", this.handleNCCL.bind(this), {
      name: "nccl-test",
      description: "Run NCCL collective tests with burn-in support",
      usage: "nccl-test [--burn-in] [--iterations N] [operation] [options]",
      flags: [
        {
          short: "b",
          long: "minbytes",
          description: "Minimum message size (default: 8B)",
          takesValue: true,
        },
        {
          short: "e",
          long: "maxbytes",
          description: "Maximum message size (default: 128MB)",
          takesValue: true,
        },
        {
          short: "g",
          long: "ngpus",
          description: "Number of GPUs per node (default: 8)",
          takesValue: true,
        },
        {
          short: "n",
          long: "nodes",
          description: "Number of nodes (default: 1)",
          takesValue: true,
        },
        {
          short: "t",
          long: "operation",
          description:
            "Operation: all_reduce, all_gather, reduce_scatter, broadcast (default: all_reduce)",
          takesValue: true,
        },
        {
          long: "check",
          description: "Check results for correctness",
          takesValue: false,
        },
        {
          long: "burn-in",
          description: "Run extended burn-in test",
          takesValue: false,
        },
        {
          long: "burnin",
          description: "Run extended burn-in test (alias)",
          takesValue: false,
        },
        {
          long: "iterations",
          description: "Number of burn-in iterations (default: 1000)",
          takesValue: true,
        },
      ],
      examples: [
        "nccl-test -t all_reduce -b 8M -e 128M -g 8",
        "nccl-test -t all_reduce -g 8 -n 2",
        "nccl-test --burn-in --iterations 1000",
        "nccl-test -t all_gather -g 8 -n 4 -b 1G -e 8G",
      ],
    });

    this.registerCommand(
      "all_reduce_perf",
      this.handleAllReducePerf.bind(this),
      {
        name: "all_reduce_perf",
        description: "NCCL all-reduce performance benchmark",
        usage: "all_reduce_perf [-b minbytes] [-e maxbytes] [-g ngpus]",
        flags: [
          {
            short: "b",
            long: "minbytes",
            description: "Minimum message size (default: 8B)",
            takesValue: true,
          },
          {
            short: "e",
            long: "maxbytes",
            description: "Maximum message size (default: 128MB)",
            takesValue: true,
          },
          {
            short: "g",
            long: "ngpus",
            description: "Number of GPUs per node (default: 8)",
            takesValue: true,
          },
          {
            short: "f",
            long: "stepfactor",
            description: "Step factor for message sizes (default: 2)",
            takesValue: true,
          },
        ],
        examples: [
          "all_reduce_perf -b 8 -e 128M",
          "all_reduce_perf -b 8 -e 128M -g 8",
        ],
      },
    );

    this.registerCommand("mpirun", this.handleMpirun.bind(this), {
      name: "mpirun",
      description: "Launch parallel jobs across nodes via MPI",
      usage: "mpirun [-np N] [-H hostlist] <command> [args...]",
      flags: [
        {
          long: "np",
          description: "Number of processes (default: 1)",
          takesValue: true,
        },
        {
          short: "H",
          long: "host",
          description: "Comma-separated host list",
          takesValue: true,
        },
        {
          long: "bind-to",
          description: "Binding policy (none, core, socket)",
          takesValue: true,
        },
        {
          long: "map-by",
          description: "Mapping policy (slot, node, socket)",
          takesValue: true,
        },
      ],
      examples: [
        "mpirun -np 16 -H node1,node2 all_reduce_perf",
        "mpirun -np 8 ./hpl",
      ],
    });

    this.registerCommand("gpu-burn", this.handleGPUBurn.bind(this), {
      name: "gpu-burn",
      description: "GPU stress test for thermal and stability validation",
      usage: "gpu-burn [duration]",
      flags: [
        {
          short: "d",
          long: "duration",
          description: "Test duration in seconds (default: 60)",
          takesValue: true,
        },
        {
          short: "g",
          long: "gpu",
          description: "GPU index to test (default: all)",
          takesValue: true,
        },
      ],
      examples: ["gpu-burn 300", "gpu-burn -d 60 -g 0"],
    });

    this.registerCommand("nvbandwidth", this.handleNvbandwidth.bind(this), {
      name: "nvbandwidth",
      description:
        "Measure GPU interconnect and memory bandwidth across every device pair",
      usage: "nvbandwidth [-t TEST...] [-p PREFIX] [-l] [options]",
      flags: [
        {
          short: "l",
          long: "list",
          description: "List available testcases",
          takesValue: false,
        },
        {
          short: "t",
          long: "testcase",
          description: "Testcase(s) to run (by name or index)",
          takesValue: true,
        },
        {
          short: "p",
          long: "testcasePrefixes",
          description: "Testcase(s) to run (by prefix)",
          takesValue: true,
        },
        {
          short: "b",
          long: "bufferSize",
          description: "Memcpy buffer size in MiB (default: 512)",
          takesValue: true,
        },
        {
          short: "i",
          long: "testSamples",
          description: "Iterations of the benchmark (default: 3)",
          takesValue: true,
        },
        {
          short: "m",
          long: "useMean",
          description: "Use mean instead of median for results",
          takesValue: false,
        },
        {
          short: "v",
          long: "verbose",
          description: "Verbose output",
          takesValue: false,
        },
        {
          short: "F",
          long: "format",
          description: "Output format: text, json, or perf (default: text)",
          takesValue: true,
        },
        {
          long: "version",
          description: "Print nvbandwidth release version and exit",
          takesValue: false,
        },
      ],
      examples: [
        "nvbandwidth",
        "nvbandwidth -l",
        "nvbandwidth -t device_to_device_memcpy_read_ce",
        "nvbandwidth -p device_to_device",
        "nvbandwidth -t host_to_device_memcpy_ce device_to_host_memcpy_ce",
      ],
    });

    this.registerCommand(
      "p2pBandwidthLatencyTest",
      this.handleP2pBandwidth.bind(this),
      {
        name: "p2pBandwidthLatencyTest",
        description:
          "CUDA sample reporting bandwidth and latency for every GPU pair, with and without P2P",
        usage: "p2pBandwidthLatencyTest [--p2p_read]",
        flags: [
          {
            long: "p2p_read",
            description: "Also test P2P reads, in addition to P2P writes",
            takesValue: false,
          },
        ],
        examples: [
          "p2pBandwidthLatencyTest",
          "p2pBandwidthLatencyTest --p2p_read",
        ],
      },
    );

    const ncclCollectives = [
      "reduce_perf",
      "broadcast_perf",
      "all_gather_perf",
      "reduce_scatter_perf",
      "sendrecv_perf",
      "scatter_perf",
      "gather_perf",
    ] as const;

    for (const name of ncclCollectives) {
      const operation = name.replace("_perf", "");
      this.registerCommand(
        name,
        (p: ParsedCommand, c: CommandContext) => {
          if (!p.flags.has("t") && !p.flags.has("operation")) {
            p.flags.set("t", operation);
          }
          return this.handleRegularTest(p, c);
        },
        {
          name,
          description: `NCCL ${operation} performance benchmark`,
          usage: `${name} [-b minbytes] [-e maxbytes] [-g ngpus]`,
          flags: [
            {
              short: "b",
              long: "minbytes",
              description: "Minimum message size",
              takesValue: true,
            },
            {
              short: "e",
              long: "maxbytes",
              description: "Maximum message size",
              takesValue: true,
            },
            {
              short: "g",
              long: "ngpus",
              description: "Number of GPUs per node",
              takesValue: true,
            },
          ],
          examples: [`${name} -b 8 -e 128M -g 8`],
        },
      );
    }
  }

  getMetadata() {
    return {
      name: "benchmark-tools",
      version: "1.0.0",
      description: "Performance benchmarking tools for GPU clusters",
      commands: Array.from(this.commandMetadata.values()),
    };
  }

  execute(parsed: ParsedCommand, context: CommandContext): CommandResult {
    parsed = this.parseWithSchema(parsed.raw);
    // nvbandwidth owns both of these: --version prints its own release string,
    // and -v is its verbose flag rather than a version request.
    if (
      this.hasAnyFlag(parsed, ["version", "v"]) &&
      parsed.baseCommand !== "nvbandwidth"
    ) {
      return this.handleVersion();
    }
    if (
      this.hasAnyFlag(parsed, ["help", "h"]) &&
      !["nvbandwidth", "p2pBandwidthLatencyTest"].includes(parsed.baseCommand)
    ) {
      return this.handleHelp();
    }

    const handler = this.getCommand(parsed.baseCommand);
    if (!handler) {
      return this.createError(`Unknown benchmark: ${parsed.baseCommand}`);
    }

    // Execute handler (handlers in this simulator are synchronous)
    return this.safeExecuteHandler(handler, parsed, context) as CommandResult;
  }

  private handleHPL(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const burnIn = this.hasAnyFlag(parsed, ["burn-in", "burnin"]);

    if (burnIn) {
      return this.handleHPLBurnIn(parsed, context);
    }

    // Regular HPL test
    const nodesStr = parsed.flags.get("nodes");
    const gpusPerNodeStr = parsed.flags.get("gpus-per-node");
    const problemSizeStr =
      parsed.flags.get("problem-size") || parsed.flags.get("N");

    // Validate problem size if provided
    if (problemSizeStr !== undefined) {
      const sizeValue =
        typeof problemSizeStr === "string"
          ? problemSizeStr
          : String(problemSizeStr);
      const validation = this.validatePositiveInt(sizeValue, "Problem size");
      if (!validation.valid) {
        return this.createError(validation.error!);
      }
      if (validation.value === 0) {
        return this.createError("Problem size must be positive");
      }
    }

    const nodes = parseInt(typeof nodesStr === "string" ? nodesStr : "1");
    const gpusPerNode = parseInt(
      typeof gpusPerNodeStr === "string" ? gpusPerNodeStr : "8",
    );
    const totalGPUs = nodes * gpusPerNode;
    const problemSize = parseInt(
      typeof problemSizeStr === "string"
        ? problemSizeStr
        : String(100000 * Math.sqrt(totalGPUs)),
    );

    // Simulate HPL execution
    const node = this.getNode(context);
    if (!node) {
      return this.createError("No node selected");
    }

    // Calculate theoretical peak performance (TFLOPS) from hardware specs
    const hplSpecs = getHardwareSpecs(node.systemType || "DGX-A100");
    const tflopsPerGPU = hplSpecs.gpu.fp64Tflops;

    const theoreticalPeak = tflopsPerGPU * totalGPUs;

    // Efficiency: 85-92% is realistic for well-tuned HPL
    const efficiency = 0.85 + Math.random() * 0.07;
    const achievedTFLOPS = theoreticalPeak * efficiency;

    // Execution time estimate (scales with problem size^3 and inversely with FLOPS)
    const operations = Math.pow(problemSize, 3) * (2 / 3); // FLOPS for LU factorization
    const timeSeconds = operations / (achievedTFLOPS * 1e12);

    const output = this.formatHplRun({
      problemSize,
      ranks: totalGPUs,
      timeSeconds,
      gflops: achievedTFLOPS * 1000,
      theoreticalPeak,
      efficiency,
      // A corrupted result is what an uncorrectable ECC error produces, and it
      // is the residual check -- not the throughput -- that catches it.
      residualFails: node.gpus.some((gpu) => gpu.eccErrors.doubleBit > 0),
    });

    return this.createSuccess(output);
  }

  /**
   * HPL's own report, in the layout the netlib binary prints.
   *
   * The two lines people are taught to read are the result line under
   * `T/V N NB P Q Time Gflops`, which carries the problem parameters and the
   * measured rate, and the scaled-residual line below it, which ends in
   * PASSED or FAILED and is the only statement about whether the solution was
   * correct. Neither line says anything about theoretical peak or power, so
   * the simulator's own efficiency numbers are kept out of the report and
   * printed in a clearly separated note.
   *
   * Reference: https://netlib.org/benchmark/hpl/tuning.html
   */
  private formatHplRun(run: {
    problemSize: number;
    ranks: number;
    timeSeconds: number;
    gflops: number;
    theoreticalPeak: number;
    efficiency: number;
    residualFails: boolean;
  }): string {
    const NB = 256;
    const { p, q } = this.hplProcessGrid(run.ranks);

    // Scaled residual; HPL passes it when it stays under 16.0.
    const residual = run.residualFails
      ? 2.4e2 + Math.random() * 50
      : 1.5e-3 + Math.random() * 2e-3;
    const verdict = residual < 16 ? "PASSED" : "FAILED";

    const started = new Date();
    const finished = new Date(started.getTime() + run.timeSeconds * 1000);

    const RULE = "=".repeat(80);
    const DASH = "-".repeat(80);

    let output = `${RULE}\n`;
    output += `HPLinpack 2.3  --  High-Performance Linpack benchmark  --   December 2, 2018\n`;
    output += `Written by A. Petitet and R. Clint Whaley,  Innovative Computing Laboratory, UTK\n`;
    output += `Modified by Piotr Luszczek, Innovative Computing Laboratory, UTK\n`;
    output += `Modified by Julien Langou, University of Colorado Denver\n`;
    output += `${RULE}\n\n`;

    output += `An explanation of the input/output parameters follows:\n`;
    output += `T/V    : Wall time / encoded variant.\n`;
    output += `N      : The order of the coefficient matrix A.\n`;
    output += `NB     : The partitioning blocking factor.\n`;
    output += `P      : The number of process rows.\n`;
    output += `Q      : The number of process columns.\n`;
    output += `Time   : Time in seconds to solve the linear system.\n`;
    output += `Gflops : Rate of execution for solving the linear system.\n\n`;

    output += `The following parameter values will be used:\n\n`;
    output += `N      : ${String(run.problemSize).padStart(7)} \n`;
    output += `NB     : ${String(NB).padStart(7)} \n`;
    output += `PMAP   : Row-major process mapping\n`;
    output += `P      : ${String(p).padStart(7)} \n`;
    output += `Q      : ${String(q).padStart(7)} \n`;
    output += `PFACT  :   Right \n`;
    output += `NBMIN  :       4 \n`;
    output += `NDIV   :       2 \n`;
    output += `RFACT  :   Crout \n`;
    output += `BCAST  :  1ringM \n`;
    output += `DEPTH  :       1 \n`;
    output += `SWAP   : Mix (threshold = 64)\n`;
    output += `L1     : transposed form\n`;
    output += `U      : transposed form\n`;
    output += `EQUIL  : yes\n`;
    output += `ALIGN  : 8 double precision words\n\n`;

    output += `${DASH}\n\n`;
    output += `- The matrix A is randomly generated for each test.\n`;
    output += `- The following scaled residual check will be computed:\n`;
    output += `      ||Ax-b||_oo / ( eps * ( || x ||_oo * || A ||_oo + || b ||_oo ) * N )\n`;
    output += `- The relative machine precision (eps) is taken to be               1.110223e-16\n`;
    output += `- Computational tests pass if scaled residuals are less than                16.0\n\n`;

    output += `${RULE}\n`;
    output += `T/V                N    NB     P     Q               Time                 Gflops\n`;
    output += `${DASH}\n`;
    output +=
      `WR11C2R4  ${String(run.problemSize).padStart(10)} ${String(NB).padStart(5)} ` +
      `${String(p).padStart(5)} ${String(q).padStart(5)} ` +
      `${run.timeSeconds.toFixed(2).padStart(18)} ${this.scientific(run.gflops, 4).padStart(22)}\n`;
    output += `HPL_pdgesv() start time ${this.ctime(started)}\n\n`;
    output += `HPL_pdgesv() end time   ${this.ctime(finished)}\n\n`;
    output += `${DASH}\n`;

    const residualText = this.scientific(residual, 7);
    const colour = verdict === "PASSED" ? "\x1b[32m" : "\x1b[31m";
    output +=
      `||Ax-b||_oo/(eps*(||A||_oo*||x||_oo+||b||_oo)*N)= ${residualText} ...... ` +
      `${colour}${verdict}\x1b[0m\n`;
    output += `${RULE}\n\n`;

    const passed = verdict === "PASSED" ? 1 : 0;
    output += `Finished      1 tests with the following results:\n`;
    output += `              ${passed} tests completed and passed residual checks,\n`;
    output += `              ${1 - passed} tests completed and failed residual checks,\n`;
    output += `              0 tests skipped because of illegal input values.\n`;
    output += `${DASH}\n\n`;
    output += `End of Tests.\n`;
    output += `${RULE}\n`;

    // Simulator note, kept outside HPL's own report so the two are never
    // confused: PASSED above is the residual check, not a performance verdict.
    output += `\n\x1b[2m[simulator] Rate ${(run.gflops / 1000).toFixed(2)} TFLOPS against a `;
    output += `${run.theoreticalPeak.toFixed(2)} TFLOPS theoretical peak (${(run.efficiency * 100).toFixed(1)}% of peak).\n`;
    output += `[simulator] PASSED above is the scaled residual check: it says the solution is\n`;
    output += `[simulator] valid, not that the rate met any target. Compare the Gflops column\n`;
    output += `[simulator] with the expected figure for this node type yourself.\x1b[0m\n`;

    if (run.efficiency < 0.8) {
      output += `\n\x1b[33mNote: ${(run.efficiency * 100).toFixed(1)}% of peak is low. Check for thermal throttling,\n`;
      output += `a suboptimal HPL.dat (NB, P, Q), or a network bottleneck.\x1b[0m\n`;
    }

    return output;
  }

  /** C's %e: a two digit exponent, as the HPL report prints. */
  private scientific(value: number, digits: number): string {
    return value
      .toExponential(digits)
      .replace(
        /e([+-])(\d)$/,
        (_m, sign: string, digit: string) => `e${sign}0${digit}`,
      );
  }

  /** C's ctime(), which is what HPL_pdgesv() prints around the run. */
  private ctime(date: Date): string {
    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const months = [
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Oct",
      "Nov",
      "Dec",
    ];
    const pad = (n: number) => String(n).padStart(2, "0");

    return (
      `${days[date.getDay()]} ${months[date.getMonth()]} ` +
      `${String(date.getDate()).padStart(2)} ` +
      `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} ` +
      `${date.getFullYear()}`
    );
  }

  /**
   * P x Q must cover every MPI rank, and HPL runs best on the most square
   * grid, with P <= Q. See the "Process grid" guidance in the HPL tuning page.
   */
  private hplProcessGrid(ranks: number): { p: number; q: number } {
    let p = Math.floor(Math.sqrt(ranks));
    while (p > 1 && ranks % p !== 0) {
      p -= 1;
    }
    return { p: Math.max(1, p), q: Math.floor(ranks / Math.max(1, p)) };
  }

  private handleHPLBurnIn(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const iterationsStr = parsed.flags.get("iterations");
    const iterations = parseInt(
      typeof iterationsStr === "string" ? iterationsStr : "100",
      10,
    );
    const problemSizeStr =
      parsed.flags.get("N") || parsed.flags.get("problem-size");
    const problemSize =
      typeof problemSizeStr === "string" ? problemSizeStr : "90000";

    const node = this.getNode(context);
    if (!node) {
      return this.createError("No node selected");
    }

    let output = `HPL Burn-in Test\n`;
    output += `================\n`;
    output += `Problem Size (N): ${problemSize}\n`;
    output += `Iterations: ${iterations}\n`;
    output += `Start time: ${new Date().toLocaleString()}\n\n`;

    output += `Running High-Performance Linpack burn-in...\n`;
    output += `Each iteration takes approximately 2-3 minutes\n\n`;

    // Simulate burn-in iterations
    const baseline =
      hplBaselineTflops[node.systemType as SystemType] ??
      hplBaselineTflops["DGX-A100"];
    // A burn-in keeps both numbers from every iteration: the rate from the
    // T/V result line, and the scaled residual that says the solution was
    // valid. A run that drifts in either direction is the thing being hunted.
    const residualFails = node.gpus.some((gpu) => gpu.eccErrors.doubleBit > 0);
    const tflopsValues: number[] = [];
    let failures = 0;

    const residualFor = () =>
      residualFails
        ? 2.4e2 + Math.random() * 50
        : 1.5e-3 + Math.random() * 2e-3;

    for (let i = 1; i <= iterations; i++) {
      const gflops = baseline * (0.9 + Math.random() * 0.1);
      tflopsValues.push(gflops);
      const residual = residualFor();
      if (residual >= 16) failures += 1;

      if (i <= 5) {
        const verdict =
          residual < 16 ? "\x1b[32mPASSED\x1b[0m" : "\x1b[31mFAILED\x1b[0m";
        output +=
          `Iteration ${i}/${iterations}: ${gflops.toFixed(2)} TFLOPS   ` +
          `residual ${this.scientific(residual, 4)} ...... ${verdict}\n`;
      }
    }

    if (iterations > 5) {
      output += `... (${iterations - 5} more iterations)\n`;
    }

    // Calculate statistics
    const avgTFLOPS =
      tflopsValues.reduce((sum, tf) => sum + tf, 0) / tflopsValues.length;
    const minTFLOPS = Math.min(...tflopsValues);
    const maxTFLOPS = Math.max(...tflopsValues);

    // Calculate standard deviation
    const variance =
      tflopsValues.reduce((sum, tf) => sum + Math.pow(tf - avgTFLOPS, 2), 0) /
      tflopsValues.length;
    const stdDev = Math.sqrt(variance);

    output += `\nBurn-in Results:\n`;
    output += `  Status: ${failures === 0 ? "PASSED" : "FAILED"}\n`;
    output += `  Average Performance: ${avgTFLOPS.toFixed(1)} TFLOPS\n`;
    output += `  Min Performance: ${minTFLOPS.toFixed(1)} TFLOPS\n`;
    output += `  Max Performance: ${maxTFLOPS.toFixed(1)} TFLOPS\n`;
    output += `  Std Deviation: ${stdDev.toFixed(1)} TFLOPS\n`;
    output += `  Residual check failures: ${failures}\n`;
    output += `  Failures: ${failures}\n`;

    return this.createSuccess(output);
  }

  private handleNCCL(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const burnIn = this.hasAnyFlag(parsed, ["burn-in", "burnin"]);

    if (burnIn) {
      return this.handleBurnIn(parsed, context);
    }

    // Regular NCCL test logic
    return this.handleRegularTest(parsed, context);
  }

  private handleRegularTest(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const minBytesStr = parsed.flags.get("minbytes") || parsed.flags.get("b");
    const maxBytesStr = parsed.flags.get("maxbytes") || parsed.flags.get("e");
    const ngpusStr = parsed.flags.get("ngpus") || parsed.flags.get("g");
    const nodesStr = parsed.flags.get("nodes") || parsed.flags.get("n");
    const operationStr = parsed.flags.get("operation") || parsed.flags.get("t");

    // Validate GPU count
    if (ngpusStr !== undefined) {
      const ngpusValue =
        typeof ngpusStr === "string" ? ngpusStr : String(ngpusStr);
      const validation = this.validatePositiveInt(ngpusValue, "GPU count");
      if (!validation.valid) {
        return this.createError(validation.error!);
      }
      if (validation.value === 0) {
        return this.createError("GPU count must be at least 1");
      }
    }

    // Validate operation type
    const validOperations = [
      "all_reduce",
      "all_gather",
      "reduce_scatter",
      "broadcast",
      "reduce",
      "alltoall",
      "sendrecv",
      "scatter",
      "gather",
    ];
    if (operationStr !== undefined) {
      const opValue =
        typeof operationStr === "string" ? operationStr : String(operationStr);
      const validation = this.validateInSet(
        opValue,
        validOperations,
        "operation",
      );
      if (!validation.valid) {
        return this.createError(validation.error!);
      }
    }

    const minBytes = this.parseSize(
      typeof minBytesStr === "string" ? minBytesStr : "8",
    );
    const maxBytes = this.parseSize(
      typeof maxBytesStr === "string" ? maxBytesStr : "134217728",
    ); // 128MB
    const ngpus = parseInt(typeof ngpusStr === "string" ? ngpusStr : "8");
    const numNodes = parseInt(typeof nodesStr === "string" ? nodesStr : "1");
    const operation =
      typeof operationStr === "string" ? operationStr : "all_reduce";

    const node = this.getNode(context);
    if (!node) {
      return this.createError("No node selected");
    }

    const allNodes = this.resolveAllNodes(context);
    const totalGPUs = ngpus * numNodes;
    const isMultiNode = numNodes > 1;

    // Generate test results for different message sizes
    const sizes: number[] = [];
    let size = minBytes;
    while (size <= maxBytes) {
      sizes.push(size);
      size *= 2;
    }

    let output = `# nccl-tests: ${operation}\n`;
    output += `#\n`;
    output += `# nNodes ${numNodes} nGpus ${ngpus} totalGpus ${totalGPUs}\n`;
    output += `# minBytes ${minBytes} maxBytes ${maxBytes}\n`;
    output += `#\n`;

    if (isMultiNode) {
      output += `# Using InfiniBand for inter-node communication\n`;
      output += `# GPUDirect RDMA: Enabled\n`;
      output += `#\n`;
    }

    output += `# Using devices\n`;

    // Show devices from multiple nodes if multi-node
    let rank = 0;
    for (let nodeIdx = 0; nodeIdx < numNodes; nodeIdx++) {
      const currentNode = allNodes[nodeIdx] || node;
      const hostname =
        currentNode.hostname ||
        `dgx-${nodeIdx.toString().padStart(2, "0")}.cluster.local`;

      for (
        let gpuIdx = 0;
        gpuIdx < Math.min(ngpus, currentNode.gpus.length);
        gpuIdx++
      ) {
        const gpuName =
          currentNode.gpus[gpuIdx]?.name || "NVIDIA H100 80GB HBM3";
        output += `#  Rank ${rank.toString().padStart(2)}: ${hostname}:${gpuIdx} - ${gpuName}\n`;
        rank++;
      }
    }

    output += `#\n`;

    if (isMultiNode) {
      output += `# NCCL version 2.19.3+cuda12.2\n`;
      output += `# NCCL_DEBUG=INFO\n`;
      output += `# NCCL_IB_DISABLE=0\n`;
      output += `# NCCL_NET_GDR_LEVEL=5\n`;
      output += `#\n`;
    }

    output += `#                                                       out-of-place                       in-place\n`;
    output += `#       size         count    type   redop     time   algbw   busbw  error     time   algbw   busbw  error\n`;
    output += `#        (B)    (elements)                     (us)  (GB/s)  (GB/s)            (us)  (GB/s)  (GB/s)\n`;

    let totalBusBW = 0;
    sizes.forEach((sizeBytes) => {
      const bandwidth = this.calculateNCCLBandwidthMultiNode(
        sizeBytes,
        ngpus,
        numNodes,
        node.systemType,
      );
      const latency = this.calculateNCCLLatencyMultiNode(
        sizeBytes,
        ngpus,
        numNodes,
        node.systemType,
      );

      // Bus bandwidth depends on collective type
      let busBW: number;
      switch (operation) {
        case "all_reduce":
          busBW = (bandwidth * 2 * (totalGPUs - 1)) / totalGPUs; // Ring all-reduce
          break;
        case "all_gather":
          busBW = (bandwidth * (totalGPUs - 1)) / totalGPUs;
          break;
        case "reduce_scatter":
          busBW = (bandwidth * (totalGPUs - 1)) / totalGPUs;
          break;
        case "broadcast":
          busBW = bandwidth;
          break;
        default:
          busBW = bandwidth * 2;
      }

      totalBusBW += busBW;

      const sizeStr = this.formatSize(sizeBytes).padStart(12);
      const countStr = Math.floor(sizeBytes / 4)
        .toString()
        .padStart(12); // Assuming float32
      const timeStr = latency.toFixed(1).padStart(8);
      const algbwStr = bandwidth.toFixed(2).padStart(7);
      const busbwStr = busBW.toFixed(2).padStart(7);

      output += `${sizeStr} ${countStr}   float     sum   ${timeStr} ${algbwStr} ${busbwStr}  0e+00   ${timeStr} ${algbwStr} ${busbwStr}  0e+00\n`;
    });

    const avgBusBW = totalBusBW / sizes.length;
    output += `# Out of bounds values : 0 OK\n`;
    output += `# Avg bus bandwidth    : ${avgBusBW.toFixed(2)}\n`;
    output += `#\n`;

    // Add performance summary for multi-node
    if (isMultiNode) {
      const bwSpecs = getHardwareSpecs(node.systemType || "DGX-A100");
      // totalBandwidthGBs is bidirectional; divide by 2 for unidirectional bus bandwidth
      const expectedIntraNode = Math.round(
        bwSpecs.nvlink.totalBandwidthGBs / 2,
      );
      const expectedInterNode =
        bwSpecs.network.interNodeBandwidthGBs * bwSpecs.network.hcaCount;

      output += `# Performance Summary\n`;
      output += `# -------------------\n`;
      output += `# Intra-node (NVLink): ~${expectedIntraNode} GB/s expected\n`;
      output += `# Inter-node (IB ${bwSpecs.network.protocol}): ~${expectedInterNode} GB/s expected (${bwSpecs.network.hcaCount}x ${bwSpecs.network.hcaModel})\n`;
      output += `# Achieved avg:        ${avgBusBW.toFixed(2)} GB/s\n`;
      output += `#\n`;

      if (avgBusBW < expectedInterNode * 0.7) {
        output += `# \x1b[33mWARNING: Bandwidth lower than expected. Check:\x1b[0m\n`;
        output += `#   - IB link errors (ibstat, perfquery)\n`;
        output += `#   - GPU-NIC affinity (nvidia-smi topo -m)\n`;
        output += `#   - NCCL_IB_DISABLE not set\n`;
        output += `#   - GPUDirect RDMA enabled\n`;
        output += `#\n`;
      }
    }

    return this.createSuccess(output);
  }

  private handleBurnIn(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const iterationsStr = parsed.flags.get("iterations");
    const iterations = parseInt(
      typeof iterationsStr === "string" ? iterationsStr : "1000",
      10,
    );

    const node = this.getNode(context);
    if (!node) {
      return this.createError("No node selected");
    }

    let output = `NCCL Burn-in Test\n`;
    output += `================\n`;
    output += `Iterations: ${iterations}\n`;
    output += `Start time: ${new Date().toLocaleString()}\n\n`;

    // Simulate burn-in test with progress
    output += `Running NCCL AllReduce burn-in...\n`;

    // Calculate bandwidth statistics
    const bandwidths: number[] = [];

    for (let i = 1; i <= Math.min(10, iterations); i++) {
      const bandwidth = 280 + Math.random() * 20; // 280-300 GB/s
      bandwidths.push(bandwidth);
      output += `Iteration ${i}/${iterations}: ${bandwidth.toFixed(2)} GB/s\n`;
    }

    if (iterations > 10) {
      output += `... (${iterations - 10} more iterations)\n`;
      // Generate additional bandwidth values for statistics
      for (let i = 11; i <= iterations; i++) {
        bandwidths.push(280 + Math.random() * 20);
      }
    }

    // Calculate statistics
    const avgBandwidth =
      bandwidths.reduce((sum, bw) => sum + bw, 0) / bandwidths.length;
    const minBandwidth = Math.min(...bandwidths);
    const maxBandwidth = Math.max(...bandwidths);

    output += `\nBurn-in Status: PASSED\n`;
    output += `Average Bandwidth: ${avgBandwidth.toFixed(2)} GB/s\n`;
    output += `Min Bandwidth: ${minBandwidth.toFixed(2)} GB/s\n`;
    output += `Max Bandwidth: ${maxBandwidth.toFixed(2)} GB/s\n`;
    output += `Failures: 0\n`;

    return this.createSuccess(output);
  }

  private handleGPUBurn(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const durationStr =
      parsed.flags.get("duration") ||
      parsed.flags.get("d") ||
      parsed.positionalArgs[0];

    // Validate duration if provided
    if (durationStr !== undefined) {
      const durValue =
        typeof durationStr === "string" ? durationStr : String(durationStr);
      const validation = this.validatePositiveInt(durValue, "Duration");
      if (!validation.valid) {
        return this.createError(validation.error!);
      }
      if (validation.value! <= 0) {
        return this.createError(
          "Duration must be a positive number of seconds",
        );
      }
    }

    const duration = parseInt(
      typeof durationStr === "string" ? durationStr : "60",
    );
    const specificGPU = parsed.flags.get("gpu") || parsed.flags.get("g");

    const node = this.getNode(context);
    if (!node) {
      return this.createError("No node selected");
    }

    const gpusToTest =
      specificGPU !== undefined
        ? [
            node.gpus[
              parseInt(typeof specificGPU === "string" ? specificGPU : "0")
            ],
          ]
        : node.gpus;

    if (!gpusToTest[0]) {
      return this.createError(`GPU not found`);
    }

    // Simulate stress test - ramp up utilization and temperature
    const originalState = gpusToTest.map((gpu: GPU) => ({
      id: gpu.id,
      utilization: gpu.utilization,
      temperature: gpu.temperature,
      powerDraw: gpu.powerDraw,
    }));

    // Set to stress levels via StateMutator (routes to ScenarioContext when active)
    const mutator = this.resolveMutator(context);
    gpusToTest.forEach((gpu: GPU) => {
      mutator.updateGPU(node.id, gpu.id, {
        utilization: 100,
        temperature: Math.min(85, gpu.temperature + 30),
        powerDraw: gpu.powerLimit * 0.95,
      });
    });

    const hplSpecs = getHardwareSpecs(node.systemType || "DGX-A100");
    const gpuFlops = hplSpecs.gpu.fp64Tflops * 1000; // Gflop/s per GPU

    let output = `gpu-burn ${duration}\n`;
    output += `GPU 0: ${gpusToTest[0]?.name || "Unknown GPU"}\n`;

    // Simulate progress updates (real gpu-burn emits lines like these)
    const sampleCount = Math.min(5, Math.floor(duration / 10));
    const elapsedStep = Math.floor(duration / sampleCount);
    for (let sample = 0; sample < sampleCount; sample++) {
      const elapsed = (sample + 1) * elapsedStep;
      const pct = Math.round((elapsed / duration) * 100);
      const processed = Math.round((pct / 100) * 8192);
      gpusToTest.forEach((gpu: GPU, idx: number) => {
        const temp = Math.min(85, gpu.temperature + 10 + sample * 2);
        const flops = gpuFlops * (0.97 + Math.random() * 0.02);
        output += `GPU ${idx}: ${pct}% proc'd: ${processed} (8192) - ${flops.toFixed(1)} Gflop/s - temp: ${temp.toFixed(0)}C [OK]\n`;
      });
    }

    // Final summary line
    const thermalIssues = gpusToTest.filter((gpu: GPU) => gpu.temperature > 83);
    output +=
      thermalIssues.length === 0
        ? `\x1b[32mOK\x1b[0m\n`
        : `\x1b[33mNote: ${thermalIssues.length} GPU(s) near thermal limit\x1b[0m\n`;

    // Reset GPUs to original state after test via StateMutator
    setTimeout(() => {
      const restoreMutator = this.resolveMutator(context);
      originalState.forEach((saved) => {
        restoreMutator.updateGPU(node.id, saved.id, {
          utilization: saved.utilization,
          temperature: saved.temperature,
          powerDraw: saved.powerDraw,
        });
      });
    }, 2000);

    return this.createSuccess(output);
  }

  private handleAllReducePerf(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const minBytesStr = parsed.flags.get("minbytes") || parsed.flags.get("b");
    const maxBytesStr = parsed.flags.get("maxbytes") || parsed.flags.get("e");
    const ngpusStr = parsed.flags.get("ngpus") || parsed.flags.get("g");

    const minBytes = this.parseSize(
      typeof minBytesStr === "string" ? minBytesStr : "8",
    );
    const maxBytes = this.parseSize(
      typeof maxBytesStr === "string" ? maxBytesStr : "134217728",
    );
    const ngpus = parseInt(typeof ngpusStr === "string" ? ngpusStr : "8");

    const node = this.getNode(context);
    if (!node) {
      return this.createError("No node selected");
    }

    const gpuName = node.gpus[0]?.name || "NVIDIA A100-SXM4-80GB";

    let output = `# nThread 1 nGpus 1 minBytes ${minBytes} maxBytes ${maxBytes} step: 2(factor) warmup iters: 5 iters: 20 agg iters: 1 validation: 1 graph: 0\n`;
    output += `#\n`;
    output += `# Using devices\n`;

    for (let i = 0; i < Math.min(ngpus, node.gpus.length); i++) {
      const pci =
        node.gpus[i]?.pciAddress ||
        `0x${(7 + i * 3).toString(16).padStart(2, "0")}`;
      output += `#  Rank  ${i} Group  0 Pid  ${12345 + i} on ${node.hostname || node.id} device  ${i} [${pci.substring(pci.length - 4, pci.length - 2)}] ${gpuName}\n`;
    }

    output += `#\n`;
    output += `#                                                              out-of-place                       in-place\n`;
    output += `#       size         count      type   redop    root     time   algbw   busbw #wrong     time   algbw   busbw #wrong\n`;
    output += `#        (B)    (elements)                               (us)  (GB/s)  (GB/s)            (us)  (GB/s)  (GB/s)\n`;

    const sizes: number[] = [];
    let size = minBytes;
    while (size <= maxBytes) {
      sizes.push(size);
      size *= 2;
    }

    let totalBusBW = 0;
    sizes.forEach((sizeBytes) => {
      const bandwidth = this.calculateNCCLBandwidthMultiNode(
        sizeBytes,
        ngpus,
        1,
        node.systemType,
      );
      const latency = this.calculateNCCLLatencyMultiNode(
        sizeBytes,
        ngpus,
        1,
        node.systemType,
      );
      const busBW = (bandwidth * 2 * (ngpus - 1)) / ngpus;
      totalBusBW += busBW;

      const sizeStr = sizeBytes.toString().padStart(12);
      const countStr = Math.floor(sizeBytes / 4)
        .toString()
        .padStart(12);
      const timeStr = latency.toFixed(2).padStart(9);
      const algbwStr = bandwidth.toFixed(2).padStart(7);
      const busbwStr = busBW.toFixed(2).padStart(7);

      output += `${sizeStr} ${countStr}     float     sum      -1  ${timeStr} ${algbwStr} ${busbwStr}      0  ${timeStr} ${algbwStr} ${busbwStr}      0\n`;
    });

    const avgBusBW = totalBusBW / sizes.length;
    output += `# Out of bounds values : 0 OK\n`;
    output += `# Avg bus bandwidth    : ${avgBusBW.toFixed(4)}\n`;

    return this.createSuccess(output);
  }

  private handleMpirun(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const npStr = parsed.flags.get("np");
    const hostStr = parsed.flags.get("H") || parsed.flags.get("host");
    const np = parseInt(typeof npStr === "string" ? npStr : "1");

    // Determine the underlying command from positional args
    const args = parsed.positionalArgs;
    if (args.length === 0) {
      return this.createError("mpirun: no executable specified");
    }

    const executable = args[0].replace("./", "");

    const node = this.getNode(context);
    if (!node) {
      return this.createError("No node selected");
    }

    // Build mpirun header
    let output = `--------------------------------------------------------------------------\n`;
    output += `mpirun: launching ${np} process(es)`;
    if (hostStr) {
      output += ` on hosts: ${typeof hostStr === "string" ? hostStr : "localhost"}`;
    }
    output += `\n--------------------------------------------------------------------------\n\n`;

    // Determine what the wrapped command should produce
    if (executable === "all_reduce_perf" || executable.includes("all_reduce")) {
      // Delegate to all_reduce_perf handler, passing remaining args
      const innerParsed = { ...parsed, baseCommand: "all_reduce_perf" };
      const innerResult = this.handleAllReducePerf(innerParsed, context);
      output += innerResult.output;
    } else if (executable === "hpl" || executable.includes("hpl")) {
      // Delegate to HPL handler
      const innerParsed = {
        ...parsed,
        baseCommand: "hpl",
        flags: new Map(parsed.flags),
      };
      // Set nodes based on np / gpus-per-node
      if (!innerParsed.flags.has("nodes")) {
        innerParsed.flags.set("nodes", "1");
      }
      if (!innerParsed.flags.has("gpus-per-node")) {
        innerParsed.flags.set("gpus-per-node", String(np));
      }
      const innerResult = this.handleHPL(innerParsed, context);
      output += innerResult.output;
    } else {
      // Generic wrapped command
      output += `Executing: ${args.join(" ")}\n`;
      output += `Process 0 completed successfully\n`;
      for (let i = 1; i < Math.min(np, 4); i++) {
        output += `Process ${i} completed successfully\n`;
      }
      if (np > 4) {
        output += `... (${np - 4} more processes completed)\n`;
      }
    }

    output += `\n--------------------------------------------------------------------------\n`;
    output += `mpirun: all ${np} process(es) completed successfully\n`;
    output += `--------------------------------------------------------------------------\n`;

    return this.createSuccess(output);
  }

  /**
   * nvbandwidth - NVIDIA GPU interconnect and memory bandwidth measurement.
   *
   * Testcase selection, matrix layout and the Running/Waived status words
   * follow NVIDIA/nvbandwidth; see nvbandwidthFormatters for the details.
   */
  private handleNvbandwidth(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    if (this.hasAnyFlag(parsed, ["help", "h"])) {
      return this.createSuccess(NVBANDWIDTH_USAGE.join("\n"));
    }

    if (parsed.flags.has("version")) {
      return this.createSuccess(`nvbandwidth Version: ${NVBANDWIDTH_VERSION}`);
    }

    if (this.hasAnyFlag(parsed, ["list", "l"])) {
      return this.createSuccess(renderTestcaseList());
    }

    const format = this.getFlagString(parsed, ["F", "format"], "text");
    if (format !== "text") {
      return this.createError(
        `Simulated nvbandwidth supports --format text only (got "${format}").`,
      );
    }

    for (const [flag, label] of [
      ["bufferSize", "buffer size"],
      ["b", "buffer size"],
      ["testSamples", "sample count"],
      ["i", "sample count"],
    ] as const) {
      const raw = parsed.flags.get(flag);
      if (typeof raw === "string") {
        const validation = this.validatePositiveInt(raw, label);
        if (!validation.valid) {
          return this.createError(validation.error!);
        }
      }
    }

    const node = this.getNode(context);
    if (!node) {
      return this.createError("No node selected");
    }
    if (!node.gpus || node.gpus.length === 0) {
      return this.createError("No GPUs found on this node");
    }

    // -t/--testcase takes one or more names or indices; extra selectors land in
    // the positional arguments. -p/--testcasePrefixes selects by name prefix.
    const selectors = [
      this.getFlagString(parsed, ["t", "testcase"]),
      ...parsed.positionalArgs,
    ].filter((value) => value.length > 0);
    const prefix = this.getFlagString(parsed, ["p", "testcasePrefixes"]);

    let selected: NvbTestcase[];
    if (selectors.length > 0) {
      selected = [];
      for (const selector of selectors) {
        const testcase = findTestcase(selector);
        if (!testcase) {
          return this.createError(`ERROR ${selector}: Testcase not found.`);
        }
        selected.push(testcase);
      }
    } else if (prefix) {
      selected = findTestcasesByPrefix([prefix]);
      if (selected.length === 0) {
        return this.createError(`ERROR ${prefix}: Testcase not found.`);
      }
    } else {
      selected = NVBANDWIDTH_TESTCASES;
    }

    return this.createSuccess(renderRun(createNvbRunContext(node), selected));
  }

  /**
   * p2pBandwidthLatencyTest - CUDA sample measuring bandwidth and latency
   * between every pair of GPUs, with and without P2P.
   *
   * Output geometry follows the sample's own printf formats; see
   * p2pBandwidthFormatters.
   */
  private handleP2pBandwidth(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    if (this.hasAnyFlag(parsed, ["help", "h"])) {
      return this.createSuccess(P2P_USAGE.join("\n"));
    }

    const node = this.getNode(context);
    if (!node) {
      return this.createError("No node selected");
    }
    if (!node.gpus || node.gpus.length === 0) {
      return this.createError("No GPUs found on this node");
    }

    return this.createSuccess(
      renderP2pRun(createP2pRunContext(node), {
        p2pRead: parsed.flags.has("p2p_read"),
      }),
    );
  }

  private getNode(context: CommandContext): DGXNode | undefined {
    return this.resolveNode(context) || this.resolveAllNodes(context)[0];
  }

  private calculateNCCLBandwidthMultiNode(
    sizeBytes: number,
    _gpusPerNode: number,
    numNodes: number,
    systemType: string,
  ): number {
    const bwSpecs = getHardwareSpecs(systemType || "DGX-A100");
    const sysType = (systemType || "DGX-A100") as SystemType;

    // Inter-node bandwidth (InfiniBand)
    const interNodeBW =
      bwSpecs.network.interNodeBandwidthGBs * bwSpecs.network.hcaCount;

    // Message size efficiency
    const sizeMB = sizeBytes / (1024 * 1024);
    let efficiency = 1.0;

    if (sizeMB < 1) {
      efficiency = 0.2 + sizeMB * 0.6;
    } else if (sizeMB < 8) {
      efficiency = 0.6 + ((sizeMB - 1) / 7) * 0.25;
    } else {
      efficiency = 0.85 + ((Math.min(sizeMB, 128) - 8) / 120) * 0.1;
    }

    // For multi-node, bottleneck is inter-node bandwidth
    if (numNodes > 1) {
      const effectiveBW = interNodeBW * efficiency * 0.85;
      return effectiveBW;
    }

    // Single node: use system-type baseline NVLink bandwidth
    const intraNodeBW =
      ncclBaselineBandwidthGBs[sysType] ?? ncclBaselineBandwidthGBs["DGX-A100"];
    return intraNodeBW * efficiency * 0.9;
  }

  private calculateNCCLLatencyMultiNode(
    sizeBytes: number,
    gpusPerNode: number,
    numNodes: number,
    systemType?: string,
  ): number {
    // Base latency
    const intraNodeLatency = 2; // us (NVLink)
    const interNodeLatency = 5; // us (InfiniBand)

    const sysType = (systemType || "DGX-A100") as SystemType;
    const intraNodeBW =
      ncclBaselineBandwidthGBs[sysType] ?? ncclBaselineBandwidthGBs["DGX-A100"];
    const bwSpecs = getHardwareSpecs(sysType);
    const interNodeBW =
      bwSpecs.network.interNodeBandwidthGBs * bwSpecs.network.hcaCount;
    const bandwidth = numNodes > 1 ? interNodeBW : intraNodeBW;
    const transferTime = (sizeBytes / (bandwidth * 1e9)) * 1e6; // us

    if (numNodes > 1) {
      // Multi-node latency includes inter-node hops
      const hops = Math.ceil(Math.log2(numNodes * gpusPerNode));
      return interNodeLatency * hops + transferTime;
    }

    // Single node
    const hops = Math.ceil(Math.log2(gpusPerNode));
    return intraNodeLatency * hops + transferTime;
  }

  private parseSize(sizeStr: string): number {
    const match = sizeStr.match(/^(\d+(?:\.\d+)?)(B|K|M|G)?$/i);
    if (!match) return parseInt(sizeStr) || 8;

    const value = parseFloat(match[1]);
    const unit = (match[2] || "B").toUpperCase();

    const multipliers: Record<string, number> = {
      B: 1,
      K: 1024,
      M: 1024 * 1024,
      G: 1024 * 1024 * 1024,
    };

    return Math.floor(value * multipliers[unit]);
  }

  private formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes}B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)}K`;
    if (bytes < 1024 * 1024 * 1024)
      return `${(bytes / (1024 * 1024)).toFixed(0)}M`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(0)}G`;
  }
}
