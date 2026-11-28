/**
 * nvfwupd - NVIDIA Firmware Update Tool
 *
 * Out-of-band firmware update utility for DGX/HGX/MGX systems. It talks to the
 * BMC over Redfish rather than to the host OS, so every system-facing command
 * needs a `-t ip=... user=... password=...` target.
 *
 * Modelled on nvfwupd 2.1.3 as documented in the DGX firmware update guides:
 *   https://docs.nvidia.com/dgx/dgxh100-fw-update-guide/nvfwupd-reference.html
 *   https://docs.nvidia.com/dgx/dgxh100-fw-update-guide/view-fw-components-packages.html
 *   https://docs.nvidia.com/multi-node-nvlink-systems/nvfupd-guide/introduction.html
 *
 * Behaviour that matters for the exam, and that this simulator reproduces:
 *  - firmware is written as a PLDM bundle (.fwpkg) through the BMC, one tray at
 *    a time, and the write alone does not activate anything;
 *  - an update lands in the inactive slot and only becomes the running version
 *    after an AC cycle / activation, which is why `show_version` still reports
 *    the old version right after a successful `update_fw`;
 *  - long updates return a task id, and progress is polled with
 *    `show_update_progress -i <id>`.
 */
import type {
  CommandResult,
  CommandContext,
  ParsedCommand,
  SimulatorMetadata,
} from "@/types/commands";
import { BaseSimulator } from "./BaseSimulator";
import type { DGXNode } from "@/types/hardware";
import { getHardwareSpecs, type SystemType } from "@/data/hardwareSpecs";

const NVFWUPD_VERSION = "2.1.3";

/** Values accepted by `servertype=` in a -t/-o target. */
const SERVER_TYPES = [
  "DGX",
  "DGXRUBIN",
  "HGX",
  "MGX",
  "GH200",
  "HGXB100",
  "HGXB300",
  "HGXRUBIN",
  "GB200",
  "GB300",
  "VRNVL72",
  "GB200Switch",
  "GB300Switch",
  "VRNVL72Switch",
  "Powershelf",
];

/** Names accepted by `activate_fw -c`. */
const ACTIVATION_COMMANDS = [
  "PWR_STATUS",
  "PWR_OFF",
  "PWR_ON",
  "PWR_CYCLE",
  "RESET_COLD",
  "RESET_WARM",
  "NVUE_PWR_CYCLE",
  "RF_AUX_PWR_CYCLE",
  "RF_PWR_ON",
  "RF_PWR_OFF",
  "RF_PWR_CYCLE",
  "RF_PWR_STATUS",
  "RF_PWRSHELF_RESET",
  "RF_PWRSHELF_RESET_FORCE",
];

/** Activation commands that make staged firmware the running firmware. */
const ACTIVATING_COMMANDS = new Set([
  "PWR_CYCLE",
  "RESET_COLD",
  "NVUE_PWR_CYCLE",
  "RF_PWR_CYCLE",
  "RF_AUX_PWR_CYCLE",
]);

interface FlagDef {
  short?: string;
  long: string;
  /** Canonical key the handlers read. */
  key: string;
  /** Whether the flag consumes the following token. */
  value: boolean;
  help: string;
}

interface CommandSpec {
  summary: string;
  /** Commands marked [Global] in the tool's help require a -t target. */
  needsTarget: boolean;
  flags: FlagDef[];
  /** Describes the positional argument, for help text. */
  positional?: string;
}

const COMMAND_SPECS: Record<string, CommandSpec> = {
  help: { summary: "Show tool help.", needsTarget: false, flags: [] },
  version: { summary: "Show tool version.", needsTarget: false, flags: [] },
  show_pkg_content: {
    summary: "Show the contents of a PLDM firmware package.",
    needsTarget: false,
    flags: [
      {
        short: "-p",
        long: "--package",
        key: "package",
        value: true,
        help: "PLDM firmware package",
      },
    ],
  },
  unpack: {
    summary: "Unpack a PLDM firmware package.",
    needsTarget: false,
    flags: [
      {
        short: "-p",
        long: "--package",
        key: "package",
        value: true,
        help: "PLDM firmware package",
      },
      {
        short: "-o",
        long: "--outdir",
        key: "outdir",
        value: true,
        help: "Directory to save unpacked files (default: cwd)",
      },
    ],
  },
  show_version: {
    summary: "Show installed firmware versions, optionally against a package.",
    needsTarget: true,
    flags: [
      {
        short: "-p",
        long: "--package",
        key: "package",
        value: true,
        help: "PLDM firmware package to compare against",
      },
      {
        short: "-j",
        long: "--json",
        key: "json",
        value: false,
        help: "Show output in JSON",
      },
      {
        short: "-s",
        long: "--staged",
        key: "staged",
        value: false,
        help: "Show staged firmware versions",
      },
      {
        short: "-i",
        long: "--inventory",
        key: "inventory",
        value: false,
        help: "Show software inventory",
      },
    ],
  },
  update_fw: {
    summary: "Update firmware from a PLDM package.",
    needsTarget: true,
    flags: [
      {
        short: "-p",
        long: "--package",
        key: "package",
        value: true,
        help: "PLDM firmware package",
      },
      {
        short: "-y",
        long: "--yes",
        key: "yes",
        value: false,
        help: "Bypass the confirmation prompt",
      },
      {
        short: "-b",
        long: "--background",
        key: "background",
        value: false,
        help: "Exit without waiting for the update to finish",
      },
      {
        short: "-s",
        long: "--special",
        key: "special",
        value: true,
        help: "Special Update JSON file",
      },
      {
        short: "-o",
        long: "--oem_parameters",
        key: "oem_parameters",
        value: true,
        help: "OEM parameters JSON file",
      },
      {
        short: "-e",
        long: "--expected_inventory",
        key: "expected_inventory",
        value: true,
        help: "JSON of FirmwareInventory AP names expected before update",
      },
      {
        short: "-d",
        long: "--details",
        key: "details",
        value: false,
        help: "Show progress in table format",
      },
      {
        short: "-j",
        long: "--json",
        key: "json",
        value: false,
        help: "JSON output (requires -b)",
      },
      {
        short: "-t",
        long: "--timeout",
        key: "timeout",
        value: true,
        help: "API request timeout in seconds",
      },
      {
        short: "-u",
        long: "--staged_update",
        key: "staged_update",
        value: false,
        help: "SPI staged update",
      },
      {
        short: "-a",
        long: "--staged_activate_update",
        key: "staged_activate_update",
        value: false,
        help: "SPI staged update and activate",
      },
      {
        short: "-k",
        long: "--skip_pre_flight_checks",
        key: "skip_pre_flight_checks",
        value: false,
        help: "Skip pre-flight checks",
      },
    ],
  },
  activate_fw: {
    summary: "Run an activation or power command on the target.",
    needsTarget: true,
    flags: [
      {
        short: "-c",
        long: "--cmd",
        key: "cmd",
        value: true,
        help: `Activation command (${ACTIVATION_COMMANDS.slice(0, 6).join(", ")}, ...)`,
      },
    ],
  },
  background_copy: {
    summary: "Copy the active firmware slot to the inactive slot.",
    needsTarget: true,
    flags: [
      {
        short: "-s",
        long: "--special",
        key: "special",
        value: true,
        help: "JSON file selecting the background copy target",
      },
      {
        short: "-i",
        long: "--interactive",
        key: "interactive",
        value: false,
        help: "Poll until the active and inactive slots match",
      },
      {
        short: "-t",
        long: "--timeout",
        key: "timeout",
        value: true,
        help: "Max wait in seconds (default 600)",
      },
      {
        short: "-p",
        long: "--poll_interval",
        key: "poll_interval",
        value: true,
        help: "Poll interval in seconds (default 20)",
      },
    ],
  },
  force_update: {
    summary: "Enable, disable, or check the force update setting.",
    needsTarget: true,
    positional: "enable|disable|status",
    flags: [
      {
        short: "-j",
        long: "--json",
        key: "json",
        value: false,
        help: "Show output in JSON",
      },
    ],
  },
  show_update_progress: {
    summary: "Show the progress of running update tasks.",
    needsTarget: true,
    flags: [
      {
        short: "-i",
        long: "--id",
        key: "id",
        value: true,
        help: "Task ids, space delimited",
      },
      {
        short: "-j",
        long: "--json",
        key: "json",
        value: false,
        help: "Show output in JSON",
      },
    ],
  },
  perform_factory_reset: {
    summary: "Reset the target BMC to factory defaults.",
    needsTarget: true,
    flags: [],
  },
  make_upd_targets: {
    summary: "Create update target files for the connected system.",
    needsTarget: true,
    flags: [
      {
        short: "-o",
        long: "--outdir",
        key: "outdir",
        value: true,
        help: "Directory to create the files in (default: cwd)",
      },
    ],
  },
  flint_update: {
    summary: "Query or flash NIC/DPU firmware in band.",
    needsTarget: true,
    flags: [
      {
        short: "-i",
        long: "--image",
        key: "image",
        value: true,
        help: "Image file to flash or compare",
      },
      {
        short: "-d",
        long: "--device_type",
        key: "device_type",
        value: true,
        help: "Device type (BlueField3, ConnectX, ...)",
      },
      {
        short: "-v",
        long: "--version",
        key: "query_version",
        value: false,
        help: "Query the firmware version only",
      },
      {
        short: "-j",
        long: "--json",
        key: "json",
        value: false,
        help: "Show output in JSON",
      },
      {
        short: "-t",
        long: "--timeout",
        key: "timeout",
        value: true,
        help: "Query timeout in seconds",
      },
    ],
  },
};

const COMMAND_NAMES = Object.keys(COMMAND_SPECS);

/** A firmware component as Redfish reports it. */
interface FirmwareDevice {
  apName: string;
  /** Currently running version. */
  sysVersion: string;
  /**
   * Version carried by a package, or null when the component cannot be updated
   * out of band (InfoROM, PSUs, NICs) and therefore prints N/A.
   */
  pkgVersion: string | null;
}

interface UpdateTask {
  id: string;
  packages: string[];
  startTime: string;
  /** Advances on each poll so repeated show_update_progress calls make progress. */
  percent: number;
  state: "Running" | "Completed";
  background: boolean;
}

interface TargetSpec {
  ip?: string;
  user?: string;
  password?: string;
  port?: string;
  servertype?: string;
  [key: string]: string | undefined;
}

interface Invocation {
  target: TargetSpec;
  osTarget: TargetSpec;
  config?: string;
  verbose: boolean;
  command?: string;
  args: string[];
}

interface ParsedFlags {
  flags: Map<string, string | boolean>;
  positionals: string[];
}

export class NvfwupdSimulator extends BaseSimulator {
  /**
   * Firmware the BMC has written but that is not running yet, keyed by node id
   * then AP name. Real updates land in the inactive slot and need an AC cycle.
   */
  private staged: Map<string, Map<string, string>> = new Map();
  /** Activated firmware, i.e. versions that replaced the factory ones. */
  private activated: Map<string, Map<string, string>> = new Map();
  private tasks: Map<string, UpdateTask> = new Map();
  private nextTaskId = 1;
  private forceUpdate = false;

  constructor() {
    super();
    this.initializeDefinitionRegistry();
  }

  getMetadata(): SimulatorMetadata {
    return {
      name: "nvfwupd",
      version: NVFWUPD_VERSION,
      description: "NVIDIA firmware update tool for DGX/HGX/MGX systems",
      commands: [
        {
          name: "nvfwupd",
          description:
            "Update and inspect platform firmware through the BMC (Redfish)",
          usage: "nvfwupd [ global options ] <command>",
          examples: [
            "nvfwupd -t ip=192.168.0.100 user=admin password=dgxadmin show_version",
            "nvfwupd -t ip=192.168.0.100 user=admin password=dgxadmin show_version -p nvfw_DGX_0005_250415.1.1.fwpkg",
            "nvfwupd -t ip=192.168.0.100 user=admin password=dgxadmin update_fw -p nvfw_DGX_0005_250415.1.1.fwpkg -y",
            "nvfwupd -t ip=192.168.0.100 user=admin password=dgxadmin show_update_progress -i 1",
            "nvfwupd -t ip=192.168.0.100 user=admin password=dgxadmin activate_fw -c PWR_CYCLE",
            "nvfwupd version",
          ],
        },
      ],
    };
  }

  execute(parsed: ParsedCommand, context: CommandContext): CommandResult {
    // nvfwupd takes `key=value` target options and a subcommand that may follow
    // them, which the generic parser folds into positionals. Walk the raw
    // tokens instead so `-t ip=.. user=.. pw=.. <command> -p x` is understood.
    const inv = this.parseInvocation(parsed.rawArgs);
    if ("error" in inv) return this.createError(inv.error);

    if (!inv.command) {
      if (inv.verbose || inv.config || inv.target.ip) {
        return this.usageError("a command is required");
      }
      return this.handleToolHelp();
    }

    const spec = COMMAND_SPECS[inv.command];
    const parsedFlags = this.parseCommandFlags(inv.command, spec, inv.args);
    if ("error" in parsedFlags) return this.createError(parsedFlags.error);

    if (spec.needsTarget) {
      const missing = this.validateTarget(inv.target);
      if (missing) return this.createError(missing);
    }

    switch (inv.command) {
      case "help":
        return this.handleToolHelp();
      case "version":
        return this.createSuccess(`nvfwupd version ${NVFWUPD_VERSION}`);
      case "show_pkg_content":
        return this.handleShowPkgContent(parsedFlags);
      case "unpack":
        return this.handleUnpack(parsedFlags);
      case "show_version":
        return this.handleShowVersion(inv, parsedFlags, context);
      case "update_fw":
        return this.handleUpdateFw(inv, parsedFlags, context);
      case "activate_fw":
        return this.handleActivateFw(inv, parsedFlags, context);
      case "background_copy":
        return this.handleBackgroundCopy(inv);
      case "force_update":
        return this.handleForceUpdate(inv, parsedFlags);
      case "show_update_progress":
        return this.handleShowUpdateProgress(parsedFlags);
      case "perform_factory_reset":
        return this.handleFactoryReset(inv);
      case "make_upd_targets":
        return this.handleMakeUpdTargets(inv, parsedFlags, context);
      case "flint_update":
        return this.handleFlintUpdate(inv, parsedFlags, context);
      default:
        return this.usageError(`unknown command '${inv.command}'`);
    }
  }

  // ==========================================================================
  // Parsing
  // ==========================================================================

  /** Split the command line into global options, a command, and its arguments. */
  private parseInvocation(rawArgs: string[]): Invocation | { error: string } {
    const inv: Invocation = {
      target: {},
      osTarget: {},
      verbose: false,
      args: [],
    };

    let i = 0;
    while (i < rawArgs.length) {
      const token = rawArgs[i];

      if (token === "-t" || token === "--target") {
        i = this.collectTargetOptions(rawArgs, i + 1, inv.target);
        continue;
      }
      if (token === "-o" || token === "--os_target") {
        i = this.collectTargetOptions(rawArgs, i + 1, inv.osTarget);
        continue;
      }
      if (token === "-c" || token === "--config") {
        const next = rawArgs[i + 1];
        if (!next || next.startsWith("-")) {
          return {
            error: this.usageText(
              "argument -c/--config: expected one argument",
            ),
          };
        }
        inv.config = next;
        i += 2;
        continue;
      }
      if (token === "-v" || token === "--verbose") {
        inv.verbose = true;
        i += 1;
        continue;
      }
      if (token === "-h" || token === "--help") {
        inv.command = "help";
        inv.args = [];
        return inv;
      }
      if (token === "-V" || token === "--version") {
        inv.command = "version";
        inv.args = [];
        return inv;
      }
      if (COMMAND_NAMES.includes(token)) {
        inv.command = token;
        inv.args = rawArgs.slice(i + 1);
        return inv;
      }

      return {
        error: this.usageText(`unrecognized arguments: ${token}`),
      };
    }

    return inv;
  }

  /** Read `key=value` tokens belonging to a -t/-o target; returns the new index. */
  private collectTargetOptions(
    rawArgs: string[],
    start: number,
    into: TargetSpec,
  ): number {
    let i = start;
    while (i < rawArgs.length && /^[A-Za-z_]+=/.test(rawArgs[i])) {
      const token = rawArgs[i];
      const eq = token.indexOf("=");
      into[token.slice(0, eq).toLowerCase()] = token.slice(eq + 1);
      i += 1;
    }
    return i;
  }

  private parseCommandFlags(
    command: string,
    spec: CommandSpec,
    args: string[],
  ): ParsedFlags | { error: string } {
    const lookup = new Map<string, FlagDef>();
    for (const def of spec.flags) {
      if (def.short) lookup.set(def.short, def);
      lookup.set(def.long, def);
    }

    const flags = new Map<string, string | boolean>();
    const positionals: string[] = [];

    for (let i = 0; i < args.length; i++) {
      const token = args[i];

      if (!token.startsWith("-")) {
        positionals.push(token);
        continue;
      }

      // Support --flag=value as well as --flag value.
      const eq = token.indexOf("=");
      const name = eq > 0 ? token.slice(0, eq) : token;
      const inlineValue = eq > 0 ? token.slice(eq + 1) : undefined;

      const def = lookup.get(name);
      if (!def) {
        return {
          error: `nvfwupd ${command}: error: unrecognized arguments: ${name}`,
        };
      }

      if (!def.value) {
        flags.set(def.key, true);
        continue;
      }

      const value = inlineValue ?? args[i + 1];
      if (
        value === undefined ||
        (inlineValue === undefined && value.startsWith("-"))
      ) {
        return {
          error: `nvfwupd ${command}: error: argument ${def.short ?? def.long}/${def.long}: expected one argument`,
        };
      }
      if (inlineValue === undefined) i += 1;

      // -p on update_fw/show_version accepts several packages.
      const existing = flags.get(def.key);
      flags.set(
        def.key,
        typeof existing === "string" ? `${existing} ${value}` : value,
      );
    }

    return { flags, positionals };
  }

  private validateTarget(target: TargetSpec): string | null {
    if (!target.ip) {
      return this.usageText(
        "the following arguments are required: -t/--target ip=<BMC IP> user=<id> password=<password>",
      );
    }
    if (!target.user || !target.password) {
      return "Error: Target is missing user or password. Use -t ip=<ip> user=<id> password=<password>";
    }
    if (target.servertype && !SERVER_TYPES.includes(target.servertype)) {
      return (
        `Error: Unsupported servertype '${target.servertype}'.\n` +
        `Supported types: ${SERVER_TYPES.join(", ")}`
      );
    }
    return null;
  }

  private usageText(detail: string): string {
    return `Usage: nvfwupd [ global options ] <command>\nnvfwupd: error: ${detail}`;
  }

  private usageError(detail: string): CommandResult {
    return this.createError(this.usageText(detail));
  }

  // ==========================================================================
  // Firmware inventory
  // ==========================================================================

  /** Model name the tool reports, e.g. DGXH100. */
  private systemModel(systemType: SystemType): string {
    return systemType.replace(/-/g, "");
  }

  /**
   * Blackwell and later report GPUs zero-indexed (HGX_FW_GPU_0); Hopper and
   * earlier use the SXM slot number (HGX_FW_GPU_SXM_1).
   */
  private usesSxmNaming(systemType: SystemType): boolean {
    return systemType === "DGX-A100" || systemType.startsWith("DGX-H");
  }

  private gpuSuffixes(node: DGXNode): string[] {
    const sxm = this.usesSxmNaming(node.systemType as SystemType);
    return node.gpus.map((_gpu, idx) => (sxm ? `SXM_${idx + 1}` : `${idx}`));
  }

  /**
   * The firmware inventory as Redfish would report it, with the version each
   * component would reach if the platform bundle were applied. Components that
   * cannot be updated out of band carry a null package version and print N/A.
   */
  private buildInventory(node: DGXNode): FirmwareDevice[] {
    const specs = getHardwareSpecs(node.systemType as SystemType);
    const sxm = this.usesSxmNaming(node.systemType as SystemType);
    const gpuPrefix = sxm ? "HGX_FW_GPU_" : "HGX_FW_GPU_";
    const devices: FirmwareDevice[] = [];

    const add = (
      apName: string,
      sysVersion: string,
      pkgVersion: string | null,
    ) => devices.push({ apName, sysVersion, pkgVersion });

    // Motherboard tray
    add("CPLDMB_0", "0.2.0.2", "0.2.0.2");
    add("CPLDMID_0", "0.2.0.2", "0.2.0.2");
    add("EROT_BIOS_0", "01.03.0192.0000_n04", "01.03.0192.0000_n04");
    add("EROT_BMC_0", "01.03.0192.0000_n04", "01.03.0192.0000_n04");

    // GPU tray (HGX baseboard)
    add("HGX_FW_BMC_0", "GN20.14.05", "GN20.15.01");
    add("HGX_FW_ERoT_BMC_0", "01.03.0205.0000_n04", "01.03.0205.0000_n04");
    add("HGX_FW_ERoT_FPGA_0", "01.03.0205.0000_n04", "01.03.0205.0000_n04");
    add("HGX_FW_FPGA_0", "1.26", "1.26");

    for (const suffix of this.gpuSuffixes(node)) {
      add(
        `HGX_FW_ERoT_GPU_${suffix}`,
        "01.03.0205.0000_n04",
        "01.03.0205.0000_n04",
      );
    }
    for (const suffix of this.gpuSuffixes(node)) {
      // Matches the VBIOS version nvidia-smi -q reports for these GPUs.
      add(`${gpuPrefix}${suffix}`, "92.00.5C.00.01", "92.00.68.00.01");
    }

    const switches = specs.nvlink.nvSwitchCount;
    for (let i = 0; i < switches; i++) {
      add(
        `HGX_FW_ERoT_NVSwitch_${i}`,
        "01.03.0205.0000_n04",
        "01.03.0205.0000_n04",
      );
    }
    for (let i = 0; i < switches; i++) {
      add(`HGX_FW_NVSwitch_${i}`, "01.02.0011.0000", "01.03.0100.0000");
    }

    // InfoROM is reported through Redfish but cannot be written out of band.
    for (const suffix of this.gpuSuffixes(node)) {
      add(`HGX_InfoROM_GPU_${suffix}`, "G520.0200.00.04", null);
    }
    for (let i = 0; i < switches; i++) {
      add(`HGX_InfoROM_NVSwitch_${i}`, "S999.0000.00.04", null);
    }

    // PCIe fabric
    const retimers = node.gpus.length;
    for (let i = 0; i < retimers; i++) {
      add(`HGX_FW_PCIeRetimer_${i}`, "2.7.19", "2.7.19");
    }
    add("HGX_FW_PCIeSwitch_0", "1.9.5F", "1.9.5F");
    add("PCIeRetimer_0", "2.7.19", "2.7.19");
    add("PCIeRetimer_1", "2.7.19", "2.7.19");
    add("PCIeSwitch_0", "1.9.5F", "1.9.5F");
    add("PCIeSwitch_1", "1.9.5F", "1.9.5F");

    // Host
    add("HostBIOS_0", "1.2.3", "2.1.4");
    add("HostBMC_0", node.bmc.firmwareVersion, "3.52.00");

    // NICs are flashed with mlxfwmanager/flint, not from the platform bundle.
    node.hcas.forEach((hca, idx) => {
      add(`CX7NIC_${idx}`, hca.firmwareVersion, null);
    });

    // Power shelf
    for (let i = 0; i < 6; i++) {
      add(`PSU_${i}`, "02.02", null);
    }

    return devices.map((device) => ({
      ...device,
      sysVersion:
        this.activated.get(node.id)?.get(device.apName) ?? device.sysVersion,
    }));
  }

  private stagedFor(nodeId: string): Map<string, string> {
    let map = this.staged.get(nodeId);
    if (!map) {
      map = new Map();
      this.staged.set(nodeId, map);
    }
    return map;
  }

  private activatedFor(nodeId: string): Map<string, string> {
    let map = this.activated.get(nodeId);
    if (!map) {
      map = new Map();
      this.activated.set(nodeId, map);
    }
    return map;
  }

  // ==========================================================================
  // Output helpers
  // ==========================================================================

  /** The dashed rule the tool prints around its output blocks. */
  private rule(width: number): string {
    return "-".repeat(width);
  }

  private formatDeviceTable(
    devices: FirmwareDevice[],
    options: { comparing: boolean; staged?: Map<string, string> },
  ): string {
    const headers = options.staged
      ? ["AP Name", "Sys Version", "Staged Version", "Up-To-Date"]
      : ["AP Name", "Sys Version", "Pkg Version", "Up-To-Date"];

    const rows = devices.map((device) => {
      if (options.staged) {
        const staged = options.staged.get(device.apName);
        return [
          device.apName,
          device.sysVersion,
          staged ?? "N/A",
          staged ? "No" : "Yes",
        ];
      }
      if (!options.comparing) {
        return [device.apName, device.sysVersion, "N/A", "N/A"];
      }
      if (device.pkgVersion === null) {
        // Not carried by the bundle: Redfish reports it, the package cannot
        // write it, so the tool shows N/A and never claims it is current.
        return [device.apName, device.sysVersion, "N/A", "No"];
      }
      return [
        device.apName,
        device.sysVersion,
        device.pkgVersion,
        device.sysVersion === device.pkgVersion ? "Yes" : "No",
      ];
    });

    const widths = headers.map((header, col) =>
      Math.max(header.length, ...rows.map((row) => row[col].length)),
    );
    const pad = (cells: string[]) =>
      cells
        .map((cell, col) =>
          col === cells.length - 1 ? cell : cell.padEnd(widths[col] + 2),
        )
        .join("")
        .trimEnd();

    let output = `${pad(headers)}\n`;
    output += `${pad(headers.map((h, col) => "-".repeat(Math.min(h.length, widths[col]))))}\n`;
    for (const row of rows) output += `${pad(row)}\n`;
    return output;
  }

  /** Package version string the tool derives from a .fwpkg filename. */
  private packageLabel(path: string): string {
    const base = path.split("/").pop() ?? path;
    return base
      .replace(/\.fwpkg$/, "")
      .replace(/^nvfw_/, "")
      .replace(/_(prod|dbg)-signed$/, "");
  }

  private packageList(flags: Map<string, string | boolean>): string[] {
    const raw = flags.get("package");
    if (typeof raw !== "string") return [];
    return raw.split(/\s+/).filter(Boolean);
  }

  private connectionHeader(
    node: DGXNode,
    target: TargetSpec,
    packages: string[],
  ): string {
    let output = `System Model: ${this.systemModel(node.systemType as SystemType)}\n`;
    output += `Part number: 965-24387-0001-AS4\n`;
    output += `Serial number: ${this.serialNumber(node)}\n`;
    output += `Packages: [${packages.map((p) => `'${this.packageLabel(p)}'`).join(", ")}]\n`;
    output += `Connection Status: Successful\n`;
    output += `System IP: ${target.ip}\n`;
    return output;
  }

  private serialNumber(node: DGXNode): string {
    const index = Number.parseInt(node.id.replace(/\D/g, ""), 10) || 0;
    return `1572921${(100000 + index).toString()}`;
  }

  private requireNode(context: CommandContext): DGXNode | CommandResult {
    const node = this.resolveNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }
    return node;
  }

  private isNode(value: DGXNode | CommandResult): value is DGXNode {
    return (value as DGXNode).id !== undefined;
  }

  // ==========================================================================
  // Commands
  // ==========================================================================

  private handleToolHelp(): CommandResult {
    let output = `nvfwupd version ${NVFWUPD_VERSION}\n\n`;
    output += "Usage: nvfwupd [ global options ] <command>\n\n";
    output += "Global options:\n";
    output +=
      "  -t, --target      BMC/NVOS target: ip=<ip> user=<id> password=<pw> [port=<n>] [servertype=<type>]\n";
    output +=
      "  -o, --os_target   Host OS SSH target: ip=<ip> user=<id> password=<pw> [port=<n>]\n";
    output += "  -c, --config      Path for config file (optional)\n";
    output += "  -v, --verbose     Increase verbosity\n\n";
    output += "Commands:\n";
    for (const name of COMMAND_NAMES) {
      output += `  ${name.padEnd(22)}${COMMAND_SPECS[name].summary}\n`;
    }
    output += "\nservertype values:\n";
    output += `  ${SERVER_TYPES.join(", ")}\n`;
    return this.createSuccess(output);
  }

  private handleShowPkgContent(parsed: ParsedFlags): CommandResult {
    const packages = this.packageList(parsed.flags);
    if (packages.length === 0) {
      return this.createError(
        "nvfwupd show_pkg_content: error: the following arguments are required: -p/--package",
      );
    }

    const label = this.packageLabel(packages[0]);
    let output = `Package: ${packages[0]}\n`;
    output += `Version: ${label}\n`;
    output += `Format: PLDM firmware update package v1.1.0\n\n`;
    output += "Firmware Devices in Package:\n";
    output += `${this.rule(46)}\n`;
    for (const ap of [
      "HostBMC_0",
      "HostBIOS_0",
      "HGX_FW_BMC_0",
      "HGX_FW_GPU",
      "HGX_FW_NVSwitch",
      "HGX_FW_FPGA_0",
      "CPLDMB_0",
      "EROT_BMC_0",
      "EROT_BIOS_0",
    ]) {
      output += `  ${ap}\n`;
    }
    output += `${this.rule(46)}\n`;
    output += "Error Code: 0\n";
    return this.createSuccess(output);
  }

  private handleUnpack(parsed: ParsedFlags): CommandResult {
    const packages = this.packageList(parsed.flags);
    if (packages.length === 0) {
      return this.createError(
        "nvfwupd unpack: error: the following arguments are required: -p/--package",
      );
    }
    const outdir =
      typeof parsed.flags.get("outdir") === "string"
        ? (parsed.flags.get("outdir") as string)
        : ".";
    const label = this.packageLabel(packages[0]);

    let output = `Unpacking ${packages[0]}\n`;
    output += `  ${outdir}/${label}.json\n`;
    output += `  ${outdir}/${label}_images/\n`;
    output += "Error Code: 0\n";
    return this.createSuccess(output);
  }

  private handleShowVersion(
    inv: Invocation,
    parsed: ParsedFlags,
    context: CommandContext,
  ): CommandResult {
    const node = this.requireNode(context);
    if (!this.isNode(node)) return node;

    const packages = this.packageList(parsed.flags);
    const devices = this.buildInventory(node);
    const staged = parsed.flags.get("staged")
      ? this.stagedFor(node.id)
      : undefined;

    if (parsed.flags.get("json")) {
      return this.createSuccess(
        this.showVersionJson(node, inv.target, packages, devices),
      );
    }

    let output = this.connectionHeader(node, inv.target, packages);
    output += "\nFirmware Devices:\n";
    output += this.formatDeviceTable(devices, {
      comparing: packages.length > 0,
      staged,
    });

    if (staged && staged.size === 0) {
      output += "\nNo staged firmware on this target.\n";
    }
    if (parsed.flags.get("inventory")) {
      output += "\nSoftware Inventory:\n";
      output += `  IST Vector Version: 1.4.0\n`;
      output += `  Redfish Version:    1.17.0\n`;
    }

    output += `${this.rule(78)}\n`;
    output += "Error Code: 0\n";
    return this.createSuccess(output);
  }

  private showVersionJson(
    node: DGXNode,
    target: TargetSpec,
    packages: string[],
    devices: FirmwareDevice[],
  ): string {
    const payload = {
      "Connection Status": "Successful",
      "System Model": this.systemModel(node.systemType as SystemType),
      "Part number": "965-24387-0001-AS4",
      "Serial number": this.serialNumber(node),
      Packages: packages.map((p) => this.packageLabel(p)),
      "System IP": target.ip ?? "",
      "Firmware Devices": devices.map((device) => ({
        "AP Name": device.apName,
        "Sys Version": device.sysVersion,
        "Pkg Version":
          packages.length === 0 ? "N/A" : (device.pkgVersion ?? "N/A"),
        "Up-To-Date":
          packages.length === 0
            ? "N/A"
            : device.pkgVersion === null
              ? "No"
              : device.sysVersion === device.pkgVersion
                ? "Yes"
                : "No",
      })),
      "Error Code": 0,
    };
    return `${JSON.stringify(payload, null, 2)}\n`;
  }

  private handleUpdateFw(
    inv: Invocation,
    parsed: ParsedFlags,
    context: CommandContext,
  ): CommandResult {
    const node = this.requireNode(context);
    if (!this.isNode(node)) return node;

    const packages = this.packageList(parsed.flags);
    if (packages.length === 0) {
      return this.createError(
        "nvfwupd update_fw: error: the following arguments are required: -p/--package",
      );
    }

    const background = Boolean(parsed.flags.get("background"));
    if (parsed.flags.get("json") && !background) {
      return this.createError(
        "nvfwupd update_fw: error: -j/--json is only supported together with -b/--background",
      );
    }

    // A task already running blocks a second one, as of nvfwupd 2.1.0.
    const running = [...this.tasks.values()].find(
      (task) => task.state === "Running",
    );
    if (running && !parsed.flags.get("skip_pre_flight_checks")) {
      return this.createError(
        `Error: Firmware update task ${running.id} is still in progress on this target.\n` +
          `Wait for it to finish ('show_update_progress -i ${running.id}') or re-run with -k to skip pre-flight checks.`,
      );
    }

    let output = `Updating ip address: ip=${inv.target.ip}\n`;
    output += `FW package: [${packages.map((p) => `'${p}'`).join(", ")}]\n`;

    // The real tool prompts unless -y is given; this terminal has no stdin to
    // answer with, so say so rather than silently assuming yes.
    if (!parsed.flags.get("yes")) {
      output += "Ok to proceed with firmware update? <Y/N>\n";
      output +=
        "\x1b[33mAborted: no interactive input available in the simulator. Re-run with -y to proceed.\x1b[0m\n";
      return { output, exitCode: 1 };
    }

    const task = this.createTask(packages, background);
    const devices = this.buildInventory(node);
    const stagedMap = this.stagedFor(node.id);
    for (const device of devices) {
      if (device.pkgVersion && device.pkgVersion !== device.sysVersion) {
        stagedMap.set(device.apName, device.pkgVersion);
      }
    }

    output += `{"@odata.id": "/redfish/v1/TaskService/Tasks/${task.id}", "@odata.type": "#Task.v1_4_2.Task", "Id": "${task.id}", "TaskState": "Running", "TaskStatus": "OK"}\n`;
    output += `FW update started, Task Id: ${task.id}\n`;

    if (background) {
      output += `${this.rule(84)}\n`;
      output += "Error Code: 0\n";
      return this.createSuccess(output);
    }

    output += "Wait for Firmware Update to Start...\n";
    for (const percent of [20, 40, 60, 80]) {
      output += "TaskState: Running\n";
      output += `PercentComplete: ${percent}\n`;
      output += "TaskStatus: OK\n";
    }
    output += "TaskState: Completed\n";
    output += "PercentComplete: 100\n";
    output += "TaskStatus: OK\n";
    task.state = "Completed";
    task.percent = 100;

    output += "Firmware update successful!\n";
    output += `Overall Time Taken: ${this.formatElapsed(packages.length)}\n`;
    output +=
      "Refer to 'NVIDIA Firmware Update Document' on activation steps for new firmware to take effect.\n";
    output += `${this.rule(84)}\n`;
    output += "Error Code: 0\n";

    if (stagedMap.size > 0) {
      output += `\n\x1b[33m${stagedMap.size} component(s) written to the inactive slot. Run 'activate_fw -c PWR_CYCLE' (or AC cycle the system) before they become the running version.\x1b[0m\n`;
    }

    return this.createSuccess(output);
  }

  private createTask(packages: string[], background: boolean): UpdateTask {
    const id = String(this.nextTaskId++);
    const task: UpdateTask = {
      id,
      packages,
      startTime: new Date().toISOString().replace(/\.\d+Z$/, "+00:00"),
      percent: 0,
      state: "Running",
      background,
    };
    this.tasks.set(id, task);
    return task;
  }

  private formatElapsed(packageCount: number): string {
    const minutes = 10 + packageCount;
    return `0:${minutes.toString().padStart(2, "0")}:35`;
  }

  private handleShowUpdateProgress(parsed: ParsedFlags): CommandResult {
    const raw = parsed.flags.get("id");
    const ids =
      typeof raw === "string" ? raw.split(/[\s,]+/).filter(Boolean) : [];

    if (ids.length === 0) {
      return this.createError(
        "nvfwupd show_update_progress: error: the following arguments are required: -i/--id",
      );
    }

    const unknown = ids.filter((id) => !this.tasks.has(id));
    if (unknown.length > 0) {
      return this.createError(
        `Error: No task found with Id: ${unknown.join(", ")}\nStart an update with 'update_fw -p <package> -y -b' to create one.`,
      );
    }

    // Each poll advances the task, so repeated calls walk it to completion the
    // way polling a real BMC does.
    for (const id of ids) {
      const task = this.tasks.get(id);
      if (task && task.state === "Running") {
        task.percent = Math.min(100, task.percent + 35);
        if (task.percent >= 100) task.state = "Completed";
      }
    }

    if (parsed.flags.get("json")) {
      const payload = {
        Error: [] as string[],
        "Error Code": 0,
        Output: ids.map((id) => {
          const task = this.tasks.get(id)!;
          return {
            "@odata.id": `/redfish/v1/TaskService/Tasks/${task.id}`,
            "@odata.type": "#Task.v1_4_2.Task",
            Id: task.id,
            Name: "Update Service Task",
            StartTime: task.startTime,
            PercentComplete: task.percent,
            TaskState: task.state,
            TaskStatus: "OK",
          };
        }),
      };
      return this.createSuccess(`${JSON.stringify(payload, null, 2)}\n`);
    }

    let output = `{'id': [${ids.map((id) => `'${id}'`).join(", ")}]}\n`;
    for (const id of ids) {
      const task = this.tasks.get(id)!;
      output += `Task Info for Id: ${task.id}\n`;
      output += ` StartTime: ${task.startTime}\n`;
      output += ` TaskState: ${task.state}\n`;
      output += ` PercentComplete: ${task.percent} TaskStatus: OK\n`;
      output += ` EndTime: ${task.state === "Completed" ? task.startTime : "N/A"}\n`;
      output +=
        task.state === "Completed"
          ? " TaskStatus: Task /redfish/v1/UpdateService/upload has completed.\n"
          : " TaskStatus: Task /redfish/v1/UpdateService/upload is running normally.\n";
    }
    output += "Error Code: 0\n";
    return this.createSuccess(output);
  }

  private handleActivateFw(
    inv: Invocation,
    parsed: ParsedFlags,
    context: CommandContext,
  ): CommandResult {
    const node = this.requireNode(context);
    if (!this.isNode(node)) return node;

    const cmd = parsed.flags.get("cmd");
    if (typeof cmd !== "string") {
      return this.createError(
        "nvfwupd activate_fw: error: the following arguments are required: -c/--cmd",
      );
    }
    if (!ACTIVATION_COMMANDS.includes(cmd)) {
      return this.createError(
        `Error: Unsupported activation command '${cmd}'.\nSupported commands: ${ACTIVATION_COMMANDS.join(", ")}`,
      );
    }

    let output = `Updating ip address: ip=${inv.target.ip}\n`;

    if (cmd === "PWR_STATUS" || cmd === "RF_PWR_STATUS") {
      output += `Power Status: ${node.bmc.powerState}\n`;
      output += "Error Code: 0\n";
      return this.createSuccess(output);
    }

    output += `Sending ${cmd} to the target...\n`;

    if (!ACTIVATING_COMMANDS.has(cmd)) {
      output += `${cmd} completed.\n`;
      output += "Error Code: 0\n";
      return this.createSuccess(output);
    }

    const stagedMap = this.stagedFor(node.id);
    if (stagedMap.size === 0) {
      output +=
        "No staged firmware to activate; the power command completed.\n";
      output += "Error Code: 0\n";
      return this.createSuccess(output);
    }

    const activatedMap = this.activatedFor(node.id);
    for (const [apName, version] of stagedMap) {
      activatedMap.set(apName, version);
      // The host BMC version is shared state: ipmitool and the BMC views read
      // it, so push it through the mutator instead of keeping it local.
      if (apName === "HostBMC_0") {
        this.resolveMutator(context).setBMCFirmware(node.id, version);
      }
    }
    const count = stagedMap.size;
    stagedMap.clear();

    output += `Activated ${count} staged firmware component(s).\n`;
    output += "Firmware activation successful!\n";
    output += "Error Code: 0\n";
    return this.createSuccess(output);
  }

  private handleBackgroundCopy(inv: Invocation): CommandResult {
    let output = `Updating ip address: ip=${inv.target.ip}\n`;
    output +=
      "Starting background copy of the active slot to the inactive slot...\n";
    output += "BackgroundCopyStatus: Completed\n";
    output += "Error Code: 0\n";
    return this.createSuccess(output);
  }

  private handleForceUpdate(
    inv: Invocation,
    parsed: ParsedFlags,
  ): CommandResult {
    const action = parsed.positionals[0];
    if (!action || !["enable", "disable", "status"].includes(action)) {
      return this.createError(
        "nvfwupd force_update: error: argument must be one of: enable, disable, status",
      );
    }

    if (action === "enable") this.forceUpdate = true;
    if (action === "disable") this.forceUpdate = false;

    if (parsed.flags.get("json")) {
      const payload = {
        Error: [] as string[],
        "Error Code": 0,
        Output:
          action === "status"
            ? [
                {
                  "@odata.type": "#UpdateService.v1_11_0.UpdateService",
                  HttpPushUriOptions: {
                    HttpPushUriApplyTime: {
                      ApplyTime: "Immediate",
                      ForceUpdate: this.forceUpdate,
                    },
                  },
                },
              ]
            : [{}],
      };
      return this.createSuccess(`${JSON.stringify(payload, null, 2)}\n`);
    }

    let output = `Updating ip address: ip=${inv.target.ip}\n`;
    output += `ForceUpdate: ${this.forceUpdate}\n`;
    if (action !== "status") {
      output += `Force update ${action}d on the target.\n`;
    }
    if (this.forceUpdate) {
      output +=
        "\x1b[33mWarning: force update bypasses the component comparison stamp, so a downgrade or an unsigned-order write will be accepted.\x1b[0m\n";
    }
    output += "Error Code: 0\n";
    return this.createSuccess(output);
  }

  private handleFactoryReset(inv: Invocation): CommandResult {
    let output = `Updating ip address: ip=${inv.target.ip}\n`;
    output += "Performing BMC factory reset...\n";
    output +=
      "Factory reset submitted. The BMC will be unreachable for ~2 minutes.\n";
    output += "Error Code: 0\n";
    return this.createSuccess(output);
  }

  private handleMakeUpdTargets(
    inv: Invocation,
    parsed: ParsedFlags,
    context: CommandContext,
  ): CommandResult {
    const node = this.requireNode(context);
    if (!this.isNode(node)) return node;

    const outdir =
      typeof parsed.flags.get("outdir") === "string"
        ? (parsed.flags.get("outdir") as string)
        : ".";

    let output = `Updating ip address: ip=${inv.target.ip}\n`;
    output += "Creating update target files:\n";
    for (const name of ["update_bmc.json", "mb_tray.json", "gpu_tray.json"]) {
      output += `  ${outdir}/${name}\n`;
    }
    output += "Error Code: 0\n";
    return this.createSuccess(output);
  }

  private handleFlintUpdate(
    inv: Invocation,
    parsed: ParsedFlags,
    context: CommandContext,
  ): CommandResult {
    const node = this.requireNode(context);
    if (!this.isNode(node)) return node;

    if (!inv.osTarget.ip) {
      return this.createError(
        "Error: flint_update runs in band and needs a host OS target. Use -o ip=<ip> user=<id> password=<pw>",
      );
    }

    let output = `Querying NIC firmware on ${inv.osTarget.ip}\n`;
    node.hcas.forEach((hca, idx) => {
      output += `  CX7NIC_${idx}  ${hca.devicePath}  FW ${hca.firmwareVersion}\n`;
    });

    if (parsed.flags.get("query_version")) {
      output += "Error Code: 0\n";
      return this.createSuccess(output);
    }

    const image = parsed.flags.get("image");
    if (typeof image !== "string") {
      return this.createError(
        "nvfwupd flint_update: error: the following arguments are required: -i/--image (or -v to query only)",
      );
    }

    output += `Burning ${image}...\n`;
    output += "Firmware update successful!\n";
    output += "A system reboot is required for the new NIC firmware to load.\n";
    output += "Error Code: 0\n";
    return this.createSuccess(output);
  }
}
