/**
 * mlxfwreset - load firmware on a NIC without rebooting the machine
 *
 * Part of MFT. After flint or mlxburn writes firmware, or after mlxconfig
 * changes a setting, the new image sits in the device but is not running;
 * mlxfwreset is what makes it run without an AC cycle.
 *
 * Modelled on the MFT 4.37 documentation:
 *   https://networking-docs.nvidia.com/mftswum/4.37.0/mlxfwreset-loading-firmware-on-5th-generation-devices-tool
 *
 * The reset level is the thing to understand: level 3 restarts the driver and
 * resets PCI, which is what most firmware changes need, while level 4 is a
 * warm reboot of the whole machine. Level 0 and 1 keep more of the system up
 * and are not supported on every device, which is what `query` is for.
 */
import type {
  CommandResult,
  CommandContext,
  ParsedCommand,
  SimulatorMetadata,
} from "@/types/commands";
import { BaseSimulator } from "./BaseSimulator";
import type { DGXNode } from "@/types/hardware";

interface ResetOption {
  id: number;
  description: string;
  supported: boolean;
  isDefault?: boolean;
}

/** Reset levels, with the support pattern the docs show for a ConnectX HCA. */
const RESET_LEVELS: ResetOption[] = [
  {
    id: 0,
    description: 'Driver, PCI link, network link will remain up ("live-Patch")',
    supported: false,
  },
  {
    id: 1,
    description: 'Only ARM side will not remain up ("Immediate reset").',
    supported: false,
  },
  {
    id: 3,
    description: "Driver restart and PCI reset",
    supported: true,
    isDefault: true,
  },
  { id: 4, description: "Warm Reboot", supported: true },
];

const RESET_TYPES: ResetOption[] = [
  { id: 0, description: "Full chip reset", supported: true, isDefault: true },
  {
    id: 1,
    description: 'Phy-less reset ("port-alive" - network link will remain up)',
    supported: false,
  },
  { id: 2, description: "NIC only reset (for SoC devices)", supported: false },
  { id: 3, description: "ARM only reset", supported: false },
  { id: 4, description: "ARM OS shut down", supported: false },
];

const RESET_SYNC: ResetOption[] = [
  { id: 0, description: "Tool is the owner", supported: true, isDefault: true },
  { id: 1, description: "Driver is the owner", supported: true },
  { id: 2, description: "FW is the owner", supported: false },
];

export class MlxfwresetSimulator extends BaseSimulator {
  getMetadata(): SimulatorMetadata {
    return {
      name: "mlxfwreset",
      version: "4.37.0",
      description: "Load firmware on a device without rebooting the machine",
      commands: [
        {
          name: "mlxfwreset",
          description:
            "Query the supported reset levels, or reset a device to load its firmware",
          usage: "mlxfwreset -d <device> [-l <level>] [-y] <query|reset>",
          examples: [
            "mlxfwreset -d /dev/mst/mt4123_pciconf0 query",
            "mlxfwreset -d /dev/mst/mt4123_pciconf0 -y reset",
            "mlxfwreset -d /dev/mst/mt4123_pciconf0 -l 4 -y reset",
          ],
        },
      ],
    };
  }

  execute(parsed: ParsedCommand, context: CommandContext): CommandResult {
    parsed = this.normalizeBooleanFlags(parsed);

    if (this.hasAnyFlag(parsed, ["h", "help"])) {
      return this.createSuccess(this.formatHelp());
    }

    if (this.hasAnyFlag(parsed, ["v", "version"])) {
      return this.createSuccess(
        "mlxfwreset, mft 4.37.0-50, built on Nov 2026\n",
      );
    }

    const node = this.resolveNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    const devicePath = this.getFlagString(parsed, ["d", "device"]);
    if (!devicePath) {
      return this.createError(
        "-E- Please specify a device using the -d flag.\n\n" +
          this.formatDeviceList(node),
      );
    }

    if (!this.findDevice(node, devicePath)) {
      return this.createError(
        `-E- Device ${devicePath} not found.\n\n` + this.formatDeviceList(node),
      );
    }

    const command = (
      parsed.subcommands[0] ||
      parsed.positionalArgs[0] ||
      ""
    ).toLowerCase();

    if (command === "q" || command === "query") {
      return this.createSuccess(this.formatQuery());
    }

    if (command === "r" || command === "reset") {
      return this.handleReset(parsed, devicePath);
    }

    return this.createError(
      "-E- No command given. Use 'query' to see the supported reset levels, or 'reset' to run one.\n\n" +
        this.formatHelp(),
    );
  }

  /**
   * The generic parser has no schema for this tool, so `-y reset` arrives as
   * the flag `y` with the value "reset". Give the value back to the command
   * list and mark the flag set, so flag order does not change the meaning.
   */
  private normalizeBooleanFlags(parsed: ParsedCommand): ParsedCommand {
    const booleanFlags = [
      "y",
      "yes",
      "s",
      "skip_driver",
      "v",
      "version",
      "h",
      "help",
    ];

    const flags = new Map(parsed.flags);
    const positionalArgs = [...parsed.positionalArgs];
    let changed = false;

    for (const flag of booleanFlags) {
      const value = flags.get(flag);
      if (typeof value === "string") {
        flags.set(flag, true);
        if (value.length > 0) positionalArgs.unshift(value);
        changed = true;
      }
    }

    return changed ? { ...parsed, flags, positionalArgs } : parsed;
  }

  private findDevice(node: DGXNode, devicePath: string) {
    return node.hcas.find(
      (hca) =>
        hca.devicePath === devicePath || devicePath.includes(`${hca.id}`),
    );
  }

  private formatDeviceList(node: DGXNode): string {
    let out = "Available MST devices (see 'mst status'):\n";
    for (const hca of node.hcas) {
      out += `  ${hca.devicePath}\n`;
    }
    return out;
  }

  /** The option tables, marked Supported or Not Supported as query prints them. */
  private formatQuery(): string {
    const block = (title: string, options: ResetOption[]): string => {
      let out = `${title}\n`;
      for (const option of options) {
        const marker = option.supported ? "-Supported" : "-Not Supported";
        const suffix = option.isDefault ? "     (default)" : "";
        out += `    ${option.id}: ${option.description.padEnd(62)}${marker}${suffix}\n`;
      }
      return out;
    };

    let out = block("Reset-levels:", RESET_LEVELS);
    out += block(
      "    Reset-types (relevant only for reset-levels 1,3,4):",
      RESET_TYPES,
    );
    out += block(
      "    Reset-sync (relevant only for reset-level 3):",
      RESET_SYNC,
    );
    return out;
  }

  private handleReset(
    parsed: ParsedCommand,
    devicePath: string,
  ): CommandResult {
    const levelFlag = this.getFlagString(parsed, ["l", "level"]);
    const level = levelFlag ? Number(levelFlag) : 3;

    const levelOption = RESET_LEVELS.find((option) => option.id === level);
    if (!levelOption) {
      return this.createError(
        `-E- ${levelFlag} is not a valid reset level. Supported levels are 0, 1, 3 and 4.`,
      );
    }
    if (!levelOption.supported) {
      return this.createError(
        `-E- Reset level ${level} is not supported on this device.\n` +
          `Run 'mlxfwreset -d ${devicePath} query' to see the supported levels.`,
      );
    }

    const typeFlag = this.getFlagString(parsed, ["t", "type"]);
    if (typeFlag) {
      const type = RESET_TYPES.find((option) => option.id === Number(typeFlag));
      if (!type) {
        return this.createError(
          `-E- ${typeFlag} is not a valid reset type. Supported types are 0 to 4.`,
        );
      }
      if (!type.supported) {
        return this.createError(
          `-E- Reset type ${typeFlag} is not supported on this device.\n` +
            `Run 'mlxfwreset -d ${devicePath} query' to see the supported types.`,
        );
      }
    }

    const syncFlag = this.getFlagString(parsed, ["sync"]);
    if (syncFlag) {
      const sync = RESET_SYNC.find((option) => option.id === Number(syncFlag));
      if (!sync?.supported) {
        return this.createError(
          `-E- Reset sync ${syncFlag} is not supported on this device.\n` +
            `Run 'mlxfwreset -d ${devicePath} query' to see the supported sync owners.`,
        );
      }
    }

    // The real tool asks before resetting. There is no stdin here, so -y is
    // required rather than silently answering for the user.
    if (!this.hasAnyFlag(parsed, ["y", "yes"])) {
      let out = `${level}: ${levelOption.description}\n`;
      out += `    Continue with reset?[y/N] N\n`;
      out += `\n\x1b[33m-E- Reset aborted. Re-run with -y to confirm:\n`;
      out += `    mlxfwreset -d ${devicePath} -l ${level} -y reset\x1b[0m\n`;
      return { output: out, exitCode: 1 };
    }

    if (level === 4) {
      let out = `Requested reset level for device, ${devicePath}:\n`;
      out += `    4: Warm Reboot\n`;
      out += `    Continue with reset?[y/N] y\n`;
      out += `    -I- Sending reboot command to machine\n`;
      return this.createSuccess(out);
    }

    let out = `${level}: ${levelOption.description}\n`;
    out += `    Continue with reset?[y/N] y\n`;
    out += `    -I- Stopping Driver              -Done\n`;
    out += `    -I- Sending Reset Command To Fw  -Done\n`;
    out += `    -I- Resetting PCI                -Done\n`;
    out += `    -I- Starting Driver              -Done\n`;
    out += `    -I- Restarting MST               -Done\n`;
    out += `    -I- FW was loaded successfully.\n`;
    out += `-W- PCI rescan is required after device reset.\n`;
    return this.createSuccess(out);
  }

  private formatHelp(): string {
    let out = `\nNVIDIA firmware reset tool, mlxfwreset\n\n`;
    out += `Usage: mlxfwreset -d <device> [options] <query|reset>\n\n`;
    out += `Commands:\n`;
    out += `  q|query    Query supported reset level/type/sync\n`;
    out += `  r|reset    Execute reset\n\n`;
    out += `Options:\n`;
    out += `  -d|--device <device>   Device to work with\n`;
    out += `  -l|--level <0,1,3,4>   Run reset with the specified reset-level\n`;
    out += `  -t|--type <0..4>       Run reset with the specified reset-type\n`;
    out += `  --sync <0,1,2>         Run reset with the specified reset-sync\n`;
    out += `  -y|--yes               Answer "yes" on prompt\n`;
    out += `  -v|--version           Print tool version\n`;
    out += `  -h|--help              Show help message and exit\n\n`;
    out += `Reset levels:\n`;
    for (const level of RESET_LEVELS) {
      out += `  ${level.id}: ${level.description}\n`;
    }
    out += `\nRun mlxfwreset after flint or mlxconfig so the device loads the new\n`;
    out += `firmware or configuration without an AC cycle.\n`;
    return out;
  }
}
