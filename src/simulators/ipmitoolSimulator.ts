import type { CommandResult, CommandContext } from "@/types/commands";
import type { ParsedCommand } from "@/utils/commandParser";
import type { BMCSensor, DGXNode, GPU, XIDError } from "@/types/hardware";
import {
  BaseSimulator,
  type SimulatorMetadata,
} from "@/simulators/BaseSimulator";
import {
  MANAGEMENT_NETWORKS,
  nodeByAddressOnPlane,
  oobInterface,
} from "@/data/clusterNetworks";
import { applyRemediation } from "@/utils/remediationEngine";

/** ipmitool's own `print_sol_usage()`, reproduced as the tool prints it. */
const SOL_USAGE =
  "SOL Commands: info [<channel number>]\n" +
  "              set <parameter> <value> [channel]\n" +
  "              payload <enable|disable|status> [channel] [userid]\n" +
  "              activate [<usesolkeepalive|nokeepalive>] [instance=<number>]\n" +
  "              deactivate [instance=<number>]\n" +
  "              looptest [<loop times> [<loop interval(in ms)> [<instance>]]]";

/**
 * ipmitool's own `print_sol_set_usage()`. Shown when `sol set` is given the
 * wrong number of arguments, in place of the general SOL usage.
 */
const SOL_SET_USAGE =
  "\nSOL set parameters and values: \n\n" +
  "  set-in-progress             set-complete | set-in-progress | commit-write\n" +
  "  enabled                     true | false\n" +
  "  force-encryption            true | false\n" +
  "  force-authentication        true | false\n" +
  "  privilege-level             user | operator | admin | oem\n" +
  "  character-accumulate-level  <in 5 ms increments>\n" +
  "  character-send-threshold    N\n" +
  "  retry-count                 N\n" +
  "  retry-interval              <in 10 ms increments>\n" +
  "  non-volatile-bit-rate       serial | 9.6 | 19.2 | 38.4 | 57.6 | 115.2\n" +
  "  volatile-bit-rate           serial | 9.6 | 19.2 | 38.4 | 57.6 | 115.2\n";

/** IPMI privilege levels, as `user priv` takes them. */
const IPMI_PRIVILEGE_LEVELS: Record<string, string> = {
  "1": "CALLBACK",
  "2": "USER",
  "3": "OPERATOR",
  "4": "ADMINISTRATOR",
  "5": "OEM",
  "15": "NO ACCESS",
};

/** The bit rates the SOL payload accepts, in kbps plus the serial passthrough. */
const SOL_BIT_RATES = ["serial", "9.6", "19.2", "38.4", "57.6", "115.2"];

/** `sol set privilege-level` takes lowercase; `sol info` reports uppercase. */
const SOL_PRIVILEGE_LEVELS: Record<string, string> = {
  user: "USER",
  operator: "OPERATOR",
  admin: "ADMINISTRATOR",
  oem: "OEM",
};

/** The numeric SOL parameters and the ranges the BMC accepts them in. */
const SOL_NUMERIC_PARAMS: Record<string, { min: number; max: number }> = {
  "character-accumulate-level": { min: 1, max: 255 },
  "character-send-threshold": { min: 0, max: 255 },
  "retry-count": { min: 0, max: 7 },
  "retry-interval": { min: 0, max: 255 },
};

/**
 * How long an attached SOL session waits for the operator before it gives up,
 * in 500 ms ticks. A real session stays up until `~.`; the terminal here ends
 * it on Ctrl+C, and this bound keeps it from running forever if nothing comes.
 */
const SOL_IDLE_TICKS = 120;

export class IpmitoolSimulator extends BaseSimulator {
  /**
   * Persistent state for cross-command data sharing
   * Per spec Section 6.1: raw power limit should persist to dcmi power reading
   */
  private powerLimitState = {
    limit: 12000, // Default power limit in watts
    activationState: 0, // 0 = no active policy, 1 = active
    correctionTime: 6000, // ms
    samplingPeriod: 1, // seconds
  };

  /**
   * SOL payload configuration, as `ipmitool sol info` reports it.
   *
   * Held the way the BMC holds it: the character accumulate level is in 5 ms
   * increments and the retry interval in 10 ms increments, so `sol info`
   * multiplies both out for its "(ms)" columns.
   */
  private solConfig = {
    setInProgress: "set-complete",
    enabled: true,
    forceEncryption: false,
    forceAuthentication: false,
    privilegeLevel: "USER",
    characterAccumulateLevel: 4, // 20 ms
    characterSendThreshold: 100,
    retryCount: 7,
    retryInterval: 10, // 100 ms
    volatileBitRate: "115.2",
    nonVolatileBitRate: "115.2",
  };

  /**
   * Nodes whose SOL payload is activated. The BMC serves one SOL session per
   * node, so a second `sol activate` is refused until the payload is released
   * with `sol deactivate` -- the usual reason a console will not come back
   * after a session was dropped rather than closed with `~.`.
   */
  private solSessions = new Set<string>();

  /** SOL payload access per "<channel>:<userid>", as `sol payload` sets it. */
  private solPayloadAccess = new Map<string, boolean>();

  constructor() {
    super();
    this.registerCommands();
    this.registerValidFlagsAndSubcommands();
    this.initializeDefinitionRegistry();
  }

  /**
   * Register valid flags and subcommands for fuzzy matching
   */
  private registerValidFlagsAndSubcommands(): void {
    // Register valid root-level flags
    this.registerValidFlags([
      { short: "h", long: "help" },
      { short: "V", long: "version" },
      { short: "v", long: "verbose" },
      { short: "c", long: "csv" },
      { short: "d", long: "device" },
      { short: "I", long: "interface" },
      { short: "H", long: "hostname" },
      { short: "p", long: "port" },
      { short: "U", long: "username" },
      { short: "f", long: "file" },
      { short: "z", long: "size" },
      { short: "S", long: "sdr" },
      { short: "D", long: "tty" },
      { short: "L", long: "level" },
      { short: "A", long: "authtype" },
      { short: "t", long: "target" },
      { short: "b", long: "channel" },
      { short: "C", long: "ciphersuite" },
      { short: "l", long: "lun" },
      { short: "m", long: "address" },
      { short: "o", long: "oemtype" },
      { short: "O", long: "seloem" },
      { short: "N", long: "timeout" },
      { short: "R", long: "retry" },
      { short: "P", long: "password", aliases: ["E"] },
      { short: "a", long: "prompt" },
    ]);

    // Register valid subcommands
    this.registerValidSubcommands([
      "sensor",
      "mc",
      "chassis",
      "lan",
      "user",
      "sdr",
      "sel",
      "fru",
      "dcmi",
      "raw",
      "power",
      "event",
      "pef",
      "sol",
      "channel",
      "session",
      "nm",
      "sunoem",
      "kontronoem",
      "picmg",
      "fwum",
      "firewall",
      "delloem",
      "shell",
      "exec",
      "set",
      "hpm",
    ]);
  }

  /**
   * Register all ipmitool subcommands with metadata
   */
  private registerCommands(): void {
    this.registerCommand("sensor", this.handleSensor.bind(this), {
      name: "sensor",
      description: "Print detailed sensor information",
      usage: "ipmitool sensor [list|get|thresh]",
      flags: [],
      examples: ["ipmitool sensor list", 'ipmitool sensor get "CPU Temp"'],
    });

    this.registerCommand("mc", this.handleMc.bind(this), {
      name: "mc",
      description: "Management Controller status and global enables",
      usage: "ipmitool mc [info|reset|guid]",
      flags: [],
      examples: ["ipmitool mc info"],
    });

    this.registerCommand("chassis", this.handleChassis.bind(this), {
      name: "chassis",
      description: "Get chassis status and set power state",
      usage: "ipmitool chassis [status|power]",
      flags: [],
      examples: [
        "ipmitool chassis status",
        "ipmitool chassis power status",
        "ipmitool chassis power on",
      ],
    });

    this.registerCommand("lan", this.handleLan.bind(this), {
      name: "lan",
      description: "Configure LAN Channels",
      usage: "ipmitool lan [print|set] [channel]",
      flags: [],
      examples: [
        "ipmitool lan print 1",
        "ipmitool lan set 1 ipaddr 192.168.1.100",
      ],
    });

    this.registerCommand("user", this.handleUser.bind(this), {
      name: "user",
      description: "Configure Management Controller users",
      usage: "ipmitool user [list|set|enable|disable]",
      flags: [],
      examples: ["ipmitool user list 1", "ipmitool user set name 2 admin"],
    });

    this.registerCommand("sol", this.handleSol.bind(this), {
      name: "sol",
      description: "Serial-over-LAN console access through the BMC",
      usage: "ipmitool sol [info|set|payload|activate|deactivate|looptest]",
      flags: [],
      examples: [
        "ipmitool -I lanplus -H <bmc-ip> -U <user> -P <pw> sol activate",
        "ipmitool -I lanplus -H <bmc-ip> -U <user> -P <pw> sol deactivate",
        "ipmitool sol info 1",
      ],
    });

    this.registerCommand("sdr", this.handleSdr.bind(this), {
      name: "sdr",
      description: "Print Sensor Data Repository entries and readings",
      usage: "ipmitool sdr [list|info|type|get]",
      flags: [],
      examples: ["ipmitool sdr list"],
    });

    this.registerCommand("sel", this.handleSel.bind(this), {
      name: "sel",
      description: "Print System Event Log (SEL)",
      usage: "ipmitool sel [list|elist|clear|info]",
      flags: [],
      examples: [
        "ipmitool sel list",
        "ipmitool sel elist",
        "ipmitool sel clear",
      ],
    });

    this.registerCommand("fru", this.handleFru.bind(this), {
      name: "fru",
      description: "Print built-in FRU and scan SDR for FRU locators",
      usage: "ipmitool fru [print|list]",
      flags: [],
      examples: ["ipmitool fru print"],
    });

    this.registerCommand("dcmi", this.handleDcmi.bind(this), {
      name: "dcmi",
      description: "Data Center Management Interface operations",
      usage: "ipmitool dcmi [power|discover|sensors]",
      flags: [],
      examples: ["ipmitool dcmi power reading", "ipmitool dcmi discover"],
    });

    this.registerCommand("raw", this.handleRaw.bind(this), {
      name: "raw",
      description: "Send a RAW IPMI request and print response",
      usage: "ipmitool raw <netfn> <cmd> [data]",
      flags: [],
      examples: [
        "ipmitool raw 0x3c 0x81 0x05 0xE0 0x2E", // Set power limit
        "ipmitool raw 0x3c 0x80 0x05", // Get power limit
      ],
    });

    this.registerCommand("power", this.handlePower.bind(this), {
      name: "power",
      description: "Shortcut to chassis power commands",
      usage: "ipmitool power [status|on|off|cycle|reset]",
      flags: [],
      examples: ["ipmitool power status", "ipmitool power on"],
    });
  }

  getMetadata(): SimulatorMetadata {
    return {
      name: "ipmitool",
      version: "1.8.18",
      description: "Intelligent Platform Management Interface utility",
      commands: Array.from(this.commandMetadata.values()),
    };
  }

  /**
   * Handle --version flag
   */
  protected handleVersion(): CommandResult {
    return this.createSuccess(`ipmitool version 1.8.18`);
  }

  execute(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult | Promise<CommandResult> {
    parsed = this.parseWithSchema(parsed.raw);
    // Handle root-level flags (--version, --help, -V, -h) first
    if (this.hasAnyFlag(parsed, ["version", "V"])) {
      return this.handleVersion();
    }

    if (
      this.hasAnyFlag(parsed, ["help", "h"]) ||
      parsed.subcommands[0] === "help"
    ) {
      const subcommand =
        parsed.subcommands[0] === "help"
          ? parsed.subcommands[1]
          : parsed.subcommands[0];
      return (
        this.getHelpFromRegistry("ipmitool", parsed) ||
        this.handleHelp(subcommand)
      );
    }

    // Only validate root-level flags when no subcommand is specified
    // Subcommand flags are validated within individual handlers
    if (parsed.subcommands.length === 0) {
      const flagError = this.validateFlagsWithRegistry(parsed, "ipmitool");
      if (flagError) return flagError;
    }

    // Get the subcommand
    const subcommand = parsed.subcommands[0];

    // Connection flags alone do nothing: ipmitool needs a command to run
    // against the BMC they point at, and says so rather than offering help.
    if (!subcommand) {
      return this.createError(`No command provided!\n\n${this.commandList()}`);
    }

    // -H names the BMC to talk to. Out of band, that address is the only
    // thing selecting a machine, so resolving it here means every
    // subcommand below runs against the host the user actually addressed
    // instead of silently against the one they are logged into.
    const host = this.getFlagString(parsed, ["H", "hostname"], "");
    if (host) {
      const target = nodeByAddressOnPlane(
        this.resolveAllNodes(context),
        host,
        "out-of-band",
      );
      if (!target) {
        return this.createError(
          `Error: Unable to establish IPMI v2 / RMCP+ session to ${host}\n` +
            `No BMC on this cluster answers to that address.`,
        );
      }
      context = { ...context, currentNode: target.id };
    }

    // Route to command handler
    const handler = this.getCommand(subcommand);

    if (!handler) {
      return this.createError(
        `Invalid command: ${subcommand}\n\n${this.commandList()}`,
      );
    }

    return this.safeExecuteHandler(handler, parsed, context);
  }

  /** The command list ipmitool prints when it has no command to run. */
  private commandList(): string {
    const commands = Array.from(this.commandMetadata.values());
    const width = Math.max(...commands.map((cmd) => cmd.name.length));
    return (
      "Commands:\n" +
      commands
        .map((cmd) => `       ${cmd.name.padEnd(width + 2)}${cmd.description}`)
        .join("\n") +
      "\n"
    );
  }

  /**
   * The ipmitool argument vector, in the order it was typed.
   *
   * The parser routes a bare number to positionalArgs and every other token
   * to subcommands, and subcommands are always the leading run, so
   * concatenating the two restores the original order. Reading arguments
   * straight out of parsed.subcommands drops every numeric one -- a user ID,
   * a channel, a threshold -- and shifts the ones after it, so handlers index
   * into this instead.
   */
  private args(parsed: ParsedCommand): string[] {
    return [...parsed.subcommands, ...parsed.positionalArgs];
  }

  private getNode(context: CommandContext) {
    return this.resolveNode(context) || this.resolveAllNodes(context)[0];
  }

  /**
   * Format sensor list with pipe-delimited columns and thresholds
   * Per spec Section 4.1: Column alignment with | delimiter
   * Format: Name | Reading | Units | Status | LNR | LC | LNC | UNC | UC | UNR
   * (LNR=Lower Non-Recoverable, LC=Lower Critical, LNC=Lower Non-Critical,
   *  UNC=Upper Non-Critical, UC=Upper Critical, UNR=Upper Non-Recoverable)
   */
  private formatSensorList(sensors: BMCSensor[]): string {
    let output = "";

    sensors.forEach((sensor) => {
      // Determine status: ok, nc (non-critical), cr (critical), nr (non-recoverable)
      let status = "ok";
      if (sensor.status === "Warning") status = "nc";
      else if (sensor.status === "Critical") status = "cr";

      // Format reading with appropriate precision
      const reading = sensor.reading.toFixed(3);

      // Get thresholds (with defaults based on sensor type)
      const thresholds = this.getSensorThresholds(sensor);

      // Build pipe-delimited line
      // Each column is pipe-separated with consistent spacing
      output += `${sensor.name.padEnd(16)} | `;
      output += `${reading.padStart(8)} | `;
      output += `${sensor.unit.padEnd(10)} | `;
      output += `${status.padEnd(2)} | `;
      output += `${thresholds.lnr.padStart(7)} | `;
      output += `${thresholds.lc.padStart(7)} | `;
      output += `${thresholds.lnc.padStart(7)} | `;
      output += `${thresholds.unc.padStart(8)} | `;
      output += `${thresholds.uc.padStart(8)} | `;
      output += `${thresholds.unr.padStart(8)}`;
      output += "\n";
    });

    return output;
  }

  /**
   * Get sensor thresholds based on sensor type/name
   * Derive a human-readable sensor type from its unit string.
   */
  private getSensorType(sensor: BMCSensor): string {
    switch (sensor.unit) {
      case "degrees C":
        return "Temperature";
      case "Watts":
        return "Power";
      case "RPM":
        return "Fan";
      case "Volts":
        return "Voltage";
      default:
        return "Threshold";
    }
  }

  /**
   * Per spec: Use 'na' for non-applicable thresholds
   */
  private getSensorThresholds(sensor: BMCSensor): {
    lnr: string;
    lc: string;
    lnc: string;
    unc: string;
    uc: string;
    unr: string;
  } {
    const name = sensor.name.toLowerCase();

    // Temperature sensors
    if (name.includes("temp")) {
      return {
        lnr: "-9.000",
        lc: "-7.000",
        lnc: "-5.000",
        unc: "80.000",
        uc: "85.000",
        unr: "90.000",
      };
    }

    // GPU temperature sensors - higher thresholds
    if (name.includes("gpu")) {
      return {
        lnr: "0.000",
        lc: "0.000",
        lnc: "0.000",
        unc: "83.000",
        uc: "90.000",
        unr: "100.000",
      };
    }

    // Power sensors - typically only upper thresholds
    if (
      name.includes("pwr") ||
      name.includes("power") ||
      name.includes("watts")
    ) {
      return {
        lnr: "na",
        lc: "na",
        lnc: "na",
        unc: "19890.000",
        uc: "19890.000",
        unr: "na",
      };
    }

    // Fan sensors - typically only lower thresholds
    if (name.includes("fan") || name.includes("rpm")) {
      return {
        lnr: "300.000",
        lc: "500.000",
        lnc: "800.000",
        unc: "na",
        uc: "na",
        unr: "na",
      };
    }

    // Voltage sensors
    if (
      name.includes("volt") ||
      (name.includes("v") && sensor.unit.toLowerCase() === "volts")
    ) {
      return {
        lnr: "0.000",
        lc: "0.000",
        lnc: "0.000",
        unc: "15.000",
        uc: "16.000",
        unr: "17.000",
      };
    }

    // Default - show na for all
    return {
      lnr: "na",
      lc: "na",
      lnc: "na",
      unc: "na",
      uc: "na",
      unr: "na",
    };
  }

  /**
   * Handle sensor command
   */
  private handleSensor(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const args = this.args(parsed);
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    const subsubcommand = args[1];

    if (subsubcommand === "list" || !subsubcommand) {
      return this.createSuccess(this.formatSensorList(node.bmc.sensors));
    }

    if (subsubcommand === "get") {
      const sensorName =
        parsed.positionalArgs.join(" ") ||
        parsed.subcommands.slice(2).join(" ");
      if (!sensorName) {
        return this.createError(
          "sensor get: Missing sensor name\nUsage: ipmitool sensor get <sensor_name>",
        );
      }
      const sensor = node.bmc.sensors.find(
        (s) => s.name.toLowerCase() === sensorName.toLowerCase(),
      );
      if (!sensor) {
        return this.createError(`Sensor "${sensorName}" not found`);
      }
      const thresholds = this.getSensorThresholds(sensor);
      const sensorIdx = node.bmc.sensors.indexOf(sensor);
      const output =
        `Locating sensor record...\n` +
        `Sensor ID              : ${sensor.name} (0x${sensorIdx.toString(16).padStart(2, "0")})\n` +
        ` Entity ID             : 3.0\n` +
        ` Sensor Type (Analog)  : ${this.getSensorType(sensor)}\n` +
        ` Sensor Reading        : ${sensor.reading} (+/- 0) ${sensor.unit}\n` +
        ` Status                : ${sensor.status}\n` +
        ` Lower Non-Recoverable : ${thresholds.lnr}\n` +
        ` Lower Critical        : ${thresholds.lc}\n` +
        ` Lower Non-Critical    : ${thresholds.lnc}\n` +
        ` Upper Non-Critical    : ${thresholds.unc}\n` +
        ` Upper Critical        : ${thresholds.uc}\n` +
        ` Upper Non-Recoverable : ${thresholds.unr}\n`;
      return this.createSuccess(output);
    }

    if (subsubcommand === "thresh") {
      const sensorName = args[2];
      if (!sensorName) {
        return this.createError(
          "sensor thresh: Missing sensor name\nUsage: ipmitool sensor thresh <sensor_name> <threshold> <value>",
        );
      }
      return this.createSuccess(`Sensor threshold set for "${sensorName}"`);
    }

    return this.createError(
      "sensor: Missing or invalid subcommand\nUsage: ipmitool sensor [list|get|thresh]",
    );
  }

  /**
   * Handle mc command
   */
  private handleMc(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const args = this.args(parsed);
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    const subsubcommand = args[1];

    if (subsubcommand === "info") {
      const output =
        `Device ID                 : 32\n` +
        `Device Revision           : 1\n` +
        `Firmware Revision         : ${node.bmc.firmwareVersion}\n` +
        `IPMI Version              : 2.0\n` +
        `Manufacturer ID           : 10876\n` +
        `Manufacturer Name         : ${node.bmc.manufacturer}\n` +
        `Product ID                : 2384\n` +
        `Product Name              : DGX BMC\n` +
        `Device Available          : yes\n` +
        `Provides Device SDRs      : yes\n` +
        `Additional Device Support :\n` +
        `    Sensor Device\n` +
        `    SDR Repository Device\n` +
        `    SEL Device\n` +
        `    FRU Inventory Device\n` +
        `    IPMB Event Receiver\n` +
        `    Chassis Device\n`;
      return this.createSuccess(output);
    }

    if (subsubcommand === "guid") {
      // Derive a deterministic GUID from the node ID
      const hash = node.id.replace(/[^a-f0-9]/gi, "").padEnd(32, "0");
      const guid =
        `System GUID  : ${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}\n` +
        `Timestamp    : 01/01/2024 00:00:00\n`;
      return this.createSuccess(guid);
    }

    if (subsubcommand === "reset") {
      const action = args[2];
      if (action === "cold" || action === "warm") {
        return this.createSuccess(`Sent ${action} reset command to MC`);
      }
      return this.createError(
        "mc reset: Missing reset type\nUsage: ipmitool mc reset [cold|warm]",
      );
    }

    return this.createError(
      "mc: Missing or invalid subcommand\nUsage: ipmitool mc [info|reset|guid]",
    );
  }

  /**
   * Handle chassis command
   */
  private handleChassis(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const args = this.args(parsed);
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    const subsubcommand = args[1];

    if (subsubcommand === "status") {
      const output =
        `System Power         : ${node.bmc.powerState === "On" ? "on" : "off"}\n` +
        `Power Overload       : false\n` +
        `Power Interlock      : inactive\n` +
        `Main Power Fault     : false\n` +
        `Power Control Fault  : false\n` +
        `Power Restore Policy : always-on\n` +
        `Last Power Event     : \n` +
        `Chassis Intrusion    : inactive\n` +
        `Front-Panel Lockout  : inactive\n` +
        `Drive Fault          : false\n` +
        `Cooling/Fan Fault    : false\n`;
      return this.createSuccess(output);
    }

    if (subsubcommand === "power") {
      const action = args[2];
      if (action === "status") {
        return this.createSuccess(
          `Chassis Power is ${node.bmc.powerState === "On" ? "on" : "off"}`,
        );
      } else if (action === "cycle" || action === "reset") {
        if (node.slurmState === "alloc") {
          return this.createError(
            `Node ${node.id} is running a job (alloc). Drain it first: scontrol update nodename=${node.id} state=drain`,
          );
        }
        const mutator = this.resolveMutator(context);
        let recovered = 0;
        for (const gpu of node.gpus) {
          const result = applyRemediation(gpu, node, "power-cycle");
          if (result.outcome === "fixed" && result.gpuUpdates) {
            mutator.updateGPU(node.id, gpu.id, result.gpuUpdates);
            recovered++;
          }
        }
        const label = action.charAt(0).toUpperCase() + action.slice(1);
        return this.createSuccess(
          `Chassis Power Control: ${label}` +
            (recovered > 0
              ? `\nRecovered ${recovered} GPU(s) after power cycle.`
              : ""),
        );
      } else if (action === "on" || action === "off") {
        return this.createSuccess(
          `Chassis Power Control: ${action.charAt(0).toUpperCase() + action.slice(1)}`,
        );
      }
      return this.createError(
        "chassis power: Missing or invalid action\nUsage: ipmitool chassis power [status|on|off|cycle|reset]",
      );
    }

    return this.createError(
      "chassis: Missing or invalid subcommand\nUsage: ipmitool chassis [status|power]",
    );
  }

  /**
   * Handle lan command
   */
  private handleLan(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const args = this.args(parsed);
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    // The BMC's own view of the out-of-band network, taken from the node
    // rather than from literals here, so it matches what cmsh reports and
    // what the cluster diagram draws.
    const oob = oobInterface(node);

    const subsubcommand = args[1];

    if (subsubcommand === "print") {
      const output =
        `Set in Progress         : Set Complete\n` +
        `Auth Type Support       : NONE MD2 MD5 PASSWORD\n` +
        `Auth Type Enable        : Callback : MD2 MD5 PASSWORD\n` +
        `                        : User     : MD2 MD5 PASSWORD\n` +
        `                        : Operator : MD2 MD5 PASSWORD\n` +
        `                        : Admin    : MD2 MD5 PASSWORD\n` +
        `                        : OEM      : MD2 MD5 PASSWORD\n` +
        `IP Address Source       : Static Address\n` +
        `IP Address              : ${node.bmc.ipAddress}\n` +
        `Subnet Mask             : ${oob?.netmask ?? MANAGEMENT_NETWORKS.oob.netmask}\n` +
        `MAC Address             : ${node.bmc.macAddress}\n` +
        `SNMP Community String   : public\n` +
        `IP Header               : TTL=0x40 Flags=0x40 Precedence=0x00 TOS=0x10\n` +
        `BMC ARP Control         : ARP Responses Enabled, Gratuitous ARP Disabled\n` +
        `Default Gateway IP      : ${oob?.gateway ?? MANAGEMENT_NETWORKS.oob.gateway}\n` +
        `802.1q VLAN ID          : Disabled\n` +
        `802.1q VLAN Priority    : 0\n` +
        `RMCP+ Cipher Suites     : 0,1,2,3,6,7,8,11,12\n` +
        `Cipher Suite Priv Max   : Not Available\n`;
      return this.createSuccess(output);
    }

    if (subsubcommand === "set") {
      const param = args[3];
      const value = args[4];
      if (param && value) {
        return this.createSuccess(
          `Setting LAN parameter "${param}" to "${value}"`,
        );
      }
      return this.createError(
        "lan set: Missing parameter or value\nUsage: ipmitool lan set <channel> <param> <value>",
      );
    }

    return this.createError(
      "lan: Missing or invalid subcommand\nUsage: ipmitool lan [print|set] <channel>",
    );
  }

  /**
   * Handle user command
   */
  private handleUser(
    parsed: ParsedCommand,
    _context: CommandContext,
  ): CommandResult {
    const args = this.args(parsed);
    const subsubcommand = args[1];

    if (subsubcommand === "list") {
      const output =
        `ID  Name             Callin  Link Auth  IPMI Msg   Channel Priv Limit\n` +
        `1                    true    false      true       ADMINISTRATOR\n` +
        `2   admin            true    false      true       ADMINISTRATOR\n` +
        `3   (Empty User)     true    false      false      NO ACCESS\n`;
      return this.createSuccess(output);
    }

    if (subsubcommand === "set") {
      const action = args[2];
      const userId = args[3];

      if (action !== "name" && action !== "password") {
        return this.createError(
          "user set: Missing or invalid action\n" +
            "Usage: ipmitool user set name <user_id> <username>\n" +
            "       ipmitool user set password <user_id> <password>",
        );
      }

      const idError = this.validateUserId(userId);
      if (idError) return idError;

      const value = args[4];
      if (action === "name" && !value) {
        return this.createError(
          "user set name: Missing username\n" +
            "Usage: ipmitool user set name <user_id> <username>",
        );
      }
      if (action === "password" && !value) {
        // The real tool prompts for the password twice when it is left off.
        // This terminal cannot read a hidden line, so it has to be inline.
        return this.createError(
          "user set password: Missing password. This terminal cannot prompt for\n" +
            "one, so pass it on the command line.\n" +
            "Usage: ipmitool user set password <user_id> <password>",
        );
      }

      const label = action === "name" ? "Name" : "Password";
      return this.createSuccess(
        `Set User ${label} command successful (user ${userId})`,
      );
    }

    if (subsubcommand === "priv") {
      const userId = args[2];
      const idError = this.validateUserId(userId);
      if (idError) return idError;

      const level = args[3];
      if (!level || !IPMI_PRIVILEGE_LEVELS[level]) {
        return this.createError(
          "user priv: Missing or invalid privilege level\n" +
            "Usage: ipmitool user priv <user_id> <privilege_level> [channel]\n" +
            "Privilege levels: 1=CALLBACK, 2=USER, 3=OPERATOR, 4=ADMINISTRATOR,\n" +
            "                  5=OEM, 15=NO ACCESS",
        );
      }

      return this.createSuccess(
        `Set Privilege Level command successful (user ${userId})`,
      );
    }

    if (subsubcommand === "enable" || subsubcommand === "disable") {
      const userId = args[2];
      if (!userId) {
        return this.createError(
          `user ${subsubcommand}: Missing user ID\nUsage: ipmitool user ${subsubcommand} <user_id>`,
        );
      }
      const idError = this.validateUserId(userId);
      if (idError) return idError;
      return this.createSuccess("");
    }

    return this.createError(
      "user: Missing or invalid subcommand\nUsage: ipmitool user [list|set|priv|enable|disable]",
    );
  }

  /** Reject a user ID the BMC's user table cannot hold. */
  private validateUserId(userId: string | undefined): CommandResult | null {
    if (userId === undefined) {
      return this.createError(
        "user: Missing user ID\nUsage: ipmitool user <subcommand> <user_id> ...",
      );
    }
    const value = Number(userId);
    if (!/^\d+$/.test(userId) || value < 1 || value > 63) {
      return this.createError(
        `Given User ID '${userId}' is either invalid or out of range.\n` +
          `User ID is limited to range <1..63>.`,
      );
    }
    return null;
  }

  /**
   * Handle sdr command
   */
  private handleSdr(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const args = this.args(parsed);
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    const subsubcommand = args[1];

    if (subsubcommand === "list" || !subsubcommand) {
      let output = "";
      node.bmc.sensors.forEach((sensor) => {
        output += `${sensor.name.padEnd(20)} | ${sensor.reading.toFixed(2)} ${sensor.unit} | ${sensor.status}\n`;
      });
      return this.createSuccess(output);
    }

    if (subsubcommand === "info") {
      const output =
        `SDR Version          : 0x51\n` +
        `Record Count         : ${node.bmc.sensors.length}\n` +
        `Free Space           : 8192 bytes\n` +
        `Most recent Addition : 01/01/2024 00:00:00\n` +
        `Most recent Erase    : 01/01/2024 00:00:00\n` +
        `SDR overflow         : no\n`;
      return this.createSuccess(output);
    }

    if (subsubcommand === "type") {
      const filterType = args[2];
      if (!filterType) {
        // List available sensor types
        const types = [
          ...new Set(node.bmc.sensors.map((s) => this.getSensorType(s))),
        ];
        return this.createSuccess(types.join("\n") + "\n");
      }
      const filtered = node.bmc.sensors.filter(
        (s) => this.getSensorType(s).toLowerCase() === filterType.toLowerCase(),
      );
      if (filtered.length === 0) {
        return this.createSuccess("");
      }
      let output = "";
      filtered.forEach((sensor) => {
        output += `${sensor.name.padEnd(20)} | ${sensor.reading.toFixed(2)} ${sensor.unit} | ${sensor.status}\n`;
      });
      return this.createSuccess(output);
    }

    if (subsubcommand === "get") {
      const sensorName =
        parsed.positionalArgs.join(" ") ||
        parsed.subcommands.slice(2).join(" ");
      if (!sensorName) {
        return this.createError(
          "sdr get: Missing sensor name\nUsage: ipmitool sdr get <sensor_name>",
        );
      }
      const sensor = node.bmc.sensors.find(
        (s) => s.name.toLowerCase() === sensorName.toLowerCase(),
      );
      if (!sensor) {
        return this.createError(`Sensor "${sensorName}" not found`);
      }
      const output =
        `Sensor ID              : ${sensor.name}\n` +
        ` Entity ID             : 3.0\n` +
        ` Sensor Type (Analog)  : ${this.getSensorType(sensor)}\n` +
        ` Sensor Reading        : ${sensor.reading} ${sensor.unit}\n` +
        ` Status                : ${sensor.status}\n`;
      return this.createSuccess(output);
    }

    return this.createError(
      "sdr: Missing or invalid subcommand\nUsage: ipmitool sdr [list|info|type|get]",
    );
  }

  /**
   * Handle sel command - System Event Log
   * Per spec Section 7.2: Cross-tool fault propagation via SEL entries
   */
  private handleSel(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const args = this.args(parsed);
    const subsubcommand = args[1];
    const node = this.getNode(context);

    // Support both 'list' and 'elist' (extended list with verbose descriptions)
    if (subsubcommand === "list" || subsubcommand === "elist") {
      if (!node) {
        return this.createSuccess("SEL has no entries\n");
      }

      // Generate SEL entries from GPU state - cross-tool fault propagation
      const entries: string[] = [];
      let recordId = 1;
      const isExtended = subsubcommand === "elist";

      node.gpus.forEach((gpu, gpuIdx) => {
        // Add XID error SEL entries
        if (gpu.xidErrors && gpu.xidErrors.length > 0) {
          gpu.xidErrors.forEach((xid) => {
            const hexId = recordId.toString(16).padStart(4, "0");
            const timeStr = new Date(xid.timestamp).toLocaleString("en-US", {
              month: "2-digit",
              day: "2-digit",
              year: "numeric",
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
            });
            if (isExtended) {
              entries.push(
                `   ${hexId} | ${timeStr} | GPU #${gpuIdx} | XID ${xid.code} - ${xid.description} | Asserted`,
              );
            } else {
              entries.push(
                `   ${hexId} | ${timeStr} | GPU #${gpuIdx} | XID ${xid.code} | ${xid.description}`,
              );
            }
            recordId++;
          });
        }

        // Add temperature warning SEL entries
        if (gpu.temperature > 80) {
          const hexId = recordId.toString(16).padStart(4, "0");
          const timeStr = new Date().toLocaleString("en-US", {
            month: "2-digit",
            day: "2-digit",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
          });
          if (isExtended) {
            entries.push(
              `   ${hexId} | ${timeStr} | GPU #${gpuIdx} | Temperature - Upper Critical going high (${gpu.temperature}C) | Asserted`,
            );
          } else {
            entries.push(
              `   ${hexId} | ${timeStr} | GPU #${gpuIdx} | Upper Critical | Temperature (${gpu.temperature}C) exceeded threshold`,
            );
          }
          recordId++;
        }

        // Add ECC error SEL entries
        if (gpu.eccErrors && gpu.eccErrors.doubleBit > 0) {
          const hexId = recordId.toString(16).padStart(4, "0");
          const timeStr = new Date().toLocaleString("en-US", {
            month: "2-digit",
            day: "2-digit",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
          });
          if (isExtended) {
            entries.push(
              `   ${hexId} | ${timeStr} | GPU #${gpuIdx} | Memory - Uncorrectable ECC error detected | Asserted`,
            );
          } else {
            entries.push(
              `   ${hexId} | ${timeStr} | GPU #${gpuIdx} | Memory | Uncorrectable ECC error detected`,
            );
          }
          recordId++;
        }
      });

      if (entries.length === 0) {
        return this.createSuccess("SEL has no entries\n");
      }

      // Per spec: SEL format with hex record ID, timestamp, sensor, event
      let output = `SEL Information\n`;
      output += `Entries          : ${entries.length}\n`;
      output += `Free Space       : 8000 bytes\n\n`;
      output += entries.join("\n") + "\n";
      return this.createSuccess(output);
    }

    if (subsubcommand === "clear") {
      return this.createSuccess(
        "Clearing SEL. Please allow a few seconds to erase.\n",
      );
    }

    if (subsubcommand === "info") {
      return this.createSuccess(
        `SEL Information\n` +
          `Version          : 1.5\n` +
          `Entries          : 0\n` +
          `Free Space       : 8704 bytes\n` +
          `Last Add Time    : Not Available\n` +
          `Last Del Time    : Not Available\n` +
          `Overflow         : false\n`,
      );
    }

    return this.createError(
      "sel: Missing or invalid subcommand\nUsage: ipmitool sel [list|elist|clear|info]",
    );
  }

  /**
   * Handle fru command
   */
  private handleFru(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const args = this.args(parsed);
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    const subsubcommand = args[1];

    if (
      subsubcommand === "print" ||
      subsubcommand === "list" ||
      !subsubcommand
    ) {
      const output =
        `FRU Device Description : Builtin FRU Device (ID 0)\n` +
        `Board Mfg Date        : Mon Jan  1 00:00:00 2024\n` +
        `Board Mfg             : ${node.bmc.manufacturer}\n` +
        `Board Product         : DGX ${node.systemType}\n` +
        `Board Serial          : ${node.id.toUpperCase()}\n` +
        `Board Part Number     : 692-2G503-0200-002\n` +
        `Product Manufacturer  : ${node.bmc.manufacturer}\n` +
        `Product Name          : DGX ${node.systemType}\n` +
        `Product Part Number   : 692-2G503-0200-002\n` +
        `Product Version       : 1\n` +
        `Product Serial        : ${node.id.toUpperCase()}\n`;
      return this.createSuccess(output);
    }

    return this.createError(
      "fru: Missing or invalid subcommand\nUsage: ipmitool fru [print|list]",
    );
  }

  /**
   * Handle dcmi command - Data Center Management Interface
   * Per spec Section 4.3: DCMI Power Readings
   */
  private handleDcmi(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const args = this.args(parsed);
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    const subsubcommand = args[1];
    const subsubsubcommand = args[2];

    if (subsubcommand === "power") {
      if (subsubsubcommand === "reading") {
        // Calculate power from all GPUs + system overhead
        const gpuPower = node.gpus.reduce((sum, gpu) => sum + gpu.powerDraw, 0);
        const systemPower = Math.round(gpuPower + 300 + Math.random() * 50); // Add system overhead
        const minPower = Math.round(systemPower * 0.95);
        const maxPower = Math.round(systemPower * 1.5 + Math.random() * 500);

        const timestamp = new Date().toUTCString();

        // Golden Output Reference per spec Section 4.3
        const output =
          `\n    Instantaneous power reading:                  ${systemPower.toString().padStart(5)} Watts\n` +
          `    Minimum during sampling period:               ${minPower.toString().padStart(5)} Watts\n` +
          `    Maximum during sampling period:               ${maxPower.toString().padStart(5)} Watts\n` +
          `    Average power reading over sample period:     ${systemPower.toString().padStart(5)} Watts\n` +
          `    IPMI timestamp:                               ${timestamp}\n` +
          `    Sampling period:                              00000005 Seconds\n` +
          `    Power reading state is:                       activated\n`;

        return this.createSuccess(output);
      }

      // Per spec Section 6.1: get_limit shows persisted power limit from raw command
      if (subsubsubcommand === "get_limit") {
        const limitOutput =
          `\n    Current Limit State:                          ${this.powerLimitState.activationState === 1 ? "Power Limit Active" : "No Active Power Limit"}\n` +
          `    Exception actions:                           Hard Power Off & Log Event to SEL\n` +
          `    Power Limit:                                  ${this.powerLimitState.limit} Watts\n` +
          `    Correction time:                              ${this.powerLimitState.correctionTime} ms\n` +
          `    Sampling period:                              ${this.powerLimitState.samplingPeriod} Seconds\n`;
        return this.createSuccess(limitOutput);
      }

      if (subsubsubcommand === "set_limit") {
        // Parse limit value from args: dcmi power set_limit limit <value>
        // Check both subcommands and args for 'limit' keyword and value
        const allArgs = [...parsed.subcommands, ...parsed.positionalArgs];
        const limitIdx = allArgs.indexOf("limit");

        if (limitIdx !== -1 && allArgs[limitIdx + 1]) {
          const newLimit = parseInt(allArgs[limitIdx + 1]);
          if (!isNaN(newLimit)) {
            this.powerLimitState.limit = newLimit;
            return this.createSuccess(`Power Limit set to ${newLimit} Watts\n`);
          }
        }

        // Also try direct value after set_limit without 'limit' keyword
        const setLimitIdx = allArgs.indexOf("set_limit");
        if (setLimitIdx !== -1 && allArgs[setLimitIdx + 1]) {
          const directValue = parseInt(allArgs[setLimitIdx + 1]);
          if (!isNaN(directValue)) {
            this.powerLimitState.limit = directValue;
            return this.createSuccess(
              `Power Limit set to ${directValue} Watts\n`,
            );
          }
        }

        return this.createError(
          "dcmi power set_limit: Missing limit value\nUsage: ipmitool dcmi power set_limit limit <watts>",
        );
      }

      return this.createError(
        "dcmi power: Missing subcommand\nUsage: ipmitool dcmi power [reading|get_limit|set_limit]",
      );
    }

    if (subsubcommand === "discover") {
      const output =
        `    Supported DCMI version:           1.5\n` +
        `    Power management support available\n` +
        `    Platform management device available\n`;
      return this.createSuccess(output);
    }

    if (subsubcommand === "sensors") {
      let output = `Record ID  : Sensor Name         | Reading     | Status\n`;
      node.bmc.sensors.forEach((sensor, idx) => {
        output += `${String(idx + 1).padStart(9)}  : ${sensor.name.padEnd(20)} | ${String(sensor.reading).padStart(11)} ${sensor.unit} | ${sensor.status}\n`;
      });
      return this.createSuccess(output);
    }

    return this.createError(
      "dcmi: Missing or invalid subcommand\nUsage: ipmitool dcmi [power|discover|sensors]",
    );
  }

  /**
   * Handle raw command - Send raw IPMI commands
   * Per spec Section 4.2 & 6.1: Raw Command Execution for power capping with state persistence
   */
  private handleRaw(
    parsed: ParsedCommand,
    _context: CommandContext,
  ): CommandResult {
    // Raw commands are hex bytes: raw <netfn> <cmd> [data...]
    const rawArgs = parsed.subcommands.slice(1);

    if (rawArgs.length < 2) {
      return this.createError("RAW Commands: raw <netfn> <cmd> [data]");
    }

    // Parse hex values
    try {
      const netfn = parseInt(rawArgs[0], 16);
      const cmd = parseInt(rawArgs[1], 16);

      // Handle power capping commands (per spec)
      // NetFn 0x3c (DCMI), Cmd 0x81 = Set Power Limit
      // NetFn 0x3c (DCMI), Cmd 0x80 = Get Power Limit
      if (netfn === 0x3c) {
        if (cmd === 0x81 && rawArgs.length >= 5) {
          // Set Power Limit: raw 0x3c 0x81 0x05 <low byte> <high byte>
          // Parse and store in state - cross-command persistence (Phase 6)
          const lowByte = parseInt(rawArgs[3], 16);
          const highByte = parseInt(rawArgs[4], 16);
          const newLimit = (highByte << 8) | lowByte;

          this.powerLimitState.limit = newLimit;
          this.powerLimitState.activationState = 1; // Mark as active

          // Acknowledge command (no output = success)
          return this.createSuccess(" ");
        }

        if (cmd === 0x80) {
          // Get Power Limit - return stored limit as hex bytes (little-endian)
          const lowByte = this.powerLimitState.limit & 0xff;
          const highByte = (this.powerLimitState.limit >> 8) & 0xff;
          return this.createSuccess(
            ` ${lowByte.toString(16).padStart(2, "0").toUpperCase()} ${highByte.toString(16).padStart(2, "0").toUpperCase()}`,
          );
        }
      }

      // Generic response for unhandled raw commands
      return this.createSuccess(" 00");
    } catch {
      return this.createError("Invalid hex value in raw command");
    }
  }

  /**
   * Handle power command - Shortcut to chassis power commands
   * "ipmitool power status" is equivalent to "ipmitool chassis power status"
   */
  private handlePower(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult {
    const args = this.args(parsed);
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    // "ipmitool power status" → treat as "ipmitool chassis power status"
    const subArg = args[1] || "status";

    if (subArg === "status") {
      return this.createSuccess(
        `Chassis Power is ${node.bmc.powerState === "On" ? "on" : "off"}`,
      );
    }
    if (subArg === "cycle" || subArg === "reset") {
      if (node.slurmState === "alloc") {
        return this.createError(
          `Node ${node.id} is running a job (alloc). Drain it first: scontrol update nodename=${node.id} state=drain`,
        );
      }
      const mutator = this.resolveMutator(context);
      let recovered = 0;
      for (const gpu of node.gpus) {
        const result = applyRemediation(gpu, node, "power-cycle");
        if (result.outcome === "fixed" && result.gpuUpdates) {
          mutator.updateGPU(node.id, gpu.id, result.gpuUpdates);
          recovered++;
        }
      }
      const label = subArg.charAt(0).toUpperCase() + subArg.slice(1);
      return this.createSuccess(
        `Chassis Power Control: ${label}` +
          (recovered > 0
            ? `\nRecovered ${recovered} GPU(s) after power cycle.`
            : ""),
      );
    }
    if (subArg === "on" || subArg === "off") {
      return this.createSuccess(
        `Chassis Power Control: ${subArg.charAt(0).toUpperCase() + subArg.slice(1)}`,
      );
    }
    return this.createError(
      `Invalid power command: ${subArg}\npower commands: status, on, off, cycle, reset`,
    );
  }

  // ============================================
  // Serial-over-LAN (SOL)
  // ============================================

  /**
   * Handle sol command -- the serial console the BMC serves over the network.
   *
   * SOL is the out-of-band path to a node's console: the BMC drives it, not
   * the OS, so it still answers when the host has stopped responding on the
   * network. ipmitool only carries the SOL payload over the lanplus (RMCP+)
   * interface, which is why the working form always starts with -I lanplus.
   */
  private handleSol(
    parsed: ParsedCommand,
    context: CommandContext,
  ): CommandResult | Promise<CommandResult> {
    const node = this.getNode(context);
    if (!node) {
      return this.createError("Error: Unable to determine current node");
    }

    const args = this.args(parsed).slice(1);

    switch (args[0]) {
      case "info":
        return this.handleSolInfo(args);
      case "set":
        return this.handleSolSet(args);
      case "payload":
        return this.handleSolPayload(args);
      case "activate":
        return this.handleSolActivate(parsed, context, node);
      case "deactivate":
        return this.handleSolDeactivate(node);
      case "looptest":
        return this.handleSolLooptest(parsed, context, node);
      case undefined:
      case "help":
        return this.createSuccess(SOL_USAGE);
      default:
        return this.createError(SOL_USAGE);
    }
  }

  /**
   * ipmitool reports several fatal SOL conditions as "Info:" notices rather
   * than errors. They still fail, so the exit code is 1, but the text is left
   * uncoloured to match what the real tool prints.
   */
  private solNotice(message: string): CommandResult {
    return { output: message, exitCode: 1 };
  }

  /** Reject a channel outside the IPMI channel ranges, as helper.c does. */
  private validateSolChannel(
    channel: string | undefined,
  ): CommandResult | null {
    if (channel === undefined) return null;
    const value = Number(channel);
    const valid =
      Number.isInteger(value) &&
      ((value >= 0x0 && value <= 0xb) || (value >= 0xe && value <= 0xf));
    if (valid) return null;
    return this.createError(
      `Given Channel number '${channel}' is either invalid or out of range.\n` +
        `Channel number must be from ranges: <0x0..0xB>, <0xE..0xF>`,
    );
  }

  /**
   * Handle `sol info [channel]` -- the SOL payload configuration the BMC holds.
   */
  private handleSolInfo(args: string[]): CommandResult {
    const channelError = this.validateSolChannel(args[1]);
    if (channelError) return channelError;

    const cfg = this.solConfig;
    const row = (label: string, value: string) =>
      `${label.padEnd(32)}: ${value}\n`;

    // The BMC on these nodes serves SOL on LAN channel 1, whichever channel
    // the configuration was read through.
    return this.createSuccess(
      row("Set in progress", cfg.setInProgress) +
        row("Enabled", String(cfg.enabled)) +
        row("Force Encryption", String(cfg.forceEncryption)) +
        row("Force Authentication", String(cfg.forceAuthentication)) +
        row("Privilege Level", cfg.privilegeLevel) +
        row(
          "Character Accumulate Level (ms)",
          String(cfg.characterAccumulateLevel * 5),
        ) +
        row("Character Send Threshold", String(cfg.characterSendThreshold)) +
        row("Retry Count", String(cfg.retryCount)) +
        row("Retry Interval (ms)", String(cfg.retryInterval * 10)) +
        row("Volatile Bit Rate (kbps)", cfg.volatileBitRate) +
        row("Non-Volatile Bit Rate (kbps)", cfg.nonVolatileBitRate) +
        row("Payload Channel", "1 (0x01)") +
        row("Payload Port", "623"),
    );
  }

  /**
   * Handle `sol set <parameter> <value> [channel]`.
   *
   * A successful set prints nothing, the way the real tool does: `sol info`
   * is how you confirm it landed.
   */
  private handleSolSet(args: string[]): CommandResult {
    const [, param, value, ...rest] = args;
    if (!param || value === undefined || rest.length > 2) {
      return this.createError(SOL_SET_USAGE);
    }

    const channel = rest.find((arg) => arg !== "noguard");
    const channelError = this.validateSolChannel(channel);
    if (channelError) return channelError;

    const invalid = (valid: string) =>
      this.createError(
        `Invalid value ${value} for parameter ${param}\n${valid}`,
      );

    switch (param) {
      case "set-in-progress":
        if (
          !["set-complete", "set-in-progress", "commit-write"].includes(value)
        ) {
          return invalid(
            "Valid values are set-complete, set-in-progress and commit-write",
          );
        }
        this.solConfig.setInProgress = value;
        return this.createSuccess("");

      case "enabled":
      case "force-encryption":
      case "force-authentication": {
        if (value !== "true" && value !== "false") {
          return invalid("Valid values are true and false");
        }
        const on = value === "true";
        if (param === "enabled") this.solConfig.enabled = on;
        else if (param === "force-encryption")
          this.solConfig.forceEncryption = on;
        else this.solConfig.forceAuthentication = on;
        return this.createSuccess("");
      }

      case "privilege-level": {
        const level = SOL_PRIVILEGE_LEVELS[value];
        if (!level) {
          return invalid("Valid values are user, operator, admin, and oem");
        }
        this.solConfig.privilegeLevel = level;
        return this.createSuccess("");
      }

      case "volatile-bit-rate":
      case "non-volatile-bit-rate":
        if (!SOL_BIT_RATES.includes(value)) {
          // The missing comma after 9.6 is ipmitool's own, kept so the text
          // matches what an operator sees on a real BMC.
          return this.createError(
            `Invalid value "${value}" for parameter "${param}"\n` +
              `Valid values are serial, 9.6 19.2, 38.4, 57.6 and 115.2`,
          );
        }
        if (param === "volatile-bit-rate")
          this.solConfig.volatileBitRate = value;
        else this.solConfig.nonVolatileBitRate = value;
        return this.createSuccess("");

      case "character-accumulate-level":
      case "character-send-threshold":
      case "retry-count":
      case "retry-interval": {
        const { min, max } = SOL_NUMERIC_PARAMS[param];
        const parsedValue = Number(value);
        if (!/^\d+$/.test(value) || parsedValue < min || parsedValue > max) {
          return invalid(`Valid values are ${min}-${max}`);
        }
        if (param === "character-accumulate-level")
          this.solConfig.characterAccumulateLevel = parsedValue;
        else if (param === "character-send-threshold")
          this.solConfig.characterSendThreshold = parsedValue;
        else if (param === "retry-count")
          this.solConfig.retryCount = parsedValue;
        else this.solConfig.retryInterval = parsedValue;
        return this.createSuccess("");
      }

      default:
        return this.createError(`Error: invalid SOL parameter ${param}`);
    }
  }

  /**
   * Handle `sol payload <enable|disable|status> [channel] [userid]` -- whether
   * a given user may open a SOL session at all, which is set per channel.
   */
  private handleSolPayload(args: string[]): CommandResult {
    const [, action, channelArg, useridArg] = args;
    if (!action || !["enable", "disable", "status"].includes(action)) {
      return this.createError(SOL_USAGE);
    }

    const channelError = this.validateSolChannel(channelArg);
    if (channelError) return channelError;

    if (useridArg !== undefined) {
      const userid = Number(useridArg);
      if (!/^\d+$/.test(useridArg) || userid < 1 || userid > 63) {
        return this.createError(
          `Given User ID '${useridArg}' is either invalid or out of range.\n` +
            `User ID is limited to range <1..63>.`,
        );
      }
    }

    // ipmitool defaults to the present channel (0x0e) and user 1, and reports
    // the raw default rather than the channel it resolves to.
    const channel = channelArg ?? "14";
    const userid = useridArg ?? "1";
    const key = `${channel}:${userid}`;

    if (action === "status") {
      const enabled = this.solPayloadAccess.get(key) ?? true;
      return this.createSuccess(
        `User ${userid} on channel ${channel} is ${enabled ? "enabled" : "disabled"}`,
      );
    }

    this.solPayloadAccess.set(key, action === "enable");
    return this.createSuccess("");
  }

  /**
   * Handle `sol deactivate` -- release a payload the BMC still holds.
   *
   * A session that was dropped rather than closed with `~.` leaves the
   * payload active, and this is what frees it. Success prints nothing.
   */
  private handleSolDeactivate(node: DGXNode): CommandResult {
    if (!this.solSessions.delete(node.id)) {
      return this.solNotice("Info: SOL payload already de-activated");
    }
    return this.createSuccess("");
  }

  /**
   * Handle `sol activate` -- attach to the node's serial console.
   */
  private async handleSolActivate(
    parsed: ParsedCommand,
    context: CommandContext,
    node: DGXNode,
  ): Promise<CommandResult> {
    const refusal = this.checkSolPayload(parsed, node);
    if (refusal) return refusal;

    this.solSessions.add(node.id);

    const banner = "[SOL Session operational.  Use ~? for help]";
    const consoleLines = this.solConsoleLines(node);
    const stream = context.stream;

    if (!stream) {
      return this.createSuccess([banner, ...consoleLines].join("\n"));
    }

    stream.write(`${banner}\r\n`);
    for (const line of consoleLines) {
      if (stream.aborted) break;
      await stream.sleep(350);
      if (stream.aborted) break;
      stream.write(`${line}\r\n`);
    }

    // An attached session sits on the console until the operator leaves it.
    for (let tick = 0; tick < SOL_IDLE_TICKS && !stream.aborted; tick++) {
      await stream.sleep(500);
    }

    stream.write(
      "\r\n\x1b[33m[SOL session dropped without '~.', so the BMC still holds the payload.\r\n" +
        " Release it before reconnecting: ipmitool -I lanplus -H <bmc-ip> -U <user> -P <pw> sol deactivate]\x1b[0m\r\n",
    );
    return this.createSuccess("");
  }

  /**
   * Handle `sol looptest` -- repeatedly open and close the payload to check
   * the console path holds up.
   */
  private async handleSolLooptest(
    parsed: ParsedCommand,
    context: CommandContext,
    node: DGXNode,
  ): Promise<CommandResult> {
    const refusal = this.checkSolPayload(parsed, node);
    if (refusal) return refusal;

    const args = this.args(parsed).slice(1);
    // ipmitool takes the loop count first; ten passes is enough to show the
    // console path is stable without holding the terminal for long.
    const count = /^\d+$/.test(args[1] ?? "") ? Number(args[1]) : 10;
    const interval = /^\d+$/.test(args[2] ?? "") ? Number(args[2]) : 100;

    const stream = context.stream;
    const lines: string[] = [];
    for (let remaining = count; remaining > 0; remaining--) {
      if (stream?.aborted) break;
      if (stream) {
        await stream.sleep(interval);
        if (stream.aborted) break;
        stream.write(`remain loop test counter: ${remaining}\r\n`);
      } else {
        lines.push(`remain loop test counter: ${remaining}`);
      }
    }
    return this.createSuccess(lines.join("\n"));
  }

  /**
   * The conditions the BMC refuses a SOL payload under, shared by activate
   * and looptest since both open the payload.
   */
  private checkSolPayload(
    parsed: ParsedCommand,
    node: DGXNode,
  ): CommandResult | null {
    // SOL rides on RMCP+, so ipmitool will not carry it over any other
    // interface -- including the local 'open' one it defaults to.
    if (this.getFlagString(parsed, ["I"], "open") !== "lanplus") {
      return this.createError(
        "Error: This command is only available over the lanplus interface",
      );
    }

    if (!this.solConfig.enabled) {
      return this.solNotice("Info: SOL payload disabled");
    }

    if (this.solSessions.has(node.id)) {
      return this.solNotice(
        "Info: SOL payload already active on another session\n" +
          `      Release it first: ipmitool -I lanplus -H ${node.bmc.ipAddress} -U <user> -P <pw> sol deactivate`,
      );
    }

    return null;
  }

  /**
   * What the host is writing to its serial console, which is all SOL shows.
   *
   * This is the payoff of reaching for SOL: a node that has stopped answering
   * over the network is still printing to the console, and the BMC can read
   * it back.
   */
  private solConsoleLines(node: DGXNode): string[] {
    // A powered-off host drives nothing onto the serial line, so a console
    // that stays blank is itself the answer: check the chassis power first.
    if (node.bmc.powerState !== "On") return [];

    for (const gpu of node.gpus) {
      const xid = gpu.xidErrors?.find((error) => error.severity === "Critical");
      if (xid) return this.solCrashConsole(node, gpu, xid);
    }

    if (node.healthStatus === "Critical") return this.solHungConsole(node);

    return [
      `${node.osVersion} ${node.hostname} ttyS1`,
      "",
      `${node.hostname} login: `,
    ];
  }

  /** The console of a node whose GPU took it down. */
  private solCrashConsole(node: DGXNode, gpu: GPU, xid: XIDError): string[] {
    // NVRM reports the device, not the function, in its Xid lines.
    const pci = gpu.pciAddress.replace(/\.\d+$/, "");
    return [
      `[ 3821.447192] NVRM: GPU at PCI:${pci}: ${gpu.uuid}`,
      `[ 3821.447205] NVRM: Xid (PCI:${pci}): ${xid.code}, pid=0, ${xid.description}`,
      `[ 3821.447218] NVRM: A GPU crash dump has been created.`,
      `[ 3947.112004] INFO: task nvidia-smi:48213 blocked for more than 120 seconds.`,
      `[ 3947.112018]       Tainted: P           OE     ${node.kernelVersion} #101-Ubuntu`,
      `[ 3947.112025] "echo 0 > /proc/sys/kernel/hung_task_timeout_secs" disables this message.`,
    ];
  }

  /** The console of a node that is up but wedged. */
  private solHungConsole(node: DGXNode): string[] {
    return [
      `[ 4120.882431] INFO: task kworker/0:1:184 blocked for more than 120 seconds.`,
      `[ 4120.882447]       Tainted: P           OE     ${node.kernelVersion} #101-Ubuntu`,
      `[ 4120.882453] "echo 0 > /proc/sys/kernel/hung_task_timeout_secs" disables this message.`,
      `[ 4240.883102] rcu: INFO: rcu_preempt detected stalls on CPUs/tasks:`,
      `[ 4240.883118] watchdog: BUG: soft lockup - CPU#0 stuck for 22s! [kworker/0:1:184]`,
    ];
  }
}
