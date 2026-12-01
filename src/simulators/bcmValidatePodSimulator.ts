/**
 * bcm-validate-pod - check a DGX SuperPOD against the reference spec
 *
 * Run from the head node after Base Command Manager finishes installing, it
 * re-runs the checks the deployment guide asks for and reports whether each
 * setting matches the specification.
 *
 * Modelled on the DGX SuperPOD deployment guide's validation step:
 *   https://docs.nvidia.com/dgx-superpod/deployment-guide-dgx-superpod/latest/validation.html
 *
 * The guide shows the output shape -- a "Checking <what> on <where>:" header,
 * the "Run:" line naming the command the check shells out to, that command's
 * output, then Passed -- and two example checks. The remaining checks here
 * cover the rest of the reference spec and follow the same shape, reading the
 * same cluster state the other simulators report, so bcm-validate-pod cannot
 * disagree with nvidia-smi, sinfo or ibstat about the same node.
 */
import type {
  CommandResult,
  CommandContext,
  ParsedCommand,
  SimulatorMetadata,
} from "@/types/commands";
import { BaseSimulator } from "./BaseSimulator";
import type { ClusterConfig, DGXNode } from "@/types/hardware";
import { getHardwareSpecs } from "@/data/hardwareSpecs";

interface Check {
  /** The "Checking <name> on <scope>:" header. */
  name: string;
  scope: string;
  /** The command the check shells out to, printed after "Run:". */
  command: string;
  /** That command's output, shown in verbose mode. */
  output: string[];
  passed: boolean;
  /** Printed when the check fails. */
  reason?: string;
}

export class BcmValidatePodSimulator extends BaseSimulator {
  getMetadata(): SimulatorMetadata {
    return {
      name: "bcm-validate-pod",
      version: "1.0",
      description: "Validate a DGX SuperPOD against the reference spec",
      commands: [
        {
          name: "bcm-validate-pod",
          description:
            "Verify that the installed POD matches the DGX SuperPOD specification",
          usage: "bcm-validate-pod [--verbose]",
          examples: ["bcm-validate-pod", "bcm-validate-pod --verbose"],
        },
      ],
    };
  }

  execute(parsed: ParsedCommand, context: CommandContext): CommandResult {
    if (this.hasAnyFlag(parsed, ["h", "help"])) {
      return this.createSuccess(this.formatHelp());
    }

    const cluster = this.resolveCluster(context);
    if (!cluster?.nodes?.length) {
      return this.createError(
        "Error: no cluster found. Run this from the head node after the POD install completes.",
      );
    }

    const verbose = this.hasAnyFlag(parsed, ["verbose", "v"]);
    const checks = this.buildChecks(cluster);

    let out = "";
    for (const check of checks) {
      out += `Checking ${check.name} on ${check.scope}:\n`;
      out += `Run: ${check.command}\n`;
      if (verbose) {
        for (const line of check.output) out += `${line}\n`;
      }
      out += check.passed
        ? "Passed\n\n"
        : `\x1b[31mFailed\x1b[0m: ${check.reason}\n\n`;
    }

    const failed = checks.filter((check) => !check.passed);
    if (failed.length === 0) {
      out += `\x1b[32mAll ${checks.length} checks passed.\x1b[0m\n`;
      return this.createSuccess(out);
    }

    out += `\x1b[31m${failed.length} of ${checks.length} checks failed:\x1b[0m\n`;
    for (const check of failed) out += `  - ${check.name}: ${check.reason}\n`;
    return { output: out, exitCode: 1 };
  }

  private buildChecks(cluster: ClusterConfig): Check[] {
    const nodes = cluster.nodes;
    const head = nodes[0];
    const driver = head.nvidiaDriverVersion || "535.129.03";

    const checks: Check[] = [
      {
        name: "slurm",
        scope: "head node",
        command: "/cm/shared/apps/slurm/current/bin/sinfo --version",
        output: ["slurm 23.02.7"],
        passed: true,
      },
      {
        name: "ubuntu",
        scope: "head node",
        command: "/usr/bin/lsb_release -a",
        output: [
          "Distributor ID: Ubuntu",
          "Description:    Ubuntu 22.04.2 LTS",
          "Release:        22.04",
          "Codename:       jammy",
        ],
        passed: true,
      },
      this.driverCheck(nodes, driver),
      this.gpuCountCheck(nodes),
      this.gpuHealthCheck(nodes),
      this.fabricManagerCheck(),
      this.infinibandCheck(nodes),
    ];

    return checks;
  }

  /** Every node must run the same driver; a mismatch breaks NCCL. */
  private driverCheck(nodes: DGXNode[], expected: string): Check {
    const versions = new Set(
      nodes.map((node) => node.nvidiaDriverVersion || expected),
    );
    const passed = versions.size === 1;

    return {
      name: "nvidia driver version",
      scope: "compute nodes",
      command:
        "pdsh -g computenode nvidia-smi --query-gpu=driver_version --format=csv,noheader | dshbak -c",
      output: [...versions].map((version) => `${version}`),
      passed,
      reason: passed
        ? undefined
        : `compute nodes do not agree on a driver version (${[...versions].join(", ")})`,
    };
  }

  /**
   * Every node must present the GPU count its system type specifies. A node
   * short of one has a GPU that did not enumerate, which NCCL trips over long
   * before anyone notices the missing device.
   */
  private gpuCountCheck(nodes: DGXNode[]): Check {
    const counts = new Set(nodes.map((node) => node.gpus.length));
    const expected = getHardwareSpecs(nodes[0].systemType || "DGX-A100").gpu
      .count;
    const passed = counts.size === 1 && nodes[0].gpus.length === expected;

    return {
      name: "gpu count",
      scope: "compute nodes",
      command:
        "pdsh -g computenode nvidia-smi --query-gpu=count --format=csv,noheader | dshbak -c",
      output: [...counts].map((count) => `${count}`),
      passed,
      reason: passed
        ? undefined
        : `expected ${expected} GPUs per node, found ${[...counts].join(", ")}`,
    };
  }

  private gpuHealthCheck(nodes: DGXNode[]): Check {
    const unhealthy = nodes.flatMap((node) =>
      node.gpus
        .filter(
          (gpu) => gpu.healthStatus !== "OK" || gpu.eccErrors.doubleBit > 0,
        )
        .map((gpu) => `${node.id} GPU ${gpu.id}`),
    );

    return {
      name: "gpu health",
      scope: "compute nodes",
      command: "pdsh -g computenode dcgmi diag -r 1",
      output:
        unhealthy.length === 0
          ? ["All tests passed successfully."]
          : unhealthy.map((gpu) => `${gpu}: health check failed`),
      passed: unhealthy.length === 0,
      reason:
        unhealthy.length === 0
          ? undefined
          : `${unhealthy.length} GPU(s) failed the health check: ${unhealthy.join(", ")}`,
    };
  }

  private fabricManagerCheck(): Check {
    return {
      name: "nvidia fabric manager",
      scope: "compute nodes",
      command: "pdsh -g computenode systemctl is-active nvidia-fabricmanager",
      output: ["active"],
      passed: true,
      reason: undefined,
    };
  }

  /** Every HCA port must be Active, or the fabric is not fully cabled. */
  private infinibandCheck(nodes: DGXNode[]): Check {
    const down = nodes.flatMap((node) =>
      (node.hcas ?? []).flatMap((hca) =>
        hca.ports
          .filter((port) => port.state !== "Active")
          .map(
            (port) => `${node.id} ${hca.devicePath} port ${port.portNumber}`,
          ),
      ),
    );

    const total = nodes.reduce(
      (sum, node) =>
        sum + (node.hcas ?? []).reduce((n, hca) => n + hca.ports.length, 0),
      0,
    );

    return {
      name: "infiniband link state",
      scope: "compute nodes",
      command: "pdsh -g computenode ibstat | grep -c 'State: Active'",
      output:
        down.length === 0
          ? [`${total} port(s) Active`]
          : down.map((port) => `${port}: not Active`),
      passed: down.length === 0,
      reason:
        down.length === 0
          ? undefined
          : `${down.length} of ${total} IB port(s) are not Active`,
    };
  }

  private formatHelp(): string {
    let out = `\nbcm-validate-pod - validate a DGX SuperPOD against the reference spec\n\n`;
    out += `Usage: bcm-validate-pod [--verbose]\n\n`;
    out += `Options:\n`;
    out += `  --verbose   Show the output of each check's command\n`;
    out += `  -h, --help  Show this help\n\n`;
    out += `Load the post-install module first:\n`;
    out += `  module load bcm-post-install/\n`;
    out += `  bcm-validate-pod --verbose\n\n`;
    out += `Exits non-zero when any check fails.\n`;
    return out;
  }
}
