import type {
  CommandResult,
  CommandContext,
  ParsedCommand,
} from "@/types/commands";
import type {
  GPU,
  DGXNode,
  NVLinkConnection,
  XIDError,
} from "@/types/hardware";
import {
  BaseSimulator,
  type SimulatorMetadata,
} from "@/simulators/BaseSimulator";
import { getThermalThresholds } from "@/simulators/nvidiaSmiFormatters";
import {
  checkDurationsAgainstTimeout,
  parseDiagParameters,
  parseEntityIds,
  parseExpectedNumEntities,
  resolveDiagSuite,
  type DiagSuite,
  type DiagTestName,
} from "@/simulators/dcgmiDiagOptions";

/** Rows shown by `dcgmi health --fetch`, in display order. */
const HEALTH_WATCH_SYSTEMS = [
  "PCIe",
  "NVLink",
  "Memory",
  "SM",
  "InfoROM",
  "Thermal",
  "Power",
  "Driver",
  "IMEX",
  "ConnectX",
] as const;
type HealthWatchSystem = (typeof HEALTH_WATCH_SYSTEMS)[number];

/** `--set` letters -> systems. `a` covers everything except SM. */
const HEALTH_SYSTEM_LETTERS: Record<string, readonly HealthWatchSystem[]> = {
  a: HEALTH_WATCH_SYSTEMS.filter((s) => s !== "SM"),
  d: ["Driver"],
  e: ["IMEX"],
  i: ["InfoROM"],
  m: ["Memory"],
  n: ["NVLink"],
  p: ["PCIe"],
  t: ["Thermal", "Power"],
  x: ["ConnectX"],
};

export class DcgmiSimulator extends BaseSimulator {
  /** Health watches per `${nodeId}:${group}` (persists for the terminal session). */
  private healthWatches = new Map<string, Set<HealthWatchSystem>>();

  constructor() {
    super();
    this.registerCommands();
    this.initializeDefinitionRegistry();
  }

  /**
   * Register all DCGM commands with metadata
   */
  private registerCommands(): void {
    this.registerCommand("discovery", this.handleDiscovery.bind(this), {
      name: "discovery",
      description: "Discover GPUs in the system",
      usage: "dcgmi discovery [OPTIONS]",
      flags: [
        {
          short: "l",
          long: "list",
          description: "List all discovered GPUs with details",
        },
        { short: "c", long: "compute", description: "Show compute capability" },
      ],
      examples: ["dcgmi discovery -l", "dcgmi discovery --list"],
    });

    this.registerCommand("diag", this.handleDiag.bind(this), {
      name: "diag",
      description: "Run GPU diagnostics",
      usage: "dcgmi diag [OPTIONS]",
      flags: [
        {
          short: "r",
          long: "mode",
          description: "Diagnostic level (1=short, 2=medium, 3=long)",
          takesValue: true,
          defaultValue: "1",
        },
        {
          short: "i",
          long: "gpu-id",
          description: "Specify GPU ID to test",
          takesValue: true,
        },
      ],
      examples: [
        "dcgmi diag -r 1",
        "dcgmi diag --mode 2",
        "dcgmi diag -r 3 -i 0",
      ],
    });

    this.registerCommand("health", this.handleHealth.bind(this), {
      name: "health",
      description: "Manage and check GPU health watches",
      usage:
        "dcgmi health [-f | -s <systems> | --clear | -c] [-g <group>] [-j]",
      flags: [
        {
          short: "f",
          long: "fetch",
          description: "Show the systems currently watched for the group",
        },
        {
          short: "s",
          long: "set",
          description:
            "Set health watches: a=All (alone), d=Driver, e=IMEX, i=InfoROM, m=Memory, n=NVLink, p=PCIe, t=Thermal+Power, x=ConnectX",
          takesValue: true,
        },
        {
          long: "clear",
          description: "Disable every health watch for the group",
        },
        {
          short: "c",
          long: "check",
          description: "Evaluate watched systems and report incidents",
        },
        {
          short: "g",
          long: "group",
          description: "Group ID or alias (g, s, i, c, a). Default: g",
          takesValue: true,
        },
        {
          short: "u",
          long: "update-interval",
          description: "Sampling interval in seconds (with --set). Default: 30",
          takesValue: true,
        },
        {
          short: "m",
          long: "max-keep-age",
          description: "Sample retention in seconds (with --set). Default: 600",
          takesValue: true,
        },
        {
          short: "j",
          long: "json",
          description: "JSON output (with --fetch)",
        },
      ],
      examples: [
        "dcgmi health -s a",
        "dcgmi health --set pmi --group 1",
        "dcgmi health -f",
        "dcgmi health -c",
        "dcgmi health --clear",
      ],
    });

    this.registerCommand("group", this.handleGroup.bind(this), {
      name: "group",
      description: "Manage GPU groups",
      usage: "dcgmi group [OPTIONS]",
      flags: [
        { short: "l", long: "list", description: "List all GPU groups" },
        {
          short: "c",
          long: "create",
          description: "Create a new group",
          takesValue: true,
        },
        {
          short: "d",
          long: "delete",
          description: "Delete a group",
          takesValue: true,
        },
      ],
      examples: [
        "dcgmi group -l",
        "dcgmi group -c my-group",
        "dcgmi group --create my-group",
      ],
    });

    this.registerCommand("stats", this.handleStats.bind(this), {
      name: "stats",
      description: "Collect GPU statistics",
      usage: "dcgmi stats [OPTIONS]",
      flags: [
        {
          short: "g",
          long: "group",
          description: "Specify group ID",
          takesValue: true,
        },
        { short: "e", long: "enable", description: "Enable stats collection" },
      ],
      examples: ["dcgmi stats -g 0 -e", "dcgmi stats --enable"],
    });

    this.registerCommand("policy", this.handlePolicy.bind(this), {
      name: "policy",
      description: "Manage health monitoring policies and violation actions",
      usage: "dcgmi policy [OPTIONS]",
      flags: [
        {
          short: "g",
          long: "group",
          description: "Specify group ID",
          takesValue: true,
        },
        {
          long: "set",
          description: "Set a policy condition",
          takesValue: true,
        },
        { long: "get", description: "Get current policy settings" },
        { long: "reg", description: "Register for policy notifications" },
        { long: "unreg", description: "Unregister from policy notifications" },
        { long: "clear", description: "Clear all policies for group" },
        {
          long: "action",
          description: "Set violation action (none, gpureset, log)",
          takesValue: true,
        },
        {
          long: "condition",
          description: "Policy condition type",
          takesValue: true,
        },
        {
          long: "threshold",
          description: "Threshold value for condition",
          takesValue: true,
        },
      ],
      examples: [
        "dcgmi policy --get",
        "dcgmi policy --set --condition ecc --threshold 10 --action log",
        "dcgmi policy -g 0 --set --condition thermal --threshold 85 --action log",
        "dcgmi policy --reg --condition pcie",
        "dcgmi policy -g 0 --clear",
      ],
    });

    this.registerCommand("fieldgroup", this.handleFieldGroup.bind(this), {
      name: "fieldgroup",
      description: "Manage field groups for monitoring",
      usage: "dcgmi fieldgroup [OPTIONS]",
      flags: [
        { short: "l", long: "list", description: "List all field groups" },
        {
          short: "c",
          long: "create",
          description: "Create field group",
          takesValue: true,
        },
        {
          short: "d",
          long: "delete",
          description: "Delete field group",
          takesValue: true,
        },
        {
          short: "i",
          long: "info",
          description: "Show field group info",
          takesValue: true,
        },
      ],
      examples: [
        "dcgmi fieldgroup -l",
        "dcgmi fieldgroup -c perf_fields",
        "dcgmi fieldgroup -i 0",
      ],
    });

    this.registerCommand("dmon", this.handleDmon.bind(this), {
      name: "dmon",
      description: "Device monitoring - continuous GPU metrics",
      usage: "dcgmi dmon [OPTIONS]",
      flags: [
        {
          short: "i",
          long: "gpu-id",
          description: "GPU ID to monitor",
          takesValue: true,
        },
        {
          short: "g",
          long: "group",
          description: "Group ID to monitor",
          takesValue: true,
        },
        {
          short: "d",
          long: "delay",
          description: "Update delay in ms",
          takesValue: true,
        },
        {
          short: "c",
          long: "count",
          description: "Number of samples",
          takesValue: true,
        },
        {
          short: "e",
          long: "fields",
          description: "Field IDs to display",
          takesValue: true,
        },
      ],
      examples: [
        "dcgmi dmon -i 0",
        "dcgmi dmon -g 0 -d 1000 -c 10",
        "dcgmi dmon -e 155,156,157",
      ],
    });
  }

  getMetadata(): SimulatorMetadata {
    return {
      name: "dcgmi",
      version: "3.3.5",
      description: "NVIDIA Data Center GPU Manager Interface",
      commands: Array.from(this.commandMetadata.values()),
    };
  }

  execute(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult | Promise<CommandResult> {
    parsed = this.parseWithSchema(parsed.raw);
    // Only validate root-level flags when no subcommand is specified
    // Subcommand flags are validated within individual handlers
    if (parsed.subcommands.length === 0) {
      const flagError = this.validateFlagsWithRegistry(parsed, "dcgmi");
      if (flagError) return flagError;
    }

    // Handle root-level flags (--version, --help)
    if (this.hasAnyFlag(parsed, ["version", "v"])) {
      return this.handleVersion();
    }

    if (this.hasAnyFlag(parsed, ["help", "h"])) {
      // If a subcommand is specified, show help for that command
      const subcommand = parsed.subcommands[0];
      return (
        this.getHelpFromRegistry("dcgmi", parsed) || this.handleHelp(subcommand)
      );
    }

    // Get the subcommand
    const subcommand = parsed.subcommands[0];

    if (!subcommand) {
      return this.createError(
        'No command specified. Run "dcgmi --help" for usage.',
      );
    }

    // Validate the subcommand's own flags. Without this an unknown option is
    // accepted and silently ignored, so `dcgmi diag -r 3 --bogus` runs as if
    // --bogus had never been typed.
    const subFlagError = this.validateSubcommandFlagsWithRegistry(
      parsed,
      subcommand,
      "dcgmi",
    );
    if (subFlagError) return subFlagError;

    // Route to command handler
    const handler = this.getCommand(subcommand);

    if (!handler) {
      const metadata = this.getMetadata();
      const availableCommands = metadata.commands
        .map((cmd) => `  ${cmd.name.padEnd(12)} ${cmd.description}`)
        .join("\n");
      return this.createError(
        `Unknown command: ${subcommand}\n\nAvailable commands:\n${availableCommands}\n\nRun "dcgmi --help" for more information.`,
      );
    }

    // Execute handler (handlers in this simulator are synchronous)
    return this.safeExecuteHandler(handler, parsed, context);
  }

  /**
   * Get the current node from simulation store
   */
  private getNode(context: CommandContext) {
    return this.resolveNode(context);
  }

  /**
   * Simulate DCGM diagnostic output
   */
  private simulateDiagnostic(suite: DiagSuite, gpus: GPU[]): string {
    // SOURCE OF TRUTH: Column widths
    const COL_1 = 27; // Diagnostic name
    const COL_2 = 48; // Result

    // Generate borders dynamically
    const BORDER = "+" + "-".repeat(COL_1) + "+" + "-".repeat(COL_2) + "+";
    const DOUBLE_BORDER =
      "+" + "=".repeat(COL_1) + "+" + "=".repeat(COL_2) + "+";

    // Helper to pad content to exact column width (handles ANSI color codes)
    const padCol = (content: string, width: number): string => {
      // Strip ANSI color codes to measure actual visual length
      // eslint-disable-next-line no-control-regex
      const stripped = content.replace(/\x1b\[[0-9;]*m/g, "");
      const actualLength = stripped.length;

      if (actualLength > width) {
        return content.substring(0, width);
      }

      // Add spaces after the content (before closing |)
      const padding = " ".repeat(width - actualLength);
      return content + padding;
    };

    let output = `\nSuccessfully ran diagnostic for group.\n`;
    output += BORDER + "\n";
    output +=
      "| " +
      padCol("Diagnostic", COL_1 - 1) +
      "| " +
      padCol("Result", COL_2 - 1) +
      "|\n";
    output += DOUBLE_BORDER + "\n";

    // Even a quick (-r 1) diag inspects retired pages / row-remap state and the
    // GPU memory subsystem, so an active uncorrectable (double-bit) ECC error --
    // or a row-remap/double-bit XID -- surfaces here, consistent with what
    // nvidia-smi reports in the "Volatile Uncorr. ECC" column and `health -c`.
    const ROW_REMAP_XID_CODES = new Set([48, 63, 64]); // double-bit ECC / row remap failures
    const hasUncorrectableEcc = gpus.some((g) => g.eccErrors.doubleBit > 0);
    const hasRowRemapFault = gpus.some((g) =>
      g.xidErrors.some((xid) => ROW_REMAP_XID_CODES.has(xid.code)),
    );
    const memoryFault = hasUncorrectableEcc || hasRowRemapFault;

    // Software checks always run first, whatever --run selected.
    const tests: {
      name: string;
      desc: string;
      pass: boolean;
      id?: DiagTestName;
    }[] = [
      { name: "Deployment", desc: "Blacklist", pass: true },
      { name: "Deployment", desc: "NVML Library", pass: true },
      { name: "Deployment", desc: "CUDA Main Library", pass: true },
      { name: "Deployment", desc: "Permissions and OS Blocks", pass: true },
      { name: "Deployment", desc: "Persistence Mode", pass: true },
      { name: "Deployment", desc: "Environment Variables", pass: true },
      {
        name: "Deployment",
        desc: "Page Retirement/Row Remap",
        pass: !memoryFault,
      },
      { name: "Deployment", desc: "Graphics Processes", pass: true },
    ];

    const eccClean = gpus.every((g) => g.eccErrors.doubleBit === 0);

    // Rows a suite or an explicit --run test list can select.
    const selectable: {
      name: string;
      desc: string;
      pass: boolean;
      id?: DiagTestName;
      level: number;
    }[] = [
      {
        id: "context_create",
        name: "Deployment",
        desc: "Context Create",
        pass: true,
        level: 5,
      },
      {
        id: "memory",
        name: "Hardware",
        desc: "GPU Memory",
        pass: !memoryFault,
        level: 1,
      },
      {
        id: "pulse_test",
        name: "Hardware",
        desc: "Pulse Test",
        pass: true,
        level: 1,
      },
      { id: "pcie", name: "Integration", desc: "PCIe", pass: true, level: 2 },
      { name: "Performance", desc: "SM Stress", pass: true, level: 2 },
      {
        id: "targeted_stress",
        name: "Performance",
        desc: "Targeted Stress",
        pass: true,
        level: 2,
      },
      {
        id: "memory_bandwidth",
        name: "Performance",
        desc: "Memory Bandwidth",
        pass: true,
        level: 3,
      },
      {
        id: "diagnostic",
        name: "Performance",
        desc: "Diagnostic",
        pass: true,
        level: 3,
      },
      { name: "Hardware", desc: "ECC Check", pass: eccClean, level: 3 },
      {
        id: "targeted_power",
        name: "Performance",
        desc: "Targeted Power",
        pass: true,
        level: 4,
      },
      {
        id: "nvbandwidth",
        name: "Integration",
        desc: "NVBandwidth",
        pass: true,
        level: 4,
      },
      {
        id: "memtest",
        name: "Hardware",
        desc: "Memtest",
        pass: !memoryFault,
        level: 4,
      },
    ];

    const excluded = new Set<string>(suite.excluded ?? []);
    for (const row of selectable) {
      const selected = suite.tests
        ? !!row.id && suite.tests.includes(row.id)
        : row.level <= suite.level && !(row.id && excluded.has(row.id));
      if (selected) {
        tests.push({
          name: row.name,
          desc: row.desc,
          pass: row.pass,
          id: row.id,
        });
      }
    }

    tests.forEach((test) => {
      const status = test.pass ? "\x1b[32mPass\x1b[0m" : "\x1b[31mFail\x1b[0m";
      const col1Content = padCol(test.name, COL_1 - 1);
      const col2Content = padCol(test.desc + " " + status, COL_2 - 1);
      output += "| " + col1Content + "| " + col2Content + "|\n";
    });

    output += BORDER + "\n\n";

    const failedTests = tests.filter((t) => !t.pass);
    if (failedTests.length > 0) {
      output += `\x1b[31mWarning: ${failedTests.length} test(s) failed. Check GPU health.\x1b[0m\n`;
    } else {
      output += `\x1b[32mAll tests passed successfully.\x1b[0m\n`;
    }

    return output;
  }

  /**
   * Handle discovery command
   */
  private handleDiscovery(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Unable to determine current node");
    }

    // Check for -l or --list flag
    if (this.hasAnyFlag(parsed, ["l", "list"])) {
      const sep =
        "+--------+-------------------------------------------------------------------+";
      let output = `${node.gpus.length} GPU(s) found.\n`;
      output += sep + "\n";
      output += `| GPU ID | Device Information                                                |\n`;
      output += sep + "\n";
      node.gpus.forEach((gpu, idx) => {
        output += `| ${idx.toString().padEnd(6)} | Name: ${gpu.name.padEnd(59)} |\n`;
        output += `|        | PCI Bus ID: ${gpu.pciAddress.padEnd(55)} |\n`;
        output += `|        | Device UUID: ${gpu.uuid.padEnd(54)} |\n`;
        output += sep + "\n";
      });
      return this.createSuccess(output);
    }

    // Default: just show count
    return this.createSuccess(
      `${node.gpus.length} GPU(s) found. Use -l for details.`,
    );
  }

  /**
   * Handle diag command.
   *
   * Flags are validated against the definition in execute(), so this only has
   * to check the values and the combinations DCGM rejects.
   */
  private handleDiag(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Unable to determine current node");
    }

    // --run is mandatory, and --train no longer exists.
    if (parsed.flags.has("train")) {
      return this.createError(
        "Error: Training mode has been removed from the diagnostic.",
      );
    }

    const runValue = this.getFlagString(parsed, ["r", "run"]);
    if (!runValue) {
      return this.createError(
        "Error: --run is required.\nRun 'dcgmi diag --help' for usage.",
      );
    }

    const suite = resolveDiagSuite(runValue);
    if ("error" in suite) {
      return this.createError(suite.error);
    }

    // --entity-id and --group select the same thing two different ways.
    const entityValue = this.getFlagString(parsed, ["i", "entity-id"]);
    const gpuListValue = this.getFlagString(parsed, ["gpuList"]);
    const hasGroup = parsed.flags.has("g") || parsed.flags.has("group");
    if (hasGroup && (entityValue || gpuListValue)) {
      return this.createError(
        "Error: Do not combine --group with --entity-id or --gpuList.",
      );
    }

    let selectedIds: number[] | null = null;
    const targetValue = entityValue || gpuListValue;
    if (targetValue) {
      const entities = parseEntityIds(targetValue, node.gpus.length);
      if ("error" in entities) {
        return this.createError(entities.error);
      }
      selectedIds = entities.gpuIds;
    }

    const gpus =
      selectedIds === null
        ? node.gpus
        : node.gpus.filter((gpu) => selectedIds.includes(gpu.id));

    if (gpus.length === 0) {
      return this.createError("Error: GPU not found");
    }

    // --expectedNumEntities fails before any test runs.
    const expectedValue = this.getFlagString(parsed, [
      "n",
      "expectedNumEntities",
    ]);
    if (expectedValue) {
      const expected = parseExpectedNumEntities(expectedValue);
      if ("error" in expected) {
        return this.createError(expected.error);
      }
      if (expected.expected !== node.gpus.length) {
        return this.createError(
          `Error: Expected ${expected.expected} GPU(s) but found ${node.gpus.length}.`,
        );
      }
    }

    const timeoutError = this.validateDiagTimings(parsed);
    if (timeoutError) {
      return timeoutError;
    }

    // Check if any GPU has critical XID errors (XID 79: fallen off bus)
    const criticalXidGpus = gpus.filter((gpu) =>
      gpu.xidErrors.some((xid) => xid.code === 79),
    );

    if (criticalXidGpus.length > 0) {
      const gpuIdList = criticalXidGpus.map((g) => g.id).join(", ");
      return this.createError(
        `Error: Unable to run diagnostics on GPU(s): ${gpuIdList}\n` +
          `GPU has fallen off the bus (XID 79).\n` +
          `This indicates a severe PCIe communication failure.\n\n` +
          `The GPU is not accessible and cannot be tested.\n` +
          `Possible causes:\n` +
          `  - PCIe slot failure\n` +
          `  - GPU hardware failure\n` +
          `  - Power delivery issue\n` +
          `  - System board defect\n\n` +
          `Recommended actions:\n` +
          `  1. System reboot may restore GPU access\n` +
          `  2. If error persists, reseat GPU in PCIe slot\n` +
          `  3. If reseating fails, GPU or motherboard RMA may be required\n` +
          `  4. Check 'dmesg | grep -i xid' for additional details`,
      );
    }

    const iterations = this.getFlagString(parsed, ["iterations"]);
    if (iterations && (!/^\d+$/.test(iterations) || Number(iterations) === 0)) {
      return this.createError("Error: --iterations must be greater than zero.");
    }

    const output = `${suite.heading}\n` + this.simulateDiagnostic(suite, gpus);
    return this.createSuccess(output);
  }

  /**
   * Validate --timeout, --check-interval and the --parameters that interact
   * with them.
   */
  private validateDiagTimings(parsed: ParsedCommand): CommandResult | null {
    const timeoutValue = this.getFlagString(parsed, ["t", "timeout"]);
    let timeout = 0;
    if (timeoutValue) {
      if (!/^\d+$/.test(timeoutValue)) {
        return this.createError(
          `Error: "${timeoutValue}" is not a valid --timeout in seconds.`,
        );
      }
      timeout = Number(timeoutValue);
    }

    const checkInterval = this.getFlagString(parsed, ["check-interval"]);
    if (checkInterval) {
      if (!parsed.flags.has("fail-early")) {
        return this.createError(
          "Error: --check-interval requires --fail-early.",
        );
      }
      const seconds = Number(checkInterval);
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > 300) {
        return this.createError(
          "Error: --check-interval must be between 1 and 300 seconds.",
        );
      }
    }

    const rawParameters = this.getFlagString(parsed, ["p", "parameters"]);
    if (!rawParameters) return null;

    const parsedParameters = parseDiagParameters([rawParameters]);
    if ("error" in parsedParameters) {
      return this.createError(parsedParameters.error);
    }

    const durationError = checkDurationsAgainstTimeout(
      parsedParameters.parameters,
      timeout,
    );
    if (durationError) {
      return this.createError(durationError);
    }

    return null;
  }

  /**
   * Handle health command
   */
  private handleHealth(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Unable to determine current node");
    }

    // dcgmi health has four mutually exclusive operations:
    // --fetch, --set <systems>, --clear, --check
    const ops = [
      this.hasAnyFlag(parsed, ["f", "fetch"]),
      this.hasAnyFlag(parsed, ["s", "set"]),
      this.hasAnyFlag(parsed, ["clear"]),
      this.hasAnyFlag(parsed, ["c", "check"]),
    ];
    const opCount = ops.filter(Boolean).length;
    if (opCount === 0) {
      return this.createError(
        'Missing required flag: one of -f/--fetch, -s/--set, --clear, or -c/--check\nRun "dcgmi health --help" for usage.',
      );
    }
    if (opCount > 1) {
      return this.createError(
        "Error: Only one of -f/--fetch, -s/--set, --clear, or -c/--check may be specified.",
      );
    }

    const group = this.getFlagString(parsed, ["g", "group"], "g") || "g";
    const watchKey = `${node.id}:${group}`;

    if (ops[0]) return this.handleHealthFetch(parsed, watchKey);
    if (ops[1]) return this.handleHealthSet(parsed, watchKey);
    if (ops[2]) {
      this.healthWatches.set(watchKey, new Set());
      return this.createSuccess("Health monitor systems cleared successfully.");
    }

    // Build health check results for each subsystem
    const checks = [
      { system: "Driver", healthy: true },
      { system: "CUDA Runtime", healthy: true },
      { system: "PCIe", healthy: true },
      { system: "Memory", healthy: true },
      { system: "Inforom", healthy: true },
      { system: "Thermal", healthy: true },
      { system: "Power", healthy: true },
      { system: "NVLink", healthy: true },
      { system: "Volatile Double-Bit ECC", healthy: true },
      { system: "Persistence Mode", healthy: true },
    ];

    // Check actual GPU state for issues
    for (const gpu of node.gpus) {
      if (gpu.eccErrors.doubleBit > 0) {
        const memCheck = checks.find((c) => c.system === "Memory");
        if (memCheck) memCheck.healthy = false;
        const eccCheck = checks.find(
          (c) => c.system === "Volatile Double-Bit ECC",
        );
        if (eccCheck) eccCheck.healthy = false;
      }
      if (gpu.temperature > getThermalThresholds(gpu.name || "").maxOp) {
        const thermalCheck = checks.find((c) => c.system === "Thermal");
        if (thermalCheck) thermalCheck.healthy = false;
      }
      if (gpu.xidErrors.length > 0) {
        const pcieCheck = checks.find((c) => c.system === "PCIe");
        if (pcieCheck) pcieCheck.healthy = false;
      }
      if (!gpu.persistenceMode) {
        const persistCheck = checks.find(
          (c) => c.system === "Persistence Mode",
        );
        if (persistCheck) persistCheck.healthy = false;
      }
    }

    // Compute column widths
    const sysWidth = Math.max(
      "System".length,
      ...checks.map((c) => c.system.length),
    );
    const statusWidth = Math.max(
      "Status".length,
      "Healthy".length,
      "Warning".length,
    );
    const sep = `+${"-".repeat(sysWidth + 2)}+${"-".repeat(statusWidth + 2)}+`;

    let output = `Health Monitor Report\n`;
    output += `${sep}\n`;
    output += `| ${"System".padEnd(sysWidth)} | ${"Status".padEnd(statusWidth)} |\n`;
    output += `${sep}\n`;
    for (const check of checks) {
      const status = check.healthy ? "Healthy" : "Warning";
      output += `| ${check.system.padEnd(sysWidth)} | ${status.padEnd(statusWidth)} |\n`;
    }
    output += `${sep}\n`;

    // Append per-GPU detail if issues found
    const hasIssues = node.gpus.some(
      (gpu) =>
        gpu.xidErrors.length > 0 ||
        gpu.eccErrors.doubleBit > 0 ||
        gpu.temperature > 80,
    );
    if (hasIssues) {
      output += `\nDetailed GPU Status:\n`;
      node.gpus.forEach((gpu, idx) => {
        if (
          gpu.xidErrors.length > 0 ||
          gpu.eccErrors.doubleBit > 0 ||
          gpu.temperature > 80
        ) {
          output += `  GPU ${idx}:\n`;
          if (gpu.xidErrors.length > 0) {
            output += `    XID Errors: ${gpu.xidErrors.length}\n`;
          }
          if (gpu.eccErrors.doubleBit > 0) {
            output += `    ECC Errors: ${gpu.eccErrors.doubleBit} uncorrectable\n`;
          }
          if (gpu.temperature > 80) {
            output += `    Temperature: ${Math.round(gpu.temperature)}°C (HIGH)\n`;
          }
        }
      });
    }
    return this.createSuccess(output);
  }

  /**
   * dcgmi health -s/--set <systems>: replace the watched systems for a group.
   */
  private handleHealthSet(
    parsed: ParsedCommand,
    watchKey: string,
  ): CommandResult {
    const raw = parsed.flags.get("s") ?? parsed.flags.get("set");
    const systems =
      typeof raw === "string" ? raw : (parsed.positionalArgs[0] ?? "");
    if (!systems) {
      return this.createError(
        "Error: -s/--set requires a list of systems (e.g. 'a' or 'pmi').",
      );
    }

    const letters = systems.split("");
    const invalid = letters.filter((l) => !(l in HEALTH_SYSTEM_LETTERS));
    if (invalid.length > 0) {
      return this.createError(
        `Error: Invalid health system '${invalid[0]}'. Valid systems: a (all, use alone), d, e, i, m, n, p, t, x.`,
      );
    }
    if (letters.includes("a") && letters.length > 1) {
      return this.createError(
        "Error: System 'a' (all) must be used alone, not combined with other systems.",
      );
    }

    for (const [short, long] of [
      ["u", "update-interval"],
      ["m", "max-keep-age"],
    ]) {
      if (this.hasAnyFlag(parsed, [short, long])) {
        const value = this.getFlagString(parsed, [short, long]);
        if (!/^\d+(\.\d+)?$/.test(value) || Number(value) <= 0) {
          return this.createError(
            `Error: -${short}/--${long} requires a positive number of seconds.`,
          );
        }
      }
    }

    const watched = new Set<HealthWatchSystem>();
    for (const l of letters) {
      HEALTH_SYSTEM_LETTERS[l].forEach((s) => watched.add(s));
    }
    this.healthWatches.set(watchKey, watched);
    return this.createSuccess("Health monitor systems set successfully.");
  }

  /**
   * dcgmi health -f/--fetch: show which systems are watched for a group.
   */
  private handleHealthFetch(
    parsed: ParsedCommand,
    watchKey: string,
  ): CommandResult {
    const watched = this.healthWatches.get(watchKey) ?? new Set();

    if (this.hasAnyFlag(parsed, ["j", "json"])) {
      const body = Object.fromEntries(
        HEALTH_WATCH_SYSTEMS.map((s) => [s, watched.has(s) ? "On" : "Off"]),
      );
      return this.createSuccess(
        `Health monitor systems report\n${JSON.stringify(body, null, 2)}`,
      );
    }

    const title = "Health Monitor Systems Report";
    const nameWidth = Math.max(...HEALTH_WATCH_SYSTEMS.map((s) => s.length));
    // Widen the value column so the title row fits inside the border.
    const valueWidth = Math.max(10, title.length - nameWidth - 3);
    const inner = nameWidth + valueWidth + 5;
    const border = `+${"-".repeat(inner)}+`;
    let output = `${border}\n`;
    output += `| ${title.padEnd(inner - 2)} |\n`;
    output += `+${"=".repeat(nameWidth + 2)}+${"=".repeat(valueWidth + 2)}+\n`;
    for (const s of HEALTH_WATCH_SYSTEMS) {
      const state = watched.has(s) ? "On" : "Off";
      output += `| ${s.padEnd(nameWidth)} | ${state.padEnd(valueWidth)} |\n`;
    }
    output += `+${"-".repeat(nameWidth + 2)}+${"-".repeat(valueWidth + 2)}+\n`;
    return this.createSuccess(output);
  }

  /**
   * Handle group command
   */
  private handleGroup(
    parsed: ParsedCommand,
    _context: CommandContext,
  ): CommandResult {
    // Check for -l or --list flag
    if (this.hasAnyFlag(parsed, ["l", "list"])) {
      return this.createSuccess(
        'No groups configured.\nUse "dcgmi group -c <name>" to create a group.',
      );
    }

    // Check for -c or --create flag
    if (this.hasAnyFlag(parsed, ["c", "create"])) {
      const name = this.getFlagString(parsed, ["c", "create"], "default-group");
      return this.createSuccess(
        `Successfully created group "${name}" with group ID 0.`,
      );
    }

    // Check for -a or --add flag (add GPU to group)
    if (this.hasAnyFlag(parsed, ["a", "add"])) {
      const gpuId = this.getFlagString(parsed, ["a", "add"], "0");
      const groupId = this.getFlagString(parsed, ["g", "group"], "0");
      return this.createSuccess(
        `Add to group ${groupId}: GPU ${gpuId} successfully added.`,
      );
    }

    // Check for -d or --delete flag
    if (this.hasAnyFlag(parsed, ["d", "delete"])) {
      const groupId = this.getFlagString(parsed, ["d", "delete"], "0");
      return this.createSuccess(`Successfully removed group ID ${groupId}.`);
    }

    return this.createError(
      'Missing required flag: -l/--list, -c/--create, -a/--add, or -d/--delete\nRun "dcgmi group --help" for usage.',
    );
  }

  /**
   * Handle stats command
   */
  private handleStats(
    _parsed: ParsedCommand,
    _context: CommandContext,
  ): CommandResult {
    return this.createSuccess(
      'DCGM stats collection not yet configured.\nUse "dcgmi stats -g <group> -e" to enable.',
    );
  }

  /**
   * Handle policy command - comprehensive policy management
   */
  private handlePolicy(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Unable to determine current node");
    }

    const groupId = this.getFlagString(parsed, ["g", "group"], "0");

    // Get current policies
    if (this.hasAnyFlag(parsed, ["get"])) {
      return this.showPolicies(groupId, node);
    }

    // Set a policy
    if (this.hasAnyFlag(parsed, ["set"])) {
      const condition = this.getFlagString(parsed, ["condition"]);
      const threshold = this.getFlagString(parsed, ["threshold"]);
      const action = this.getFlagString(parsed, ["action"], "log");

      if (!condition) {
        return this.createError(
          "Missing --condition. Valid conditions: ecc, thermal, power, pcie, nvlink, xid",
        );
      }

      return this.setPolicy(groupId, condition, threshold, action);
    }

    // Register for notifications
    if (this.hasAnyFlag(parsed, ["reg"])) {
      const condition = this.getFlagString(parsed, ["condition"], "all");
      return this.createSuccess(
        `Successfully registered for policy notifications.\n` +
          `  Group ID: ${groupId}\n` +
          `  Condition: ${condition}\n` +
          `  Callback registered: Yes\n\n` +
          `Policy violations will trigger notifications.`,
      );
    }

    // Unregister
    if (this.hasAnyFlag(parsed, ["unreg"])) {
      return this.createSuccess(
        `Successfully unregistered from policy notifications for group ${groupId}.`,
      );
    }

    // Clear policies
    if (this.hasAnyFlag(parsed, ["clear"])) {
      return this.createSuccess(
        `Successfully cleared all policies for group ${groupId}.\n\n` +
          `All monitoring thresholds have been reset to defaults.`,
      );
    }

    // Default: show help
    return this.showPolicyHelp();
  }

  private showPolicies(groupId: string, node: DGXNode): CommandResult {
    let output = `\x1b[1mDCGM Health Policies - Group ${groupId}\x1b[0m\n`;
    output += `${"─".repeat(70)}\n\n`;

    output += `Group Info:\n`;
    output += `  Group ID:       ${groupId}\n`;
    output += `  GPU Count:      ${node.gpus.length}\n`;
    output += `  Policy Status:  Active\n\n`;

    output += `\x1b[1mActive Policies:\x1b[0m\n`;
    output += `  Condition         | Threshold        | Action    | Status\n`;
    output += `  ${"─".repeat(60)}\n`;
    output += `  ECC Double-Bit    | > 0 errors       | Log+Alert | \x1b[32mEnabled\x1b[0m\n`;
    output += `  ECC Single-Bit    | > 100/day        | Log       | \x1b[32mEnabled\x1b[0m\n`;
    output += `  Thermal           | > 83°C           | Throttle  | \x1b[32mEnabled\x1b[0m\n`;
    output += `  Thermal Critical  | > 90°C           | Shutdown  | \x1b[32mEnabled\x1b[0m\n`;
    output += `  Power             | > 100% TDP       | Log       | \x1b[32mEnabled\x1b[0m\n`;
    output += `  PCIe              | Replay > 1000    | Log       | \x1b[32mEnabled\x1b[0m\n`;
    output += `  NVLink            | CRC > 100        | Log+Alert | \x1b[32mEnabled\x1b[0m\n`;
    output += `  XID Errors        | Any critical     | Log+Alert | \x1b[32mEnabled\x1b[0m\n\n`;

    output += `\x1b[1mRecent Violations:\x1b[0m\n`;
    const violations = this.getRecentViolations(node);
    if (violations.length === 0) {
      output += `  No policy violations in the last 24 hours.\n`;
    } else {
      violations.forEach((v) => {
        output += `  ${v}\n`;
      });
    }

    output += `\n\x1b[1mPolicy Configuration:\x1b[0m\n`;
    output += `  Notification callbacks: Enabled\n`;
    output += `  Log to file:           /var/log/dcgm-policy.log\n`;
    output += `  Alert integration:     Configured\n`;

    return this.createSuccess(output);
  }

  private setPolicy(
    groupId: string,
    condition: string,
    threshold: string,
    action: string,
  ): CommandResult {
    const validConditions = [
      "ecc",
      "thermal",
      "power",
      "pcie",
      "nvlink",
      "xid",
      "memory",
    ];
    const validActions = [
      "none",
      "log",
      "gpureset",
      "alert",
      "throttle",
      "shutdown",
    ];

    if (!validConditions.includes(condition.toLowerCase())) {
      return this.createError(
        `Invalid condition: ${condition}\n\n` +
          `Valid conditions:\n` +
          `  ecc      - ECC memory error threshold\n` +
          `  thermal  - Temperature threshold (°C)\n` +
          `  power    - Power usage threshold (%TDP or Watts)\n` +
          `  pcie     - PCIe replay/error threshold\n` +
          `  nvlink   - NVLink error threshold\n` +
          `  xid      - XID error types to monitor\n` +
          `  memory   - Memory utilization threshold`,
      );
    }

    if (!validActions.includes(action.toLowerCase())) {
      return this.createError(
        `Invalid action: ${action}\n\n` +
          `Valid actions:\n` +
          `  none     - Monitor only, no action\n` +
          `  log      - Log violation to DCGM logs\n` +
          `  alert    - Send alert notification\n` +
          `  gpureset - Attempt GPU reset\n` +
          `  throttle - Reduce GPU clocks\n` +
          `  shutdown - Request safe shutdown`,
      );
    }

    let output = `\x1b[32mPolicy set successfully.\x1b[0m\n\n`;
    output += `Policy Details:\n`;
    output += `  Group ID:   ${groupId}\n`;
    output += `  Condition:  ${condition}\n`;
    output += `  Threshold:  ${threshold || "default"}\n`;
    output += `  Action:     ${action}\n\n`;

    // Show condition-specific info
    switch (condition.toLowerCase()) {
      case "ecc":
        output += `ECC Policy Configuration:\n`;
        output += `  Single-bit errors will be logged at threshold.\n`;
        output += `  Double-bit errors always trigger immediate action.\n`;
        break;
      case "thermal":
        output += `Thermal Policy Configuration:\n`;
        output += `  Temperature monitored continuously.\n`;
        output += `  Throttling begins at warning threshold.\n`;
        output += `  Critical threshold triggers configured action.\n`;
        break;
      case "nvlink":
        output += `NVLink Policy Configuration:\n`;
        output += `  Monitors CRC errors, replay counts, and link status.\n`;
        output += `  Link failures trigger immediate notification.\n`;
        break;
      case "xid":
        output += `XID Policy Configuration:\n`;
        output += `  Critical XIDs (31, 43, 48, 79): Always alert\n`;
        output += `  Warning XIDs (13, 32, 45, 63): Log only\n`;
        output += `  Custom threshold affects warning-level XIDs.\n`;
        break;
    }

    return this.createSuccess(output);
  }

  private showPolicyHelp(): CommandResult {
    let output = `\x1b[1mDCGM Policy Management\x1b[0m\n\n`;
    output += `Usage: dcgmi policy [OPTIONS]\n\n`;
    output += `Policy Commands:\n`;
    output += `  --get                     Show current policies\n`;
    output += `  --set                     Set a policy condition\n`;
    output += `  --reg                     Register for notifications\n`;
    output += `  --unreg                   Unregister from notifications\n`;
    output += `  --clear                   Clear all policies\n\n`;
    output += `Options:\n`;
    output += `  -g, --group <ID>          Specify GPU group (default: 0)\n`;
    output += `  --condition <TYPE>        Policy condition type\n`;
    output += `  --threshold <VALUE>       Threshold for condition\n`;
    output += `  --action <ACTION>         Action on violation\n\n`;
    output += `Conditions:\n`;
    output += `  ecc      - ECC memory errors\n`;
    output += `  thermal  - GPU temperature\n`;
    output += `  power    - Power consumption\n`;
    output += `  pcie     - PCIe errors\n`;
    output += `  nvlink   - NVLink errors\n`;
    output += `  xid      - XID error events\n`;
    output += `  memory   - Memory utilization\n\n`;
    output += `Actions:\n`;
    output += `  none     - Monitor only\n`;
    output += `  log      - Log to DCGM logs\n`;
    output += `  alert    - Send notification\n`;
    output += `  gpureset - Reset GPU\n`;
    output += `  throttle - Reduce clocks\n\n`;
    output += `Examples:\n`;
    output += `  dcgmi policy --get\n`;
    output += `  dcgmi policy --set --condition thermal --threshold 85 --action alert\n`;
    output += `  dcgmi policy --set --condition ecc --threshold 10 --action log\n`;
    output += `  dcgmi policy -g 0 --reg --condition xid\n`;

    return this.createSuccess(output);
  }

  private getRecentViolations(node: DGXNode): string[] {
    const violations: string[] = [];

    // Check for any actual issues in the node
    node.gpus.forEach((gpu: GPU, idx: number) => {
      if (gpu.temperature > 80) {
        violations.push(
          `\x1b[33m[Thermal] GPU ${idx}: Temperature ${Math.round(gpu.temperature)}°C exceeds warning threshold\x1b[0m`,
        );
      }
      if (gpu.eccErrors.doubleBit > 0) {
        violations.push(
          `\x1b[31m[ECC] GPU ${idx}: ${gpu.eccErrors.doubleBit} uncorrectable ECC errors detected\x1b[0m`,
        );
      }
      if (gpu.xidErrors.length > 0) {
        const criticalXids = gpu.xidErrors.filter((x: XIDError) =>
          [31, 43, 48, 79].includes(x.code),
        );
        if (criticalXids.length > 0) {
          violations.push(
            `\x1b[31m[XID] GPU ${idx}: Critical XID error(s) - ${criticalXids.map((x: XIDError) => x.code).join(", ")}\x1b[0m`,
          );
        }
      }
      const inactiveLinks = gpu.nvlinks.filter(
        (l: NVLinkConnection) => l.status !== "Active",
      ).length;
      if (inactiveLinks > 0) {
        violations.push(
          `\x1b[33m[NVLink] GPU ${idx}: ${inactiveLinks} inactive link(s) detected\x1b[0m`,
        );
      }
    });

    return violations;
  }

  /**
   * Handle fieldgroup command
   */
  private handleFieldGroup(
    parsed: ParsedCommand,
    _context: CommandContext,
  ): CommandResult {
    if (this.hasAnyFlag(parsed, ["l", "list"])) {
      let output = `\x1b[1mDCGM Field Groups\x1b[0m\n`;
      output += `${"─".repeat(60)}\n\n`;
      output += `ID | Name                    | Fields | Created\n`;
      output += `${"─".repeat(60)}\n`;
      output += ` 0 | DCGM_DEFAULT            |   15   | System\n`;
      output += ` 1 | DCGM_PROFILING          |   23   | System\n`;
      output += ` 2 | DCGM_JOB_STATS          |   12   | System\n`;
      output += ` 3 | custom_perf             |    8   | User\n`;
      output += `\n`;
      output += `Use 'dcgmi fieldgroup -i <ID>' for field details.\n`;
      return this.createSuccess(output);
    }

    if (this.hasAnyFlag(parsed, ["i", "info"])) {
      const id = this.getFlagString(parsed, ["i", "info"], "0");
      let output = `\x1b[1mField Group Details - ID ${id}\x1b[0m\n`;
      output += `${"─".repeat(50)}\n\n`;
      output += `Group Name: DCGM_DEFAULT\n`;
      output += `Field Count: 15\n\n`;
      output += `Fields:\n`;
      output += `  203  - GPU_TEMP\n`;
      output += `  204  - POWER_USAGE\n`;
      output += `  252  - SM_CLOCK\n`;
      output += `  253  - MEM_CLOCK\n`;
      output += `  310  - PCIE_TX_BYTES\n`;
      output += `  311  - PCIE_RX_BYTES\n`;
      output += `  312  - NVLINK_TX_BYTES\n`;
      output += `  313  - NVLINK_RX_BYTES\n`;
      output += `  1001 - ECC_SBE_TOTAL\n`;
      output += `  1002 - ECC_DBE_TOTAL\n`;
      output += `  1003 - RETIRED_PAGES\n`;
      output += `  155  - GPU_UTILIZATION\n`;
      output += `  156  - MEM_UTILIZATION\n`;
      output += `  254  - FB_USED\n`;
      output += `  255  - FB_FREE\n`;
      return this.createSuccess(output);
    }

    if (this.hasAnyFlag(parsed, ["c", "create"])) {
      const name = this.getFlagString(parsed, ["c", "create"], "new_group");
      return this.createSuccess(
        `Successfully created field group "${name}" with ID 4.`,
      );
    }

    if (this.hasAnyFlag(parsed, ["d", "delete"])) {
      const id = this.getFlagString(parsed, ["d", "delete"]);
      if (!id || id === "0" || id === "1" || id === "2") {
        return this.createError("Cannot delete system field groups.");
      }
      return this.createSuccess(`Successfully deleted field group ID ${id}.`);
    }

    return this.createError(
      'Missing required flag. Run "dcgmi fieldgroup --help" for usage.',
    );
  }

  /**
   * Handle dmon command - device monitoring.
   *
   * Field short names and ids follow the DCGM field reference; the previous
   * table had them wrong (155 is board power, not GPU utilization). Values
   * print as DCGM prints them: floats to three decimals, integers plain.
   *
   * --count defaults to 0, which the reference defines as "runs until
   * interrupted", so with a terminal to stream into this keeps sampling.
   */
  private async handleDmon(
    parsed: ParsedCommand,
    context: CommandContext,
  ): Promise<CommandResult> {
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Unable to determine current node");
    }

    if (this.hasAnyFlag(parsed, ["l", "list"])) {
      return this.createSuccess(this.formatDmonFieldList());
    }

    const fields = this.getFlagString(parsed, ["e", "field-id", "fields"]);
    if (!fields) {
      return this.createError(
        "Error: --field-id is required.\nRun 'dcgmi dmon --list' for the fields this host engine knows.",
      );
    }

    const requested = fields
      .split(",")
      .map((field) => field.trim())
      .filter((field) => field.length > 0);

    const unknown = requested.filter((field) => !/^\d+$/.test(field));
    if (unknown.length > 0) {
      return this.createError(
        `Error: "${unknown[0]}" is not a valid field id.\nRun 'dcgmi dmon --list' for the fields this host engine knows.`,
      );
    }

    const delay = this.getFlagNumber(parsed, ["d", "delay"], 1000);
    if (delay < 1) {
      return this.createError("Error: --delay must be at least 1 millisecond.");
    }

    // 0, the default, means run until interrupted.
    const count = this.getFlagNumber(parsed, ["c", "count"], 0);

    const gpuId = this.getFlagString(parsed, ["i", "entity-id", "gpu-id"]);
    const gpus = gpuId
      ? node.gpus.filter((gpu) => gpu.id === parseInt(gpuId.replace(/\D/g, "")))
      : node.gpus;
    if (gpus.length === 0) {
      return this.createError(`GPU ${gpuId} not found`);
    }

    const header =
      "#Entity   " +
      requested.map((field) => this.dmonColumn(field).padStart(8)).join("  ") +
      "\n";

    const sample = () =>
      gpus
        .map(
          (gpu) =>
            `GPU ${gpu.id}     ` +
            requested
              .map((field) => this.dmonValue(field, gpu).padStart(8))
              .join("  "),
        )
        .join("\n") + "\n";

    const stream = context.stream;
    if (!stream) {
      // Nothing to stream into: emit the requested count, or five samples
      // when it would otherwise never end.
      let output = header;
      for (let i = 0; i < (count || 5); i += 1) output += sample();
      return this.createSuccess(output);
    }

    stream.write(header.replace(/\n/g, "\r\n"));

    let printed = 0;
    while (!stream.aborted && (count === 0 || printed < count)) {
      if (printed > 0) await stream.sleep(delay);
      if (stream.aborted) break;
      stream.write(sample().replace(/\n/g, "\r\n"));
      printed += 1;
    }

    return this.createSuccess("");
  }

  /**
   * Field ids this simulator can report, with the short column name dmon
   * prints. Ids and meanings are from the DCGM field reference.
   */
  private static readonly DMON_FIELDS: Record<
    string,
    { column: string; name: string }
  > = {
    "100": { column: "SMCLK", name: "DCGM_FI_DEV_SM_CLOCK" },
    "101": { column: "MMCLK", name: "DCGM_FI_DEV_MEM_CLOCK" },
    "150": { column: "TMPTR", name: "DCGM_FI_DEV_GPU_TEMP" },
    "155": { column: "POWER", name: "DCGM_FI_DEV_POWER_USAGE" },
    "190": { column: "PSTATE", name: "DCGM_FI_DEV_PSTATE" },
    "203": { column: "GPUTL", name: "DCGM_FI_DEV_GPU_UTIL" },
    "204": { column: "MCUTL", name: "DCGM_FI_DEV_MEM_COPY_UTIL" },
    "252": { column: "FBUSD", name: "DCGM_FI_DEV_FB_USED" },
    "1001": { column: "GRACT", name: "DCGM_FI_PROF_GR_ENGINE_ACTIVE" },
    "1002": { column: "SMACT", name: "DCGM_FI_PROF_SM_ACTIVE" },
    "1003": { column: "SMOCC", name: "DCGM_FI_PROF_SM_OCCUPANCY" },
    "1004": { column: "TENSO", name: "DCGM_FI_PROF_PIPE_TENSOR_ACTIVE" },
    "1005": { column: "DRAMA", name: "DCGM_FI_PROF_DRAM_ACTIVE" },
    "1009": { column: "PCITX", name: "DCGM_FI_PROF_PCIE_TX_BYTES" },
    "1010": { column: "PCIRX", name: "DCGM_FI_PROF_PCIE_RX_BYTES" },
    "1011": { column: "NVLTX", name: "DCGM_FI_PROF_NVLINK_TX_BYTES" },
    "1012": { column: "NVLRX", name: "DCGM_FI_PROF_NVLINK_RX_BYTES" },
  };

  private dmonColumn(field: string): string {
    return DcgmiSimulator.DMON_FIELDS[field]?.column ?? `F${field}`;
  }

  /** DCGM prints floats to three decimals and unknown fields as N/A. */
  private dmonValue(field: string, gpu: GPU): string {
    const utilization = Math.round(gpu.utilization);

    switch (field) {
      case "100":
        return String(gpu.clocksSM);
      case "101":
        return String(gpu.clocksMem);
      case "150":
        return String(Math.round(gpu.temperature));
      case "155":
        return gpu.powerDraw.toFixed(3);
      case "190":
        return utilization > 50 ? "0" : utilization > 10 ? "2" : "8";
      case "203":
        return String(utilization);
      case "204":
        return String(Math.round((gpu.memoryUsed / gpu.memoryTotal) * 100));
      case "252":
        return String(gpu.memoryUsed);
      case "1001":
      case "1002":
        return (utilization / 100).toFixed(3);
      case "1003":
        return (utilization / 150).toFixed(3);
      case "1004":
        return (utilization / 120).toFixed(3);
      case "1005":
        return (utilization / 200).toFixed(3);
      case "1009":
      case "1010":
      case "1011":
      case "1012":
        return String(Math.round(utilization * 1_000_000));
      default:
        return "N/A";
    }
  }

  /** `dcgmi dmon --list`: long name, short column name and field id. */
  private formatDmonFieldList(): string {
    let output =
      "______________________________________________________________\n";
    output +=
      "Long Name                         Short Name            Field Id\n";
    output +=
      "______________________________________________________________\n";

    for (const [id, field] of Object.entries(DcgmiSimulator.DMON_FIELDS)) {
      output += `${field.name.padEnd(34)}${field.column.padEnd(22)}${id}\n`;
    }

    return output;
  }
}
