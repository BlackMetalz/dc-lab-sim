/**
 * nvbandwidth output rendering
 *
 * Reproduces the text output of NVIDIA/nvbandwidth: the per-testcase banner,
 * the bandwidth/latency matrices, and the SUM / COEFFICIENT_OF_VARIATION
 * trailer. Column geometry follows `operator<<` in upstream's
 * `inline_common.h` (row label `setw(2)`, each cell `setw(10)`, values printed
 * with `std::fixed` and `setprecision(2)`), and the status words follow the
 * `NVB_*` constants in `json_output.cpp` ("Running", "Waived").
 *
 * Bandwidth and latency figures come from `interconnectModel`, which derives
 * them from the node's hardware specs and live NVLink state, so an injected
 * NVLink fault is visible here.
 *
 * @see https://github.com/NVIDIA/nvbandwidth
 */

import type { DGXNode, GPU } from "@/types/hardware";
import { getHardwareSpecs } from "@/data/hardwareSpecs";
import {
  EXTRAPOLATED,
  getHostLinkModel,
  getNvlinkFabricModel,
  getPeerLinkHealth,
  spread,
  type HostLinkModel,
  type NvlinkFabricModel,
} from "@/utils/interconnectModel";
import {
  NVBANDWIDTH_TESTCASES,
  requiresPeerAccess,
  type NvbInitiator,
  type NvbTestcase,
} from "./nvbandwidthTestcases";

/**
 * Release string reported by `--version`.
 *
 * UNVERIFIED: carried over from this simulator's previous implementation. No
 * upstream sample output of `--version` was available to check it against.
 */
export const NVBANDWIDTH_VERSION = "0.4";

/** Status words, from the `NVB_*` definitions in upstream `json_output.cpp`. */
const STATUS_RUNNING = "Running";
const STATUS_WAIVED = "Waived";

/**
 * Closing note, from the sample output in the NVIDIA developer blog
 * "NVIDIA nvbandwidth: Your Essential Tool for Measuring GPU Interconnect and
 * Memory Performance".
 */
const CLOSING_NOTE = [
  "NOTE: The reported results may not reflect the full capabilities of the platform.",
  "Performance can vary with software drivers, hardware clocks, and system topology.",
];

/** Usage text, from the upstream README's `-h` output. */
export const NVBANDWIDTH_USAGE = [
  "Usage: nvbandwidth [options]",
  "",
  "A tool for bandwidth measurements on NVIDIA GPUs.",
  "",
  "Arguments:",
  "  -h, --help                shows help message and exits",
  "      --version             Print nvbandwidth release version and exit",
  "  -b, --bufferSize SIZE     Memcpy buffer size in MiB [default: 512]",
  "  -l, --list                List available testcases",
  "  -t, --testcase TEST       Testcase(s) to run (by name or index)",
  "  -p, --testcasePrefixes PREFIX  Testcase(s) to run (by prefix)",
  "  -v, --verbose             Verbose output",
  "  -s, --skipVerification    Skips data verification after copy",
  "  -d, --disableAffinity     Disable automatic CPU affinity control",
  "  -i, --testSamples N       Iterations of the benchmark [default: 3]",
  "  -P, --targetNumPairs N    Target pairs for multinode tests [default: -1]",
  "  -m, --useMean             Use mean instead of median for results",
  "  -H, --useHugePages        Use huge pages for host allocations",
  "  -F, --format FORMAT       Output format: text, json, or perf [default: text]",
  "      --pair UUID1 UUID2    Run device-to-device tests only between these two GPUs (by UUID)",
  "",
  "Examples:",
  "  nvbandwidth                          # Run all testcases",
  "  nvbandwidth -l                       # List available testcases",
  "  nvbandwidth -t host_to_device_memcpy_ce device_to_host_memcpy_ce",
  "  nvbandwidth -p device_to_device      # Run all device_to_device* tests",
  "  nvbandwidth --format json            # Output in JSON format",
];

// ---------------------------------------------------------------------------
// Run context
// ---------------------------------------------------------------------------

export interface NvbRunContext {
  gpus: GPU[];
  nodeSeed: string;
  fabric: NvlinkFabricModel;
  hostLink: HostLinkModel;
  /** Major compute capability, used for the TMA testcase filter. */
  computeCapabilityMajor: number;
}

export function createNvbRunContext(node: DGXNode): NvbRunContext {
  const systemType = node.systemType || "DGX-A100";
  const specs = getHardwareSpecs(systemType);
  return {
    gpus: node.gpus,
    nodeSeed: node.hostname || node.id || systemType,
    fabric: getNvlinkFabricModel(systemType),
    hostLink: getHostLinkModel(systemType),
    computeCapabilityMajor:
      Number.parseInt(specs.gpu.computeCapability.split(".")[0] ?? "0", 10) ||
      0,
  };
}

// ---------------------------------------------------------------------------
// Matrix rendering
// ---------------------------------------------------------------------------

/** A cell value, or null for a pair upstream leaves unset and prints as N/A. */
type Cell = number | null;

interface Matrix {
  /** Testcase key, repeated on the SUM and COEFFICIENT_OF_VARIATION lines. */
  key: string;
  /** Description line printed above the grid. */
  label: string;
  cells: Cell[][];
}

/** Right-align `text` in `width` columns, like `std::setw`. */
function setw(width: number, text: string): string {
  return text.length >= width ? text : " ".repeat(width - text.length) + text;
}

const ROW_LABEL_WIDTH = 2;
const CELL_WIDTH = 10;

/**
 * Render one matrix with its label, grid, SUM and COEFFICIENT_OF_VARIATION
 * lines. The blank line before SUM comes from the trailing newline upstream's
 * `operator<<` emits after the last row.
 */
function renderMatrix(
  matrix: Matrix,
  coefficientOfVariation: number,
): string[] {
  const columns = matrix.cells[0]?.length ?? 0;
  const lines: string[] = [matrix.label];

  let header = " ".repeat(ROW_LABEL_WIDTH);
  for (let column = 0; column < columns; column++) {
    header += setw(CELL_WIDTH, String(column));
  }
  lines.push(header);

  let sum = 0;
  matrix.cells.forEach((row, rowIndex) => {
    let line = setw(ROW_LABEL_WIDTH, String(rowIndex));
    row.forEach((value) => {
      line += setw(CELL_WIDTH, value === null ? "N/A" : value.toFixed(2));
      sum += value ?? 0;
    });
    lines.push(line);
  });

  lines.push("");
  lines.push(`SUM ${matrix.key} ${sum.toFixed(2)}`);
  lines.push(
    `COEFFICIENT_OF_VARIATION ${matrix.key} ${coefficientOfVariation.toFixed(6)}`,
  );
  return lines;
}

/**
 * Deterministic coefficient of variation for a testcase. Upstream computes it
 * from the spread across `--testSamples` repetitions (3 by default, which meets
 * the `kMinAverageLoopCountForCV` gate, so it is printed on a default run). A
 * healthy system shows a very small value.
 */
function coefficientOfVariation(ctx: NvbRunContext, key: string): number {
  return spread(`${ctx.nodeSeed}|cv|${key}`, 0.004, 0.0035);
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

function hostDeviceLabel(initiator: NvbInitiator, arrow: string): string {
  return `memcpy ${initiator} CPU(row) ${arrow} GPU(column) bandwidth (GB/s)`;
}

function peerLabel(initiator: NvbInitiator, arrow: string): string {
  return `memcpy ${initiator} GPU(row) ${arrow} GPU(column) bandwidth (GB/s)`;
}

function peerBidirLabel(initiator: NvbInitiator, suffix: string): string {
  return `memcpy ${initiator} GPU(row) <-> GPU(column) ${suffix} bandwidth (GB/s)`;
}

function deviceLocalLabel(initiator: NvbInitiator, qualifier = ""): string {
  const middle = qualifier
    ? `local GPU(column) ${qualifier}`
    : "local GPU(column)";
  return `memcpy ${initiator} ${middle} bandwidth (GB/s)`;
}

// ---------------------------------------------------------------------------
// Value generation
// ---------------------------------------------------------------------------

/**
 * Per-device variation on host link measurements. The sample output in the
 * upstream README spans 25.94-26.19 GB/s across eight GPUs, so roughly +/-0.5%.
 */
const HOST_LINK_JITTER = 0.005;

/**
 * Per-device variation on bidirectional host link measurements, which are much
 * noisier: the README's sample spans 18.37-19.59 GB/s, roughly +/-3.3%.
 */
const HOST_LINK_BIDIR_JITTER = 0.033;

/**
 * Per-pair variation on NVLink measurements. The README's
 * `device_to_device_memcpy_write_ce` sample spans 274.89-276.76 GB/s, so the
 * spread is well under a percent.
 */
const PEER_JITTER = 0.0035;

/** Per-device variation on device-local HBM measurements. */
const DEVICE_LOCAL_JITTER = 0.008;

function jittered(
  ctx: NvbRunContext,
  seedTag: string,
  base: number,
  fraction: number,
): number {
  return spread(`${ctx.nodeSeed}|${seedTag}`, base, base * fraction);
}

/** One row of per-GPU values, the shape upstream uses for host-device tests. */
function singleRow(
  ctx: NvbRunContext,
  key: string,
  base: number,
  fraction: number,
): Cell[][] {
  return [
    ctx.gpus.map((gpu) => jittered(ctx, `${key}|${gpu.id}`, base, fraction)),
  ];
}

/**
 * Peer-pair value, honouring NVLink health.
 *
 * Returns null for the diagonal, because upstream skips `peer == src` and
 * leaves the cell unset, and null for a pair whose P2P access cannot be
 * enabled, because upstream `continue`s past it the same way.
 */
function peerCell(
  ctx: NvbRunContext,
  key: string,
  row: number,
  column: number,
  base: number,
  unavailableValue: Cell = null,
): Cell {
  if (row === column) {
    return null;
  }
  const source = ctx.gpus[row];
  const peer = ctx.gpus[column];
  if (!source || !peer) {
    return null;
  }
  const health = getPeerLinkHealth(source, peer, ctx.fabric.linksPerGpu);
  if (!health.p2pAvailable) {
    return unavailableValue;
  }
  return jittered(
    ctx,
    `${key}|${row}-${column}`,
    base * health.bandwidthFactor,
    PEER_JITTER,
  );
}

function peerMatrix(
  ctx: NvbRunContext,
  key: string,
  base: number,
  unavailableValue: Cell = null,
): Cell[][] {
  return ctx.gpus.map((_, row) =>
    ctx.gpus.map((__, column) =>
      peerCell(ctx, key, row, column, base, unavailableValue),
    ),
  );
}

/**
 * Aggregate inbound or outbound bandwidth for each device across all of its
 * accessible peers, as a single row.
 *
 * On an NVSwitch system a single peer pair already spreads across every NVLink
 * of the GPU, so the aggregate is bounded by the same per-GPU ceiling rather
 * than by the number of peers. A device with no accessible peer is left unset.
 */
function aggregateRow(ctx: NvbRunContext, key: string, base: number): Cell[][] {
  const row = ctx.gpus.map((gpu, index) => {
    const reachable = ctx.gpus.some((peer, peerIndex) => {
      if (peerIndex === index) {
        return false;
      }
      return getPeerLinkHealth(gpu, peer, ctx.fabric.linksPerGpu).p2pAvailable;
    });
    if (!reachable) {
      return null;
    }
    const worstFactor = ctx.gpus.reduce((best, peer, peerIndex) => {
      if (peerIndex === index) {
        return best;
      }
      const health = getPeerLinkHealth(gpu, peer, ctx.fabric.linksPerGpu);
      return health.p2pAvailable
        ? Math.max(best, health.bandwidthFactor)
        : best;
    }, 0);
    return jittered(ctx, `${key}|${gpu.id}`, base * worstFactor, PEER_JITTER);
  });
  return [row];
}

// ---------------------------------------------------------------------------
// Testcase filters
// ---------------------------------------------------------------------------

/**
 * Reason this testcase cannot run on the current node, or null if it can.
 * Reason strings are the upstream literals from `testcase.cpp` / `testcase.h`.
 */
export function filterReason(
  ctx: NvbRunContext,
  testcase: NvbTestcase,
): string | null {
  if (testcase.initiator === "TMA" && ctx.computeCapabilityMajor < 9) {
    return (
      "TMA requires compute capability 9.0+ (Hopper or later), device 0 has " +
      `${ctx.computeCapabilityMajor}.x`
    );
  }

  if (requiresPeerAccess(testcase)) {
    if (ctx.gpus.length < 2) {
      return "requires at least 2 GPUs";
    }
    const anyPeer = ctx.gpus.some((gpu, index) =>
      ctx.gpus.some((peer, peerIndex) => {
        if (peerIndex === index) {
          return false;
        }
        return getPeerLinkHealth(gpu, peer, ctx.fabric.linksPerGpu)
          .p2pAvailable;
      }),
    );
    if (!anyPeer) {
      return "no accessible peer GPU pairs (P2P not supported between any devices)";
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Matrix construction per family
// ---------------------------------------------------------------------------

function buildMatrices(ctx: NvbRunContext, testcase: NvbTestcase): Matrix[] {
  const { fabric, hostLink } = ctx;
  const key = testcase.name;
  const initiator = testcase.initiator;
  const access = testcase.access ?? "read";

  switch (testcase.family) {
    case "host-to-device":
      return [
        {
          key,
          label: hostDeviceLabel(initiator, "->"),
          cells: singleRow(
            ctx,
            key,
            hostLink.measuredUnidirGBs,
            HOST_LINK_JITTER,
          ),
        },
      ];

    case "device-to-host":
      return [
        {
          key,
          label: hostDeviceLabel(initiator, "<-"),
          cells: singleRow(
            ctx,
            key,
            hostLink.measuredUnidirGBs,
            HOST_LINK_JITTER,
          ),
        },
      ];

    case "host-to-device-bidir":
      return [
        {
          key,
          label: hostDeviceLabel(initiator, "->"),
          cells: singleRow(
            ctx,
            key,
            hostLink.measuredBidirGBs,
            HOST_LINK_BIDIR_JITTER,
          ),
        },
      ];

    case "device-to-host-bidir":
      return [
        {
          key,
          label: hostDeviceLabel(initiator, "<-"),
          cells: singleRow(
            ctx,
            key,
            hostLink.measuredBidirGBs,
            HOST_LINK_BIDIR_JITTER,
          ),
        },
      ];

    case "all-to-host":
      return [
        {
          key,
          label: hostDeviceLabel(initiator, "<-"),
          cells: singleRow(
            ctx,
            key,
            hostLink.measuredUnidirGBs * EXTRAPOLATED.contendedHostLinkFraction,
            HOST_LINK_JITTER,
          ),
        },
      ];

    case "host-to-all":
      return [
        {
          key,
          label: hostDeviceLabel(initiator, "->"),
          cells: singleRow(
            ctx,
            key,
            hostLink.measuredUnidirGBs * EXTRAPOLATED.contendedHostLinkFraction,
            HOST_LINK_JITTER,
          ),
        },
      ];

    case "all-to-host-bidir":
      return [
        {
          key,
          label: hostDeviceLabel(initiator, "<-"),
          cells: singleRow(
            ctx,
            key,
            hostLink.measuredBidirGBs * EXTRAPOLATED.contendedHostLinkFraction,
            HOST_LINK_BIDIR_JITTER,
          ),
        },
      ];

    case "host-to-all-bidir":
      return [
        {
          key,
          label: hostDeviceLabel(initiator, "->"),
          cells: singleRow(
            ctx,
            key,
            hostLink.measuredBidirGBs * EXTRAPOLATED.contendedHostLinkFraction,
            HOST_LINK_BIDIR_JITTER,
          ),
        },
      ];

    case "device-to-device":
      return [
        {
          key,
          label: peerLabel(initiator, access === "read" ? "->" : "<-"),
          cells: peerMatrix(ctx, key, fabric.peerUnidirGBs),
        },
      ];

    case "device-to-device-bidir": {
      // Upstream emits three matrices for one bidirectional testcase: the two
      // measured directions, then their sum. A pair whose P2P access cannot be
      // enabled is reported as 0.00 rather than N/A here, because upstream's
      // bidirectional path returns an explicit zero for it.
      const [first, second] =
        access === "read" ? ["Read1", "Read2"] : ["Write1", "Write2"];
      const halfBase = fabric.peerBidirGBs / 2;
      const firstCells = peerMatrix(ctx, `${key}|${first}`, halfBase, 0);
      const secondCells = peerMatrix(ctx, `${key}|${second}`, halfBase, 0);
      // Total is the sum of the two directions, as upstream computes it, so the
      // three matrices stay consistent with each other.
      const totalCells = firstCells.map((row, rowIndex) =>
        row.map((value, columnIndex) => {
          const other = secondCells[rowIndex]?.[columnIndex] ?? null;
          return value === null || other === null ? null : value + other;
        }),
      );
      return [
        {
          key,
          label: peerBidirLabel(initiator, first),
          cells: firstCells,
        },
        {
          key,
          label: peerBidirLabel(initiator, second),
          cells: secondCells,
        },
        {
          key,
          label: peerBidirLabel(initiator, "Total"),
          cells: totalCells,
        },
      ];
    }

    case "all-to-one":
      return [
        {
          key,
          label: peerLabel(initiator, access === "write" ? "<-" : "->"),
          cells: aggregateRow(ctx, key, fabric.peerUnidirGBs),
        },
      ];

    case "one-to-all":
      return [
        {
          key,
          label: peerLabel(initiator, access === "write" ? "->" : "<-"),
          cells: aggregateRow(ctx, key, fabric.peerUnidirGBs),
        },
      ];

    case "device-local-copy":
      return [
        {
          key,
          label: deviceLocalLabel(initiator),
          cells: singleRow(
            ctx,
            key,
            fabric.hbmAchievedGBs,
            DEVICE_LOCAL_JITTER,
          ),
        },
      ];

    case "device-local-read":
      return [
        {
          key,
          label: deviceLocalLabel(initiator, "read-only"),
          cells: singleRow(
            ctx,
            key,
            fabric.hbmAchievedGBs,
            DEVICE_LOCAL_JITTER,
          ),
        },
      ];

    case "device-local-write":
      return [
        {
          key,
          label: deviceLocalLabel(initiator, "write-only"),
          cells: singleRow(
            ctx,
            key,
            fabric.hbmAchievedGBs,
            DEVICE_LOCAL_JITTER,
          ),
        },
      ];

    case "host-device-latency":
      return [
        {
          key,
          label: "memory latency SM CPU(row) <-> GPU(column) (ns)",
          cells: [
            ctx.gpus.map((gpu) =>
              spread(
                `${ctx.nodeSeed}|${key}|${gpu.id}`,
                EXTRAPOLATED.hostDeviceLatencyNs.center,
                EXTRAPOLATED.hostDeviceLatencyNs.halfRange,
              ),
            ),
          ],
        },
      ];

    case "device-to-device-latency":
      return [
        {
          key,
          label: `Device to Device Latency ${initiator} GPU(row) <-> GPU(column) (ns)`,
          cells: ctx.gpus.map((_, row) =>
            ctx.gpus.map((__, column) => {
              if (row === column) {
                return null;
              }
              const source = ctx.gpus[row];
              const peer = ctx.gpus[column];
              if (!source || !peer) {
                return null;
              }
              const health = getPeerLinkHealth(
                source,
                peer,
                ctx.fabric.linksPerGpu,
              );
              if (!health.p2pAvailable) {
                return null;
              }
              return spread(
                `${ctx.nodeSeed}|${key}|${row}-${column}`,
                EXTRAPOLATED.peerLatencyNs.center,
                EXTRAPOLATED.peerLatencyNs.halfRange,
              );
            }),
          ),
        },
      ];

    default:
      return [];
  }
}

// ---------------------------------------------------------------------------
// Public rendering entry points
// ---------------------------------------------------------------------------

/** Render the selected testcases, including the closing note. */
export function renderRun(
  ctx: NvbRunContext,
  testcases: NvbTestcase[],
): string {
  const lines: string[] = [];

  for (const testcase of testcases) {
    const reason = filterReason(ctx, testcase);
    if (reason) {
      lines.push(`${STATUS_WAIVED} ${testcase.name}: ${reason}`);
      continue;
    }

    lines.push(`${STATUS_RUNNING} ${testcase.name}.`);
    for (const matrix of buildMatrices(ctx, testcase)) {
      lines.push(
        ...renderMatrix(matrix, coefficientOfVariation(ctx, matrix.key)),
      );
      lines.push("");
    }
  }

  lines.push(...CLOSING_NOTE);
  return lines.join("\n");
}

/**
 * Render `--list`: upstream's "Index, Name:" header, then every registered
 * testcase with its registry index (the same index `-t` accepts) and its
 * tab-indented description.
 */
export function renderTestcaseList(): string {
  const lines = ["Index, Name:"];
  NVBANDWIDTH_TESTCASES.forEach((testcase, index) => {
    lines.push(`${index}, ${testcase.name}:`);
    lines.push(`\t${testcase.description}`);
  });
  return lines.join("\n");
}
