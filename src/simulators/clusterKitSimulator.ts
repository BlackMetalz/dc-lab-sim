import { BaseSimulator } from "./BaseSimulator";
import type { CommandResult, CommandContext } from "@/types/commands";
import type { ParsedCommand } from "@/utils/commandParser";
import { SU_SIZE } from "@/data/clusterTopology";
import type {
  ClusterKitAssessment,
  ClusterKitCheckResult,
} from "@/types/clusterKit";
import type {
  DGXNode,
  GPU,
  InfiniBandHCA,
  InfiniBandPort,
} from "@/types/hardware";

export class ClusterKitSimulator extends BaseSimulator {
  constructor() {
    super();

    this.registerCommand("assess", this.handleAssess.bind(this), {
      name: "assess",
      description: "Run full node assessment",
      usage: "clusterkit assess",
      examples: ["clusterkit assess"],
    });

    this.registerCommand("check", this.handleCheck.bind(this), {
      name: "check",
      description: "Run specific category check",
      usage: "clusterkit check <category>",
      examples: [
        "clusterkit check gpu",
        "clusterkit check network",
        "clusterkit check storage",
        "clusterkit check firmware",
        "clusterkit check drivers",
      ],
    });

    this.registerValidSubcommands(["assess", "check"]);
  }

  getMetadata() {
    return {
      name: "clusterkit",
      version: "1.0.0",
      description: "Comprehensive Node Assessment Tool",
      commands: Array.from(this.commandMetadata.values()),
    };
  }

  execute(parsed: ParsedCommand, context: CommandContext): CommandResult {
    parsed = this.parseWithSchema(parsed.raw);
    // Handle global flags
    if (this.hasAnyFlag(parsed, ["version", "v"])) {
      return this.handleVersion();
    }
    if (this.hasAnyFlag(parsed, ["help", "h"])) {
      return this.createSuccess(this.formatClusterKitHelp());
    }

    // The HPC-X wrapper interface: clusterkit.sh runs the benchmark suite
    // across the hosts rather than assessing one node.
    if (this.isBenchmarkInvocation(parsed)) {
      return this.handleBenchmark(parsed, context);
    }

    // Get subcommand
    const subcommand = parsed.subcommands[0] || parsed.positionalArgs[0];

    if (!subcommand) {
      return this.createSuccess(this.formatClusterKitHelp());
    }

    // Validate subcommand
    const validationError = this.validateSubcommand(subcommand);
    if (validationError) {
      return validationError;
    }

    const handler = this.getCommand(subcommand);
    if (!handler) {
      return this.createError(`Unknown subcommand: ${subcommand}`);
    }

    // Execute handler (handlers in this simulator are synchronous)
    return this.safeExecuteHandler(handler, parsed, context) as CommandResult;
  }

  private getTargetNode(
    parsed: ParsedCommand,
    context: CommandContext,
  ): DGXNode {
    const cluster = this.resolveCluster(context);
    const nodeFlag = parsed.flags.get("node") || context.currentNode;

    if (nodeFlag) {
      const node = cluster.nodes.find(
        (n: DGXNode) => n.id === nodeFlag || n.hostname === nodeFlag,
      );
      if (!node) {
        throw new Error(`Node ${nodeFlag} not found in cluster`);
      }
      return node;
    }

    // Default to first node
    return cluster.nodes[0];
  }

  private handleAssess(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    try {
      const node = this.getTargetNode(parsed, context);
      const verbose = parsed.flags.get("verbose") || parsed.flags.get("v");

      const assessment = this.runAssessment(node);

      return {
        output: this.formatAssessmentOutput(assessment, !!verbose),
        exitCode: 0,
      };
    } catch (error) {
      return {
        output: `Error: ${error instanceof Error ? error.message : String(error)}`,
        exitCode: 1,
      };
    }
  }

  private runAssessment(node: DGXNode): ClusterKitAssessment {
    const checks = {
      gpu: this.assessGPUs(node),
      network: this.assessNetwork(node),
      storage: this.assessStorage(node),
      firmware: this.assessFirmware(node),
      drivers: this.assessDrivers(node),
    };

    const overallHealth = this.calculateOverallHealth(checks);

    return {
      nodeId: node.id,
      hostname: node.hostname || `${node.id}.cluster.local`,
      timestamp: new Date(),
      overallHealth,
      checks,
    };
  }

  private assessGPUs(node: DGXNode): ClusterKitCheckResult {
    const gpus = node.gpus || [];
    const healthyGPUs = gpus.filter(
      (gpu: GPU) =>
        gpu.healthStatus === "OK" &&
        (!gpu.xidErrors || gpu.xidErrors.length === 0) &&
        gpu.temperature < 85,
    );

    const details: string[] = [];

    if (healthyGPUs.length < gpus.length) {
      const failedGPUs = gpus.filter(
        (gpu: GPU) =>
          gpu.healthStatus !== "OK" ||
          (gpu.xidErrors && gpu.xidErrors.length > 0) ||
          gpu.temperature >= 85,
      );

      failedGPUs.forEach((gpu: GPU) => {
        if (gpu.xidErrors && gpu.xidErrors.length > 0) {
          details.push(`GPU ${gpu.id}: XID ${gpu.xidErrors[0].code} detected`);
        }
        if (gpu.temperature >= 85) {
          details.push(
            `GPU ${gpu.id}: High temperature (${Math.round(gpu.temperature)}°C)`,
          );
        }
        if (gpu.healthStatus !== "OK") {
          details.push(`GPU ${gpu.id}: Health status ${gpu.healthStatus}`);
        }
      });

      return {
        status: "fail",
        message: `${failedGPUs.length}/${gpus.length} GPUs have issues`,
        details,
      };
    }

    return {
      status: "pass",
      message: `All ${gpus.length} GPUs operational`,
      details: gpus.map((gpu: GPU) => `GPU ${gpu.id}: ${gpu.name} OK`),
    };
  }

  private assessNetwork(node: DGXNode): ClusterKitCheckResult {
    const hcas = node.hcas || [];
    const activeHCAs = hcas.filter((hca: InfiniBandHCA) => {
      // Check if HCA has at least one active port
      return (
        hca.ports &&
        hca.ports.some((port: InfiniBandPort) => port.state === "Active")
      );
    });

    if (activeHCAs.length < hcas.length) {
      return {
        status: "warning",
        message: `${activeHCAs.length}/${hcas.length} HCAs active`,
        details: hcas.map((hca: InfiniBandHCA) => {
          const activePort = hca.ports?.find(
            (p: InfiniBandPort) => p.state === "Active",
          );
          const state = activePort
            ? "Active"
            : hca.ports?.[0]?.state || "Unknown";
          return `${hca.devicePath}: ${state}`;
        }),
      };
    }

    return {
      status: "pass",
      message: `All ${hcas.length} InfiniBand HCAs active`,
      details: hcas.map(
        (hca: InfiniBandHCA) => `${hca.devicePath}: ${hca.caType} - Active`,
      ),
    };
  }

  private assessStorage(_node: DGXNode): ClusterKitCheckResult {
    // Generate simulated storage data based on node properties for realistic variation
    const usedData = Math.floor(Math.random() * 50) / 10; // 0-5.0 TB
    const usedScratch = Math.floor(Math.random() * 30) / 10; // 0-3.0 TB

    return {
      status: "pass",
      message: "Storage mounts accessible",
      details: [
        `/data: ${usedData.toFixed(1)}TB/10TB used`,
        `/scratch: ${usedScratch.toFixed(1)}TB/5TB used`,
      ],
    };
  }

  private assessFirmware(node: DGXNode): ClusterKitCheckResult {
    // Check firmware versions against expected values
    const expectedBMCVersion = "4.2.1";
    const currentBMCVersion = node.bmc?.firmwareVersion || "4.2.1";

    if (currentBMCVersion !== expectedBMCVersion) {
      return {
        status: "warning",
        message: "Firmware version mismatch detected",
        details: [`BMC: ${currentBMCVersion} (expected ${expectedBMCVersion})`],
      };
    }

    return {
      status: "pass",
      message: "Firmware versions current",
      details: [`BMC: ${currentBMCVersion}`, "GPU VBIOS: 96.00.5F.00.01"],
    };
  }

  private assessDrivers(node: DGXNode): ClusterKitCheckResult {
    const driverVersion = node.nvidiaDriverVersion || "535.129.03";
    const cudaVersion = node.cudaVersion || "12.2";

    return {
      status: "pass",
      message: "Drivers loaded and compatible",
      details: [
        `NVIDIA Driver: ${driverVersion}`,
        `CUDA: ${cudaVersion}`,
        "Fabric Manager: Active",
      ],
    };
  }

  private calculateOverallHealth(
    checks: Record<string, ClusterKitCheckResult>,
  ): "pass" | "warning" | "fail" {
    const statuses = Object.values(checks).map(
      (check: ClusterKitCheckResult) => check.status,
    );

    if (statuses.includes("fail")) {
      return "fail";
    }
    if (statuses.includes("warning")) {
      return "warning";
    }
    return "pass";
  }

  private handleCheck(
    parsed: ParsedCommand,
    _context: CommandContext,
  ): CommandResult {
    const category = parsed.subcommands[1] || parsed.positionalArgs[0];

    if (!category) {
      return this.createError(
        "Missing required argument: category\n\n" +
          "Valid categories: gpu, network, storage, firmware, drivers\n\n" +
          "Example: clusterkit check gpu",
      );
    }

    const validCategories = [
      "gpu",
      "network",
      "storage",
      "firmware",
      "drivers",
    ];
    if (!validCategories.includes(category)) {
      return this.createError(
        `Invalid category: ${category}\n\n` +
          "Valid categories: gpu, network, storage, firmware, drivers",
      );
    }

    // Skeleton - will be implemented in Task 2
    return this.createSuccess("Specific check functionality coming soon");
  }

  private formatAssessmentOutput(
    assessment: ClusterKitAssessment,
    verbose: boolean = false,
  ): string {
    let output = `ClusterKit Assessment Report\n`;
    output += `Node: ${assessment.nodeId}\n`;
    output += `Hostname: ${assessment.hostname}\n`;
    output += `Timestamp: ${assessment.timestamp.toISOString()}\n`;
    output += `Overall Health: ${assessment.overallHealth.toUpperCase()}\n\n`;

    // Always show check summary
    Object.entries(assessment.checks).forEach(([category, result]) => {
      const icon =
        result.status === "pass"
          ? "✓"
          : result.status === "warning"
            ? "⚠"
            : "✗";
      output += `${icon} ${category.toUpperCase()}: ${result.message}\n`;

      // Only show details in verbose mode
      if (verbose && result.details) {
        result.details.forEach((detail) => (output += `  - ${detail}\n`));
      }
    });

    return output;
  }

  /** Tests `--exe_opt "-d <test>"` accepts, from the HPC-X test descriptions. */
  private static readonly TESTS = [
    "bw",
    "lat",
    "gpu_gpu_lat",
    "gpu_gpu_bw",
    "nccl_bw",
    "barrier",
    "Allreduce",
    "bcast",
    "Alltoall",
    "nccl_bcast",
    "nccl_allreduce",
    "nccl_reduce",
    "nccl_allgather",
    "nccl_reducescatter",
    "bisect_bw",
    "mb",
    "beff_o",
    "beff_or",
    "gpumb",
    "gpu_neighbor_lat",
    "gpu_neighbor_bw",
  ];

  /**
   * Flags that mean the HPC-X wrapper rather than the node assessment.
   *
   * Read from the raw line: the generic parser strips the quotes around
   * `--exe_opt "-d lat"` and then reads the payload as another flag, so the
   * parsed flags cannot be trusted for this tool's quoted options.
   */
  private isBenchmarkInvocation(parsed: ParsedCommand): boolean {
    return /(^|\s)--?(f|ssh|hca_list|ppn|map-by|mpi_opt|exe_opt)(\s|=|$)/.test(
      parsed.raw ?? "",
    );
  }

  /** The value of a wrapper option, with or without quotes, from the raw line. */
  private rawOption(parsed: ParsedCommand, name: string): string {
    const raw = parsed.raw ?? "";
    const quoted = raw.match(new RegExp(`--${name}[\\s=]+"([^"]*)"`));
    if (quoted) return quoted[1];
    const bare = raw.match(new RegExp(`--${name}[\\s=]+(\\S+)`));
    return bare ? bare[1] : "";
  }

  /**
   * clusterkit.sh runs pairwise latency and bandwidth tests between the
   * hosts, which is how a fabric is accepted: one slow pair stands out in the
   * matrix even when every link reports Active.
   *
   * The wrapper's options come from the HPC-X 2.52 user manual; the matrix
   * layout is this simulator's own, since the manual shows no sample output.
   */
  private handleBenchmark(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const cluster = this.resolveCluster(context);
    const nodes = cluster.nodes;
    if (nodes.length === 0) {
      return this.createError("clusterkit: no hosts to test");
    }

    const mapBy = this.rawOption(parsed, "map-by") || "node";
    if (!["node", "core", "socket"].includes(mapBy)) {
      return this.createError(
        `clusterkit: --map-by takes node, core or socket, not "${mapBy}".`,
      );
    }

    const exeOpt = this.rawOption(parsed, "exe_opt");
    const requested = [...exeOpt.matchAll(/-d\s+(\S+)/g)].map((m) => m[1]);
    const unknown = requested.filter(
      (test) => !ClusterKitSimulator.TESTS.includes(test),
    );
    if (unknown.length > 0) {
      return this.createError(
        `clusterkit: unknown test "${unknown[0]}".\n` +
          `Available tests: ${ClusterKitSimulator.TESTS.join(", ")}.`,
      );
    }

    // The default is the pairwise bandwidth and latency tests.
    const tests = requested.length > 0 ? requested : ["lat", "bw"];
    const ppn = Number(this.rawOption(parsed, "ppn")) || 1;

    let out = `ClusterKit: running on ${nodes.length} host(s), ${ppn} process(es) per ${mapBy}\n`;
    out += `Tests: ${tests.join(", ")}\n\n`;

    for (const test of tests) {
      out += this.formatMatrix(test, nodes);
    }

    out += `Results written to ./clusterkit_results/\n`;
    return this.createSuccess(out);
  }

  /** One pairwise matrix, with the unit the test reports. */
  private formatMatrix(test: string, nodes: DGXNode[]): string {
    const isLatency = test.includes("lat");
    const unit = isLatency ? "usec" : "MB/s";

    // On a rail-optimized fabric every node has a port on every leaf, so a
    // pair inside one scalable unit is a single hop on its rail. Only a pair
    // that spans two scalable units has to climb to the spine layer.
    const suOf = new Map(
      nodes.map((n, i) => [n.id, Math.floor(i / SU_SIZE)] as const),
    );

    let out = `${test} (${unit})\n`;
    out += "".padEnd(10) + nodes.map((n) => n.id.padStart(10)).join("") + "\n";

    for (const row of nodes) {
      out += row.id.padEnd(10);
      for (const col of nodes) {
        if (row.id === col.id) {
          out += "-".padStart(10);
          continue;
        }
        const oneHop = suOf.get(row.id) === suOf.get(col.id);
        const value = isLatency
          ? (oneHop ? 1.8 : 2.4) + (row.id < col.id ? 0 : 0.05)
          : (oneHop ? 24100 : 23200) - (row.id < col.id ? 0 : 50);
        out += (isLatency ? value.toFixed(2) : value.toFixed(0)).padStart(10);
      }
      out += "\n";
    }

    return out + "\n";
  }

  private formatClusterKitHelp(): string {
    let out = `\nClusterKit - HPC-X cluster evaluation tool\n\n`;
    out += `Usage: $HPCX_CLUSTERKIT_DIR/bin/clusterkit.sh [options]\n\n`;
    out += `Wrapper options:\n`;
    out += `  -f <hostfile>        hostfile for running w/o SLURM\n`;
    out += `  --ssh                used for launching processes (default autoselect)\n`;
    out += `  --hca_list "<HCAs>"  provides a list of HCAs to use, passed to UCX\n`;
    out += `  --ppn <num>          launches <num> processes per node|core|socket\n`;
    out += `  --map-by <res>       node|core|socket\n`;
    out += `  --mpi_opt "<opts>"   passes additional options to mpirun\n`;
    out += `  --exe_opt "<opts>"   passes additional options to the clusterkit binary\n\n`;
    out += `Tests, selected with --exe_opt "-d <test>":\n`;
    for (const test of ClusterKitSimulator.TESTS) {
      out += `  ${test}\n`;
    }
    out += `\nThe default is the pairwise bandwidth and latency tests.\n\n`;
    out += `Node assessment (this simulator):\n`;
    out += `  clusterkit assess [--node <id>] [--verbose]\n`;
    out += `  clusterkit check <gpu|network|storage|firmware|drivers>\n\n`;
    out += `Example:\n`;
    out += `  clusterkit.sh -f hostfile --ppn 1 --map-by node --exe_opt "-d lat -d bw"\n`;
    return out;
  }
}
