import type { CommandResult, CommandContext } from "@/types/commands";
import type { ParsedCommand } from "@/utils/commandParser";
import type { GPU, MIGInstance, DGXNode } from "@/types/hardware";
import {
  BaseSimulator,
  type SimulatorMetadata,
} from "@/simulators/BaseSimulator";
import { MIG_PROFILES } from "@/utils/clusterFactory";
import { generateTimestamp } from "@/utils/outputTemplates";
import { getHardwareSpecs } from "@/data/hardwareSpecs";
import { getInternalTopology, buildTopoMatrix } from "@/data/dgxInternals";
import {
  DISPLAY_FORMATTERS,
  getThermalThresholds,
} from "@/simulators/nvidiaSmiFormatters";
import {
  getMigProfileMemoryGiB,
  getMigProfilePlacements,
  getMigProfileSMs,
  getMigProfiles,
} from "@/simulators/migProfiles";
import type { SystemType } from "@/data/hardwareSpecs";
import {
  COMPUTE_APPS_QUERY_FIELD_INDEX,
  GPU_QUERY_FIELDS,
  GPU_QUERY_FIELD_INDEX,
  REMAPPED_ROWS_QUERY_FIELDS,
  REMAPPED_ROWS_QUERY_FIELD_INDEX,
  type QueryFieldSpec,
} from "@/simulators/nvidiaSmiQueryFields";
import { applyRemediation } from "@/utils/remediationEngine";
import {
  NVLINK_BW_MODES,
  defaultNvlinkSettings,
  formatNvlinkBridgeCheck,
  formatNvlinkBwMode,
  formatNvlinkCapabilities,
  formatNvlinkCrcErrorCounters,
  formatNvlinkErrorCounters,
  formatNvlinkInfo,
  formatNvlinkLinkWidth,
  formatNvlinkLowPowerInfo,
  formatNvlinkPciBusId,
  formatNvlinkRemoteLinkInfo,
  formatNvlinkStatus,
  formatNvlinkThroughput,
  lanesPerLink,
  type NvlinkBwMode,
  type NvlinkSelection,
  type NvlinkSettings,
} from "@/simulators/nvidiaSmiNvlink";

/**
 * nvidia-smi's generic rejection for a malformed argument combination, used for
 * every --format violation: "csv" is mandatory and json/xml are not values it
 * accepts.
 */
const INVALID_ARGS_ERROR =
  "Invalid combination of input arguments. Please run 'nvidia-smi -h' for help.";

interface QueryFormatOptions {
  noHeader: boolean;
  noUnits: boolean;
}

function getArchitecture(systemType?: string): string {
  if (!systemType) return "Ampere";
  const specs = getHardwareSpecs(systemType);
  return specs.system.generation;
}

const TOPO_LEGEND = `
Legend:

  X    = Self
  SYS  = Connection traversing PCIe as well as the SMP interconnect between NUMA nodes (e.g., QPI/UPI)
  NODE = Connection traversing PCIe as well as the interconnect between PCIe Host Bridges within a NUMA node
  PHB  = Connection traversing PCIe as well as a PCIe Host Bridge (typically the CPU)
  PXB  = Connection traversing multiple PCIe bridges (without traversing the PCIe Host Bridge)
  PIX  = Connection traversing at most a single PCIe bridge
  NV#  = Connection traversing a bonded set of # NVLinks
`;

export class NvidiaSmiSimulator extends BaseSimulator {
  /**
   * NVLink tunables per `${nodeId}:${gpuId}`.
   *
   * These are link-layer settings rather than cluster state, so they live for
   * the lifetime of the simulator (a terminal session) instead of in the
   * simulation store.
   */
  private nvlinkSettings = new Map<string, NvlinkSettings>();

  constructor() {
    super();
    this.registerCommands();
    this.registerValidFlagsAndSubcommands();
    // Initialize definition registry for enhanced validation (async, but fire-and-forget)
    this.initializeDefinitionRegistry();
  }

  /**
   * Register valid flags and subcommands for fuzzy matching
   */
  private registerValidFlagsAndSubcommands(): void {
    // Register valid root-level flags
    this.registerValidFlags([
      { short: "h", long: "help" },
      { short: "v", long: "version" },
      { short: "L", long: "list-gpus" },
      { short: "B", long: "list-excluded-gpus" },
      { short: "q", long: "query" },
      { short: "i", long: "id" },
      { short: "f", long: "filename" },
      { short: "x", long: "xml-format" },
      { short: "d", long: "display" },
      { short: "l", long: "loop" },
      { long: "dtd" },
      { long: "mig" },
      { long: "pl" },
      { long: "pm" },
      { long: "query-gpu" },
      { long: "query-compute-apps" },
      { long: "query-remapped-rows" },
      { long: "query-retired-pages" },
      { long: "query-supported-clocks" },
      { long: "query-accounted-apps" },
      { long: "help-query-gpu" },
      { long: "format" },
      { short: "e", long: "ecc-config" },
      { short: "p", long: "reset-ecc-errors" },
      { short: "c", long: "compute-mode" },
      { long: "lgc", aliases: ["lock-gpu-clocks"] },
      { long: "rgc", aliases: ["reset-gpu-clocks"] },
      { short: "r", long: "gpu-reset" },
    ]);

    // Register valid subcommands
    this.registerValidSubcommands([
      "nvlink",
      "topo",
      "mig",
      "drain",
      "boost-slider",
      "clocks",
      "pci",
      "dmon",
      "pmon",
    ]);
  }

  /**
   * Register all nvidia-smi subcommands with metadata
   */
  private registerCommands(): void {
    this.registerCommand("nvlink", this.handleNvlink.bind(this), {
      name: "nvlink",
      description: "Display NVLink status",
      usage: "nvidia-smi nvlink [OPTIONS]",
      flags: [
        { short: "i", description: "Select GPU by index", takesValue: true },
        { short: "l", description: "Select NVLink by id", takesValue: true },
        { long: "status", short: "s", description: "Display NVLink status" },
        {
          long: "capabilities",
          short: "c",
          description: "Display NVLink capabilities",
        },
        {
          long: "pcibusid",
          short: "p",
          description: "Display remote device PCI bus id",
        },
        {
          long: "remotelinkinfo",
          short: "R",
          description: "Display remote device and link",
        },
        {
          long: "errorcounters",
          short: "e",
          description: "Display NVLink error counters",
        },
        {
          long: "crcerrorcounters",
          short: "ec",
          description: "Display per-lane CRC errors",
        },
        {
          long: "reseterrorcounters",
          short: "re",
          description: "Reset NVLink error counters",
        },
        {
          long: "getthroughput",
          short: "gt",
          description: "Display throughput counters (d=payload, r=raw)",
          takesValue: true,
        },
        { long: "-info", description: "Display NVLink device information" },
        {
          long: "-sLowPwrThres",
          description: "Set low power threshold",
          takesValue: true,
        },
        { long: "-gLowPwrInfo", description: "Query low power information" },
        {
          long: "-sBwMode",
          description: "Set bandwidth mode (FULL, OFF, MIN, HALF, 3QUARTER)",
          takesValue: true,
        },
        { long: "-gBwMode", description: "Query bandwidth mode" },
        {
          long: "-sLWidth",
          description: "Set active link width",
          takesValue: true,
        },
        { long: "-gLWidth", description: "Query active link width" },
        { long: "-cBridge", description: "Check NVLink bridge presence" },
      ],
      examples: [
        "nvidia-smi nvlink --status",
        "nvidia-smi nvlink -s -i 0",
        "nvidia-smi nvlink -e",
        "nvidia-smi nvlink -gt d",
      ],
    });

    this.registerCommand("topo", this.handleTopo.bind(this), {
      name: "topo",
      description: "Display GPU topology",
      usage: "nvidia-smi topo [OPTIONS]",
      flags: [
        { long: "matrix", short: "m", description: "Display topology matrix" },
      ],
      examples: ["nvidia-smi topo -m"],
    });

    this.registerCommand("dmon", this.handleDmon.bind(this), {
      name: "dmon",
      description: "Display device monitoring stats",
      usage: "nvidia-smi dmon [OPTIONS]",
      flags: [
        { long: "select", short: "s", description: "Select stats to display" },
        { long: "delay", short: "d", description: "Display delay in seconds" },
        { long: "count", short: "c", description: "Collect count" },
        { long: "id", short: "i", description: "Target GPU" },
      ],
      examples: ["nvidia-smi dmon", "nvidia-smi dmon -s pucm"],
    });

    this.registerCommand("pmon", this.handlePmon.bind(this), {
      name: "pmon",
      description: "Display process monitoring stats",
      usage: "nvidia-smi pmon [OPTIONS]",
      flags: [
        {
          long: "select",
          short: "s",
          description: "Select stats to display (u=util, m=mem)",
        },
        { long: "delay", short: "d", description: "Display delay in seconds" },
        { long: "count", short: "c", description: "Collect count" },
        { long: "id", short: "i", description: "Target GPU" },
      ],
      examples: ["nvidia-smi pmon", "nvidia-smi pmon -s m"],
    });

    this.registerCommand("mig", this.handleMig.bind(this), {
      name: "mig",
      description: "Manage MIG (Multi-Instance GPU) configuration",
      usage: "nvidia-smi mig [OPTIONS]",
      flags: [
        { short: "i", long: "id", description: "GPU ID", takesValue: true },
        { long: "lgip", description: "List GPU instance profiles" },
        { long: "lgi", description: "List GPU instances" },
        { long: "cgi", description: "Create GPU instances", takesValue: true },
        { long: "dgi", description: "Destroy GPU instances" },
        {
          short: "C",
          long: "create-compute",
          description: "Create compute instances",
        },
      ],
      examples: [
        "nvidia-smi mig -lgip",
        "nvidia-smi mig -lgi",
        "nvidia-smi mig -i 0 -cgi 19,19,19 -C",
        "nvidia-smi mig -i 0 -dgi",
      ],
    });
  }

  getMetadata(): SimulatorMetadata {
    return {
      name: "nvidia-smi",
      version: "535.129.03",
      description: "NVIDIA System Management Interface",
      commands: Array.from(this.commandMetadata.values()),
    };
  }

  /**
   * Handle --version flag
   */
  protected handleVersion(): CommandResult {
    const node = this.getNode({
      currentNode: "",
      currentPath: "",
      environment: {},
      history: [],
    });
    const driverVersion = node?.nvidiaDriverVersion || "535.129.03";
    const cudaVersion = node?.cudaVersion || "12.2";

    let output = `NVIDIA-SMI version  : ${driverVersion}\n`;
    output += `NVML version        : ${driverVersion}\n`;
    output += `DRIVER version      : ${driverVersion}\n`;
    output += `CUDA Version        : ${cudaVersion}\n`;

    return this.createSuccess(output);
  }

  execute(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult | Promise<CommandResult> {
    parsed = this.parseWithSchema(parsed.raw);
    // Handle root-level flags (--version, --help, -v, -h)
    if (this.hasAnyFlag(parsed, ["version", "v"])) {
      return this.handleVersion();
    }

    if (this.hasAnyFlag(parsed, ["help", "h"])) {
      const subcommand = parsed.subcommands[0];
      return (
        this.getHelpFromRegistry("nvidia-smi", parsed) ||
        this.handleHelp(subcommand)
      );
    }

    // Validate flags using registry (with fallback to fuzzy matching)
    if (parsed.subcommands.length === 0) {
      const flagError = this.validateFlagsWithRegistry(parsed, "nvidia-smi");
      if (flagError) {
        return flagError;
      }
    }

    // Handle subcommands
    const subcommand = parsed.subcommands[0];
    if (subcommand) {
      // Check for help on subcommand
      if (this.hasAnyFlag(parsed, ["help", "h"])) {
        return this.handleHelp(subcommand);
      }

      const handler = this.getCommand(subcommand);
      if (handler) {
        return this.safeExecuteHandler(handler, parsed, context);
      }
    }

    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    // Handle MIG operations via flags (nvidia-smi mig is handled via subcommand)
    if (parsed.flags.has("mig")) {
      return this.handleMigFlag(parsed, context);
    }

    // Handle power limit
    if (parsed.flags.has("pl")) {
      return this.handlePowerLimit(parsed, context);
    }

    // Handle ECC error reset. `-p` is the advertised short form of
    // --reset-ecc-errors (see registered flags); the parser does not normalize
    // short→long, so both must be checked here.
    if (this.hasAnyFlag(parsed, ["p", "reset-ecc-errors"])) {
      return this.handleResetEcc(parsed, context);
    }

    // Handle persistence mode
    if (parsed.flags.has("pm")) {
      return this.handlePersistenceMode(parsed, context);
    }

    // Handle GPU reset
    if (this.hasAnyFlag(parsed, ["r", "gpu-reset"])) {
      return this.handleGpuReset(parsed, context);
    }

    // Handle -L (list GPUs)
    if (this.hasAnyFlag(parsed, ["L", "list-gpus"])) {
      return this.handleListGPUs(context);
    }

    // Handle --help-query-gpu (list the fields --query-gpu accepts)
    if (parsed.flags.has("help-query-gpu")) {
      return this.handleHelpQueryGpu();
    }

    // Handle the CSV query options (--query-gpu and friends)
    const csvQuery = this.handleCsvQuery(parsed, node);
    if (csvQuery) {
      return csvQuery;
    }

    // Handle -d/--display flag for selective information display
    const displayValue = this.getFlagString(parsed, ["d", "display"]);
    if (displayValue) {
      const gpuIdStr = this.getFlagString(parsed, ["i", "id"]);
      let targetGpuId: number | undefined = undefined;

      if (gpuIdStr) {
        const validationError = this.validateGpuIndexString(gpuIdStr, node);
        if (validationError) {
          return validationError;
        }
        targetGpuId = parseInt(gpuIdStr);
      }

      const visibleGPUs = node.gpus.filter(
        (gpu) => !this.hasGPUFallenOffBus(gpu),
      );
      const selectedGPUs =
        targetGpuId !== undefined
          ? visibleGPUs.filter((g) => g.id === targetGpuId)
          : visibleGPUs;

      return this.handleDisplayFlag(displayValue, selectedGPUs, node);
    }

    // Handle query operations
    if (this.hasAnyFlag(parsed, ["q", "query"])) {
      const gpuIdStr = this.getFlagString(parsed, ["i", "id"]);
      let targetGpuId: number | undefined = undefined;

      if (gpuIdStr) {
        const validationError = this.validateGpuIndexString(gpuIdStr, node);
        if (validationError) {
          return validationError;
        }
        targetGpuId = parseInt(gpuIdStr);
      }

      // If querying specific GPU, check if it has fallen off the bus
      if (targetGpuId !== undefined) {
        const targetGpu = node.gpus.find((g) => g.id === targetGpuId);
        if (targetGpu && this.hasGPUFallenOffBus(targetGpu)) {
          return this.createError(
            `Unable to query GPU ${targetGpuId}: GPU has fallen off the bus (XID 79).\n` +
              `Check 'dmesg | grep -i xid' for details. GPU reset or system reboot may be required.`,
          );
        }
      }

      // Filter out GPUs with XID 79 for query display
      const visibleGPUs = node.gpus.filter(
        (gpu) => !this.hasGPUFallenOffBus(gpu),
      );
      return {
        output: this.formatQuery(visibleGPUs, node, targetGpuId),
        exitCode: 0,
      };
    }

    // Default: show basic GPU listing
    // Handle -i flag for filtering specific GPU in default view
    const defaultGpuIdStr = this.getFlagString(parsed, ["i", "id"]);
    if (defaultGpuIdStr) {
      const validationError = this.validateGpuIndexString(
        defaultGpuIdStr,
        node,
      );
      if (validationError) {
        return validationError;
      }
      const targetGpuId = parseInt(defaultGpuIdStr);
      const targetGpu = node.gpus.find((g) => g.id === targetGpuId);
      if (targetGpu && this.hasGPUFallenOffBus(targetGpu)) {
        return this.createError(
          `Unable to query GPU ${targetGpuId}: GPU has fallen off the bus (XID 79).\n` +
            `Check 'dmesg | grep -i xid' for details. GPU reset or system reboot may be required.`,
        );
      }
      // Show just the specified GPU
      const filteredGPUs = node.gpus.filter(
        (g) => g.id === targetGpuId && !this.hasGPUFallenOffBus(g),
      );
      return {
        output: this.formatDefault(filteredGPUs, node.gpus.length),
        exitCode: 0,
      };
    }

    // Filter out GPUs that have fallen off the bus (XID 79)
    const visibleGPUs = node.gpus.filter(
      (gpu) => !this.hasGPUFallenOffBus(gpu),
    );
    return {
      output: this.formatDefault(visibleGPUs, node.gpus.length),
      exitCode: 0,
    };
  }

  private getNode(context: CommandContext) {
    const cluster = this.resolveCluster(context);
    return (
      cluster.nodes.find((n) => n.id === context.currentNode) ||
      cluster.nodes[0]
    );
  }

  /**
   * Check if GPU has critical XID error that makes it unavailable (XID 79: GPU fallen off the bus)
   */
  private hasGPUFallenOffBus(gpu: GPU): boolean {
    return gpu.xidErrors.some((xid) => xid.code === 79);
  }

  /**
   * Validate GPU index from -i/--id flag
   * Returns error result if invalid, null if valid
   */
  private validateGpuIndexString(
    gpuIdStr: string,
    node: DGXNode,
  ): CommandResult | null {
    const maxGpuIndex = node.gpus.length - 1;

    // Check for non-numeric input
    if (!/^\d+$/.test(gpuIdStr)) {
      return this.createError(
        `Invalid GPU index '${gpuIdStr}'. Expected numeric value (0-${maxGpuIndex}).`,
      );
    }

    const gpuId = parseInt(gpuIdStr);

    // Check for out-of-range index
    if (gpuId < 0 || gpuId > maxGpuIndex) {
      return this.createError(
        `Unable to query GPU ${gpuId}: GPU not found. Valid GPU indices: 0-${maxGpuIndex}`,
      );
    }

    return null; // Valid
  }

  /**
   * Handle nvidia-smi -L (list GPUs)
   */
  private handleListGPUs(context: CommandContext): CommandResult {
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    let output = "";
    const visibleGPUs = node.gpus.filter(
      (gpu) => !this.hasGPUFallenOffBus(gpu),
    );

    if (visibleGPUs.length === 0) {
      output = "No devices were found\n";
    } else {
      visibleGPUs.forEach((gpu) => {
        output += `GPU ${gpu.id}: ${gpu.name} (UUID: ${gpu.uuid})\n`;
      });
    }

    return this.createSuccess(output);
  }

  /**
   * nvidia-smi's CSV query options (--query-gpu, --query-compute-apps,
   * --query-remapped-rows). They share one --format contract, so presence
   * detection, format parsing and rendering all run through this path.
   *
   * Returns null when the command line carries no query option.
   */
  private handleCsvQuery(
    parsed: ParsedCommand,
    node: DGXNode,
  ): CommandResult | null {
    // Declared in nvidia-smi.json, so the flag validator accepts them; without
    // a handler they used to fall through to the default GPU table, which is
    // worse than saying so.
    for (const option of [
      "query-supported-clocks",
      "query-accounted-apps",
      "query-retired-pages",
    ]) {
      if (parsed.flags.has(option)) {
        return this.createError(
          `nvidia-smi: --${option} is not implemented in this simulator.\n` +
            `Supported query options: --query-gpu, --query-compute-apps, --query-remapped-rows.`,
        );
      }
    }

    const hasQueryGpu = parsed.flags.has("query-gpu");
    const hasComputeApps = parsed.flags.has("query-compute-apps");
    const hasRemappedRows = parsed.flags.has("query-remapped-rows");

    if (!hasQueryGpu && !hasComputeApps && !hasRemappedRows) {
      return null;
    }

    // Query options cannot be combined with each other or with -q/-x.
    const combined =
      [hasQueryGpu, hasComputeApps, hasRemappedRows].filter(Boolean).length > 1;
    if (
      combined ||
      this.hasAnyFlag(parsed, ["q", "query", "x", "xml-format"])
    ) {
      return this.createError(INVALID_ARGS_ERROR);
    }

    const format = this.parseQueryFormat(parsed);
    if ("error" in format) {
      return format.error;
    }

    // -i/--id narrows every query option to the selected GPU(s).
    const selection = this.selectQueryGpus(parsed, node);
    if ("error" in selection) {
      return selection.error;
    }
    const gpus = selection.gpus;

    if (hasQueryGpu) {
      const fields = this.getFlagString(parsed, ["query-gpu"]);
      // "count" reports the GPUs in the system, so it must not shrink with -i.
      const gpuCount = node.gpus.filter(
        (gpu) => !this.hasGPUFallenOffBus(gpu),
      ).length;
      return this.renderCsvQuery(
        fields,
        GPU_QUERY_FIELD_INDEX,
        gpus.map((gpu) => ({ gpu, node, gpuCount })),
        format.options,
      );
    }

    if (hasRemappedRows) {
      const fields =
        this.getFlagString(parsed, ["query-remapped-rows"]) ||
        // Bare --query-remapped-rows reports the whole row-remapper record.
        REMAPPED_ROWS_QUERY_FIELDS.map((f) => f.name).join(",");
      return this.renderCsvQuery(
        fields,
        REMAPPED_ROWS_QUERY_FIELD_INDEX,
        gpus.map((gpu) => ({ gpu })),
        format.options,
      );
    }

    // --query-compute-apps. This cluster runs no compute processes (the default
    // table reports "No running processes found"), so the header is printed with
    // no data rows, exactly as nvidia-smi does on an idle node.
    const fields = this.getFlagString(parsed, ["query-compute-apps"]);
    return this.renderCsvQuery(
      fields,
      COMPUTE_APPS_QUERY_FIELD_INDEX,
      [],
      format.options,
    );
  }

  /**
   * Parse --format. nvidia-smi takes a comma separated list in which csv is
   * mandatory and the only other accepted options are noheader and nounits;
   * there is no json or xml value for --format (XML is -x/--xml-format).
   */
  private parseQueryFormat(
    parsed: ParsedCommand,
  ): { options: QueryFormatOptions } | { error: CommandResult } {
    const raw = this.getFlag(parsed, ["format"]);

    // Missing --format, or --format with no value, is an argument error:
    // "csv" is mandatory for every query option.
    if (typeof raw !== "string" || raw.trim() === "") {
      return { error: this.createError(INVALID_ARGS_ERROR) };
    }

    const tokens = raw
      .split(",")
      .map((token) => token.trim().toLowerCase())
      .filter((token) => token.length > 0);

    const unknown = tokens.filter(
      (token) => !["csv", "noheader", "nounits"].includes(token),
    );
    if (unknown.length > 0 || !tokens.includes("csv")) {
      return { error: this.createError(INVALID_ARGS_ERROR) };
    }

    return {
      options: {
        noHeader: tokens.includes("noheader"),
        noUnits: tokens.includes("nounits"),
      },
    };
  }

  /** Apply -i/--id to a query, skipping GPUs that have fallen off the bus. */
  private selectQueryGpus(
    parsed: ParsedCommand,
    node: DGXNode,
  ): { gpus: GPU[] } | { error: CommandResult } {
    const visibleGPUs = node.gpus.filter(
      (gpu) => !this.hasGPUFallenOffBus(gpu),
    );

    const gpuIdStr = this.getFlagString(parsed, ["i", "id"]);
    if (!gpuIdStr) {
      return { gpus: visibleGPUs };
    }

    const validationError = this.validateGpuIndexString(gpuIdStr, node);
    if (validationError) {
      return { error: validationError };
    }

    const targetGpuId = parseInt(gpuIdStr);
    const target = node.gpus.find((gpu) => gpu.id === targetGpuId);
    if (target && this.hasGPUFallenOffBus(target)) {
      return {
        error: this.createError(
          `Unable to query GPU ${targetGpuId}: GPU has fallen off the bus (XID 79).\n` +
            `Check 'dmesg | grep -i xid' for details. GPU reset or system reboot may be required.`,
        ),
      };
    }

    return { gpus: visibleGPUs.filter((gpu) => gpu.id === targetGpuId) };
  }

  /**
   * Render one CSV query. The header echoes each field as it was requested and
   * appends the unit annotation ("memory.total [MiB]"); values carry the unit
   * too unless --format includes nounits.
   */
  private renderCsvQuery<TRow>(
    fields: string,
    index: Map<string, QueryFieldSpec<TRow>>,
    rows: TRow[],
    options: QueryFormatOptions,
  ): CommandResult {
    const requested = fields
      .split(",")
      .map((field) => field.trim())
      .filter((field) => field.length > 0);

    if (requested.length === 0) {
      return this.createError(INVALID_ARGS_ERROR);
    }

    // nvidia-smi stops at the first field it does not recognise.
    const resolved: QueryFieldSpec<TRow>[] = [];
    for (const field of requested) {
      const spec = index.get(field.toLowerCase());
      if (!spec) {
        return this.createError(
          `Field "${field}" is not a valid field to query.\n` +
            `Run 'nvidia-smi --help-query-gpu' for a list of valid fields.`,
        );
      }
      resolved.push(spec);
    }

    let output = "";
    if (!options.noHeader) {
      output +=
        requested
          .map((field, i) => {
            const unit = resolved[i].unit;
            return unit
              ? `${field.toLowerCase()} [${unit}]`
              : field.toLowerCase();
          })
          .join(", ") + "\n";
    }

    for (const row of rows) {
      output +=
        resolved
          .map((spec) => {
            const value = spec.value(row);
            return spec.unit && !options.noUnits
              ? `${value} ${spec.unit}`
              : value;
          })
          .join(", ") + "\n";
    }

    return this.createSuccess(output);
  }

  /** --help-query-gpu: every field --query-gpu accepts, with its description. */
  private handleHelpQueryGpu(): CommandResult {
    const width = GPU_QUERY_FIELDS.reduce(
      (max, field) => Math.max(max, field.name.length),
      0,
    );

    let output = `List of valid properties to query for the switch "--query-gpu":\n\n`;
    for (const field of GPU_QUERY_FIELDS) {
      output += `"${field.name}"${" ".repeat(width - field.name.length)}  ${field.description}\n`;
      for (const alias of field.aliases ?? []) {
        output += `"${alias}"${" ".repeat(Math.max(0, width - alias.length))}  Alias for "${field.name}"\n`;
      }
    }
    output += `\nUse --format=csv[,noheader][,nounits] to select the output format.\n`;
    return this.createSuccess(output);
  }

  /**
   * Handle -d/--display flag for selective information display
   * Supports: MEMORY, UTILIZATION, ECC, TEMPERATURE, POWER, CLOCK, COMPUTE, PIDS,
   * PERFORMANCE, SUPPORTED_CLOCKS, PAGE_RETIREMENT, ACCOUNTING, ENCODER_STATS,
   * SUPPORTED_GPU_TARGET_TEMP, VOLTAGE, FBC_STATS, ROW_REMAPPER, RESET_STATUS
   */
  private handleDisplayFlag(
    displayType: string,
    gpus: GPU[],
    node: DGXNode,
  ): CommandResult {
    const displayTypes = displayType
      .toUpperCase()
      .split(",")
      .map((d) => d.trim());

    // nvidia-smi checks the display type before it reads any GPU, so an
    // unrecognised one fails outright instead of appearing as a note inside
    // an otherwise normal log.
    const unknown = displayTypes.find((dtype) => !DISPLAY_FORMATTERS[dtype]);
    if (unknown) {
      return this.createError(
        `Unknown display type: ${unknown}\n\n` +
          `Valid display types are:\n` +
          Object.keys(DISPLAY_FORMATTERS)
            .map((name) => `    ${name}`)
            .join("\n") +
          `\n\nXID errors are not one of them: the driver logs them to the\n` +
          `kernel ring buffer, so read them with 'dmesg | grep -i xid', or\n` +
          `see the per-GPU health summary with 'nvidia-smi -q'.`,
      );
    }

    const timestamp = new Date().toISOString();
    const driverVersion = node?.nvidiaDriverVersion || "535.129.03";

    let output = `==============NVSMI LOG==============\n\n`;
    output += `Timestamp                                 : ${timestamp}\n`;
    output += `Driver Version                            : ${driverVersion}\n`;
    output += `CUDA Version                              : ${node?.cudaVersion || "12.2"}\n\n`;
    output += `Attached GPUs                             : ${gpus.length}\n`;

    for (const gpu of gpus) {
      output += `\nGPU ${gpu.id.toString().padStart(8, "0")}\n`;

      for (const dtype of displayTypes) {
        // Every type was checked above, so a formatter is always there.
        output += DISPLAY_FORMATTERS[dtype](gpu, node);
      }
    }

    return this.createSuccess(output);
  }

  /**
   * Handle MIG mode enable/disable via -mig flag
   */
  private handleMigFlag(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    const gpuId = this.getFlagNumber(parsed, ["i", "id"], 0);
    const migValue = parsed.flags.get("mig");
    const enable = migValue === "1" || migValue === true;

    this.resolveMutator(context).setMIGMode(node.id, gpuId, enable);

    if (enable) {
      return this.createSuccess(
        `Enabled MIG mode for GPU ${gpuId}. All GPU applications running on the device will be terminated.\n` +
          `GPU ${gpuId}: Reboot required.\n` +
          `Note: On Ampere or later GPUs, the GPU must be reset for MIG mode to take effect.`,
      );
    }

    return this.createSuccess(`Disabled MIG mode for GPU ${gpuId}.`);
  }

  /**
   * Handle power limit setting via -pl flag
   */
  private handlePowerLimit(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    const gpuId = this.getFlagNumber(parsed, ["i", "id"], 0);
    const powerLimit = this.getFlagNumber(parsed, ["pl"], 0);

    if (powerLimit < 100 || powerLimit > node.gpus[gpuId].powerLimit) {
      return this.createError(
        `Error: Power limit must be between 100 and ${node.gpus[gpuId].powerLimit} W`,
      );
    }

    const gpu = node.gpus[gpuId];
    const result = applyRemediation(gpu, node, "set-power-limit");
    const updates: Partial<GPU> = { powerLimit };
    if (result.outcome === "fixed" && result.gpuUpdates) {
      Object.assign(updates, result.gpuUpdates);
    }
    this.resolveMutator(context).updateGPU(node.id, gpuId, updates);

    return this.createSuccess(
      result.outcome === "fixed"
        ? `Power limit for GPU ${gpuId} set to ${powerLimit} W\n${result.message}`
        : `Power limit for GPU ${gpuId} set to ${powerLimit} W`,
    );
  }

  /**
   * Handle persistence mode via -pm flag
   */
  private handlePersistenceMode(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    const gpuId = this.getFlagNumber(parsed, ["i", "id"], 0);
    const enable = parsed.flags.get("pm") === "1";

    this.resolveMutator(context).updateGPU(node.id, gpuId, {
      persistenceMode: enable,
    });

    return this.createSuccess(
      `Persistence mode ${enable ? "enabled" : "disabled"} for GPU ${gpuId}`,
    );
  }

  /**
   * Handle GPU reset via --gpu-reset flag
   */
  private handleGpuReset(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    const gpuIdStr = this.getFlagString(parsed, ["i", "id"]);
    if (gpuIdStr === undefined) {
      return this.createError(
        "Error: GPU reset requires -i flag to specify GPU ID\nUsage: nvidia-smi --gpu-reset -i <gpu_id>",
      );
    }

    const validationError = this.validateGpuIndexString(gpuIdStr, node);
    if (validationError) {
      return validationError;
    }

    const gpuId = parseInt(gpuIdStr);
    const gpu = node.gpus[gpuId];
    if (!gpu) {
      return this.createError(`Error: GPU ${gpuId} not found`);
    }

    const result = applyRemediation(gpu, node, "gpu-reset");

    if (result.outcome === "fixed" && result.gpuUpdates) {
      this.resolveMutator(context).updateGPU(node.id, gpuId, result.gpuUpdates);
      return this.createSuccess(
        `GPU ${gpuId} reset successfully.\n` +
          `All compute applications using GPU ${gpuId} have been terminated.\n` +
          `Monitor 'dmesg' for XID recurrence. If errors persist, hardware RMA may be required.`,
      );
    }

    // No fault to clear -> a reset still "succeeds" as a no-op.
    if (result.outcome === "not-applicable") {
      return this.createSuccess(
        `GPU ${gpuId} reset successfully.\n` +
          `All compute applications using GPU ${gpuId} have been terminated.`,
      );
    }

    // blocked (alloc) or insufficient (off-bus / nvlink / rma).
    return this.createError(`Unable to reset GPU ${gpuId}: ${result.message}`);
  }

  /**
   * Handle --reset-ecc-errors flag
   */
  private handleResetEcc(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }
    const gpuIdStr = this.getFlagString(parsed, ["i", "id"]);
    if (gpuIdStr === undefined) {
      return this.createError(
        "Error: --reset-ecc-errors requires -i flag to specify GPU ID\nUsage: nvidia-smi -i <gpu_id> --reset-ecc-errors",
      );
    }
    const validationError = this.validateGpuIndexString(gpuIdStr, node);
    if (validationError) {
      return validationError;
    }
    const gpuId = parseInt(gpuIdStr);
    const gpu = node.gpus[gpuId];
    if (!gpu) {
      return this.createError(`Error: GPU ${gpuId} not found`);
    }

    const result = applyRemediation(gpu, node, "reset-ecc-errors");
    if (result.outcome === "fixed" && result.gpuUpdates) {
      this.resolveMutator(context).updateGPU(node.id, gpuId, result.gpuUpdates);
      return this.createSuccess(
        `Successfully reset ECC error counts for GPU ${gpuId}.`,
      );
    }
    if (result.outcome === "not-applicable") {
      return this.createSuccess(`No ECC errors to reset for GPU ${gpuId}.`);
    }
    return this.createError(
      `Unable to reset ECC errors for GPU ${gpuId}: ${result.message}`,
    );
  }

  /**
   * Handle dmon subcommand - device monitoring.
   *
   * Without -c the real tool prints one line per GPU per interval and keeps
   * going until it is interrupted, which is the whole reason to reach for it
   * during a stress test. When the terminal gives us somewhere to stream, do
   * that; otherwise fall back to a fixed number of samples.
   */
  private async handleDmon(
    parsed: ParsedCommand,
    context: CommandContext,
  ): Promise<CommandResult> {
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    const delaySeconds = this.getFlagNumber(parsed, ["d", "delay"], 1);
    if (delaySeconds < 1) {
      return this.createError(
        "Error: delay must be at least 1 second.\nTry 'nvidia-smi dmon -h' for more information.",
      );
    }

    const countFlag = this.getFlagString(parsed, ["c", "count"]);
    if (countFlag && !/^\d+$/.test(countFlag)) {
      return this.createError(
        `Error: "${countFlag}" is not a valid sample count.`,
      );
    }
    const count = countFlag ? Number(countFlag) : undefined;

    const gpuIdStr = this.getFlagString(parsed, ["i", "id"]);
    let gpus = node.gpus.filter((g) => !this.hasGPUFallenOffBus(g));
    if (gpuIdStr) {
      const validationError = this.validateGpuIndexString(gpuIdStr, node);
      if (validationError) return validationError;
      const targetId = parseInt(gpuIdStr);
      gpus = gpus.filter((gpu) => gpu.id === targetId);
    }

    const header =
      "# gpu   pwr  gtemp  mtemp    sm   mem   enc   dec  mclk  pclk\n" +
      "# Idx     W      C      C     %     %     %     %   MHz   MHz\n";

    const sample = () =>
      gpus.map((gpu) => this.formatDmonRow(gpu)).join("\n") + "\n";

    const stream = context.stream;
    if (!stream) {
      // No terminal to stream into (tests, pipelines): one sample, or the
      // requested count.
      let output = header;
      for (let i = 0; i < (count ?? 1); i += 1) output += sample();
      return this.createSuccess(output);
    }

    stream.write(header.replace(/\n/g, "\r\n"));

    let printed = 0;
    while (!stream.aborted && (count === undefined || printed < count)) {
      if (printed > 0) await stream.sleep(delaySeconds * 1000);
      if (stream.aborted) break;
      stream.write(sample().replace(/\n/g, "\r\n"));
      printed += 1;
    }

    // Everything is already on screen.
    return this.createSuccess("");
  }

  /** One dmon sample line for a GPU. */
  private formatDmonRow(gpu: GPU): string {
    const pwr = Math.round(gpu.powerDraw);
    const temp = Math.round(gpu.temperature);
    const sm = Math.round(gpu.utilization);
    const mem = Math.round((gpu.memoryUsed / gpu.memoryTotal) * 100);
    const mclk = Math.round(gpu.clocksSM * 0.5);
    const pclk = gpu.clocksSM;

    return (
      `    ${gpu.id}   ${String(pwr).padStart(3)}    ${String(temp).padStart(3)}` +
      `      -    ${String(sm).padStart(3)}    ${String(mem).padStart(3)}` +
      `     0     0  ${mclk}  ${pclk}`
    );
  }

  /**
   * Handle pmon subcommand — process monitoring
   */
  private handlePmon(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    const showMem = this.getFlagString(parsed, ["s"]) === "m";

    let header: string;
    if (showMem) {
      header = "# gpu        pid  type    fb   command\n";
      header += "# Idx          #   C/G    MB   name\n";
    } else {
      header =
        "# gpu        pid  type    sm   mem   enc   dec    fb   command\n";
      header += "# Idx          #   C/G     %     %     %     %    MB   name\n";
    }

    let output = header;
    const visibleGPUs = node.gpus.filter((g) => !this.hasGPUFallenOffBus(g));
    visibleGPUs.forEach((gpu, idx) => {
      if (gpu.allocatedJobId) {
        const fb = Math.round(gpu.memoryUsed);
        if (showMem) {
          output += `    ${idx}      ${12345 + idx}     C  ${String(fb).padStart(5)}   python\n`;
        } else {
          const sm = Math.round(gpu.utilization);
          const mem = Math.round((gpu.memoryUsed / gpu.memoryTotal) * 100);
          output += `    ${idx}      ${12345 + idx}     C    ${String(sm).padStart(3)}    ${String(mem).padStart(3)}     0     0  ${String(fb).padStart(5)}   python\n`;
        }
      } else {
        if (showMem) {
          output += `    ${idx}          -     -     -   -\n`;
        } else {
          output += `    ${idx}          -     -      -      -     -     -      -   -\n`;
        }
      }
    });

    return this.createSuccess(output);
  }

  /**
   * Handle nvlink subcommand
   *
   * Covers the query and tuning modes documented by
   * `nvidia-smi nvlink --help`, over all GPUs by default and narrowed by
   * `-i <gpu>` / `-l <link>`.
   */
  private handleNvlink(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    if (this.hasAnyFlag(parsed, ["help", "h"])) {
      return this.handleHelp("nvlink");
    }

    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    const selection = this.resolveNvlinkSelection(parsed, node);
    if ("error" in selection) {
      return selection.error;
    }

    const settings = (gpu: GPU): NvlinkSettings =>
      this.getNvlinkSettings(node, gpu);

    // Queries
    if (this.hasAnyFlag(parsed, ["info"])) {
      return this.createSuccess(formatNvlinkInfo(selection));
    }

    if (this.hasAnyFlag(parsed, ["s", "status"])) {
      return this.createSuccess(formatNvlinkStatus(selection));
    }

    if (this.hasAnyFlag(parsed, ["c", "capabilities"])) {
      return this.createSuccess(formatNvlinkCapabilities(selection));
    }

    if (this.hasAnyFlag(parsed, ["p", "pcibusid"])) {
      return this.createSuccess(formatNvlinkPciBusId(selection));
    }

    if (this.hasAnyFlag(parsed, ["R", "remotelinkinfo"])) {
      return this.createSuccess(formatNvlinkRemoteLinkInfo(selection));
    }

    if (this.hasAnyFlag(parsed, ["ec", "crcerrorcounters"])) {
      return this.createSuccess(formatNvlinkCrcErrorCounters(selection));
    }

    // Error counters. Accept the long forms advertised by `nvidia-smi nvlink
    // --help` (--errorcounters) and by this simulator's own command metadata
    // (--error-counters) alongside the short -e; the parser does not
    // normalize short -> long.
    if (this.hasAnyFlag(parsed, ["e", "errorcounters", "error-counters"])) {
      return this.createSuccess(formatNvlinkErrorCounters(selection));
    }

    if (this.hasAnyFlag(parsed, ["re", "reseterrorcounters"])) {
      return this.resetNvlinkErrorCounters(selection, node, context);
    }

    if (this.hasAnyFlag(parsed, ["gt", "getthroughput"])) {
      const counterType = this.getFlagString(parsed, ["gt", "getthroughput"]);
      if (counterType !== "d" && counterType !== "r") {
        return this.createError(
          "nvidia-smi nvlink: -gt requires a counter type: d (payload data) or r (raw)\n" +
            "Usage: nvidia-smi nvlink -gt d",
        );
      }
      return this.createSuccess(
        formatNvlinkThroughput(selection, counterType === "r"),
      );
    }

    if (this.hasAnyFlag(parsed, ["gLowPwrInfo"])) {
      return this.createSuccess(formatNvlinkLowPowerInfo(selection, settings));
    }

    if (this.hasAnyFlag(parsed, ["gBwMode"])) {
      return this.createSuccess(formatNvlinkBwMode(selection, settings));
    }

    if (this.hasAnyFlag(parsed, ["gLWidth"])) {
      return this.createSuccess(formatNvlinkLinkWidth(selection, settings));
    }

    if (this.hasAnyFlag(parsed, ["cBridge"])) {
      return this.createSuccess(formatNvlinkBridgeCheck(selection));
    }

    // Tunables
    if (this.hasAnyFlag(parsed, ["sBwMode"])) {
      return this.setNvlinkBwMode(parsed, selection, node);
    }

    if (this.hasAnyFlag(parsed, ["sLowPwrThres"])) {
      return this.setNvlinkLowPowerThreshold(parsed, selection, node);
    }

    if (this.hasAnyFlag(parsed, ["sLWidth"])) {
      return this.setNvlinkLinkWidth(parsed, selection, node);
    }

    return this.createError(
      "nvidia-smi nvlink: Missing required option: --status\nTry 'nvidia-smi nvlink --help' for more information.",
    );
  }

  /**
   * Resolve the GPUs and link a nvlink query applies to (-i / -l)
   */
  private resolveNvlinkSelection(
    parsed: ParsedCommand,
    node: DGXNode,
  ): NvlinkSelection | { error: CommandResult } {
    // A GPU that has fallen off the bus reports no links at all
    let gpus = node.gpus.filter((gpu) => !this.hasGPUFallenOffBus(gpu));

    const gpuIdStr = this.getFlagString(parsed, ["i", "id"]);
    if (gpuIdStr) {
      const validationError = this.validateGpuIndexString(gpuIdStr, node);
      if (validationError) {
        return { error: validationError };
      }
      const gpuId = parseInt(gpuIdStr);
      gpus = gpus.filter((gpu) => gpu.id === gpuId);
      if (gpus.length === 0) {
        return {
          error: this.createError(
            `Unable to query GPU ${gpuId}: GPU has fallen off the bus (XID 79).`,
          ),
        };
      }
    }

    const selection: NvlinkSelection = { gpus, systemType: node.systemType };

    const linkIdStr = this.getFlagString(parsed, ["l"]);
    if (linkIdStr) {
      const maxLinkIndex =
        Math.max(...gpus.map((gpu) => gpu.nvlinks.length), 0) - 1;

      if (!/^\d+$/.test(linkIdStr)) {
        return {
          error: this.createError(
            `Invalid NVLink id '${linkIdStr}'. Expected numeric value (0-${maxLinkIndex}).`,
          ),
        };
      }

      const linkId = parseInt(linkIdStr);
      if (linkId > maxLinkIndex) {
        return {
          error: this.createError(
            `Unable to query NVLink ${linkId}: link not found. Valid link ids: 0-${maxLinkIndex}`,
          ),
        };
      }

      selection.linkId = linkId;
    }

    return selection;
  }

  /**
   * Session-scoped NVLink tunables for a GPU, created on first use
   */
  private getNvlinkSettings(node: DGXNode, gpu: GPU): NvlinkSettings {
    const key = `${node.id}:${gpu.id}`;
    let settings = this.nvlinkSettings.get(key);

    if (!settings) {
      settings = defaultNvlinkSettings(node.systemType);
      this.nvlinkSettings.set(key, settings);
    }

    return settings;
  }

  /**
   * Handle nvlink -re / --reseterrorcounters
   */
  private resetNvlinkErrorCounters(
    selection: NvlinkSelection,
    node: DGXNode,
    context: CommandContext,
  ): CommandResult {
    const mutator = this.resolveMutator(context);
    let output = "";

    for (const gpu of selection.gpus) {
      const nvlinks = gpu.nvlinks.map((link) =>
        selection.linkId === undefined || link.linkId === selection.linkId
          ? { ...link, txErrors: 0, rxErrors: 0, replayErrors: 0 }
          : link,
      );

      mutator.updateGPU(node.id, gpu.id, { nvlinks });

      const scope =
        selection.linkId === undefined
          ? `GPU ${gpu.id}`
          : `GPU ${gpu.id} link ${selection.linkId}`;
      output += `Successfully reset NVLink error counters for ${scope}.\n`;
    }

    return this.createSuccess(output);
  }

  /**
   * Handle nvlink -sBwMode
   */
  private setNvlinkBwMode(
    parsed: ParsedCommand,
    selection: NvlinkSelection,
    node: DGXNode,
  ): CommandResult {
    const raw = this.getFlagString(parsed, ["sBwMode"]);
    const requested = raw.toUpperCase() as NvlinkBwMode;

    if (!NVLINK_BW_MODES.includes(requested)) {
      return this.createError(
        `nvidia-smi nvlink: Invalid bandwidth mode '${raw}'.\n` +
          `Valid modes: ${NVLINK_BW_MODES.join(", ")}`,
      );
    }

    let output = "";
    for (const gpu of selection.gpus) {
      this.getNvlinkSettings(node, gpu).bwMode = requested;
      output += `GPU ${gpu.id}: ${gpu.name}\n`;
      output += `\tNVLink bandwidth mode set to ${requested}\n`;
    }

    return this.createSuccess(output);
  }

  /**
   * Handle nvlink -sLowPwrThres
   */
  private setNvlinkLowPowerThreshold(
    parsed: ParsedCommand,
    selection: NvlinkSelection,
    node: DGXNode,
  ): CommandResult {
    const raw = this.getFlagString(parsed, ["sLowPwrThres"]);

    if (!/^\d+$/.test(raw) || parseInt(raw) < 1) {
      return this.createError(
        "nvidia-smi nvlink: -sLowPwrThres requires a positive threshold in units of 100 us\n" +
          "Usage: nvidia-smi nvlink -sLowPwrThres 16",
      );
    }

    const threshold = parseInt(raw);
    let output = "";

    for (const gpu of selection.gpus) {
      this.getNvlinkSettings(node, gpu).lowPowerThreshold = threshold;
      output += `GPU ${gpu.id}: ${gpu.name}\n`;
      output += `\tLow power threshold set to ${threshold} (unit: 100 us)\n`;
    }

    return this.createSuccess(output);
  }

  /**
   * Handle nvlink -sLWidth
   */
  private setNvlinkLinkWidth(
    parsed: ParsedCommand,
    selection: NvlinkSelection,
    node: DGXNode,
  ): CommandResult {
    const raw = this.getFlagString(parsed, ["sLWidth"]);
    const maxWidth = lanesPerLink(selection.systemType);
    const width = parseInt(raw);

    if (!/^\d+$/.test(raw) || width < 1 || width > maxWidth) {
      return this.createError(
        `nvidia-smi nvlink: -sLWidth requires a lane count between 1 and ${maxWidth}\n` +
          `Usage: nvidia-smi nvlink -sLWidth ${maxWidth}`,
      );
    }

    let output = "";
    for (const gpu of selection.gpus) {
      this.getNvlinkSettings(node, gpu).linkWidth = width;
      output += `GPU ${gpu.id}: ${gpu.name}\n`;
      output += `\tActive link width set to ${width}\n`;
    }

    return this.createSuccess(output);
  }

  /**
   * Handle topo subcommand
   */
  private handleTopo(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    if (this.hasAnyFlag(parsed, ["help", "h"])) {
      return this.handleHelp("topo");
    }

    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    if (this.hasAnyFlag(parsed, ["m", "matrix"])) {
      return this.createSuccess(this.buildTopoMatrixOutput(node) + TOPO_LEGEND);
    }

    return this.createError(
      "nvidia-smi topo: Missing required option: -m/--matrix\nTry 'nvidia-smi topo --help' for more information.",
    );
  }

  /**
   * Render the `topo -m` table.
   *
   * Where the system's internal interconnect has been modelled, every cell is
   * the classification of a real route through that graph, so the matrix, the
   * Topology view and the hardware all agree. For systems that have not been
   * mapped yet the table falls back to a conservative rendering driven by the
   * node's own GPU and adapter inventory.
   */
  private buildTopoMatrixOutput(node: DGXNode): string {
    const internals = getInternalTopology(node.systemType || "DGX-A100");

    if (internals) {
      const matrix = buildTopoMatrix(internals);
      const header = [
        "",
        ...matrix.gpus.map((_g, i) => `GPU${i}`),
        ...matrix.adapters.map((a) => a.deviceName ?? ""),
        "CPU Affinity",
        "NUMA Affinity",
      ].join("\t");

      const rows = matrix.rows.map((row, i) =>
        [
          `GPU${i}`,
          ...row.cells.map((c) => (c === "X" ? " X" : c)),
          row.cpuAffinity,
          String(row.numaNode),
        ].join("\t"),
      );

      return [header, ...rows].join("\n") + "\n";
    }

    // Unmapped architecture: use what the node itself reports rather than a
    // fixed eight GPUs and two adapters.
    const specs = getHardwareSpecs(node.systemType || "DGX-A100");
    const nvLinkLabel = specs.nvlink.nvLinkLabel;
    const gpuCount = node.gpus.length;
    const adapterNames = Array.from(
      { length: node.hcas.length || specs.network.hcaCount },
      (_v, i) => `mlx5_${i}`,
    );

    const header = [
      "",
      ...Array.from({ length: gpuCount }, (_v, i) => `GPU${i}`),
      ...adapterNames,
      "CPU Affinity",
      "NUMA Affinity",
    ].join("\t");

    const rows = node.gpus.map((_gpu, i) =>
      [
        `GPU${i}`,
        ...Array.from({ length: gpuCount }, (_v, j) =>
          i === j ? " X" : nvLinkLabel,
        ),
        ...adapterNames.map(() => "SYS"),
        "0-63",
        "0",
      ].join("\t"),
    );

    return [header, ...rows].join("\n") + "\n";
  }

  /**
   * Handle mig subcommand
   */
  private handleMig(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    if (this.hasAnyFlag(parsed, ["help", "h"])) {
      return this.handleHelp("mig");
    }

    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    // -i/--id narrows every listing to one GPU.
    const migGpuIdStr = this.getFlagString(parsed, ["i", "id"]);
    let migGpus = node.gpus;
    if (migGpuIdStr) {
      const validationError = this.validateGpuIndexString(migGpuIdStr, node);
      if (validationError) return validationError;
      const targetId = parseInt(migGpuIdStr);
      migGpus = node.gpus.filter((gpu) => gpu.id === targetId);
    }

    // Handle -lgipp (list GPU instance profile placements). Checked before
    // -lgip because the parser records them as separate flags.
    if (this.hasAnyFlag(parsed, ["lgipp"])) {
      return this.createSuccess(this.formatMIGPlacementList(migGpus, node));
    }

    // Handle -lgip (list GPU instance profiles)
    if (this.hasAnyFlag(parsed, ["lgip"])) {
      return this.createSuccess(this.formatMIGProfileList(migGpus, node));
    }

    // Handle -lgi (list GPU instances)
    if (this.hasAnyFlag(parsed, ["lgi"])) {
      return this.createSuccess(this.formatMIGInstanceList(migGpus, node));
    }

    // Handle -cgi (create GPU instances)
    if (this.hasAnyFlag(parsed, ["cgi"])) {
      const gpuId = this.getFlagNumber(parsed, ["i", "id"], 0);
      const gpu = node.gpus[gpuId];

      if (!gpu.migMode) {
        return this.createError(
          "Error: MIG mode not enabled on this GPU\nUse 'nvidia-smi -i ${gpuId} -mig 1' to enable MIG mode.",
        );
      }

      // Parse profile IDs from the cgi flag value
      const cgiValue = this.getFlagString(parsed, ["cgi"], "");
      const profileIds = cgiValue
        .split(",")
        .map((id) => parseInt(id.trim()))
        .filter((id) => !isNaN(id));

      if (profileIds.length === 0) {
        return this.createError(
          "Error: No valid profile IDs specified.\nUse nvidia-smi mig -lgip to list available profiles.",
        );
      }

      // Create instances
      const createCompute = this.hasAnyFlag(parsed, ["C", "create-compute"]);
      const newInstances: MIGInstance[] = profileIds.map((profileId, idx) => ({
        id: gpu.migInstances.length + idx,
        gpuId: gpuId,
        profileId: profileId,
        uuid: `MIG-GPU-${gpuId}-${gpu.migInstances.length + idx}`,
        computeInstances: createCompute
          ? [
              {
                id: 0,
                giId: gpu.migInstances.length + idx,
                profileId: 0,
                uuid: `MIG-GPU-${gpuId}/CI-${gpu.migInstances.length + idx}/0`,
              },
            ]
          : [],
      }));

      this.resolveMutator(context).updateGPU(node.id, gpuId, {
        migInstances: [...gpu.migInstances, ...newInstances],
      });

      let output = `Successfully created ${profileIds.length} GPU instance(s) on GPU ${gpuId}:\n`;
      newInstances.forEach((gi) => {
        const profile = MIG_PROFILES.find((p) => p.id === gi.profileId);
        output += `  GPU instance ID ${gi.id}: ${profile?.name || "Unknown profile"}\n`;
      });

      return this.createSuccess(output);
    }

    // Handle -dgi (destroy GPU instances)
    if (this.hasAnyFlag(parsed, ["dgi", "dci"])) {
      const gpuId = this.getFlagNumber(parsed, ["i", "id"], 0);
      this.resolveMutator(context).updateGPU(node.id, gpuId, {
        migInstances: [],
      });

      return this.createSuccess(
        `Successfully destroyed all GPU instances on GPU ${gpuId}`,
      );
    }

    return this.createError(
      "nvidia-smi mig: No operation specified.\nTry 'nvidia-smi mig --help' for more information.",
    );
  }

  private formatDefault(gpus: GPU[], totalGPUs?: number): string {
    // SOURCE OF TRUTH: Column widths
    const COL_1 = 31; // GPU Name/Fan info
    const COL_2 = 22; // Bus ID/Memory
    const COL_3 = 22; // ECC/Util
    const TOTAL_WIDTH = COL_1 + COL_2 + COL_3 + 4; // +4 for the | separators

    // Generate borders dynamically from column widths
    const TOP_BORDER = "+" + "-".repeat(TOTAL_WIDTH - 2) + "+";
    const COL_SEPARATOR =
      "+" +
      "-".repeat(COL_1) +
      "+" +
      "-".repeat(COL_2) +
      "+" +
      "-".repeat(COL_3) +
      "+";
    const HEADER_SEP =
      "|" +
      "-".repeat(COL_1) +
      "+" +
      "-".repeat(COL_2) +
      "+" +
      "-".repeat(COL_3) +
      "|";
    const DOUBLE_SEP =
      "|" +
      "=".repeat(COL_1) +
      "+" +
      "=".repeat(COL_2) +
      "+" +
      "=".repeat(COL_3) +
      "|";

    // Helper to pad content to exact column width
    const padCol = (content: string, width: number): string => {
      if (content.length > width) return content.substring(0, width);
      return content.padEnd(width, " ");
    };

    // Use jittered timestamp for realism
    const dateTimeStr = generateTimestamp({
      format: "nvidia-smi",
      jitterMs: 100,
    });

    const node = this.getNode({
      currentNode: "",
      currentPath: "",
      environment: {},
      history: [],
    });
    const driverVersion = node?.nvidiaDriverVersion || "535.129.03";
    const cudaVersion = node?.cudaVersion || "12.2";

    let output = `${dateTimeStr}\n`;

    // Header section
    output += TOP_BORDER + "\n";
    const headerContent = ` NVIDIA-SMI ${driverVersion}   Driver Version: ${driverVersion}   CUDA Version: ${cudaVersion} `;
    output += "|" + padCol(headerContent, TOTAL_WIDTH - 2) + "|\n";
    output += HEADER_SEP + "\n";

    // Column headers
    const hdr1 = " GPU  Name        Persistence-M";
    const hdr2 = " Bus-Id        Disp.A ";
    const hdr3 = " Volatile Uncorr. ECC ";
    output +=
      "|" +
      padCol(hdr1, COL_1) +
      "|" +
      padCol(hdr2, COL_2) +
      "|" +
      padCol(hdr3, COL_3) +
      "|\n";

    const hdr4 = " Fan  Temp  Perf  Pwr:Usage/Cap";
    const hdr5 = "         Memory-Usage ";
    const hdr6 = " GPU-Util  Compute M. ";
    output +=
      "|" +
      padCol(hdr4, COL_1) +
      "|" +
      padCol(hdr5, COL_2) +
      "|" +
      padCol(hdr6, COL_3) +
      "|\n";

    const hdr7 = "";
    const hdr8 = "";
    const hdr9 = "               MIG M. ";
    output +=
      "|" +
      padCol(hdr7, COL_1) +
      "|" +
      padCol(hdr8, COL_2) +
      "|" +
      padCol(hdr9, COL_3) +
      "|\n";

    output += DOUBLE_SEP + "\n";

    // GPU data rows
    gpus.forEach((gpu) => {
      // Row 1: GPU ID, Name, Persistence, Bus ID, ECC
      const gpuName =
        gpu.name.length > 16 ? gpu.name.substring(0, 16) : gpu.name;
      const persist = gpu.persistenceMode ? "On " : "Off";
      const col1_r1 = `   ${gpu.id}  ${gpuName.padEnd(16)} ${persist}`;
      const col2_r1 = ` ${gpu.pciAddress.padEnd(16)} Off `;
      // Datacenter GPUs with ECC enabled show "0" not "N/A" when no errors
      const ecc =
        gpu.eccErrors.doubleBit > 0
          ? gpu.eccErrors.doubleBit.toString()
          : gpu.eccEnabled
            ? "0"
            : "N/A";
      const col3_r1 = ecc.padStart(COL_3 - 1) + " ";
      output +=
        "|" +
        padCol(col1_r1, COL_1) +
        "|" +
        padCol(col2_r1, COL_2) +
        "|" +
        padCol(col3_r1, COL_3) +
        "|\n";

      // Row 2: Fan, Temp, Perf, Power, Memory, Utilization
      const isCritical = gpu.healthStatus === "Critical";
      const temp = isCritical
        ? "ERR!"
        : Math.round(gpu.temperature).toString().padStart(3) + "C";
      const pwr = Math.round(gpu.powerDraw).toString().padStart(3);
      const pwrMax = Math.round(gpu.powerLimit).toString().padStart(3);
      const memUsed = Math.round(gpu.memoryUsed).toString().padStart(5);
      const memTotal = Math.round(gpu.memoryTotal).toString().padStart(5);
      const util = isCritical
        ? "ERR"
        : Math.round(gpu.utilization).toString().padStart(3) + "%";

      const col1_r2 = ` N/A   ${temp.padStart(4)}    P0    ${pwr}W / ${pwrMax}W `;
      const col2_r2 = `   ${memUsed}MiB / ${memTotal}MiB `;
      const col3_r2 = `     ${util.padStart(4)}      Default `;
      output +=
        "|" +
        padCol(col1_r2, COL_1) +
        "|" +
        padCol(col2_r2, COL_2) +
        "|" +
        padCol(col3_r2, COL_3) +
        "|\n";

      // Row 3: Empty, Empty, MIG Mode
      const mig = gpu.migMode ? "Enabled" : "N/A";
      const col1_r3 = "";
      const col2_r3 = "";
      const col3_r3 = mig.padStart(COL_3 - 1) + " ";
      output +=
        "|" +
        padCol(col1_r3, COL_1) +
        "|" +
        padCol(col2_r3, COL_2) +
        "|" +
        padCol(col3_r3, COL_3) +
        "|\n";

      output += COL_SEPARATOR + "\n";
    });

    // Processes section
    output += "\n";
    output += TOP_BORDER + "\n";
    const procHeader = " Processes:";
    output += "|" + padCol(procHeader, TOTAL_WIDTH - 2) + "|\n";
    const procCols =
      "  GPU   GI   CI        PID   Type   Process name                  GPU Memory ";
    output += "|" + padCol(procCols, TOTAL_WIDTH - 2) + "|\n";
    const procCols2 =
      "        ID   ID                                                   Usage      ";
    output += "|" + padCol(procCols2, TOTAL_WIDTH - 2) + "|\n";
    output += "|" + "=".repeat(TOTAL_WIDTH - 2) + "|\n";
    const noProc = "  No running processes found";
    output += "|" + padCol(noProc, TOTAL_WIDTH - 2) + "|\n";
    output += TOP_BORDER + "\n";

    // Add warning if some GPUs are not visible due to XID errors
    if (totalGPUs !== undefined && gpus.length < totalGPUs) {
      const missingGPUs = totalGPUs - gpus.length;
      output += `\n\x1b[31mWARNING: ${missingGPUs} GPU(s) not shown due to critical errors (XID 79: GPU fallen off the bus)\x1b[0m\n`;
      output += `\x1b[33mCheck 'dmesg | grep -i xid' for details. GPU reset or system reboot may be required.\x1b[0m\n`;
    }

    return output;
  }

  private formatQuery(gpus: GPU[], node: DGXNode, gpu?: number): string {
    const specs = getHardwareSpecs(node.systemType || "DGX-A100");
    const selectedGPUs =
      gpu !== undefined ? gpus.filter((g) => g.id === gpu) : gpus;

    let output = "";
    selectedGPUs.forEach((g, idx) => {
      if (idx > 0) output += "\n";

      output += `==============NVSMI LOG==============\n\n`;
      output += `Timestamp                                 : ${new Date().toISOString()}\n`;
      output += `Driver Version                            : ${node.nvidiaDriverVersion}\n`;
      output += `CUDA Version                              : ${node.cudaVersion}\n\n`;
      output += `Attached GPUs                             : ${gpus.length}\n`;
      output += `GPU ${g.id.toString().padStart(8, "0")}\n\n`;

      output += `Product Name                              : ${g.name}\n`;
      output += `Product Brand                             : NVIDIA\n`;
      output += `Product Architecture                      : ${getArchitecture(node.systemType)}\n`;
      output += `Display Mode                              : Disabled\n`;
      output += `Display Active                            : Disabled\n`;
      output += `Persistence Mode                          : ${g.persistenceMode ? "Enabled" : "Disabled"}\n`;
      output += `MIG Mode\n`;
      output += `    Current                               : ${g.migMode ? "Enabled" : "Disabled"}\n`;
      output += `    Pending                               : ${g.migMode ? "Enabled" : "Disabled"}\n`;
      output += `Accounting Mode                           : Disabled\n`;
      output += `Accounting Mode Buffer Size               : 4000\n\n`;

      output += `GPU UUID                                  : ${g.uuid}\n`;
      output += `Minor Number                              : ${g.id}\n`;
      output += `VBIOS Version                             : 92.00.5C.00.01\n`;
      output += `MultiGPU Board                            : No\n`;
      output += `Board ID                                  : 0x${g.id.toString(16).padStart(4, "0")}\n`;
      output += `GPU Part Number                           : 692-2G503-0200-002\n`;
      output += `Module ID                                 : 0\n`;
      output += `Inforom Version\n`;
      output += `    Image Version                         : G503.0200.00.03\n`;
      output += `    OEM Object                            : 2.0\n`;
      output += `    ECC Object                            : 6.16\n`;
      output += `    Power Management Object               : N/A\n\n`;

      output += `GPU Operation Mode\n`;
      output += `    Current GOM                           : N/A\n`;
      output += `    Pending GOM                           : N/A\n\n`;

      output += `GPU Virtualization Mode\n`;
      output += `    Virtualization Mode                   : None\n`;
      output += `    Host VGPU Mode                        : N/A\n\n`;

      output += `PCI\n`;
      output += `    Bus                                   : 0x${g.pciAddress.split(":")[1]}\n`;
      output += `    Device                                : 0x${g.pciAddress.split(":")[2].split(".")[0]}\n`;
      output += `    Domain                                : 0x0000\n`;
      output += `    Device Id                             : 0x${specs.gpu.pciDeviceId}10DE\n`;
      output += `    Bus Id                                : ${g.pciAddress}\n`;
      output += `    Sub System Id                         : 0x138F10DE\n`;
      output += `    GPU Link Info\n`;
      output += `        PCIe Generation\n`;
      output += `            Max                           : 4\n`;
      output += `            Current                       : 4\n`;
      output += `        Link Width\n`;
      output += `            Max                           : 16x\n`;
      output += `            Current                       : 16x\n\n`;

      output += `Fan Speed                                 : N/A\n`;
      output += `Performance State                         : P0\n`;
      output += `Clocks Throttle Reasons\n`;
      output += `    Idle                                  : Not Active\n`;
      output += `    Applications Clocks Setting           : Not Active\n`;
      output += `    SW Power Cap                          : Not Active\n`;
      output += `    HW Slowdown                           : Not Active\n`;
      output += `    HW Thermal Slowdown                   : Not Active\n`;
      output += `    HW Power Brake Slowdown               : Not Active\n`;
      output += `    Sync Boost                            : Not Active\n`;
      output += `    SW Thermal Slowdown                   : Not Active\n`;
      output += `    Display Clock Setting                 : Not Active\n\n`;

      output += `FB Memory Usage\n`;
      output += `    Total                                 : ${g.memoryTotal} MiB\n`;
      output += `    Reserved                              : ${Math.round(g.memoryTotal * 0.02)} MiB\n`;
      output += `    Used                                  : ${g.memoryUsed} MiB\n`;
      output += `    Free                                  : ${g.memoryTotal - g.memoryUsed} MiB\n\n`;

      output += `BAR1 Memory Usage\n`;
      output += `    Total                                 : ${specs.gpu.bar1MemoryMiB} MiB\n`;
      output += `    Used                                  : 1 MiB\n`;
      output += `    Free                                  : ${specs.gpu.bar1MemoryMiB - 1} MiB\n\n`;

      output += `Compute Mode                              : Default\n\n`;

      const isCritical = g.healthStatus === "Critical";

      output += `Utilization\n`;
      output += `    Gpu                                   : ${isCritical ? "ERR!" : g.utilization + " %"}\n`;
      output += `    Memory                                : 0 %\n`;
      output += `    Encoder                               : 0 %\n`;
      output += `    Decoder                               : 0 %\n\n`;

      output += `ECC Mode\n`;
      output += `    Current                               : ${g.eccEnabled ? "Enabled" : "Disabled"}\n`;
      output += `    Pending                               : ${g.eccEnabled ? "Enabled" : "Disabled"}\n\n`;

      output += `ECC Errors\n`;
      output += `    Volatile\n`;
      output += `        SRAM Correctable                  : ${g.eccErrors.singleBit}\n`;
      output += `        SRAM Uncorrectable                : ${g.eccErrors.doubleBit}\n`;
      output += `        DRAM Correctable                  : ${g.eccErrors.singleBit}\n`;
      output += `        DRAM Uncorrectable                : ${g.eccErrors.doubleBit}\n`;
      output += `    Aggregate\n`;
      output += `        SRAM Correctable                  : ${g.eccErrors.aggregated.singleBit}\n`;
      output += `        SRAM Uncorrectable                : ${g.eccErrors.aggregated.doubleBit}\n`;
      output += `        DRAM Correctable                  : ${g.eccErrors.aggregated.singleBit}\n`;
      output += `        DRAM Uncorrectable                : ${g.eccErrors.aggregated.doubleBit}\n\n`;

      const thermalThresh = getThermalThresholds(g.name || "");
      output += `Temperature\n`;
      output += `    GPU Current Temp                      : ${isCritical ? "ERR!" : Math.round(g.temperature) + " C"}\n`;
      output += `    GPU Shutdown Temp                     : ${thermalThresh.shutdown} C\n`;
      output += `    GPU Slowdown Temp                     : ${thermalThresh.slowdown} C\n`;
      output += `    GPU Max Operating Temp                : ${thermalThresh.maxOp} C\n`;
      output += `    GPU Target Temperature                : N/A\n`;
      output += `    Memory Current Temp                   : ${isCritical ? "ERR!" : Math.round(g.temperature - 5) + " C"}\n`;
      output += `    Memory Max Operating Temp             : 95 C\n\n`;

      output += `Power Readings\n`;
      output += `    Power Management                      : Supported\n`;
      output += `    Power Draw                            : ${g.powerDraw.toFixed(2)} W\n`;
      output += `    Power Limit                           : ${g.powerLimit.toFixed(2)} W\n`;
      output += `    Default Power Limit                   : ${g.powerLimit.toFixed(2)} W\n`;
      output += `    Enforced Power Limit                  : ${g.powerLimit.toFixed(2)} W\n`;
      output += `    Min Power Limit                       : 100.00 W\n`;
      output += `    Max Power Limit                       : ${g.powerLimit.toFixed(2)} W\n\n`;

      output += `Clocks\n`;
      output += `    Graphics                              : ${g.clocksSM} MHz\n`;
      output += `    SM                                    : ${g.clocksSM} MHz\n`;
      output += `    Memory                                : ${g.clocksMem} MHz\n`;
      output += `    Video                                 : 1275 MHz\n\n`;

      output += `Applications Clocks\n`;
      output += `    Graphics                              : 1410 MHz\n`;
      output += `    Memory                                : 1215 MHz\n\n`;

      output += `Max Clocks\n`;
      output += `    Graphics                              : 1410 MHz\n`;
      output += `    SM                                    : 1410 MHz\n`;
      output += `    Memory                                : 1215 MHz\n`;
      output += `    Video                                 : 1275 MHz\n\n`;
    });

    return output;
  }

  /**
   * `mig -lgip`. Real nvidia-smi reads the profiles through NVML, which only
   * enumerates them once MIG mode is on, so a GPU with MIG disabled has no
   * profiles to list. Each profile takes two lines: the first carries the
   * name, id, instances, memory, P2P, SM, DEC and ENC columns, the second the
   * CE, JPEG and OFA counts.
   */
  /** One table row padded to the border width, so wide values cannot break it. */
  private migRow(content: string, width: number): string {
    const trimmed =
      content.length > width ? content.slice(0, width) : content.padEnd(width);
    return `|${trimmed}|\n`;
  }

  private formatMIGProfileList(gpus: GPU[], node: DGXNode): string {
    const migGpus = gpus.filter((gpu) => gpu.migMode);
    if (migGpus.length === 0) {
      return this.formatNoMigProfiles(gpus);
    }

    const systemType = (node.systemType || "DGX-A100") as SystemType;
    const profiles = getMigProfiles(systemType);

    const WIDTH = 77;
    const BORDER = `+${"-".repeat(WIDTH)}+\n`;

    let output = BORDER;
    output += this.migRow(" GPU instance profiles:", WIDTH);
    output += this.migRow(
      " GPU   Name             ID    Instances   Memory     P2P    SM    DEC   ENC",
      WIDTH,
    );
    output += this.migRow(
      "                              Free/Total   GiB              CE    JPEG  OFA",
      WIDTH,
    );
    output += `|${"=".repeat(WIDTH)}|\n`;

    for (const gpu of migGpus) {
      for (const profile of profiles) {
        const used = gpu.migInstances.filter(
          (mi) => mi.profileId === profile.id,
        ).length;
        const free = Math.max(0, profile.maxInstances - used);
        const memory = getMigProfileMemoryGiB(systemType, profile)
          .toFixed(2)
          .padEnd(5);
        const sms = getMigProfileSMs(systemType, profile);

        // The second line carries CE/JPEG/OFA under the SM/DEC/ENC columns,
        // so both lines are built from the same head width and column widths.
        const head =
          `   ${gpu.id}  MIG ${profile.name.padEnd(13)} ${String(profile.id).padStart(2)}` +
          `     ${free}/${profile.maxInstances}        ${memory}      No`;
        const columns = (a: number, b: number, c: number) =>
          `     ${String(a).padStart(3)}   ${String(b).padStart(3)}   ${String(c).padStart(3)}`;

        output += this.migRow(
          head + columns(sms, profile.dec, profile.enc),
          WIDTH,
        );
        output += this.migRow(
          " ".repeat(head.length) +
            columns(profile.ce, profile.jpeg, profile.ofa),
          WIDTH,
        );
        output += BORDER;
      }
    }

    return output;
  }

  /** `mig -lgipp`: where each profile can be placed on the GPU. */
  private formatMIGPlacementList(gpus: GPU[], node: DGXNode): string {
    const migGpus = gpus.filter((gpu) => gpu.migMode);
    if (migGpus.length === 0) {
      return this.formatNoMigProfiles(gpus);
    }

    const systemType = (node.systemType || "DGX-A100") as SystemType;
    const profiles = getMigProfiles(systemType);

    const WIDTH = 77;
    const BORDER = `+${"-".repeat(WIDTH)}+\n`;
    let output = BORDER;
    output += this.migRow(" GPU instance profile placements:", WIDTH);
    output += this.migRow(" GPU   Name             ID    Placements", WIDTH);
    output += `|${"=".repeat(WIDTH)}|\n`;

    for (const gpu of migGpus) {
      for (const profile of profiles) {
        const { indexes, size } = getMigProfilePlacements(profile);
        const placements = `{${indexes.join(",")}}:${size}`;
        output += this.migRow(
          `   ${gpu.id}  MIG ${profile.name.padEnd(13)} ${String(profile.id).padStart(2)}     ${placements}`,
          WIDTH,
        );
      }
    }

    output += BORDER;
    return output;
  }

  /**
   * NVML cannot enumerate instance profiles while MIG mode is off. Say which
   * GPUs could have them and how to turn it on, rather than printing an empty
   * table that looks like the GPU has no profiles at all.
   */
  private formatNoMigProfiles(gpus: GPU[]): string {
    if (gpus.length === 0) {
      return "No MIG-supported devices found\n";
    }

    const ids = gpus.map((gpu) => gpu.id).join(", ");
    const verb = gpus.length === 1 ? "supports" : "support";
    let output = "No MIG-supported devices found\n";
    output += `\n\x1b[33mGPU ${ids} ${verb} MIG, but MIG mode is disabled, so there are no\n`;
    output += `instance profiles to list. Enable it first:\n`;
    output += `  nvidia-smi -i ${gpus[0].id} -mig 1\x1b[0m\n`;
    return output;
  }

  /** `mig -lgi`: the GPU instances that currently exist. */
  private formatMIGInstanceList(gpus: GPU[], node: DGXNode): string {
    const systemType = (node.systemType || "DGX-A100") as SystemType;
    const profiles = getMigProfiles(systemType);

    let output = "+----------------------------------------------------+\n";
    output += "| GPU instances:                                     |\n";
    output += "| GPU   Name          Profile  Instance   Placement  |\n";
    output += "|                       ID       ID       Start:Size |\n";
    output += "|====================================================|\n";

    let rows = 0;
    for (const gpu of gpus) {
      for (const gi of gpu.migInstances) {
        const profile = profiles.find((p) => p.id === gi.profileId);
        const name = `MIG ${profile?.name ?? "unknown"}`;
        const size = profile?.memorySlices ?? 1;
        output +=
          `|   ${gpu.id}  ${name.padEnd(16)} ${String(gi.profileId).padStart(2)}` +
          `        ${String(gi.id).padStart(2)}          ${gi.id * size}:${size}     |\n`;
        rows += 1;
      }
    }

    if (rows === 0) {
      output += "| No MIG devices found                               |\n";
    }

    output += "+----------------------------------------------------+\n";
    return output;
  }
}
