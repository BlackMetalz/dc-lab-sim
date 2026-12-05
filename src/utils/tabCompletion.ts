/**
 * Tab Completion Engine for Terminal
 *
 * Provides intelligent command completion including:
 * - Command name completion
 * - Subcommand completion
 * - Flag completion
 * - File path completion (simulated)
 */

import { peekCommandDefinitionRegistry } from "@/cli/CommandDefinitionRegistry";
import { useSimulationStore } from "@/store/simulationStore";
import {
  READABLE_FILE_PATHS,
  SIMULATED_DIRECTORIES,
} from "@/data/simulatedFilesystem";
import { TERMINAL_COMMANDS } from "@/data/registeredCommands";

// ============================================================================
// TYPES
// ============================================================================

export interface CompletionResult {
  /** Possible completions */
  completions: string[];
  /** Common prefix of all completions (for partial completion) */
  commonPrefix: string;
  /** Whether this is a partial completion (more than one option) */
  isPartial: boolean;
  /** Type of completion */
  type: "command" | "subcommand" | "flag" | "path" | "value";
}

export interface CompletionContext {
  /** Full input line */
  line: string;
  /** Current cursor position */
  cursorPosition: number;
  /** Current word being completed */
  currentWord: string;
  /** Word index (0 = command, 1+ = arguments) */
  wordIndex: number;
  /** Previous words in the line */
  previousWords: string[];
}

// ============================================================================
// COMMAND DEFINITIONS
// ============================================================================

/**
 * Every command the terminal can run, for command-name completion.
 *
 * Derived from TERMINAL_COMMANDS rather than hand-maintained: a second list
 * drifts, and it did -- 97 of the 147 registered commands were missing here,
 * so tab completion silently claimed they did not exist. tabCompletion.test
 * keeps the two in step.
 */
export const AVAILABLE_COMMANDS: string[] = [...TERMINAL_COMMANDS].sort();

/**
 * Subcommands for each command
 */
export const COMMAND_SUBCOMMANDS: Record<string, string[]> = {
  "nvidia-smi": [
    "-L",
    "-q",
    "-i",
    "-l",
    "-a",
    "-pm",
    "-mig",
    "-pl",
    "-lgc",
    "-rgc",
    "--query-gpu",
    "--format",
    "-d",
    "-r",
    "topo",
    "nvlink",
    "mig",
    "pci",
    "drain",
    "reset",
    "daemon",
    "ecc",
    "compute",
    "accounting",
  ],
  dcgmi: [
    "discovery",
    "diag",
    "dmon",
    "health",
    "group",
    "config",
    "policy",
    "stats",
    "topo",
    "profile",
    "modules",
    "introspect",
    "nvlink",
    "test",
  ],
  ipmitool: [
    "fru",
    "sensor",
    "sel",
    "lan",
    "chassis",
    "power",
    "user",
    "mc",
    "sdr",
    "raw",
    "sol",
    "session",
    "bmc",
    "channel",
  ],
  scontrol: [
    "show",
    "update",
    "create",
    "delete",
    "hold",
    "release",
    "requeue",
    "suspend",
    "resume",
    "wait",
    "notify",
    "completing",
    "power",
  ],
  docker: [
    "run",
    "ps",
    "images",
    "pull",
    "push",
    "build",
    "exec",
    "logs",
    "stop",
    "start",
    "rm",
    "rmi",
    "inspect",
    "network",
    "volume",
  ],
  systemctl: [
    "start",
    "stop",
    "restart",
    "reload",
    "status",
    "enable",
    "disable",
    "is-active",
    "is-enabled",
    "list-units",
    "list-unit-files",
    "daemon-reload",
  ],
  mst: ["start", "stop", "restart", "status"],
  hostnamectl: [
    "status",
    "hostname",
    "set-hostname",
    "icon-name",
    "chassis",
    "deployment",
  ],
  timedatectl: [
    "status",
    "set-time",
    "set-timezone",
    "list-timezones",
    "set-ntp",
    "timesync-status",
    "show-timesync",
  ],
  nvsm: ["show", "dump", "health", "inventory", "topo"],
  bcm: ["status", "cluster", "node", "partition", "image", "network", "job"],
  cmsh: [
    "device",
    "partition",
    "category",
    "group",
    "network",
    "softwareimage",
  ],
  mlxconfig: ["-d", "-q", "query", "set", "reset"],
  mlxlink: ["-d", "-m", "-p", "-c", "-e", "--show_fec", "--show_counters"],
  gds_stats: ["-p", "-l", "-h", "-v"],
  nvfwupd: [
    "-t",
    "-o",
    "-c",
    "-v",
    "help",
    "version",
    "show_version",
    "update_fw",
    "show_update_progress",
    "activate_fw",
    "force_update",
    "show_pkg_content",
    "unpack",
    "background_copy",
    "perform_factory_reset",
    "make_upd_targets",
    "flint_update",
  ],
  "nvlink-audit": [
    "--verbose",
    "-v",
    "-i",
    "--check-all",
    "--report",
    "--help",
    "--version",
  ],
  mlxfwmanager: [
    "--query",
    "-q",
    "--online-query",
    "-u",
    "--update",
    "-d",
    "-y",
    "-h",
  ],
  "nv-fabricmanager": [
    "status",
    "query",
    "start",
    "stop",
    "restart",
    "config",
    "diag",
    "topo",
  ],
  ibnetdiscover: [
    "-l",
    "--list",
    "-g",
    "--grouping",
    "-s",
    "--switch",
    "-H",
    "--Hca_list",
    "-S",
    "--Switch_list",
    "-p",
    "--ports",
    "-V",
    "--version",
    "-h",
    "--help",
  ],
};

/**
 * Common flags for commands
 */
export const COMMON_FLAGS: Record<string, string[]> = {
  "nvidia-smi": [
    "-L",
    "-q",
    "-i",
    "-l",
    "-a",
    "-d",
    "-pm",
    "-mig",
    "-pl",
    "--help",
    "--query-gpu",
    "--format",
  ],
  dcgmi: ["-l", "-i", "-g", "-r", "-j", "-v", "--help"],
  ipmitool: ["-I", "-H", "-U", "-P", "-L", "-v", "-c"],
  sinfo: ["-N", "-l", "-p", "-a", "-n", "-o"],
  squeue: ["-l", "-u", "-p", "-j", "-o", "-t"],
  scontrol: ["show", "update"],
  docker: ["--help", "-d", "-i", "-t", "--rm", "--gpus", "-v", "-e", "-p"],
  systemctl: ["--help", "-l", "--no-pager", "-a", "-t"],
  ibstat: ["-p", "-s", "-v"],
  mlxconfig: ["-d", "-q", "-y"],
  mlxlink: ["-d", "-p", "-m", "-c"],
  "nv-fabricmanager": ["-h", "--help", "-v", "--version"],
  ibnetdiscover: ["-l", "-g", "-H", "-S", "-p", "-V", "-h"],
};

/**
 * Fallback flags for individual subcommands, keyed by command then subcommand.
 *
 * Completion after `<command> <subcommand> ` is drawn from the subcommand's
 * JSON definition so it matches that subcommand's `--help`. This table covers
 * the window before those definitions finish loading, and marks which
 * subcommands take flags of their own.
 */
export const SUBCOMMAND_FLAGS: Record<string, Record<string, string[]>> = {
  "nvidia-smi": {
    nvlink: [
      "-i",
      "-l",
      "-s",
      "--status",
      "-c",
      "--capabilities",
      "-p",
      "--pcibusid",
      "-R",
      "--remotelinkinfo",
      "-e",
      "--errorcounters",
      "-ec",
      "--crcerrorcounters",
      "-re",
      "--reseterrorcounters",
      "-gt",
      "--getthroughput",
      "-info",
      "-sLowPwrThres",
      "-gLowPwrInfo",
      "-sBwMode",
      "-gBwMode",
      "-sLWidth",
      "-gLWidth",
      "-cBridge",
      "-h",
      "--help",
    ],
    topo: ["-m", "--matrix", "-h", "--help"],
    mig: ["-i", "--id", "-lgip", "-lgi", "-cgi", "-dgi", "-C", "-h", "--help"],
    dmon: ["-s", "-d", "-c", "-i", "-h", "--help"],
    pmon: ["-s", "-d", "-c", "-i", "-h", "--help"],
  },
};

/**
 * Service names for systemctl
 */
export const SYSTEMCTL_SERVICES: string[] = [
  "nvidia-fabricmanager",
  "nvidia-persistenced",
  "dcgm",
  "nvsm",
  "slurmd",
  "slurmctld",
  "slurmdbd",
  "munge",
  "docker",
  "containerd",
  "nfs-server",
  "nfs-client.target",
  "autofs",
  "sshd",
  "networking",
  "systemd-networkd",
];

/**
 * Directory tree offered for path completion.
 *
 * Built from the filesystem the ls/cat simulator serves, so completion can
 * only suggest a path that is actually there, and a file added to the
 * simulator shows up here without a second list to remember.
 */
function buildPathTree(): Record<string, string[]> {
  const tree: Record<string, string[]> = {};

  const add = (dir: string, name: string) => {
    const entries = (tree[dir] ??= []);
    if (!entries.includes(name)) entries.push(name);
  };

  for (const [dir, entries] of Object.entries(SIMULATED_DIRECTORIES)) {
    for (const entry of entries) add(dir, entry[6]);
  }

  // Readable files reach deeper than the listings do (/proc/driver/nvidia/...),
  // so register every directory on the way to each one.
  for (const path of READABLE_FILE_PATHS) {
    const segments = path.split("/").filter(Boolean);
    for (let i = 0; i < segments.length; i++) {
      const dir = i === 0 ? "/" : `/${segments.slice(0, i).join("/")}`;
      add(dir, segments[i]);
    }
  }

  return tree;
}

/** The fixed part of the tree, which never changes between completions. */
const STATIC_PATH_TREE = buildPathTree();

/**
 * Simulated file paths for completion. The fixed tree plus the device nodes
 * of the running cluster, whose ids follow the selected architecture.
 */
export function getSimulatedPaths(): Record<string, string[]> {
  const tree: Record<string, string[]> = { ...STATIC_PATH_TREE };

  const mstDevices = getMstDevicePaths().map((path) =>
    path.slice("/dev/mst/".length),
  );
  if (mstDevices.length > 0) {
    tree["/dev/mst"] = mstDevices;
    tree["/dev"] = [...new Set([...(tree["/dev"] ?? []), "mst"])];
  }

  for (const id of getRshimIds()) {
    tree[`/dev/rshim${id}`] = ["boot", "console", "misc", "rshim"];
    tree["/dev"] = [...new Set([...(tree["/dev"] ?? []), `rshim${id}`])];
  }

  return tree;
}

/** Ids of the BlueField rshim devices the current node exposes. */
function getRshimIds(): number[] {
  try {
    const state = useSimulationStore.getState();
    const nodes = state?.cluster?.nodes ?? [];
    const node =
      nodes.find((n) => n.id === state.selectedNode) ?? nodes[0] ?? undefined;
    return (node?.dpus ?? [])
      .filter((dpu) => dpu.rshimAvailable)
      .map((dpu) => dpu.id);
  } catch {
    return [];
  }
}

/**
 * MFT (Mellanox Firmware Tools) commands. These address the NIC through the
 * MST driver, so their -d argument is always an /dev/mst/... device -- never a
 * GPU character device like /dev/nvidia0.
 */
export const MST_TOOLS: string[] = [
  "mlxlink",
  "mlxconfig",
  "mlxcables",
  "mlxup",
  "mlxfwmanager",
  "mlxfwreset",
  "mlxreg",
  "mlxdump",
  "flint",
  "mstflint",
  "mstconfig",
];

/** Used when the cluster is not available (tests, first render). */
const FALLBACK_MST_DEVICES: string[] = [
  "/dev/mst/mt4129_pciconf0",
  "/dev/mst/mt4129_pciconf1",
  "/dev/mst/mt4129_pciconf2",
  "/dev/mst/mt4129_pciconf3",
  "/dev/mst/mt4129_pciconf4",
  "/dev/mst/mt4129_pciconf5",
  "/dev/mst/mt4129_pciconf6",
  "/dev/mst/mt4129_pciconf7",
  "/dev/mst/mt41692_pciconf0",
];

/**
 * MST device paths of the current cluster. Device ids depend on the selected
 * architecture (mt4123 for ConnectX-6, mt4129 for ConnectX-7, ...), so read
 * them from the live cluster instead of hardcoding one generation.
 */
export function getMstDevicePaths(): string[] {
  try {
    const state = useSimulationStore.getState();
    const nodes = state?.cluster?.nodes ?? [];
    const node =
      nodes.find((n) => n.id === state.selectedNode) ?? nodes[0] ?? undefined;
    if (!node) return FALLBACK_MST_DEVICES;

    const paths = [
      ...node.hcas.map((hca) => hca.devicePath),
      ...node.dpus.map((dpu) => dpu.devicePath),
    ].filter(Boolean);

    return paths.length > 0 ? paths : FALLBACK_MST_DEVICES;
  } catch {
    return FALLBACK_MST_DEVICES;
  }
}

/** Complete an MST device path for MFT tools. */
export function completeMstDevice(prefix: string): CompletionResult {
  const completions = filterCompletions(getMstDevicePaths(), prefix);
  const commonPrefix = findCommonPrefix(completions);

  return {
    completions,
    commonPrefix,
    isPartial: completions.length > 1,
    type: "path",
  };
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

/**
 * Parse input line into completion context
 */
export function parseCompletionContext(
  line: string,
  cursorPos?: number,
): CompletionContext {
  const position = cursorPos ?? line.length;
  const beforeCursor = line.substring(0, position);

  // Split into words, respecting quotes
  const words = beforeCursor.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];

  // Determine current word
  const lastChar = beforeCursor[beforeCursor.length - 1];
  const isAtWordEnd = lastChar && lastChar !== " ";

  let currentWord = "";
  let wordIndex = words.length;

  if (isAtWordEnd && words.length > 0) {
    currentWord = words[words.length - 1];
    wordIndex = words.length - 1;
  }

  return {
    line,
    cursorPosition: position,
    currentWord,
    wordIndex,
    previousWords: wordIndex > 0 ? words.slice(0, wordIndex) : [],
  };
}

/**
 * Find longest common prefix of strings
 */
export function findCommonPrefix(strings: string[]): string {
  if (strings.length === 0) return "";
  if (strings.length === 1) return strings[0];

  let prefix = strings[0];
  for (let i = 1; i < strings.length; i++) {
    while (strings[i].indexOf(prefix) !== 0) {
      prefix = prefix.substring(0, prefix.length - 1);
      if (prefix === "") return "";
    }
  }
  return prefix;
}

/**
 * Filter and sort completions by prefix
 */
export function filterCompletions(
  candidates: string[],
  prefix: string,
): string[] {
  const lowerPrefix = prefix.toLowerCase();
  // Candidate lists overlap (a flag can appear in both the subcommand and the
  // flag table for a command), so de-duplicate before display.
  return Array.from(new Set(candidates))
    .filter((c) => c.toLowerCase().startsWith(lowerPrefix))
    .sort((a, b) => a.localeCompare(b));
}

// ============================================================================
// MAIN COMPLETION FUNCTIONS
// ============================================================================

/**
 * Complete command names
 */
export function completeCommand(prefix: string): CompletionResult {
  const completions = filterCompletions(AVAILABLE_COMMANDS, prefix);
  const commonPrefix = findCommonPrefix(completions);

  return {
    completions,
    commonPrefix,
    isPartial: completions.length > 1,
    type: "command",
  };
}

/**
 * Flags documented for a subcommand in its JSON definition
 *
 * Mirrors `<command> <subcommand> --help`, and preserves single-dash long
 * forms (`-gt`, `-gLowPwrInfo`) as the real tools spell them. Returns null
 * until the definitions have loaded, or when the subcommand documents no
 * options of its own.
 */
export function getDefinedSubcommandFlags(
  command: string,
  subcommand: string,
): string[] | null {
  const registry = peekCommandDefinitionRegistry();
  if (!registry) return null;

  const options = registry
    .getDefinition(command)
    ?.subcommands?.find((sub) => sub.name === subcommand)?.options;
  if (!options || options.length === 0) return null;

  const flags: string[] = [];
  for (const opt of options) {
    if (opt.short)
      flags.push(opt.short.startsWith("-") ? opt.short : `-${opt.short}`);
    if (opt.long)
      flags.push(opt.long.startsWith("-") ? opt.long : `--${opt.long}`);
  }

  // Every subcommand answers to --help even when the definition omits it
  return [...flags, "-h", "--help"];
}

/**
 * Whether completion should offer subcommand-specific flags
 */
function hasSubcommandFlags(command: string, subcommand: string): boolean {
  return (
    SUBCOMMAND_FLAGS[command]?.[subcommand] !== undefined ||
    getDefinedSubcommandFlags(command, subcommand) !== null
  );
}

/**
 * Complete subcommands and flags for a given command
 */
export function completeSubcommand(
  command: string,
  prefix: string,
  subcommand?: string,
): CompletionResult {
  // When a known subcommand is already on the line, complete its own flags
  const subcommandFlags = subcommand
    ? (getDefinedSubcommandFlags(command, subcommand) ??
      SUBCOMMAND_FLAGS[command]?.[subcommand])
    : undefined;

  const subcommands = COMMAND_SUBCOMMANDS[command] || [];
  const flags = COMMON_FLAGS[command] || [];
  const candidates = subcommandFlags ?? [...subcommands, ...flags];

  const completions = filterCompletions(candidates, prefix);
  const commonPrefix = findCommonPrefix(completions);

  return {
    completions,
    commonPrefix,
    isPartial: completions.length > 1,
    type: prefix.startsWith("-") ? "flag" : "subcommand",
  };
}

/**
 * Complete file paths
 */
export function completePath(prefix: string): CompletionResult {
  // Determine directory and partial filename
  const lastSlash = prefix.lastIndexOf("/");
  const dir = lastSlash >= 0 ? prefix.substring(0, lastSlash) || "/" : "/root";
  const partial = lastSlash >= 0 ? prefix.substring(lastSlash + 1) : prefix;

  const entries = getSimulatedPaths()[dir] || [];
  const matches = filterCompletions(entries, partial);

  // Build full paths
  const completions = matches.map((entry) => {
    const fullPath = dir === "/" ? `/${entry}` : `${dir}/${entry}`;
    return fullPath;
  });

  const commonPrefix = findCommonPrefix(completions);

  return {
    completions,
    commonPrefix,
    isPartial: completions.length > 1,
    type: "path",
  };
}

/**
 * Complete systemctl service names
 */
export function completeSystemctlService(prefix: string): CompletionResult {
  const completions = filterCompletions(SYSTEMCTL_SERVICES, prefix);
  const commonPrefix = findCommonPrefix(completions);

  return {
    completions,
    commonPrefix,
    isPartial: completions.length > 1,
    type: "value",
  };
}

/**
 * Main completion function
 * Analyzes context and returns appropriate completions
 */
export function getCompletions(
  line: string,
  cursorPos?: number,
): CompletionResult {
  const context = parseCompletionContext(line, cursorPos);

  // No input - show all commands
  if (context.line.trim() === "") {
    return {
      completions: AVAILABLE_COMMANDS.slice(0, 10), // Limit for display
      commonPrefix: "",
      isPartial: true,
      type: "command",
    };
  }

  // Completing first word (command)
  if (context.wordIndex === 0) {
    return completeCommand(context.currentWord);
  }

  // Completing subsequent words
  const command = context.previousWords[0];

  // Special handling for systemctl with service names
  if (command === "systemctl" && context.wordIndex >= 2) {
    const action = context.previousWords[1];
    if (
      ["start", "stop", "restart", "status", "enable", "disable"].includes(
        action,
      )
    ) {
      return completeSystemctlService(context.currentWord);
    }
  }

  // MFT tools take MST device paths. Offer those for -d, and for any /dev/...
  // word, so `mlxlink -c /dev/<TAB>` cannot wander into GPU character devices.
  if (MST_TOOLS.includes(command)) {
    const prevWord = context.previousWords[context.previousWords.length - 1];
    if (
      prevWord === "-d" ||
      prevWord === "--device" ||
      context.currentWord.startsWith("/dev")
    ) {
      return completeMstDevice(context.currentWord);
    }
  }

  // Check if completing a path (starts with / or ./)
  if (
    context.currentWord.startsWith("/") ||
    context.currentWord.startsWith("./")
  ) {
    return completePath(context.currentWord);
  }

  // Complete flags of a subcommand already on the line (e.g. `nvidia-smi nvlink --`)
  const subcommand = context.previousWords[1];
  if (subcommand && hasSubcommandFlags(command, subcommand)) {
    return completeSubcommand(command, context.currentWord, subcommand);
  }

  // Complete subcommands/flags for known command
  if (COMMAND_SUBCOMMANDS[command] || COMMON_FLAGS[command]) {
    return completeSubcommand(command, context.currentWord);
  }

  // Default: no completions
  return {
    completions: [],
    commonPrefix: "",
    isPartial: false,
    type: "command",
  };
}

/**
 * Format completions for terminal display
 */
export function formatCompletionsForDisplay(
  completions: string[],
  maxWidth: number = 80,
): string {
  if (completions.length === 0) return "";

  // Calculate column width
  const maxLen = Math.max(...completions.map((c) => c.length));
  const colWidth = maxLen + 2;
  const numCols = Math.max(1, Math.floor(maxWidth / colWidth));

  // Format into columns
  const rows: string[] = [];
  for (let i = 0; i < completions.length; i += numCols) {
    const row = completions
      .slice(i, i + numCols)
      .map((c) => c.padEnd(colWidth))
      .join("");
    rows.push(row);
  }

  return rows.join("\r\n");
}

/**
 * Apply completion to current line
 */
export function applyCompletion(
  line: string,
  completion: string,
  context: CompletionContext,
): string {
  const beforeWord = line.substring(
    0,
    line.length - context.currentWord.length,
  );
  return beforeWord + completion;
}

/**
 * Get completion suffix (e.g., space after complete word)
 */
export function getCompletionSuffix(result: CompletionResult): string {
  if (result.isPartial) return "";

  // Add space after complete command or subcommand
  if (
    result.type === "command" ||
    result.type === "subcommand" ||
    result.type === "value"
  ) {
    return " ";
  }

  // A directory is not the end of the path: close it with a slash so the
  // next Tab walks into it, the way a shell does. Only a file gets a space.
  if (result.type === "path") {
    const completed = result.completions[0];
    if (completed && isSimulatedDirectory(completed)) return "/";
    return " ";
  }

  return "";
}

/** True when the completed path has entries of its own. */
function isSimulatedDirectory(path: string): boolean {
  return getSimulatedPaths()[path] !== undefined;
}
