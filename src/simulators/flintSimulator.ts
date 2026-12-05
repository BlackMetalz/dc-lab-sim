/**
 * flint - Mellanox FLash INTerface
 *
 * The MFT tool that talks to a device's flash directly. `q` is the one every
 * operator runs: it prints the firmware version, the PSID that identifies the
 * board, and the GUIDs burned into it. That is how a switch's firmware gets
 * inventoried from a host instead of from each switch's own console.
 *
 * Two things make it worth separating from the other MFT tools:
 *
 *   - It addresses devices in band. `-d lid-<LID>` reaches anything the
 *     subnet manager gave a LID, so a host can query every switch in the
 *     fabric over InfiniBand.
 *   - It reads firmware, not configuration. mlxconfig shows what a device is
 *     set to; flint shows what image is on it. Confusing the two is a common
 *     exam trap, so the outputs here are kept deliberately distinct.
 *
 * mstflint is the open-source build of the same tool and is registered as an
 * alias.
 */
import type {
  CommandResult,
  CommandContext,
  ParsedCommand,
  SimulatorMetadata,
} from "@/types/commands";
import { BaseSimulator } from "./BaseSimulator";
import type { BlueFieldDPU, DGXNode, InfiniBandHCA } from "@/types/hardware";
import {
  describeFabricLids,
  parseLidDevice,
  resolveFabricLid,
  type FabricSwitch,
} from "@/utils/fabricInventory";

const TOOL_VERSION = "4.37.0-50";

/**
 * PSIDs are board identifiers, not silicon ones: a single ASIC ships on many
 * boards, each with its own. These are representative values per family, kept
 * stable so a firmware inventory compares cleanly across runs.
 */
const HCA_PSIDS: { match: RegExp; psid: string }[] = [
  { match: /ConnectX-8|mt4131/i, psid: "MT_0000001119" },
  { match: /ConnectX-7|mt4129/i, psid: "MT_0000000884" },
  { match: /ConnectX-6|mt4123/i, psid: "MT_0000000359" },
  { match: /ConnectX-5|mt4119/i, psid: "MT_0000000080" },
  { match: /BlueField-3|mt41692/i, psid: "MT_0000000965" },
  { match: /BlueField-2|mt41686/i, psid: "MT_0000000765" },
];

/** Release date of each firmware stream, keyed by the major version. */
const FW_RELEASE_DATES: Record<string, string> = {
  "16": "4.7.2021",
  "20": "6.4.2022",
  "22": "15.2.2023",
  "24": "12.3.2023",
  "28": "28.12.2023",
  "32": "20.5.2024",
  "40": "10.9.2024",
};

/** One label/value row of a flint query, laid out on flint's value column. */
type QueryRow = [string, string];

export class FlintSimulator extends BaseSimulator {
  constructor() {
    super();
    this.initializeDefinitionRegistry();
  }

  getMetadata(): SimulatorMetadata {
    return {
      name: "flint",
      version: TOOL_VERSION,
      description: "Mellanox FLash INTerface - query and verify firmware",
      commands: [
        {
          name: "flint",
          description:
            "Query firmware version, PSID and GUIDs of an adapter or switch",
          usage: "flint -d <device> | -i <image> <q|query|v|verify>",
          examples: [
            "flint -d /dev/mst/mt4129_pciconf0 q",
            "flint -d lid-20 q",
            "flint -i fw-ConnectX7-rel-28_39_1002.bin q",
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

    if (this.hasAnyFlag(parsed, ["version"])) {
      return this.createSuccess(
        `${parsed.baseCommand}, mft ${TOOL_VERSION}, built on Nov 2026\n`,
      );
    }

    const command = (
      parsed.subcommands[0] ||
      parsed.positionalArgs[0] ||
      ""
    ).toLowerCase();

    const image = this.getFlagString(parsed, ["i", "image"]);
    const devicePath = this.getFlagString(parsed, ["d", "device"]);

    if (!devicePath && !image) {
      const node = this.resolveNode(context);
      return this.createError(
        "-E- Please specify a device (-d) or an image file (-i).\n\n" +
          this.formatTargets(context, node),
      );
    }

    if (!command) {
      return this.createError(
        "-E- No command given. 'q' queries the firmware on the target.\n\n" +
          this.formatHelp(),
      );
    }

    if (image && !devicePath) {
      return this.handleImage(command, image);
    }

    return this.handleDevice(command, devicePath as string, context);
  }

  /** flint against a device: an adapter, a DPU, or a switch reached by LID. */
  private handleDevice(
    command: string,
    devicePath: string,
    context: CommandContext,
  ): CommandResult {
    const node = this.resolveNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    const target = this.resolveTarget(context, node, devicePath);
    if (!target) {
      return this.createError(
        `-E- Cannot open device ${devicePath}: No such device.\n\n` +
          this.formatTargets(context, node),
      );
    }

    switch (command) {
      case "q":
      case "query":
        return this.createSuccess(
          this.formatRows(this.deviceRows(target, devicePath)),
        );

      case "v":
      case "verify":
        return this.createSuccess(
          "\nFS4 failsafe image\n\n" +
            "     /0x00000000-0x00001fff (0x002000)/ (BOOT2) - OK\n" +
            "     /0x00002000-0x0000bfff (0x00a000)/ (TOOLS_AREA) - OK\n" +
            "     /0x0000c000-0x0051ffff (0x514000)/ (IMAGE_INFO) - OK\n\n" +
            "\x1b[32m-I- FW image verification succeeded. Image is bootable.\x1b[0m\n",
        );

      case "b":
      case "burn":
      case "bb":
        return this.createError(
          "-E- Writing flash is not simulated, because a failed burn bricks a device " +
            "and there is nothing to recover here.\n" +
            `    Query what is on it:   flint -d ${devicePath} q\n` +
            "    Practise the update flow with mlxfwmanager or mlxup instead.",
        );

      default:
        return this.createError(
          `-E- Unknown command: ${command}. Supported here: q (query), v (verify), b (burn).`,
        );
    }
  }

  /** flint against an image file on disk, which needs no device at all. */
  private handleImage(command: string, image: string): CommandResult {
    if (command !== "q" && command !== "query" && command !== "v") {
      return this.createError(
        `-E- Command ${command} needs a device. Querying an image supports q and v.`,
      );
    }

    // Images are named fw-<board>-rel-<maj>_<min>_<subminor>.bin.
    const versionMatch = /rel-(\d+)_(\d+)_(\d+)/.exec(image);
    if (!versionMatch) {
      return this.createError(
        `-E- Cannot open image file: ${image}: No such file or directory.`,
      );
    }

    const version = versionMatch.slice(1, 4).join(".");
    if (command === "v") {
      return this.createSuccess(
        "\x1b[32m-I- FW image verification succeeded. Image is bootable.\x1b[0m\n",
      );
    }

    return this.createSuccess(
      this.formatRows([
        ["Image type", "FS4"],
        ["FW Version", version],
        ["FW Release Date", this.releaseDate(version)],
        ["Product Version", version],
        ["Description", "UID                GuardType"],
        ["Image VSD", "N/A"],
        ["PSID", this.psidFor(image)],
      ]),
    );
  }

  /**
   * What answers to a -d value: an MST path on this host, or a LID anywhere
   * in the fabric.
   */
  private resolveTarget(
    context: CommandContext,
    node: DGXNode,
    devicePath: string,
  ): FlintTarget | undefined {
    const lid = parseLidDevice(devicePath);
    if (lid !== null) {
      const fabric = resolveFabricLid(this.resolveAllNodes(context), node, lid);
      if (!fabric) return undefined;
      return fabric.kind === "switch"
        ? { kind: "switch", sw: fabric.sw }
        : { kind: "hca", hca: fabric.hca };
    }

    const hca = node.hcas.find(
      (candidate) =>
        candidate.devicePath === devicePath ||
        candidate.devicePath === `/dev/mst/${devicePath}`,
    );
    if (hca) return { kind: "hca", hca };

    const dpu = node.dpus.find(
      (candidate) =>
        candidate.devicePath === devicePath ||
        candidate.devicePath === `/dev/mst/${devicePath}`,
    );
    return dpu ? { kind: "dpu", dpu } : undefined;
  }

  /** The query rows for whichever kind of device was opened. */
  private deviceRows(target: FlintTarget, devicePath: string): QueryRow[] {
    if (target.kind === "switch") return this.switchRows(target.sw);

    const device = target.kind === "hca" ? target.hca : target.dpu;
    const version = device.firmwareVersion;
    const guid =
      target.kind === "hca"
        ? (target.hca.ports[0]?.guid ?? "0x0000000000000000")
        : this.guidFromDevicePath(devicePath);
    const bareGuid = guid.replace(/^0x/, "").padStart(16, "0");

    return [
      ["Image type", "FS4"],
      ["FW Version", version],
      ["FW Release Date", this.releaseDate(version)],
      ["Product Version", version],
      ["Rom Info", "type=UEFI version=14.32.12 cpu=AMD64,AARCH64"],
      ["", "type=PXE version=3.7.0201"],
      ["Description", "UID                GuardType"],
      ["Base GUID", `${bareGuid}   N/A`],
      ["Base MAC", `${this.macFromGuid(bareGuid)}       N/A`],
      ["Image VSD", "N/A"],
      ["Device VSD", "N/A"],
      ["PSID", this.psidFor(`${device.devicePath} ${this.familyOf(target)}`)],
      ["Security Attributes", "secure-fw"],
    ];
  }

  /**
   * A switch runs an InfiniBand-only image: no Ethernet MAC, and no expansion
   * ROM, so neither row appears.
   */
  private switchRows(sw: FabricSwitch): QueryRow[] {
    const bareGuid = sw.guid.replace(/^0x/, "");
    return [
      ["Image type", "FS4"],
      ["FW Version", sw.spec.firmwareVersion],
      ["FW Release Date", sw.spec.firmwareReleaseDate],
      ["Product Version", sw.spec.firmwareVersion],
      ["Description", "UID                GuardType"],
      ["Base GUID", `${bareGuid}   N/A`],
      ["Image VSD", "N/A"],
      ["Device VSD", "N/A"],
      ["PSID", sw.spec.psid],
      ["Security Attributes", "secure-fw"],
      ["Board Name", sw.spec.boardName],
    ];
  }

  private familyOf(target: FlintTarget): string {
    if (target.kind === "hca") return target.hca.caType ?? "";
    if (target.kind === "dpu") return "BlueField";
    return "";
  }

  private psidFor(hint: string): string {
    return (
      HCA_PSIDS.find((entry) => entry.match.test(hint))?.psid ?? "MT_0000000884"
    );
  }

  private releaseDate(version: string): string {
    return FW_RELEASE_DATES[version.split(".")[0]] ?? "N/A";
  }

  /**
   * The MAC burned next to a GUID: the IB GUID with the ff:fe padding in the
   * middle dropped, which is how the two are derived from one another.
   */
  private macFromGuid(bareGuid: string): string {
    return `${bareGuid.slice(0, 6)}${bareGuid.slice(-6)}`;
  }

  /** A stable GUID for a device that carries no port of its own. */
  private guidFromDevicePath(devicePath: string): string {
    const digits = devicePath.replace(/\D/g, "").slice(-6).padStart(6, "0");
    return `0002c903${digits}00`.slice(0, 16);
  }

  /** flint's two-column query layout: label, then values from column 23. */
  private formatRows(rows: QueryRow[]): string {
    let output = "\n";
    for (const [label, value] of rows) {
      const left = label ? `${label}:` : "";
      output += `${left.padEnd(23)}${value}\n`;
    }
    return output;
  }

  /**
   * The targets flint can open from here: the MST devices on this host, and
   * the LIDs the fabric answers to.
   */
  private formatTargets(
    context: CommandContext,
    node: DGXNode | undefined,
  ): string {
    let output = "MST devices on this host (see 'mst status'):\n";
    for (const hca of node?.hcas ?? []) output += `  ${hca.devicePath}\n`;
    for (const dpu of node?.dpus ?? []) output += `  ${dpu.devicePath}\n`;
    output += "\nIn band, by LID:\n";
    output += describeFabricLids(this.resolveAllNodes(context), node);
    return output;
  }

  /**
   * The generic parser has no schema for this tool, so a boolean flag
   * followed by the command, as in `-y b`, arrives as the flag carrying "b".
   * Hand the value back to the command list so flag order does not change
   * what runs.
   */
  private normalizeBooleanFlags(parsed: ParsedCommand): ParsedCommand {
    const booleanFlags = [
      "y",
      "yes",
      "h",
      "help",
      "version",
      "ocr",
      "nofs",
      "qq",
      "no_flash_verify",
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

  private formatHelp(): string {
    return (
      `flint (Mellanox FLash INTerface), mft ${TOOL_VERSION}\n\n` +
      "Usage: flint [OPTIONS] -d <device> | -i <image> <command>\n\n" +
      "Options:\n" +
      "  -d, --device <device>   MST device (/dev/mst/...) or an in-band LID (lid-<LID>)\n" +
      "  -i, --image <file>      Firmware image file to read instead of a device\n" +
      "  -y, --yes               Answer yes to every prompt\n" +
      "  -h, --help              Show this help\n" +
      "      --version           Show the tool version\n\n" +
      "Commands:\n" +
      "  q, query                Print FW version, PSID and GUIDs\n" +
      "  v, verify               Verify the image on the device\n" +
      "  b, burn                 Burn an image (requires -i)\n\n" +
      "Examples:\n" +
      "  flint -d /dev/mst/mt4129_pciconf0 q      Query the local adapter\n" +
      "  flint -d lid-20 q                        Query a switch over the fabric\n" +
      "  flint -i fw-ConnectX7-rel-28_39_1002.bin q\n\n" +
      "flint reads firmware. For what a device is configured to do, use mlxconfig.\n"
    );
  }
}

type FlintTarget =
  | { kind: "hca"; hca: InfiniBandHCA }
  | { kind: "dpu"; dpu: BlueFieldDPU }
  | { kind: "switch"; sw: FabricSwitch };
