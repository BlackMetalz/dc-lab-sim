/**
 * p2pBandwidthLatencyTest output rendering
 *
 * Reproduces the console output of the CUDA sample `p2pBandwidthLatencyTest`.
 * Every line below is a direct translation of a `printf` in the upstream
 * source, so the column geometry follows the format strings rather than being
 * approximated:
 *
 *   Device line            "Device: %d, %s, pciBusID: %x, pciDeviceID: %x, pciDomainID:%x\n"
 *   Connectivity header    "     D\\D" then "%6d" per column
 *   Connectivity row       "%6d\t" then "%6d" per cell
 *   Bandwidth/latency head "   D\\D" / "   GPU" / "   CPU" then "%6d " per column
 *   Bandwidth/latency cell "%6d " for the row label then "%6.02f " per cell
 *
 * Note the trailing space on bandwidth and latency rows: `%6.02f ` emits one,
 * and the real tool's output carries it.
 *
 * Figures come from `interconnectModel`, which derives them from the node's
 * hardware specs and live NVLink state. A GPU whose NVLinks are all down loses
 * peer access, which turns its row and column in the connectivity matrix to 0,
 * drops its P2P=Enabled bandwidth to the host-staged fallback and raises its
 * latency, exactly as the sample's own ***NOTE describes.
 *
 * @see https://github.com/NVIDIA/cuda-samples - Samples/5_Domain_Specific/p2pBandwidthLatencyTest
 */

import type { DGXNode, GPU } from "@/types/hardware";
import {
  getNvlinkFabricModel,
  getPeerLinkHealth,
  latencyUs,
  spread,
  type NvlinkFabricModel,
} from "@/utils/interconnectModel";

const SAMPLE_NAME = "P2P (Peer-to-Peer) GPU Bandwidth Latency Test";

/** The `***NOTE` block `checkP2Paccess()` prints after the CAN/CANNOT lines. */
const ACCESS_NOTE = [
  "",
  "***NOTE: In case a device doesn't have P2P access to other one, it falls back to normal memcopy procedure.",
  "So you can see lesser Bandwidth (GB/s) and unstable Latency (us) in those cases.",
  "",
];

/** The closing disclaimer `main()` prints before exiting. */
const CLOSING_NOTE = [
  "",
  "NOTE: The CUDA Samples are not meant for performance measurements. Results may vary when GPU Boost is enabled.",
];

/**
 * Usage text.
 *
 * NOT VERBATIM: upstream prints this from `printHelp()`, whose text was not
 * available to check against. The two flags listed are the real ones (`--help`
 * and `--p2p_read`, both read off the argument handling in the source).
 */
export const P2P_USAGE = [
  "Usage: p2pBandwidthLatencyTest [OPTION]...",
  "Tests bandwidth and latency between pairs of GPUs, with and without P2P.",
  "",
  "Options:",
  "  --help                Display this help menu",
  "  --p2p_read            Also test P2P reads, in addition to P2P writes",
];

// ---------------------------------------------------------------------------
// printf helpers
// ---------------------------------------------------------------------------

/** `%<width>d` / `%<width>s`: right-align, never truncate. */
function pad(width: number, text: string): string {
  return text.length >= width ? text : " ".repeat(width - text.length) + text;
}

/** `%6.02f` */
function f6(value: number): string {
  return pad(6, value.toFixed(2));
}

/** `%6d` */
function d6(value: number): string {
  return pad(6, String(value));
}

// ---------------------------------------------------------------------------
// Bandwidth / latency model for this tool
// ---------------------------------------------------------------------------

/**
 * Per-pair variation applied to NVLink peer bandwidth. [HGX] reports
 * 263-276 GB/s unidirectional across the 56 pairs of an 8-GPU A100 system,
 * which is roughly +/-2.5% around the centre.
 */
const PEER_UNIDIR_JITTER = 0.025;

/**
 * Per-pair variation applied to bidirectional NVLink peer bandwidth. Much
 * wider than the unidirectional spread: [HGX] reports 409-521 GB/s, which
 * clusters by NVSwitch group, so individual pairs land well away from the mean.
 */
const PEER_BIDIR_JITTER = 0.11;

/** Per-device variation on the device-local diagonal. [HGX]: 1275-1291 GB/s. */
const DEVICE_LOCAL_JITTER = 0.007;

/** Per-pair variation on the host-staged fallback. [HGX]: 14.6-18.9 GB/s. */
const STAGED_JITTER = 0.13;

/**
 * Bidirectional device-local copies measure marginally higher than
 * unidirectional ones. [HGX] reports a 1290-1306 GB/s bidirectional diagonal
 * against 1275-1291 unidirectional, so about +1.2%.
 */
const BIDIR_DIAGONAL_GAIN = 1.012;

export interface P2pRunContext {
  gpus: GPU[];
  nodeSeed: string;
  fabric: NvlinkFabricModel;
}

export function createP2pRunContext(node: DGXNode): P2pRunContext {
  const systemType = node.systemType || "DGX-A100";
  return {
    gpus: node.gpus,
    nodeSeed: node.hostname || node.id || systemType,
    fabric: getNvlinkFabricModel(systemType),
  };
}

/** True when GPU `i` can reach GPU `j` over NVLink. */
function canAccessPeer(ctx: P2pRunContext, i: number, j: number): boolean {
  const a = ctx.gpus[i];
  const b = ctx.gpus[j];
  if (!a || !b) {
    return false;
  }
  return getPeerLinkHealth(a, b, ctx.fabric.linksPerGpu).p2pAvailable;
}

function peerFactor(ctx: P2pRunContext, i: number, j: number): number {
  const a = ctx.gpus[i];
  const b = ctx.gpus[j];
  if (!a || !b) {
    return 0;
  }
  return getPeerLinkHealth(a, b, ctx.fabric.linksPerGpu).bandwidthFactor;
}

function seeded(
  ctx: P2pRunContext,
  tag: string,
  base: number,
  fraction: number,
): number {
  return spread(`${ctx.nodeSeed}|p2p|${tag}`, base, base * fraction);
}

type Direction = "unidirectional" | "bidirectional";

function bandwidthCell(
  ctx: P2pRunContext,
  i: number,
  j: number,
  direction: Direction,
  p2pEnabled: boolean,
): number {
  const { fabric } = ctx;
  const bidirectional = direction === "bidirectional";
  const tag = `${direction}|${p2pEnabled ? "on" : "off"}|${i}-${j}`;

  if (i === j) {
    const base =
      fabric.deviceLocalGBs * (bidirectional ? BIDIR_DIAGONAL_GAIN : 1);
    return seeded(ctx, tag, base, DEVICE_LOCAL_JITTER);
  }

  // With P2P disabled, or when the pair has no NVLink left, the copy is staged
  // through host memory - the fallback the sample's ***NOTE warns about.
  if (!p2pEnabled || !canAccessPeer(ctx, i, j)) {
    const base = bidirectional ? fabric.stagedBidirGBs : fabric.stagedUnidirGBs;
    return seeded(ctx, tag, base, STAGED_JITTER);
  }

  const base = bidirectional ? fabric.peerBidirGBs : fabric.peerUnidirGBs;
  const jitter = bidirectional ? PEER_BIDIR_JITTER : PEER_UNIDIR_JITTER;
  return seeded(ctx, tag, base * peerFactor(ctx, i, j), jitter);
}

function latencyCell(
  ctx: P2pRunContext,
  i: number,
  j: number,
  initiator: "gpu" | "cpu",
  p2pEnabled: boolean,
): number {
  const tag = `${initiator}|${p2pEnabled ? "on" : "off"}|${i}-${j}`;
  const seed = `${ctx.nodeSeed}|p2plat|${tag}`;

  if (i === j) {
    return latencyUs(initiator === "gpu" ? "gpuSelf" : "cpuSelf", seed);
  }
  if (p2pEnabled && canAccessPeer(ctx, i, j)) {
    return latencyUs(initiator === "gpu" ? "gpuPeerP2p" : "cpuPeerP2p", seed);
  }
  return latencyUs(
    initiator === "gpu" ? "gpuPeerStaged" : "cpuPeerStaged",
    seed,
  );
}

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

/** `Device: %d, %s, pciBusID: %x, pciDeviceID: %x, pciDomainID:%x` */
function deviceLine(gpu: GPU, index: number): string {
  // pciAddress is formatted "<domain>:<bus>:<device>.<function>", all hex.
  const [domain = "0", bus = "0", rest = "0"] = gpu.pciAddress.split(":");
  const device = rest.split(".")[0] ?? "0";
  const hex = (text: string): string =>
    (Number.parseInt(text, 16) || 0).toString(16);
  return (
    `Device: ${index}, ${gpu.name}, pciBusID: ${hex(bus)}, ` +
    `pciDeviceID: ${hex(device)}, pciDomainID:${hex(domain)}`
  );
}

function connectivityMatrix(ctx: P2pRunContext): string[] {
  const count = ctx.gpus.length;
  const lines = ["P2P Connectivity Matrix"];

  let header = "     D\\D";
  for (let j = 0; j < count; j++) {
    header += d6(j);
  }
  lines.push(header);

  for (let i = 0; i < count; i++) {
    let line = `${d6(i)}\t`;
    for (let j = 0; j < count; j++) {
      // The sample reports 1 on the diagonal unconditionally.
      line += d6(i === j || canAccessPeer(ctx, i, j) ? 1 : 0);
    }
    lines.push(line);
  }
  return lines;
}

function bandwidthMatrix(
  ctx: P2pRunContext,
  title: string,
  direction: Direction,
  p2pEnabled: boolean,
): string[] {
  const count = ctx.gpus.length;
  const lines = [title];

  let header = "   D\\D";
  for (let j = 0; j < count; j++) {
    header += `${d6(j)} `;
  }
  lines.push(header);

  for (let i = 0; i < count; i++) {
    let line = `${d6(i)} `;
    for (let j = 0; j < count; j++) {
      line += `${f6(bandwidthCell(ctx, i, j, direction, p2pEnabled))} `;
    }
    lines.push(line);
  }
  return lines;
}

function latencyMatrix(
  ctx: P2pRunContext,
  title: string,
  p2pEnabled: boolean,
): string[] {
  const count = ctx.gpus.length;
  const lines = [title];

  for (const initiator of ["gpu", "cpu"] as const) {
    // Upstream prints "   GPU" directly, and "\n   CPU" - hence the blank line
    // before the CPU block only.
    if (initiator === "cpu") {
      lines.push("");
    }
    let header = initiator === "gpu" ? "   GPU" : "   CPU";
    for (let j = 0; j < count; j++) {
      header += `${d6(j)} `;
    }
    lines.push(header);

    for (let i = 0; i < count; i++) {
      let line = `${d6(i)} `;
      for (let j = 0; j < count; j++) {
        line += `${f6(latencyCell(ctx, i, j, initiator, p2pEnabled))} `;
      }
      lines.push(line);
    }
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

export interface P2pRenderOptions {
  /** `--p2p_read`: also emit the P2P Reads bandwidth and latency matrices. */
  p2pRead: boolean;
}

export function renderP2pRun(
  ctx: P2pRunContext,
  options: P2pRenderOptions,
): string {
  const count = ctx.gpus.length;
  const lines: string[] = [`[${SAMPLE_NAME}]`];

  ctx.gpus.forEach((gpu, index) => {
    lines.push(deviceLine(gpu, index));
  });

  for (let i = 0; i < count; i++) {
    for (let j = 0; j < count; j++) {
      if (i === j) {
        continue;
      }
      const verb = canAccessPeer(ctx, i, j) ? "CAN" : "CANNOT";
      lines.push(`Device=${i} ${verb} Access Peer Device=${j}`);
    }
  }

  lines.push(...ACCESS_NOTE);
  lines.push(...connectivityMatrix(ctx));

  lines.push(
    ...bandwidthMatrix(
      ctx,
      "Unidirectional P2P=Disabled Bandwidth Matrix (GB/s)",
      "unidirectional",
      false,
    ),
  );
  lines.push(
    ...bandwidthMatrix(
      ctx,
      "Unidirectional P2P=Enabled Bandwidth (P2P Writes) Matrix (GB/s)",
      "unidirectional",
      true,
    ),
  );
  if (options.p2pRead) {
    lines.push(
      ...bandwidthMatrix(
        ctx,
        "Unidirectional P2P=Enabled Bandwidth (P2P Reads) Matrix (GB/s)",
        "unidirectional",
        true,
      ),
    );
  }
  lines.push(
    ...bandwidthMatrix(
      ctx,
      "Bidirectional P2P=Disabled Bandwidth Matrix (GB/s)",
      "bidirectional",
      false,
    ),
  );
  lines.push(
    ...bandwidthMatrix(
      ctx,
      "Bidirectional P2P=Enabled Bandwidth Matrix (GB/s)",
      "bidirectional",
      true,
    ),
  );

  lines.push(...latencyMatrix(ctx, "P2P=Disabled Latency Matrix (us)", false));
  lines.push(
    ...latencyMatrix(ctx, "P2P=Enabled Latency (P2P Writes) Matrix (us)", true),
  );
  if (options.p2pRead) {
    lines.push(
      ...latencyMatrix(
        ctx,
        "P2P=Enabled Latency (P2P Reads) Matrix (us)",
        true,
      ),
    );
  }

  lines.push(...CLOSING_NOTE);
  return lines.join("\n");
}
