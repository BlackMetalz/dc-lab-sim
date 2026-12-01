/**
 * nv - the NVOS command line, as found on NVIDIA InfiniBand switches
 *
 * NVOS commands read as a verb followed by an object path: `nv show platform
 * firmware`, `nv set platform firmware ASIC fw-source custom`,
 * `nv action install platform firmware ASIC files <file>`. Changes are staged
 * and only take effect after `nv config apply`, and only survive a reboot
 * after `nv config save` -- which is the part people miss.
 *
 * Modelled on the NVOS 25.03 firmware upgrade procedure:
 *   https://networking-docs.nvidia.com/nvosinfinibandum/25.03.2006/upgrading-system-firmware
 *
 * The install confirmation text is reproduced from that page. The `nv show`
 * tables are this simulator's own layout: the page documents the commands but
 * shows no sample output for them.
 */
import type {
  CommandResult,
  CommandContext,
  ParsedCommand,
  SimulatorMetadata,
} from "@/types/commands";
import { BaseSimulator } from "./BaseSimulator";

/** Components `nv action install platform firmware` accepts. */
const COMPONENTS: Record<string, { actual: string; description: string }> = {
  ASIC: { actual: "31.2014.2210", description: "Quantum-2 ASIC firmware" },
  BIOS: { actual: "0ACQZ.01.02", description: "System BIOS" },
  CPLD1: { actual: "CPLD000288_REV0900", description: "System CPLD" },
};

export class NvosSimulator extends BaseSimulator {
  /** Staged settings, cleared by `nv config apply`. */
  private pending = new Map<string, string>();
  /** Applied but unsaved settings, cleared by `nv config save`. */
  private unsaved = false;

  getMetadata(): SimulatorMetadata {
    return {
      name: "nv",
      version: "25.03.2006",
      description: "NVOS command line for NVIDIA InfiniBand switches",
      commands: [
        {
          name: "nv",
          description:
            "Show, set and act on NVOS objects: platform firmware, transceivers, system",
          usage: "nv <show|set|unset|action|config> <object path>",
          examples: [
            "nv show platform firmware",
            "nv action fetch platform firmware ASIC /host/fw-images/asic/fw.mfa",
            "nv action install platform firmware ASIC files fw.mfa",
            "nv config apply",
            "nv config save",
          ],
        },
      ],
    };
  }

  execute(parsed: ParsedCommand, _context: CommandContext): CommandResult {
    const words = [...parsed.subcommands, ...parsed.positionalArgs];

    if (this.hasAnyFlag(parsed, ["h", "help"]) || words.length === 0) {
      return this.createSuccess(this.formatHelp());
    }

    const [verb, ...rest] = words;

    switch (verb) {
      case "show":
        return this.handleShow(rest);
      case "set":
        return this.handleSet(rest);
      case "unset":
        return this.handleUnset(rest);
      case "action":
        return this.handleAction(rest);
      case "config":
        return this.handleConfig(rest);
      default:
        return this.createError(
          `Error: unknown command "${verb}".\n` +
            `Valid commands are show, set, unset, action and config.`,
        );
    }
  }

  private handleShow(path: string[]): CommandResult {
    const target = path.join(" ");

    if (target === "platform firmware") {
      let out = "Component   Actual firmware       Description\n";
      out += "----------  --------------------  --------------------------\n";
      for (const [name, info] of Object.entries(COMPONENTS)) {
        out += `${name.padEnd(12)}${info.actual.padEnd(22)}${info.description}\n`;
      }
      return this.createSuccess(out);
    }

    if (path[0] === "platform" && path[1] === "transceiver") {
      const id = path[2] ?? "sw1-1";
      let out = `Transceiver ${id}\n`;
      out += `  firmware version   22.03.02\n`;
      out += `  vendor             Mellanox\n`;
      out += `  part number        MMA4Z00-NS\n`;
      return this.createSuccess(out);
    }

    if (target === "system") {
      let out = "operational        applied\n";
      out += "-----------------  -----------------\n";
      out += "hostname           nvos-switch01\n";
      out += "system-mac         04:3f:72:00:00:01\n";
      out += "uptime             4 days, 2:11:07\n";
      out += "version            NVOS 25.03.2006\n";
      return this.createSuccess(out);
    }

    return this.createError(
      `Error: cannot show "${target}".\n` +
        `Try 'nv show platform firmware', 'nv show platform transceiver <id> firmware' or 'nv show system'.`,
    );
  }

  private handleSet(path: string[]): CommandResult {
    if (path.length < 2) {
      return this.createError(
        "Error: set needs an object path and a value, for example\n" +
          "  nv set platform firmware ASIC fw-source custom",
      );
    }

    const value = path[path.length - 1];
    const key = path.slice(0, -1).join(" ");
    this.pending.set(key, value);

    return this.createSuccess(
      `Staged: ${key} = ${value}\nRun 'nv config apply' to apply the change.\n`,
    );
  }

  private handleUnset(path: string[]): CommandResult {
    const key = path.join(" ");
    this.pending.delete(key);
    return this.createSuccess(
      `Staged: ${key} removed\nRun 'nv config apply' to apply the change.\n`,
    );
  }

  private handleAction(path: string[]): CommandResult {
    const [action, ...rest] = path;

    if (action === "fetch") {
      const source = rest[rest.length - 1] ?? "";
      if (!source) {
        return this.createError(
          "Error: fetch needs a source, for example\n" +
            "  nv action fetch platform firmware ASIC /host/fw-images/asic/fw.mfa",
        );
      }
      return this.createSuccess(
        `Action executing ...\nFetching ${source}\nAction succeeded\n`,
      );
    }

    if (action === "install") {
      return this.handleInstall(rest);
    }

    if (action === "reboot" && rest[0] === "system") {
      return this.createSuccess(
        "Action executing ...\nThe system is going down for reboot now.\n",
      );
    }

    if (action === "generate" && rest.join(" ") === "system tech-support") {
      return this.createSuccess(
        "Action executing ...\nGenerating tech-support dump\n" +
          "Action succeeded\nFile: /host/dump/nvos_dump_2026-12-02.tar.gz\n",
      );
    }

    return this.createError(
      `Error: unknown action "${[action, ...rest].join(" ")}".\n` +
        `Try fetch, install, reboot or generate.`,
    );
  }

  private handleInstall(rest: string[]): CommandResult {
    // nv action install platform firmware <component> files <file>
    if (rest[0] !== "platform") {
      return this.createError(
        "Error: install needs a platform object, for example\n" +
          "  nv action install platform firmware ASIC files fw-image.mfa",
      );
    }

    if (rest[1] === "transceiver") {
      const id = rest[2] ?? "";
      const file = rest[rest.length - 1];
      if (!id || rest[3] !== "firmware" || rest[4] !== "files") {
        return this.createError(
          "Error: expected\n" +
            "  nv action install platform transceiver <id> firmware files <file>",
        );
      }
      return this.createSuccess(
        `Action executing ...\nInstalling ${file} on transceiver ${id}\nAction succeeded\n`,
      );
    }

    if (rest[1] !== "firmware") {
      return this.createError(
        "Error: install needs a firmware object, for example\n" +
          "  nv action install platform firmware ASIC files fw-image.mfa",
      );
    }

    const component = rest[2];
    if (!component || !(component in COMPONENTS)) {
      return this.createError(
        `Error: "${component ?? ""}" is not a firmware component.\n` +
          `Components are ${Object.keys(COMPONENTS).join(", ")}.`,
      );
    }

    if (rest[3] !== "files" || !rest[4]) {
      return this.createError(
        "Error: expected 'files <file-name>' after the component, for example\n" +
          `  nv action install platform firmware ${component} files fw-image.mfa`,
      );
    }

    // Reproduced from the NVOS upgrade procedure.
    let out = "The operation will initiate a component firmware update.\n";
    out += "Type [y] to install the firmware and reboot afterwards.\n";
    out += "Type [N] to install the firmware without reboot.\n\n";
    out += "Do you want to reboot? [y/N]\n";
    out += `\nAction executing ...\nInstalling ${rest[4]} on ${component}\nAction succeeded\n`;

    if (component === "CPLD1") {
      out += "\nNote: upgrading one CPLD upgrades all other CPLDs as well.\n";
    }

    return this.createSuccess(out);
  }

  private handleConfig(path: string[]): CommandResult {
    const action = path[0];

    if (action === "apply") {
      if (this.pending.size === 0) {
        return this.createSuccess("Nothing to apply\n");
      }
      this.pending.clear();
      this.unsaved = true;
      return this.createSuccess(
        "Applied\n\x1b[33mChanges are applied but not saved. Run 'nv config save'\n" +
          "or they are lost at the next reboot.\x1b[0m\n",
      );
    }

    if (action === "save") {
      if (!this.unsaved) {
        return this.createSuccess("Nothing to save\n");
      }
      this.unsaved = false;
      return this.createSuccess("Saved\n");
    }

    if (action === "diff" || action === "show") {
      if (this.pending.size === 0) {
        return this.createSuccess("No staged changes\n");
      }
      let out = "Staged changes:\n";
      for (const [key, value] of this.pending) out += `  ${key} = ${value}\n`;
      return this.createSuccess(out);
    }

    return this.createError(
      `Error: unknown config command "${action ?? ""}".\n` +
        `Try apply, save or diff.`,
    );
  }

  private formatHelp(): string {
    let out = `\nNVOS command line\n\n`;
    out += `Usage: nv <command> <object path> [value]\n\n`;
    out += `Commands:\n`;
    out += `  show     Display the state of an object\n`;
    out += `  set      Stage a change to an object\n`;
    out += `  unset    Stage the removal of a change\n`;
    out += `  action   Run an operation: fetch, install, reboot, generate\n`;
    out += `  config   apply, save or diff the staged changes\n\n`;
    out += `Firmware upgrade:\n`;
    out += `  nv action fetch platform firmware ASIC /host/fw-images/asic/fw.mfa\n`;
    out += `  nv set platform firmware ASIC fw-source custom\n`;
    out += `  nv config apply\n`;
    out += `  nv config save\n`;
    out += `  nv action install platform firmware ASIC files fw.mfa\n`;
    out += `  nv show platform firmware\n\n`;
    out += `A change is staged by set, takes effect at 'nv config apply', and\n`;
    out += `survives a reboot only after 'nv config save'.\n`;
    return out;
  }
}
