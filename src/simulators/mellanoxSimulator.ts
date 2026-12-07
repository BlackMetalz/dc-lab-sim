import type {
  CommandResult,
  CommandContext,
  ParsedCommand,
  SimulatorMetadata,
} from "@/types/commands";
import { BaseSimulator } from "./BaseSimulator";
import { getIBStandardName } from "./infinibandSimulator";
import {
  buildSwitchPort,
  describeFabricLids,
  parseLidDevice,
  resolveFabricLid,
  type FabricSwitch,
} from "@/utils/fabricInventory";
import type {
  BlueFieldDPU,
  DGXNode,
  InfiniBandHCA,
  InfiniBandPort,
} from "@/types/hardware";

// Alias for shorter code
type HCA = InfiniBandHCA;

/** One row of the mlxconfig configuration table. */
interface MlxConfigParam {
  name: string;
  /** Factory value, as the Default column prints it. */
  default: string;
  /** Value in force, shown in both Current and Next Boot. */
  current: string;
}

export class MellanoxSimulator extends BaseSimulator {
  private mstStarted: boolean = false;

  constructor() {
    super();
    this.initializeDefinitionRegistry();
  }

  getMetadata(): SimulatorMetadata {
    return {
      name: "mellanox-tools",
      version: "4.22.0",
      description: "Mellanox Software Tools for HCA/DPU management",
      commands: [
        {
          name: "mst",
          description: "Mellanox Software Tools driver management",
          usage: "mst <start|stop|status|version> [-v]",
          examples: ["mst start", "mst status", "mst status -v"],
        },
        {
          name: "mlxconfig",
          description: "Configure Mellanox devices",
          usage: "mlxconfig -d <device> <query|set> [KEY=VALUE]",
          examples: [
            "mlxconfig -d /dev/mst/mt4119_pciconf0 query",
            "mlxconfig -d /dev/mst/mt4119_pciconf0 set INTERNAL_CPU_MODEL=1",
          ],
        },
        {
          name: "mlxlink",
          description: "Link diagnostics and monitoring",
          usage: "mlxlink -d <device> [-p <port>] [-c|-e]",
          examples: [
            "mlxlink -d /dev/mst/mt4119_pciconf0",
            "mlxlink -d /dev/mst/mt4119_pciconf0 -p 1 -c",
            "mlxlink -d /dev/mst/mt4119_pciconf0 -p 1 -e",
          ],
        },
        {
          name: "mlxcables",
          description: "Cable and transceiver information",
          usage: "mlxcables [-d <device>]",
          examples: ["mlxcables", "mlxcables -d /dev/mst/mt4119_pciconf0"],
        },
        {
          name: "mlxup",
          description: "Firmware update utility",
          usage: "mlxup -d <device> <-q|--online|--img <file>>",
          examples: [
            "mlxup -d /dev/mst/mt4119_pciconf0 -q",
            "mlxup -d /dev/mst/mt4119_pciconf0 --online",
          ],
        },
        {
          name: "mlxfwmanager",
          description: "Firmware manager for Mellanox/NVIDIA devices",
          usage: "mlxfwmanager [OPTIONS]",
          examples: [
            "mlxfwmanager",
            "mlxfwmanager --query",
            "mlxfwmanager -d /dev/mst/mt4119_pciconf0 --query",
          ],
        },
      ],
    };
  }

  execute(parsed: ParsedCommand, context: CommandContext): CommandResult {
    parsed = this.parseWithSchema(parsed.raw);
    // Handle --version flag at root level
    if (this.hasAnyFlag(parsed, ["version", "v"])) {
      return this.handleVersion();
    }

    // Handle --help flag at root level
    if (this.hasAnyFlag(parsed, ["help", "h"])) {
      return this.handleHelp();
    }

    // Route to appropriate tool based on baseCommand
    const tool = parsed.baseCommand;

    switch (tool) {
      case "mst":
        return this.handleMST(parsed, context);
      case "mlxconfig":
        return this.handleMLXConfig(parsed, context);
      case "mlxlink":
        return this.handleMLXLink(parsed, context);
      case "mlxcables":
        return this.handleMLXCables(parsed, context);
      case "mlxup":
        return this.handleMLXUp(parsed, context);
      case "mlxfwmanager":
        return this.handleMLXFwManager(parsed, context);
      default:
        return this.createError(`Unknown Mellanox tool: ${tool}`);
    }
  }

  private getNode(context: CommandContext) {
    return this.resolveNode(context);
  }

  // MST (Mellanox Software Tools)
  private handleMST(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    // Handle --help flag
    if (this.hasAnyFlag(parsed, ["help", "h"])) {
      let output = "Mellanox Software Tools (MST)\n\n";
      output += "Usage: mst <command> [options]\n\n";
      output += "Commands:\n";
      output += "  start       Start MST driver service\n";
      output += "  stop        Stop MST driver service\n";
      output += "  status      Show MST devices status\n";
      output += "  version     Show MST version\n\n";
      output += "Options:\n";
      output += "  -h, --help     Show this help message\n";
      output += "  -v             Verbose mode (with status)\n";
      return this.createSuccess(output);
    }

    // Handle version subcommand (not --version flag)
    const command = parsed.subcommands[0];
    if (command === "version") {
      return this.createSuccess("mst, version 4.22.0-1");
    }

    if (command === "start") {
      this.mstStarted = true;
      return this.createSuccess(
        "Starting MST (Mellanox Software Tools) driver set\nLoading MST PCI module - Success\nLoading MST PCI configuration module - Success\nCreate devices\nUnloading MST PCI module (unused) - Success",
      );
    }

    if (command === "stop") {
      this.mstStarted = false;
      return this.createSuccess(
        "Stopping MST (Mellanox Software Tools) driver set\nRemoving MST PCI module - Success",
      );
    }

    if (command === "status") {
      if (!this.mstStarted) {
        return this.createError("MST driver is not loaded");
      }

      const node = this.getNode(context);
      if (!node) {
        return this.createError("Error: Unable to determine current node");
      }

      const verbose = this.hasAnyFlag(parsed, ["v"]);
      let output = "MST modules:\n";
      output += "------------\n";
      output += "    MST PCI module loaded\n";
      output += "    MST PCI configuration module loaded\n\n";

      output += "MST devices:\n";
      output += "------------\n";

      // List HCAs per spec Section 5.1
      node.hcas.forEach((hca, idx) => {
        const pciAddr = `0000:${(0xa0 + idx).toString(16)}:00.0`;
        output += `${hca.devicePath}                      - MT4129 [${hca.caType}]\n`;

        if (verbose) {
          output += `         PCI Address:        ${pciAddr}\n`;
          output += `         Board ID:           NVIDIA_MCX755106AS-HEAT\n`;
          output += `         PSID:               MT_0000000889\n`;
          output += `         Firmware Version:   ${hca.firmwareVersion}\n`;
          output += `         Device Type:        ${hca.caType}\n`;
          output += `         Link Speed:         ${hca.ports[0]?.rate || 400} Gb/s\n\n`;
        }
      });

      // List DPUs (BlueField) per spec
      node.dpus.forEach((dpu) => {
        output += `${dpu.devicePath}                 - MT42822 [BlueField-2]\n`;

        if (verbose) {
          output += `         PCI Address:        ${dpu.pciAddress}\n`;
          output += `         Board ID:           NVIDIA_MBF2M516A-CENAT\n`;
          output += `         PSID:               MT_0000000664\n`;
          output += `         Firmware Version:   ${dpu.firmwareVersion}\n`;
          output += `         Device Type:        BlueField DPU\n`;
          output += `         Host Mode:          ${dpu.mode.mode}\n`;
          output += `         ARM IP:             ${dpu.ipAddress || "192.168.100.2"}\n\n`;
        }
      });

      return this.createSuccess(output);
    }

    return this.createError("Usage: mst <start|stop|status> [-v]");
  }

  // mlxconfig - Configure BlueField/ConnectX devices
  private handleMLXConfig(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    // Parse device flag first
    const deviceName = this.getFlagString(parsed, ["d"]);
    if (!deviceName) {
      return this.createMissingArgumentError("mlxconfig", "-d <device>"); // Exit 1
    }

    // mlxconfig also reaches devices in band by LID, which is how a switch
    // is configured from a host instead of from its own console.
    const lid = parseLidDevice(deviceName);
    if (lid !== null) {
      const target = resolveFabricLid(this.resolveAllNodes(context), node, lid);
      if (!target) {
        return {
          output:
            `\x1b[31m-E- Failed to open device: ${deviceName}. ` +
            `No device in the fabric answers to LID ${lid}.\x1b[0m\n\n` +
            describeFabricLids(this.resolveAllNodes(context), node),
          exitCode: 2,
        };
      }
      if (target.kind === "switch") {
        return this.handleMLXConfigSwitch(parsed, target.sw, deviceName);
      }
      return this.renderMlxConfigQuery(target.hca, parsed, deviceName);
    }

    // Resolve by exact device path. DPU and HCA paths use distinct mst device
    // ID prefixes (mt41692/mt41686 vs mt4123/mt4129/...), so an exact match
    // never collides between the two -- every real invocation passes a full
    // /dev/mst/... path, never a bare numeric id.
    let device: BlueFieldDPU | HCA | undefined = node.dpus.find(
      (d) => d.devicePath === deviceName,
    );

    if (!device) {
      device = node.hcas.find((h) => h.devicePath === deviceName);
    }

    if (!device) {
      return this.createDeviceNotFoundError("mlxconfig", deviceName);
    }

    // Auto-start MST if not started (simulator convenience)
    if (!this.mstStarted) {
      this.mstStarted = true;
    }

    // Continue with query/set logic...

    // Query configuration
    const command = parsed.subcommands[0] || parsed.positionalArgs[0];
    if (command === "q" || command === "query") {
      return this.renderMlxConfigQuery(device, parsed);
    }

    // Set configuration
    if (command === "s" || command === "set") {
      const config = parsed.positionalArgs[0];

      if (!config) {
        return this.createError("Error: Configuration not specified");
      }

      // Parse configuration setting
      const [key, value] = config.split("=");

      if (key === "INTERNAL_CPU_MODEL") {
        // Only BlueField DPUs support INTERNAL_CPU_MODEL setting
        const isDPU = "mode" in device && "armOS" in device;
        if (!isDPU) {
          return this.createError(
            "Error: INTERNAL_CPU_MODEL is only supported on BlueField DPUs",
          );
        }

        const dpuDevice = device as BlueFieldDPU;
        const newMode = parseInt(value);

        if (newMode === 1) {
          // Switch to DPU mode
          const updatedDPU: BlueFieldDPU = {
            ...dpuDevice,
            mode: {
              mode: "DPU" as const,
              internalCpuModel: 1,
              description: "DPU mode - Arm cores own NIC resources",
            },
          };

          // Update state
          const nodeToUpdate = this.resolveNode(context);
          if (nodeToUpdate) {
            nodeToUpdate.dpus = nodeToUpdate.dpus.map((d) =>
              d.id === dpuDevice.id ? updatedDPU : d,
            );
          }

          return this.createSuccess(
            `\nDevice #1:\n----------\n\nApplying...   Done!\n\n\x1b[33m-I- Please reboot machine to load new configurations.\x1b[0m\n`,
          );
        } else if (newMode === 0) {
          // Switch to NIC mode
          const updatedDPU: BlueFieldDPU = {
            ...dpuDevice,
            mode: {
              mode: "NIC" as const,
              internalCpuModel: 0,
              description: "NIC mode - DPU acts as standard NIC, Arm disabled",
            },
          };

          const nodeToUpdate2 = this.resolveNode(context);
          if (nodeToUpdate2) {
            nodeToUpdate2.dpus = nodeToUpdate2.dpus.map((d) =>
              d.id === dpuDevice.id ? updatedDPU : d,
            );
          }

          return this.createSuccess(
            `\nDevice #1:\n----------\n\nApplying...   Done!\n\n\x1b[33m-I- Please reboot machine to load new configurations.\x1b[0m\n`,
          );
        }
      }

      return this.createSuccess(
        `Applying configuration ${key}=${value}...\nDone!`,
      );
    }

    return this.createError("Usage: mlxconfig -d <device> <q|s> [KEY=VALUE]");
  }

  /**
   * Render `mlxconfig -d <device> q [PARAM ...]`.
   *
   * The real tool prints the whole configuration table when no parameter is
   * named, and only the named rows otherwise, which is how an operator reads
   * one setting without scrolling past forty.
   *
   * Values carry the enum name and its number, the way mlxconfig prints them
   * (ENABLED(0)), because the number alone is ambiguous: on a BlueField,
   * INTERNAL_CPU_MODEL is 1 in DPU mode while INTERNAL_CPU_OFFLOAD_ENGINE is
   * 0 in the same mode.
   */
  private renderMlxConfigQuery(
    device: BlueFieldDPU | HCA,
    parsed: ParsedCommand,
    /** How the device was addressed; the tool echoes that, not a canonical path. */
    deviceLabel: string = device.devicePath,
  ): CommandResult {
    const isDPU = "mode" in device && "armOS" in device;
    const params = isDPU
      ? this.blueFieldConfigParams(device as BlueFieldDPU)
      : this.connectXConfigParams(device as HCA);

    // Everything after "q" names a parameter to show.
    const args = [...parsed.subcommands, ...parsed.positionalArgs];
    const verb = args.findIndex((arg) => arg === "q" || arg === "query");
    const requested = verb >= 0 ? args.slice(verb + 1) : [];

    let rows = params;
    if (requested.length > 0) {
      const known = new Set(params.map((p) => p.name));
      const unknown = requested.find((name) => !known.has(name));
      if (unknown) {
        return this.createError(
          `-E- Failed to query device: ${deviceLabel}. ` +
            `The configuration parameter "${unknown}" is not supported by this device.`,
        );
      }
      rows = requested.map(
        (name) => params.find((p) => p.name === name) as MlxConfigParam,
      );
    }

    const deviceType = isDPU
      ? device.devicePath.includes("mt41692")
        ? "BlueField3"
        : "BlueField2"
      : // mlxconfig prints the silicon name without punctuation
        ((device as HCA).caType || "ConnectX").split(" ")[0].replace(/-/g, "");

    return this.createSuccess(
      this.formatMlxConfigTable(
        deviceType,
        deviceLabel,
        device.pciAddress || "N/A",
        rows,
      ),
    );
  }

  /** The device header and configuration table mlxconfig prints for a query. */
  private formatMlxConfigTable(
    deviceType: string,
    deviceLabel: string,
    pciDevice: string,
    rows: MlxConfigParam[],
  ): string {
    let output = `\nDevice #1:\n`;
    output += `----------\n\n`;
    output += `Device type:    ${deviceType}\n`;
    output += `Device:         ${deviceLabel}\n`;
    output += `PCI device:     ${pciDevice}\n`;
    output += `Configurations:                              Default         Current         Next Boot\n`;
    for (const row of rows) {
      output += `         ${row.name.padEnd(36)}${row.default.padEnd(16)}${row.current.padEnd(16)}${row.current}\n`;
    }
    return output;
  }

  /**
   * mlxconfig against a switch reached in band.
   *
   * It reads and writes the switch's non-volatile configuration -- the port
   * split layout and the like. It is not a firmware query: no version, PSID
   * or GUID appears here. Reading those is flint's job.
   */
  private handleMLXConfigSwitch(
    parsed: ParsedCommand,
    sw: FabricSwitch,
    deviceLabel: string,
  ): CommandResult {
    const args = [...parsed.subcommands, ...parsed.positionalArgs];
    const verb = args.find(
      (arg) => arg === "q" || arg === "query" || arg === "s" || arg === "set",
    );

    if (verb === "s" || verb === "set") {
      return this.createError(
        `-E- Setting switch configuration over the fabric is not simulated. ` +
          `Query it with: mlxconfig -d ${deviceLabel} q`,
      );
    }

    const params: MlxConfigParam[] = [
      { name: "SPLIT_MODE", default: "NO_SPLIT(0)", current: "NO_SPLIT(0)" },
      { name: "SPLIT_PORT", default: "None(0)", current: "None(0)" },
    ];

    const verbIndex = args.findIndex((arg) => arg === "q" || arg === "query");
    const requested = verbIndex >= 0 ? args.slice(verbIndex + 1) : [];
    let rows = params;
    if (requested.length > 0) {
      const known = new Set(params.map((param) => param.name));
      const unknown = requested.find((name) => !known.has(name));
      if (unknown) {
        return this.createError(
          `-E- Failed to query device: ${deviceLabel}. ` +
            `The configuration parameter "${unknown}" is not supported by this device.`,
        );
      }
      rows = requested.map(
        (name) => params.find((param) => param.name === name) as MlxConfigParam,
      );
    }

    return this.createSuccess(
      this.formatMlxConfigTable(sw.spec.asic, deviceLabel, "N/A", rows),
    );
  }

  /**
   * The mode parameters of a BlueField.
   *
   * DPU mode is the factory default, so the Default column always shows it.
   * BlueField-2 leaves DPU mode by setting INTERNAL_CPU_MODEL to
   * SEPARATED_HOST(0); BlueField-3 keeps the embedded CPU and turns
   * INTERNAL_CPU_OFFLOAD_ENGINE off instead.
   */
  private blueFieldConfigParams(dpu: BlueFieldDPU): MlxConfigParam[] {
    const dpuMode = dpu.mode.mode === "DPU";
    const isBF3 = dpu.devicePath.includes("mt41692");

    const cpuModel = dpuMode || isBF3 ? "EMBEDDED_CPU(1)" : "SEPARATED_HOST(0)";
    const owner = dpuMode ? "ECPF(0)" : "EXT_HOST_PF(1)";
    const offloadEngine = dpuMode ? "ENABLED(0)" : "DISABLED(1)";

    return [
      {
        name: "INTERNAL_CPU_MODEL",
        default: "EMBEDDED_CPU(1)",
        current: cpuModel,
      },
      {
        name: "INTERNAL_CPU_PAGE_SUPPLIER",
        default: "ECPF(0)",
        current: owner,
      },
      {
        name: "INTERNAL_CPU_ESWITCH_MANAGER",
        default: "ECPF(0)",
        current: owner,
      },
      { name: "INTERNAL_CPU_IB_VPORT0", default: "ECPF(0)", current: owner },
      {
        name: "INTERNAL_CPU_OFFLOAD_ENGINE",
        default: "ENABLED(0)",
        current: offloadEngine,
      },
      { name: "PF_BAR2_ENABLE", default: "False(0)", current: "False(0)" },
      { name: "PER_PF_NUM_SF", default: "False(0)", current: "False(0)" },
      { name: "SRIOV_EN", default: "True(1)", current: "True(1)" },
      { name: "NUM_OF_VFS", default: "16", current: "16" },
    ];
  }

  /**
   * The configuration of a ConnectX HCA, which has no embedded CPU and so
   * none of the INTERNAL_CPU_* parameters. LINK_TYPE_P<n> selects InfiniBand
   * or Ethernet on the port -- it has nothing to do with DPU and NIC mode.
   */
  private connectXConfigParams(hca: HCA): MlxConfigParam[] {
    const linkType = (index: number) =>
      hca.ports?.[index]?.linkLayer === "Ethernet" ? "ETH(2)" : "IB(1)";

    return [
      { name: "MEMIC_BAR_SIZE", default: "0", current: "0" },
      {
        name: "MEMIC_SIZE_LIMIT",
        default: "_256KB(1)",
        current: "_256KB(1)",
      },
      {
        name: "HOST_CHAINING_MODE",
        default: "DISABLED(0)",
        current: "DISABLED(0)",
      },
      { name: "SRIOV_EN", default: "True(1)", current: "True(1)" },
      { name: "NUM_OF_VFS", default: "16", current: "16" },
      { name: "LINK_TYPE_P1", default: "IB(1)", current: linkType(0) },
      { name: "LINK_TYPE_P2", default: "IB(1)", current: linkType(1) },
      { name: "ROCE_CC_PRIO_MASK_P1", default: "255", current: "255" },
    ];
  }

  // mlxlink - Link diagnostics
  //
  // Mirrors the real MFT utility: -d/--device is mandatory and must name an MST
  // device (/dev/mst/...), never a GPU character device such as /dev/nvidia0.
  // The counters view (-c / --show_counters) prints the "Physical Counters and
  // BER Info" block that cable validation reads: effective physical errors and
  // effective BER, compared port by port against its neighbours.
  private handleMLXLink(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    // Auto-start MST if not started (simulator convenience)
    if (!this.mstStarted) {
      this.mstStarted = true;
    }

    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    const devicePath = this.getFlagString(parsed, ["d", "device"]);
    if (!devicePath) {
      return this.createMLXLinkMissingDeviceError(node, parsed);
    }

    // An in-band device (lid-<LID>) reaches whatever the subnet manager gave
    // that LID -- a switch as readily as an HCA -- so it is resolved against
    // the fabric, not against this host's MST devices.
    const lid = parseLidDevice(devicePath);
    if (lid !== null) {
      const target = resolveFabricLid(this.resolveAllNodes(context), node, lid);
      if (!target) {
        return {
          output:
            `\x1b[31m-E- Failed to open device: ${devicePath}. ` +
            `No device in the fabric answers to LID ${lid}.\x1b[0m\n\n` +
            describeFabricLids(this.resolveAllNodes(context), node),
          exitCode: 1,
        };
      }
      if (target.kind === "switch") {
        return this.renderMLXLinkSwitch(parsed, target.sw, devicePath);
      }
      // The LID names one port, so that is the port to report unless -p
      // overrides it.
      const portNumber = this.getFlagNumber(
        parsed,
        ["p", "port"],
        target.port.portNumber,
      );
      const port =
        target.hca.ports.find((p) => p.portNumber === portNumber) ??
        target.port;
      return this.renderMLXLinkView(
        parsed,
        target.hca,
        port,
        devicePath,
        portNumber,
      );
    }

    const hca = this.resolveMLXLinkHCA(node, devicePath);
    if (!hca) {
      return {
        output:
          `\x1b[31m-E- Device ${devicePath} not found.\x1b[0m\n\n` +
          this.formatMSTDeviceList(node),
        exitCode: 1,
      };
    }

    const portNumber = this.getFlagNumber(parsed, ["p", "port"], 1);
    const port =
      hca.ports.find((p) => p.portNumber === portNumber) ?? hca.ports[0];
    if (!port) {
      return this.createError(
        `-E- Port ${portNumber} is not available on ${devicePath}`,
      );
    }

    return this.renderMLXLinkView(parsed, hca, port, devicePath, portNumber);
  }

  /**
   * mlxlink against a switch reached in band. A switch has 64 ports and no
   * default one worth guessing, so -p is required here even though it is
   * optional for a two-port HCA.
   */
  private renderMLXLinkSwitch(
    parsed: ParsedCommand,
    sw: FabricSwitch,
    devicePath: string,
  ): CommandResult {
    const portNumber = this.getFlagNumber(parsed, ["p", "port"], 0);
    if (portNumber < 1) {
      return this.createError(
        `-E- ${devicePath} is a ${sw.model} switch (${sw.name}), so -p is required.\n` +
          `Ports 1..${sw.portCount} are available, e.g. mlxlink -d ${devicePath} -p 1`,
      );
    }
    if (portNumber > sw.portCount) {
      return this.createError(
        `-E- Port ${portNumber} is not available on ${devicePath}. ` +
          `${sw.model} has ports 1..${sw.portCount}.`,
      );
    }

    const port = buildSwitchPort(sw, portNumber);
    return this.renderMLXLinkView(
      parsed,
      this.switchAsDevice(sw, port),
      port,
      devicePath,
      portNumber,
    );
  }

  /**
   * Present a switch to the mlxlink renderers, which read a device for its
   * silicon name and a stable id to vary per-lane figures by.
   */
  private switchAsDevice(sw: FabricSwitch, port: InfiniBandPort): HCA {
    return {
      id: sw.lid,
      devicePath: `lid-${sw.lid}`,
      caType: `${sw.model} (${sw.spec.asic})`,
      firmwareVersion: sw.spec.firmwareVersion,
      ports: [port],
    };
  }

  /** Pick the mlxlink view the flags ask for and render it. */
  private renderMLXLinkView(
    parsed: ParsedCommand,
    hca: HCA,
    port: InfiniBandPort,
    devicePath: string,
    portNumber: number,
  ): CommandResult {
    const unsupported = this.findUnsupportedMLXLinkFlag(parsed);
    if (unsupported) {
      return this.createError(
        `mlxlink: ${unsupported} is not implemented in this simulator.\n` +
          `Supported views: -c/--show_counters, -e/--show_eye, -m/--show_module, --show_fec, ` +
          `or no view flag for the link state.`,
      );
    }

    // -m / --show_module: transceiver identity and temperature
    if (this.hasAnyFlag(parsed, ["m", "show_module"])) {
      return this.createSuccess(this.formatMLXLinkModule(port));
    }

    // --show_fec: FEC capabilities and the mode currently in force
    if (parsed.flags.has("show_fec")) {
      return this.createSuccess(this.formatMLXLinkFec(port));
    }

    // -c / --show_counters: physical counters and BER info
    if (this.hasAnyFlag(parsed, ["c", "show_counters"])) {
      return this.createSuccess(
        this.formatMLXLinkOperationalInfo(hca, port, devicePath, portNumber) +
          this.formatMLXLinkTroubleshooting(port) +
          this.formatMLXLinkCounters(hca, port),
      );
    }

    // -e / --show_eye: eye opening measurement
    if (this.hasAnyFlag(parsed, ["e", "show_eye"])) {
      return this.createSuccess(this.formatMLXLinkEye(hca, port));
    }

    // Default: operational info only
    let output = this.formatMLXLinkOperationalInfo(
      hca,
      port,
      devicePath,
      portNumber,
    );
    output += "Vendor                          : Mellanox\n";
    output += `Part Number                     : ${this.mlxLinkModule(port).partNumber}\n\n`;
    output +=
      port.state === "Active"
        ? "\x1b[32m✓ Link is healthy\x1b[0m\n"
        : "\x1b[31m✗ Link is not active\x1b[0m\n";

    return this.createSuccess(output);
  }

  /**
   * Resolve an HCA from a -d value. Accepts the full MST path
   * (/dev/mst/mt4129_pciconf0), the bare MST device id (mt4129_pciconf0) or
   * the short IB device name (mlx5_0).
   *
   * A -d value that names none of those resolves to nothing. The real tool
   * fails to open the device rather than quietly picking another one, and a
   * simulator that answered for HCA 0 instead would print plausible local
   * output for a device the user never addressed.
   */
  private resolveMLXLinkHCA(
    node: DGXNode,
    devicePath: string,
  ): HCA | undefined {
    const exact = node.hcas.find((h) => h.devicePath === devicePath);
    if (exact) return exact;
    if (devicePath.startsWith("/dev/mst/")) return undefined;

    // Short name like "mlx5_0" — resolve by index: mlx5_N → hcas[N]
    const idxMatch = devicePath.match(/^mlx5_(\d+)$/);
    if (idxMatch) {
      const idx = parseInt(idxMatch[1], 10);
      if (idx >= 0 && idx < node.hcas.length) return node.hcas[idx];
      return undefined;
    }

    // Bare MST device id, i.e. the path with /dev/mst/ left off.
    return node.hcas.find((h) => h.devicePath === `/dev/mst/${devicePath}`);
  }

  /**
   * The real tool refuses to run without -d. Make that failure teach the
   * correct invocation instead of just restating the rule.
   */
  private createMLXLinkMissingDeviceError(
    node: DGXNode,
    parsed: ParsedCommand,
  ): CommandResult {
    // Device-looking tokens the user typed but did not attach to -d.
    const strayTokens = [
      ...parsed.subcommands,
      ...parsed.positionalArgs,
      ...Array.from(parsed.flags.values()).filter(
        (v): v is string => typeof v === "string",
      ),
    ];
    const gpuDevice = strayTokens.find((t) => t.startsWith("/dev/nvidia"));

    let output =
      "\x1b[31m-E- Device wasn't provided, please provide a device name using the -d flag\x1b[0m\n";

    if (gpuDevice) {
      output +=
        `\n\x1b[33mNote: ${gpuDevice} is a GPU character device owned by the NVIDIA driver.\n` +
        "mlxlink talks to the NIC through MST, so it needs a /dev/mst/... device.\x1b[0m\n";
    }

    output += "\n" + this.formatMSTDeviceList(node);

    const example = node.hcas[0]?.devicePath ?? "/dev/mst/mt4129_pciconf0";
    output += "\nExamples:\n";
    output += `  mlxlink -d ${example} -p 1       # link state\n`;
    output += `  mlxlink -d ${example} -p 1 -c    # physical counters and BER\n`;
    output += `  mlxlink -d ${example} -p 1 -e    # eye opening per lane\n`;

    return { output, exitCode: 1 };
  }

  /** Shared "here is what you can target" listing for mlxlink errors. */
  private formatMSTDeviceList(node: DGXNode): string {
    if (node.hcas.length === 0 && node.dpus.length === 0) {
      return "No MST devices found. Run 'mst start' first.\n";
    }

    let output = "Available MST devices (see 'mst status'):\n";
    node.hcas.forEach((hca) => {
      output += `  ${hca.devicePath.padEnd(30)}- ${hca.caType}\n`;
    });
    node.dpus.forEach((dpu) => {
      output += `  ${dpu.devicePath.padEnd(30)}- BlueField DPU\n`;
    });
    return output;
  }

  /**
   * mlxlink.json documents around fifty options, of which this simulator
   * implements the link state, counters, eye, module and FEC views. Any other
   * declared option used to fall through to the default link-state output,
   * which looks like a successful answer to a question that was never asked.
   */
  private findUnsupportedMLXLinkFlag(parsed: ParsedCommand): string | null {
    const supported = new Set([
      "d",
      "device",
      "p",
      "port",
      "c",
      "show_counters",
      "e",
      "show_eye",
      "m",
      "show_module",
      "show_fec",
      "h",
      "help",
      "v",
      "version",
    ]);

    for (const [flag] of parsed.flags) {
      if (!supported.has(flag)) {
        return flag.length === 1 ? `-${flag}` : `--${flag}`;
      }
    }

    return null;
  }

  /**
   * -m / --show_module: the transceiver plugged into the port.
   *
   * mlxlink lays every block out as a label padded to a fixed column, then
   * ": ", then the value, with per-lane readings joined by commas and the
   * monitored ones carrying their alarm range as "value [low..high]". The
   * temperature matches what mlxcables reports for the same cable, so the two
   * tools do not disagree about one module.
   *
   * The speeds the cable supports are not part of this block in the real
   * tool: they live in Supported Info, which mlxlink prints alongside it.
   */
  /**
   * The module a port of this rate is wired with. The form factor follows the
   * rate: OSFP from NDR, QSFP56 for HDR, QSFP28 for EDR.
   *
   * An NDR compute port on a DGX H100 is optical, not copper. The port is one
   * of the two 400 Gb/s engines inside a twin-port OSFP module -- NVIDIA's
   * MMA4Z00-NS, 800 Gb/s of 8 x 100 Gb/s PAM4 lanes split into two
   * independent 4-lane SR4 engines, each terminating its own MPO-12/APC
   * ribbon over 850 nm multimode fiber. The DGX end takes the flat-top
   * `-FLT` variant; the finned-top one is for the air-cooled switch.
   *
   * HDR and EDR here are the short in-rack runs, which stay passive copper.
   */
  private mlxLinkModule(port: InfiniBandPort): {
    identifier: string;
    partNumber: string;
    distance: string;
    optical: boolean;
  } {
    if (port.rate >= 400) {
      return {
        identifier: "OSFP",
        partNumber: "MMA4Z00-NS-FLT",
        distance: "50",
        optical: true,
      };
    }
    if (port.rate >= 200) {
      return {
        identifier: "QSFP56",
        partNumber: "MCP1650-H001E30",
        distance: "1",
        optical: false,
      };
    }
    return {
      identifier: "QSFP28",
      partNumber: "MCP1600-C003E30N",
      distance: "3",
      optical: false,
    };
  }

  private formatMLXLinkModule(port: InfiniBandPort): string {
    // Serial numbers are per module, so derive a stable one from the port GUID
    // rather than inventing a fresh value on every call.
    const serialSuffix = port.guid
      .replace(/[^0-9a-f]/gi, "")
      .slice(-5)
      .toUpperCase();
    const standard = getIBStandardName(port.rate);
    const { identifier, partNumber, distance, optical } =
      this.mlxLinkModule(port);

    const rows: [string, string][] = [
      ["Identifier", identifier],
      ["Compliance", `IB ${standard}`],
      ...(optical
        ? ([
            // An active module has a laser, so every optical reading is a
            // real value with an alarm range rather than N/A.
            ["Cable Technology", "Optical"],
            ["Cable Type", "Optical Module"],
          ] as [string, string][])
        : ([
            // Passive copper has no laser and none of the readings an active
            // module would report.
            ["Cable Technology", "Copper cable unequalized"],
            ["Cable Type", "Passive copper cable"],
          ] as [string, string][])),
      ["OUI", "Mellanox"],
      ["Vendor Name", "Mellanox"],
      ["Vendor Part Number", partNumber],
      ["Vendor Serial Number", `MT${serialSuffix}FT05432`],
      ["Rev", "A2"],
      // 850 nm multimode over an MPO-12/APC ribbon, 4 of its lanes per engine.
      ["Wavelength [nm]", optical ? "850" : "N/A"],
      ["Transfer Distance [m]", distance],
      ...(optical
        ? ([["Attenuation (5g,7g,12g) [dB]", "N/A"]] as [string, string][])
        : ([
            [
              "Attenuation (5g,7g,12g) [dB]",
              port.rate >= 200 ? "6,8,11" : "9,11,15",
            ],
          ] as [string, string][])),
      ["FW Version", optical ? "2.10.2000" : "N/A"],
      ["Digital Diagnostic Monitoring", "Yes"],
      // A twin-port OSFP draws for both engines at once.
      ["Power Class", optical ? "15.0 W max" : "1.5 W max"],
      ["CDR RX", optical ? "ON" : "N/A"],
      ["CDR TX", optical ? "ON" : "N/A"],
      ["LOS Alarm", optical ? "No" : "N/A"],
      ["Temperature [C]", "32 [-10..80]"],
      ["Voltage [mV]", "3300 [3100..3500]"],
      ...(optical
        ? ([
            [
              "Bias Current [mA]",
              this.formatMLXLinkLanes(["7.2", "7.1", "7.3", "7.2"]),
            ],
            [
              "Rx Power Current [dBm]",
              this.formatMLXLinkLanes(["-2.11", "-2.04", "-2.19", "-2.08"]),
            ],
            [
              "Tx Power Current [dBm]",
              this.formatMLXLinkLanes(["-1.62", "-1.58", "-1.70", "-1.65"]),
            ],
          ] as [string, string][])
        : ([
            ["Bias Current [mA]", "N/A"],
            ["Rx Power Current [dBm]", "N/A"],
            ["Tx Power Current [dBm]", "N/A"],
          ] as [string, string][])),
    ];

    return this.formatMLXLinkBlock("Module Info", rows);
  }

  /**
   * One mlxlink output block: a title, a rule of dashes as long as the title,
   * then label/value rows aligned on a fixed column.
   */
  private formatMLXLinkBlock(title: string, rows: [string, string][]): string {
    let output = `\n${title}\n`;
    output += `${"-".repeat(title.length)}\n`;
    for (const [label, value] of rows) {
      output += `${label.padEnd(32)}: ${value}\n`;
    }
    return output;
  }

  /** Per-lane readings, right-aligned and comma-joined the way mlxlink prints them. */
  private formatMLXLinkLanes(values: (number | string)[]): string {
    return values.map((value) => String(value).padStart(6)).join(",");
  }

  /**
   * --show_fec: which FEC modes the link can run and which one is active.
   * This is the capability view; the per-lane error counters that signal
   * quality is judged from live in -c/--show_counters.
   */
  private formatMLXLinkFec(port: InfiniBandPort): string {
    const active = port.rate >= 400 ? "RS-FEC (544,514)" : "RS-FEC (528,514)";

    let output = "\nFEC Capabilities\n";
    output += "----------------\n";
    output += `Supported FEC                   : No-FEC, RS-FEC, FC-FEC\n`;
    output += `Active FEC                      : ${active}\n`;
    output += `FEC Override                    : Auto\n`;
    return output;
  }

  private formatMLXLinkOperationalInfo(
    hca: HCA,
    port: InfiniBandPort,
    devicePath: string,
    portNumber: number,
  ): string {
    const standard = getIBStandardName(port.rate);
    // NDR and faster use the 544,514 RS-FEC codeword; HDR and below use 528,514.
    const fec =
      port.rate >= 400
        ? "Standard_RS-FEC - (544,514)"
        : "Standard_RS-FEC - (528,514)";

    let output = `\nQuerying ${hca.caType} ${devicePath} port ${portNumber}\n\n`;
    output += "Operational Info\n";
    output += "----------------\n";
    output += `State                           : ${port.state}\n`;
    output += `Physical state                  : ${port.physicalState}\n`;
    output += `Speed                           : ${standard} (${port.rate}Gb/s)\n`;
    output += `Width                           : 4x\n`;
    output += `FEC                             : ${fec}\n`;
    output += `Loopback Mode                   : No Loopback\n`;
    output += `Auto Negotiation                : ON\n\n`;
    return output;
  }

  private formatMLXLinkTroubleshooting(port: InfiniBandPort): string {
    const degraded = this.isMLXLinkPortDegraded(port);

    let output = "Troubleshooting Info\n";
    output += "--------------------\n";
    output += `Status Opcode                   : ${degraded ? 1033 : 0}\n`;
    output += `Group Opcode                    : ${degraded ? "Cable/Module" : "N/A"}\n`;
    output += degraded
      ? "Recommendation                  : Bad signal integrity. Reseat the cable/module;\n" +
        "                                  replace it if the errors keep accumulating.\n\n"
      : "Recommendation                  : No issue was observed\n\n";
    return output;
  }

  private formatMLXLinkCounters(hca: HCA, port: InfiniBandPort): string {
    const degraded = this.isMLXLinkPortDegraded(port);
    const effectiveErrors = port.errors.symbolErrors;
    const totalErrors = effectiveErrors + port.errors.portRcvErrors;

    // A clean link reports the tool's "no errors measured" sentinel for the
    // effective BER; raw BER is always a few decades worse than effective.
    const effectiveBer = degraded
      ? this.formatMLXLinkBER(totalErrors)
      : "15E-255";
    const rawBer = degraded
      ? this.formatMLXLinkBER(totalErrors * 1000)
      : "2E-14";

    const perLane = [0, 1, 2, 3]
      .map((lane) => {
        const baseline = (hca.id * 7 + lane * 3) % 11;
        return degraded
          ? baseline + Math.ceil(totalErrors / 4) + lane
          : baseline;
      })
      .join(",");

    let output = "Physical Counters and BER Info\n";
    output += "------------------------------\n";
    output += `Time Since Last Clear [Min]     : ${(60 + hca.id * 13.5).toFixed(1)}\n`;
    output += `Effective Physical Errors       : ${effectiveErrors}\n`;
    output += `Effective Physical BER          : ${effectiveBer}\n`;
    output += `Raw Physical Errors Per Lane    : ${perLane}\n`;
    output += `Raw Physical BER                : ${rawBer}\n`;
    output += `Link Down Counter               : ${port.errors.linkDowned}\n`;
    output += `Link Error Recovery Counter     : ${port.errors.portXmitDiscards}\n`;

    if (degraded) {
      output +=
        "\n\x1b[33m⚠ Effective physical errors are accumulating on this port. Compare the\n" +
        "  effective BER against the neighbouring ports; a single outlier points at\n" +
        "  the cable or module, not at the fabric.\x1b[0m\n";
    }
    if (port.errors.linkDowned > 0) {
      output +=
        "\x1b[31m⚠ Critical: Link has gone down. Check cable connection.\x1b[0m\n";
    }

    return output;
  }

  /**
   * Map an error count onto a plausible BER magnitude. More errors over the
   * same measurement window means a worse (numerically larger) BER.
   */
  private formatMLXLinkBER(errors: number): string {
    const exponent = Math.max(
      5,
      12 - Math.floor(Math.log10(Math.max(errors, 1))),
    );
    return `1E-${exponent}`;
  }

  private isMLXLinkPortDegraded(port: InfiniBandPort): boolean {
    return (
      port.errors.symbolErrors > 0 ||
      port.errors.portRcvErrors > 0 ||
      port.errors.linkDowned > 0 ||
      port.state !== "Active"
    );
  }

  /**
   * -e / --show_eye: the eye opening the SerDes measured on each lane.
   *
   * The shape of this block follows the silicon, not the link: ConnectX-6 and
   * older report a physical grade with the eye height and phase, while
   * ConnectX-7 and newer report the figure of merit their SerDes trains on.
   *
   * mlxlink prints the numbers and nothing else -- no pass or fail word. A
   * physical grade in the thousands is a healthy lane and a few hundred is
   * not; the tool's own verdict on the link is in Troubleshooting Info,
   * which -c prints.
   */
  private formatMLXLinkEye(hca: HCA, port: InfiniBandPort): string {
    const degraded = this.isMLXLinkPortDegraded(port);
    const lanes = [0, 1, 2, 3];
    // Lanes of one cable do not measure alike, so spread them, but keep it
    // deterministic per adapter and lane so repeated runs stay comparable.
    const vary = (lane: number, spread: number) =>
      ((hca.id + 1) * 7919 + lane * 104729) % spread;

    // ConnectX-7 and Quantum-2 moved to a 7nm SerDes, which reports a figure
    // of merit instead of a measured eye.
    const generation = Number(
      /ConnectX-(\d+)/.exec(hca.caType ?? "")?.[1] ?? 6,
    );
    const quantum2 = /Quantum2/.test(hca.caType ?? "");
    if (generation >= 7 || quantum2) {
      return this.formatMLXLinkBlock("EYE Opening Info", [
        ["FOM Mode", "SLRG_FOM_MODE_EYEO"],
        ["Lane", this.formatMLXLinkLanes(lanes)],
        [
          "Initial FOM",
          this.formatMLXLinkLanes(
            lanes.map((lane) =>
              degraded ? 62 + vary(lane, 9) : 190 + vary(lane, 10),
            ),
          ),
        ],
        [
          "Last FOM",
          this.formatMLXLinkLanes(
            lanes.map((lane) =>
              degraded ? 58 + vary(lane, 9) : 193 + vary(lane, 16),
            ),
          ),
        ],
      ]);
    }

    return this.formatMLXLinkBlock("EYE Opening Info", [
      [
        "Physical Grade",
        this.formatMLXLinkLanes(
          lanes.map((lane) =>
            degraded ? 620 + vary(lane, 180) : 2932 + vary(lane, 1440),
          ),
        ),
      ],
      [
        "Height Eye Opening [mV]",
        this.formatMLXLinkLanes(
          lanes.map((lane) =>
            degraded ? 11 + vary(lane, 6) : 37 + vary(lane, 21),
          ),
        ),
      ],
      [
        "Phase  Eye Opening [psec]",
        this.formatMLXLinkLanes(
          lanes.map((lane) =>
            degraded ? 3 + vary(lane, 3) : 10 + vary(lane, 6),
          ),
        ),
      ],
    ]);
  }

  // mlxcables - Cable/transceiver information
  private handleMLXCables(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    if (!this.mstStarted) {
      return this.createError(
        'Error: MST driver not loaded. Run "mst start" first.',
      );
    }

    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    // Check if device flag is provided (but not required for mlxcables)
    const devicePath = this.getFlagString(parsed, ["d"]);
    if (parsed.subcommands.length > 0 && !devicePath) {
      return this.createError("Error: Device not specified. Use -d <device>");
    }

    let output = "\nCable Information\n";
    output += "=================\n\n";

    // Compute ports are optical, so this has to report the same module that
    // `mlxlink -m` does -- a twin-port OSFP, not a DAC. Two adjacent ports
    // share one module, which is why the cage index is the port index halved.
    node.hcas.slice(0, 2).forEach((hca, idx) => {
      const rate = hca.ports[0]?.rate ?? 400;
      const optical = rate >= 400;
      output += `Port ${idx + 1}:\n`;
      output += "--------\n";
      if (optical) {
        output += `Cable Type:              Twin-port OSFP Optical Module (2x400G SR4)\n`;
        output += `Cage:                    ${Math.floor(idx / 2)} (flat-top), engine ${idx % 2}\n`;
        output += `Connector:               MPO-12/APC, 850nm multimode\n`;
        output += `Length:                  Up to 50m\n`;
        output += `Vendor:                  Mellanox\n`;
        output += `Part Number:             MMA4Z00-NS-FLT\n`;
      } else {
        output += `Cable Type:              Passive Copper Cable (DAC)\n`;
        output += `Length:                  2m\n`;
        output += `Vendor:                  Mellanox\n`;
        output += `Part Number:             MCP1650-H002E30\n`;
      }
      output += `Serial Number:           MT${(2100000000 + idx).toString()}\n`;
      output += `Temperature:             32°C\n`;
      output += `Voltage:                 3.30V\n`;
      output += `TX Power (Lane 0):       ${optical ? "-1.62 dBm" : "N/A (DAC)"}\n`;
      output += `RX Power (Lane 0):       ${optical ? "-2.11 dBm" : "N/A (DAC)"}\n`;
      output += `Status:                  \x1b[32mOK\x1b[0m\n\n`;
    });

    return this.createSuccess(output);
  }

  // mlxup - Firmware updates
  private handleMLXUp(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    if (!this.mstStarted) {
      return this.createError(
        'Error: MST driver not loaded. Run "mst start" first.',
      );
    }

    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    const devicePath = this.getFlagString(parsed, ["d"]);
    if (!devicePath) {
      return this.createError("Error: Device not specified. Use -d <device>");
    }

    // Query firmware version
    if (this.hasAnyFlag(parsed, ["q"]) || parsed.subcommands[0] === "query") {
      const hca = node.hcas.find((h) => h.devicePath === devicePath);
      const dpu = node.dpus.find((d) => d.devicePath === devicePath);
      const device = hca || dpu;

      if (!device) {
        return this.createError(`Error: Device ${devicePath} not found`);
      }

      const deviceType = hca ? hca.caType : "BlueField DPU";
      const pciAddr = dpu ? dpu.pciAddress : devicePath;

      let output = "\nQuerying Firmware on device:\n";
      output += `Device Type:      ${deviceType}\n`;
      output += `FW Version:       ${device.firmwareVersion}\n`;
      output += `PCI Address:      ${pciAddr}\n\n`;

      return this.createSuccess(output);
    }

    // Online update check
    if (this.hasAnyFlag(parsed, ["online"])) {
      let output = "\nChecking for available firmware updates...\n\n";
      output += "\x1b[32m✓ Firmware is up to date\x1b[0m\n";
      output += "Current version: 20.35.1012\n";
      output += "Latest version:  20.35.1012\n";

      return this.createSuccess(output);
    }

    // Flash firmware (simulated)
    const imagePath = this.getFlagString(parsed, ["img"]);
    if (imagePath) {
      let output = "\nFlashing firmware...\n\n";
      output += `Image: ${imagePath}\n`;
      output += "Verifying image... OK\n";
      output += "Burning image... [████████████████████] 100%\n";
      output += "Verifying flash... OK\n\n";
      output += "\x1b[32m✓ Firmware update completed successfully\x1b[0m\n";
      output +=
        "\x1b[33m-I- Please reboot the system to load new firmware\x1b[0m\n";

      return this.createSuccess(output);
    }

    return this.createError(
      "Usage: mlxup -d <device> <-q|--online|--img <file>>",
    );
  }

  // mlxfwmanager - Firmware manager for Mellanox/NVIDIA devices
  private handleMLXFwManager(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    if (!this.mstStarted) {
      return this.createError(
        'Error: MST driver not loaded. Run "mst start" first.',
      );
    }

    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    const showHelp = this.hasAnyFlag(parsed, ["h", "help"]);
    if (showHelp) {
      let output =
        "mlxfwmanager - Firmware manager for Mellanox/NVIDIA devices\n\n";
      output += "Usage: mlxfwmanager [OPTIONS]\n\n";
      output += "Options:\n";
      output += "  -d <device>     Operate on specific device\n";
      output += "  --query         Query firmware information\n";
      output += "  --online-query  Query available online updates\n";
      output += "  -u              Update firmware\n";
      output += "  --force         Force update even if same version\n";
      output += "  -y              Assume yes to all prompts\n";
      output += "  -h, --help      Show this help message\n";
      return this.createSuccess(output);
    }

    const devicePath = this.getFlagString(parsed, ["d"]);
    const doQuery =
      this.hasAnyFlag(parsed, ["query"]) ||
      parsed.subcommands.includes("query");
    const onlineQuery = this.hasAnyFlag(parsed, ["online-query"]);
    const doUpdate = this.hasAnyFlag(parsed, ["u"]);

    // Build list of devices to query
    const devices: Array<{ type: string } & (HCA | BlueFieldDPU)> = [];

    if (devicePath) {
      // Find specific device
      const hca = node.hcas.find((h) => h.devicePath === devicePath);
      const dpu = node.dpus.find((d) => d.devicePath === devicePath);
      if (hca) devices.push({ type: "HCA", ...hca });
      else if (dpu) devices.push({ type: "DPU", ...dpu });
      else {
        return this.createError(`Error: Device ${devicePath} not found`);
      }
    } else {
      // All devices
      node.hcas.forEach((hca) => devices.push({ type: "HCA", ...hca }));
      node.dpus.forEach((dpu) => devices.push({ type: "DPU", ...dpu }));
    }

    if (doQuery || (!onlineQuery && !doUpdate)) {
      // Query firmware
      let output = "\nQuerying Mellanox devices firmware ...\n\n";
      output +=
        "-------------------------------------------------------------\n";
      output +=
        "  Device #     Device Type    Part Number     PSID             Firmware\n";
      output +=
        "-------------------------------------------------------------\n";

      devices.forEach((device, idx) => {
        // Type guard: HCAs have caType, DPUs don't
        const isHCA = device.type === "HCA" && "caType" in device;
        const deviceType = isHCA ? (device as HCA).caType : "BlueField-2";
        const partNum = isHCA ? "MCX755106AS-HEAT" : "MBF2M516A-CENAT";
        const psid = isHCA ? "MT_0000000889" : "MT_0000000664";
        output += `  ${idx + 1}            ${deviceType.padEnd(15)} ${partNum.padEnd(16)} ${psid.padEnd(17)} ${device.firmwareVersion}\n`;
      });

      output +=
        "-------------------------------------------------------------\n";
      output += `\n  Number of devices: ${devices.length}\n`;

      return this.createSuccess(output);
    }

    if (onlineQuery) {
      // Online query
      let output = "\nQuerying Mellanox devices (online) ...\n\n";
      output +=
        "-------------------------------------------------------------\n";
      output += "  Device #    Current FW      Available FW    Status\n";
      output +=
        "-------------------------------------------------------------\n";

      devices.forEach((device, idx) => {
        const currentFw = device.firmwareVersion;
        const availableFw = "28.39.1002"; // Simulated latest version
        const status =
          currentFw === availableFw ? "Up to date" : "Update available";
        const statusColor = currentFw === availableFw ? "\x1b[32m" : "\x1b[33m";
        output += `  ${idx + 1}            ${currentFw.padEnd(16)} ${availableFw.padEnd(16)} ${statusColor}${status}\x1b[0m\n`;
      });

      output +=
        "-------------------------------------------------------------\n";

      return this.createSuccess(output);
    }

    if (doUpdate) {
      // Firmware update (simulated)
      const force = this.hasAnyFlag(parsed, ["force"]);
      // const assumeYes = this.hasAnyFlag(parsed, ['y']); // Reserved for interactive mode

      let output = "\nStarting firmware update ...\n\n";

      devices.forEach((device, idx) => {
        output += `Device ${idx + 1}: ${device.devicePath}\n`;
        output += `  Current FW: ${device.firmwareVersion}\n`;
        output += `  Target FW:  28.39.1002\n`;

        if (!force && device.firmwareVersion === "28.39.1002") {
          output += `  \x1b[33mSkipped: Already at latest version\x1b[0m\n\n`;
        } else {
          output += `  Downloading image... Done\n`;
          output += `  Burning firmware [████████████████████] 100%\n`;
          output += `  \x1b[32mSuccess: Firmware updated\x1b[0m\n`;
          output += `  \x1b[33mNote: Reboot required to activate new firmware\x1b[0m\n\n`;
        }
      });

      return this.createSuccess(output);
    }

    return this.createError(
      "Usage: mlxfwmanager [--query|--online-query|-u] [-d <device>]",
    );
  }
}
