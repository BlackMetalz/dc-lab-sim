/**
 * bfb-install - push a BlueField BFB image from the host
 *
 * The host reaches a BlueField DPU over RShim. bfb-install pushes the .bfb
 * image through /dev/rshim<N> and then follows the DPU's boot status as it
 * installs.
 *
 * Modelled on the BlueField BSP documentation:
 *   https://networking-docs.nvidia.com/bsp/latest/deploying-bluefield-software-from-host
 *
 * The distinction that matters, and that the file name carries:
 *  - bf-bundle-*.bfb is the full image: BlueField firmware, the Arm OS and
 *    DOCA. It overwrites the whole boot partition, so the Arm OS and any
 *    configuration on it are replaced.
 *  - bf-fwbundle-*.bfb is firmware only, for a firmware upgrade that leaves
 *    the existing OS and configuration in place.
 */
import type {
  CommandResult,
  CommandContext,
  ParsedCommand,
  SimulatorMetadata,
} from "@/types/commands";
import { BaseSimulator } from "./BaseSimulator";

/** RShim devices the host sees, one per BlueField. */
const RSHIM_DEVICES = ["rshim0", "rshim1"];

/** The options bfb-install takes. Anything else is a command-line error. */
const KNOWN_FLAGS = new Set([
  "b",
  "bfb",
  "c",
  "config",
  "r",
  "rshim",
  "d",
  "deferred",
  "h",
  "help",
]);

/** Boot status lines the DPU reports while a full BF-Bundle installs. */
const FULL_INSTALL_STATUS = [
  "INFO[PSC]: PSC BL1 START",
  "INFO[BL2]: start",
  "INFO[BL2]: boot mode (rshim)",
  "INFO[BL2]: VDDQ: 1120 mV",
  "INFO[BL2]: DDR POST passed",
  "INFO[BL2]: UEFI loaded",
  "INFO[BL31]: start",
  "INFO[BL31]: runtime",
  "INFO[UEFI]: eMMC init",
  "INFO[UEFI]: UEFI Secure Boot (disabled)",
  "INFO[UEFI]: PMI: updates started",
  "INFO[UEFI]: PMI: boot image update",
  "INFO[UEFI]: PMI: updates completed, status 0",
  "INFO[UEFI]: PCIe enum start",
  "INFO[UEFI]: PCIe enum end",
  "INFO[MISC]: : Found bf.cfg",
  "INFO[MISC]: Installing OS image",
  "INFO[MISC]: : Ubuntu installation finished",
];

/** A firmware-only bundle never touches the OS image. */
const FIRMWARE_ONLY_STATUS = [
  "INFO[PSC]: PSC BL1 START",
  "INFO[BL2]: start",
  "INFO[BL2]: boot mode (rshim)",
  "INFO[BL31]: start",
  "INFO[UEFI]: PMI: updates started",
  "INFO[UEFI]: PMI: boot image update",
  "INFO[UEFI]: PMI: updates completed, status 0",
  "INFO[MISC]: Firmware update finished",
];

export class BfbInstallSimulator extends BaseSimulator {
  getMetadata(): SimulatorMetadata {
    return {
      name: "bfb-install",
      version: "4.17.0",
      description: "Push a BlueField BFB image from the host over RShim",
      commands: [
        {
          name: "bfb-install",
          description:
            "Install a BlueField image, or update only its firmware, through RShim",
          usage:
            "bfb-install --bfb|-b <BFBFILE> [--config|-c <bf.cfg>] --rshim|-r <rshimN>",
          examples: [
            "bfb-install --bfb bf-bundle-3.2.0-ubuntu22.04.bfb --rshim rshim0",
            "bfb-install --bfb bf-fwbundle-3.2.0-94.bfb --rshim rshim0",
            "bfb-install --deferred -r rshim0 -b bf-fwbundle-3.2.0-94.bfb",
          ],
        },
      ],
    };
  }

  async execute(
    parsed: ParsedCommand,
    context: CommandContext,
  ): Promise<CommandResult> {
    if (this.hasAnyFlag(parsed, ["h", "help"])) {
      return this.createSuccess(this.formatHelp());
    }

    // An option the script does not know is rejected before it looks for an
    // image, so an unrecognised flag is reported as such rather than as a
    // missing BFB. bfb-install has no --version: the BFB file name carries
    // the version being installed.
    for (const flag of parsed.flags.keys()) {
      if (!KNOWN_FLAGS.has(flag)) {
        const spelling = flag.length === 1 ? `-${flag}` : `--${flag}`;
        return this.createError(
          `-E- Invalid argument: ${spelling}\n\n` + this.formatHelp(),
        );
      }
    }

    const bfb = this.getFlagString(parsed, ["b", "bfb"]);
    if (!bfb) {
      return this.createError(
        "-E- No BFB image given.\n\n" + this.formatHelp(),
      );
    }

    if (!bfb.endsWith(".bfb")) {
      return this.createError(
        `-E- "${bfb}" is not a BFB image. BlueField images use the .bfb extension.`,
      );
    }

    const rshim = this.getFlagString(parsed, ["r", "rshim"]);
    if (!rshim) {
      return this.createError(
        "-E- No RShim device given. Use --rshim <rshimN>.\n\n" +
          this.formatRshimDevices(),
      );
    }

    // bfb-install reaches the DPU through the host's RShim service.
    const device = rshim.replace(/^.*:/, "");
    if (!RSHIM_DEVICES.includes(device)) {
      return this.createError(
        `-E- Cannot open /dev/${device}. Is the RShim service running?\n` +
          `    Check it with 'systemctl status rshim'.\n\n` +
          this.formatRshimDevices(),
      );
    }

    const config = this.getFlagString(parsed, ["c", "config"]);
    const deferred = this.hasAnyFlag(parsed, ["d", "deferred"]);

    // The file name says which components the image carries.
    const firmwareOnly = /bf-?fwbundle|fw-bundle/.test(bfb);
    const status = firmwareOnly ? FIRMWARE_ONLY_STATUS : FULL_INSTALL_STATUS;
    const sizeGiB = firmwareOnly ? 0.14 : 1.46;

    const header = `Pushing bfb${config ? " + cfg" : ""}\n`;
    const progress = `${sizeGiB.toFixed(2)}GiB 0:01:11 [20.9MiB/s] [ <=> ]\n`;
    const collecting =
      "Collecting BlueField booting status. Press Ctrl+C to stop...\n";

    const lines = [...status];
    if (deferred) {
      lines[lines.length - 1] = "INFO[MISC]: Runtime upgrade finished";
    }

    const summary = firmwareOnly
      ? "\n\x1b[32mFirmware updated. The Arm OS and DOCA installation are unchanged.\x1b[0m\n"
      : "\n\x1b[33mThe boot partition was overwritten: the Arm OS and DOCA were reinstalled.\x1b[0m\n";

    const stream = context.stream;
    if (!stream) {
      return this.createSuccess(
        header + progress + collecting + lines.join("\n") + "\n" + summary,
      );
    }

    // The real tool follows the DPU's boot status until it is interrupted.
    stream.write(header.replace(/\n/g, "\r\n"));
    stream.write(progress.replace(/\n/g, "\r\n"));
    stream.write(collecting.replace(/\n/g, "\r\n"));

    for (const line of lines) {
      if (stream.aborted) break;
      await stream.sleep(250);
      if (stream.aborted) break;
      stream.write(` ${line}\r\n`);
    }

    if (!stream.aborted) {
      stream.write(summary.replace(/\n/g, "\r\n"));
    }

    return this.createSuccess("");
  }

  private formatRshimDevices(): string {
    let out = "RShim devices on this host:\n";
    for (const device of RSHIM_DEVICES) out += `  /dev/${device}\n`;
    out += "\nList them with 'ls -la /dev/ | grep rshim'.\n";
    return out;
  }

  private formatHelp(): string {
    let out = `syntax: bfb-install --bfb|-b <BFBFILE> [--config|-c <bf.cfg>] \\\n`;
    out += `   --rshim|-r <rshimN> [--help|-h]\n\n`;
    out += `Options:\n`;
    out += `  -b, --bfb <BFBFILE>     BFB image to push\n`;
    out += `  -c, --config <bf.cfg>   Optional bf.cfg customization file\n`;
    out += `  -r, --rshim <rshimN>    RShim device, format [<ip>:<port>:]rshim<N>\n`;
    out += `  -d, --deferred          Deferred activation (local rshim only)\n`;
    out += `  -h, --help              Show this help\n\n`;
    out += `BFB image types:\n`;
    out += `  bf-bundle-*.bfb     BlueField firmware, the Arm OS and DOCA. Overwrites\n`;
    out += `                      the boot partition. For a fresh install, recovery or\n`;
    out += `                      a major OS upgrade.\n`;
    out += `  bf-fwbundle-*.bfb   BlueField firmware only. For a firmware upgrade that\n`;
    out += `                      leaves the existing OS and configuration in place.\n\n`;
    out += `The host needs the RShim service running: systemctl status rshim\n`;
    out += `Do not reboot the host or the BlueField before the install finishes.\n`;
    return out;
  }
}
