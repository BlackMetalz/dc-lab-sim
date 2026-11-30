/**
 * Interconnect bandwidth / latency model
 *
 * Shared numeric model behind the GPU interconnect benchmarks (`nvbandwidth`,
 * `p2pBandwidthLatencyTest`). It turns the static hardware specs plus the live
 * NVLink state of each GPU into the bandwidth and latency figures those tools
 * report, so injected NVLink faults show up in their output.
 *
 * ---------------------------------------------------------------------------
 * Where the constants come from
 * ---------------------------------------------------------------------------
 * Every anchor below is a published measurement, not an estimate. The two
 * primary references are:
 *
 *   [HGX] NVIDIA HGX A100 Software User Guide, section "CUDA Toolkit"
 *         p2pBandwidthLatencyTest on 8x A100-SXM4-40GB behind 6 NVSwitches,
 *         driver + Fabric Manager 450.80.02, CUDA 11.0, all 12 NVLinks trained.
 *         https://docs.nvidia.com/datacenter/tesla/hgx-software-guide/index.html
 *
 *   [NVB] NVIDIA/nvbandwidth README sample output, and the NVIDIA developer
 *         blog "NVIDIA nvbandwidth: Your Essential Tool for Measuring GPU
 *         Interconnect and Memory Performance".
 *         https://github.com/NVIDIA/nvbandwidth
 *
 * Secondary cross-check:
 *
 *   [MW]  Microway, "DGX A100 review: Throughput and Hardware Summary"
 *         p2pBandwidthLatencyTest on 8x A100-SXM4-40GB.
 *         https://www.microway.com/hardware/dgx-a100-review-throughput-and-hardware-summary/
 *
 * Measurements only exist publicly for Ampere and Hopper. Blackwell and Rubin
 * efficiency factors are extrapolated from the Hopper ratio and are marked
 * EXTRAPOLATED where that happens; the theoretical ceilings they scale are the
 * vendor-announced per-GPU figures already in `hardwareSpecs.ts`.
 */

import type { GPU } from "@/types/hardware";
import { getHardwareSpecs, type SystemType } from "@/data/hardwareSpecs";

// ---------------------------------------------------------------------------
// Deterministic jitter
// ---------------------------------------------------------------------------

/**
 * FNV-1a 32-bit hash. Used to derive per-pair variation that is stable across
 * runs: the same node and GPU pair always produces the same figure, so output
 * is reproducible in tests while still looking like measured data rather than
 * a repeated constant.
 */
function hash32(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  // FNV-1a alone leaves the high bits poorly mixed: two seeds differing only
  // in their last character land a near-constant distance apart, which makes
  // adjacent matrix cells drift in lockstep instead of scattering. Finish with
  // the lowbias32 avalanche so neighbouring GPU pairs look independent.
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Deterministic value in [0, 1) derived from `seed`. */
export function unitJitter(seed: string): number {
  return hash32(seed) / 0x100000000;
}

/** Deterministic value in [center - halfRange, center + halfRange). */
export function spread(
  seed: string,
  center: number,
  halfRange: number,
): number {
  return center + (unitJitter(seed) * 2 - 1) * halfRange;
}

// ---------------------------------------------------------------------------
// Host <-> device link
// ---------------------------------------------------------------------------

export type HostLinkKind = "pcie" | "nvlink-c2c";

export interface HostLinkModel {
  kind: HostLinkKind;
  label: string;
  /** Theoretical peak for the link, GB/s per direction. */
  theoreticalGBs: number;
  /** Measured one-way memcpy bandwidth, GB/s. */
  measuredUnidirGBs: number;
  /**
   * Measured bandwidth of one direction while the opposite direction runs
   * concurrently, GB/s. This is lower than the one-way figure, which is why
   * nvbandwidth reports bidirectional host-device tests separately.
   */
  measuredBidirGBs: number;
}

/**
 * PCIe Gen4 x16 theoretical: 16 lanes * 16 GT/s * 128/130 / 8 = 31.5 GB/s.
 * PCIe Gen5 x16 theoretical: 16 lanes * 32 GT/s * 128/130 / 8 = 63.0 GB/s.
 *
 * Gen4 measured figures are [NVB]'s `host_to_device_memcpy_ce` (26.03 GB/s)
 * and `host_to_device_bidirectional_memcpy_ce` (18.56 GB/s) sample output.
 * Gen5 measured one-way is [NVB]'s blog example (55.63 GB/s); the Gen5
 * bidirectional figure applies the Gen4 bidirectional/one-way ratio
 * (18.56 / 26.03 = 0.713) to it, since no Gen5 bidirectional sample is
 * published.
 *
 * Grace-Blackwell and Vera-Rubin reach host memory over NVLink-C2C rather than
 * PCIe: 900 GB/s bidirectional, so 450 GB/s per direction. The measured figures
 * are EXTRAPOLATED by applying the Gen5 efficiency (0.883) and the same
 * bidirectional ratio.
 */
const HOST_LINKS: Record<SystemType, HostLinkModel> = {
  "DGX-A100": {
    kind: "pcie",
    label: "PCIe Gen4 x16",
    theoreticalGBs: 31.5,
    measuredUnidirGBs: 26.03,
    measuredBidirGBs: 18.56,
  },
  "DGX-H100": {
    kind: "pcie",
    label: "PCIe Gen5 x16",
    theoreticalGBs: 63.0,
    measuredUnidirGBs: 55.63,
    measuredBidirGBs: 39.66,
  },
  "DGX-H200": {
    kind: "pcie",
    label: "PCIe Gen5 x16",
    theoreticalGBs: 63.0,
    measuredUnidirGBs: 55.63,
    measuredBidirGBs: 39.66,
  },
  "DGX-B200": {
    kind: "pcie",
    label: "PCIe Gen5 x16",
    theoreticalGBs: 63.0,
    measuredUnidirGBs: 55.63,
    measuredBidirGBs: 39.66,
  },
  "DGX-GB200": {
    kind: "nvlink-c2c",
    label: "NVLink-C2C",
    theoreticalGBs: 450,
    measuredUnidirGBs: 397.35,
    measuredBidirGBs: 283.31,
  },
  "DGX-VR200": {
    kind: "nvlink-c2c",
    label: "NVLink-C2C",
    theoreticalGBs: 450,
    measuredUnidirGBs: 397.35,
    measuredBidirGBs: 283.31,
  },
};

export function getHostLinkModel(systemType: string): HostLinkModel {
  return HOST_LINKS[systemType as SystemType] ?? HOST_LINKS["DGX-A100"];
}

// ---------------------------------------------------------------------------
// NVLink fabric
// ---------------------------------------------------------------------------

/**
 * Fraction of a GPU's aggregate one-way NVLink bandwidth that a single
 * peer-to-peer copy actually achieves, keyed by NVLink generation.
 *
 * NVLink 3.0 (A100): [HGX] measures 263-276 GB/s against a 300 GB/s one-way
 * aggregate, so ~0.91. [MW] measures 247-262 GB/s on the same hardware.
 * NVLink 4.0 (H100): [NVB] measures 397 GB/s against 450 GB/s, so ~0.885.
 * NVLink 5.0 / 6.0: EXTRAPOLATED from the NVLink 4.0 ratio. No public
 * p2pBandwidthLatencyTest or nvbandwidth sample output exists for these.
 */
const PEER_EFFICIENCY: Record<string, number> = {
  "3.0": 0.91,
  "4.0": 0.885,
  "5.0": 0.88,
  "6.0": 0.88,
};

/**
 * Bidirectional peer bandwidth as a multiple of the one-way figure.
 *
 * [HGX] reports 409-521 GB/s bidirectional against 263-276 GB/s one-way, and
 * [MW] reports 473-508 GB/s. Taking 470 GB/s against a 273 GB/s one-way centre
 * gives 1.72. The ratio is below 2.0 because the two directions contend for
 * the same NVSwitch ports.
 */
const PEER_BIDIR_RATIO = 1.72;

/**
 * Fraction of theoretical HBM bandwidth reported for a device-local copy (the
 * diagonal of the p2pBandwidthLatencyTest matrices).
 *
 * Anchored on two A100 data points that bracket the factor: A100-SXM4-80GB
 * (2039 GB/s theoretical) is widely reported at ~1550 GB/s, and [MW] measures
 * ~1150 GB/s on A100-SXM4-40GB (1555 GB/s theoretical). Both land on ~0.76.
 */
const DEVICE_LOCAL_EFFICIENCY = 0.76;

/**
 * Fraction of the measured host link bandwidth that a device-to-device copy
 * achieves when it has to be staged through host memory because P2P is
 * unavailable.
 *
 * [HGX] measures 14.6-18.9 GB/s one-way with P2P disabled on a system whose
 * measured host-to-device bandwidth is ~26 GB/s, so ~0.63.
 */
const STAGED_COPY_RATIO = 0.63;

/**
 * Bidirectional staged-copy bandwidth as a multiple of the one-way figure.
 * [HGX] reports 15.5-20.4 GB/s bidirectional against 14.6-18.9 one-way (~1.08).
 * Unlike NVLink, there is no second path to exploit, so the gain is marginal.
 */
const STAGED_BIDIR_RATIO = 1.08;

export interface NvlinkFabricModel {
  version: string;
  linksPerGpu: number;
  /** Aggregate one-way NVLink bandwidth for one GPU, GB/s. */
  aggregateUnidirGBs: number;
  /** Measured one-way bandwidth for a single healthy peer pair, GB/s. */
  peerUnidirGBs: number;
  /** Measured bidirectional bandwidth for a single healthy peer pair, GB/s. */
  peerBidirGBs: number;
  /** Measured device-local copy bandwidth, GB/s (p2pBandwidthLatencyTest diagonal). */
  deviceLocalGBs: number;
  /**
   * Achievable HBM bandwidth, GB/s, as reported by nvbandwidth's device-local
   * testcases. Higher than `deviceLocalGBs` because those tests count
   * read + write traffic. EXTRAPOLATED, see `EXTRAPOLATED`.
   */
  hbmAchievedGBs: number;
  /** One-way device-to-device bandwidth when staged through host memory, GB/s. */
  stagedUnidirGBs: number;
  /** Bidirectional device-to-device bandwidth when staged through host, GB/s. */
  stagedBidirGBs: number;
}

export function getNvlinkFabricModel(systemType: string): NvlinkFabricModel {
  const specs = getHardwareSpecs(systemType || "DGX-A100");
  const hostLink = getHostLinkModel(systemType);

  // `totalBandwidthGBs` in hardwareSpecs is the vendor-announced per-GPU
  // bidirectional figure, so one-way aggregate is half of it. Deliberately not
  // derived from linksPerGpu * perLinkBandwidthGBs: those two fields disagree
  // with totalBandwidthGBs for DGX-VR200.
  const aggregateUnidirGBs = specs.nvlink.totalBandwidthGBs / 2;
  const efficiency = PEER_EFFICIENCY[specs.nvlink.version] ?? 0.88;
  const peerUnidirGBs = aggregateUnidirGBs * efficiency;
  const stagedUnidirGBs = hostLink.measuredUnidirGBs * STAGED_COPY_RATIO;

  return {
    version: specs.nvlink.version,
    linksPerGpu: specs.nvlink.linksPerGpu,
    aggregateUnidirGBs,
    peerUnidirGBs,
    peerBidirGBs: peerUnidirGBs * PEER_BIDIR_RATIO,
    deviceLocalGBs:
      specs.gpu.memoryBandwidthTBs * 1000 * DEVICE_LOCAL_EFFICIENCY,
    hbmAchievedGBs:
      specs.gpu.memoryBandwidthTBs * 1000 * EXTRAPOLATED.hbmAchievedEfficiency,
    stagedUnidirGBs,
    stagedBidirGBs: stagedUnidirGBs * STAGED_BIDIR_RATIO,
  };
}

// ---------------------------------------------------------------------------
// Link health
// ---------------------------------------------------------------------------

export interface GpuLinkHealth {
  /** NVLinks in the `Active` state on this GPU. */
  activeLinks: number;
  /** Total NVLinks the GPU is expected to have. */
  expectedLinks: number;
  /** Error counters accumulated on the links that are still up. */
  activeLinkErrors: number;
}

/**
 * Penalty applied per error counted on a link that is still up.
 *
 * HEURISTIC, not a measured curve: CRC errors force NVLink replays, which does
 * cost real bandwidth, but NVIDIA publishes no replay-rate-to-bandwidth
 * relationship. Tuned so that a link with a few hundred errors reads as
 * visibly degraded rather than dead, and capped by MAX_ERROR_PENALTY so an
 * error storm never looks like a clean link failure.
 */
const ERROR_PENALTY_PER_COUNT = 1 / 5000;
const MAX_ERROR_PENALTY = 0.2;

export function getGpuLinkHealth(
  gpu: GPU,
  expectedLinks: number,
): GpuLinkHealth {
  const links = gpu.nvlinks ?? [];

  // An empty link array means the NVLink state was never populated, not that
  // every link is down. Reporting a dead fabric for missing state would make
  // the benchmarks claim a hardware failure that was never injected, so treat
  // it as a healthy fabric of the expected width.
  if (links.length === 0) {
    return {
      activeLinks: expectedLinks,
      expectedLinks,
      activeLinkErrors: 0,
    };
  }

  const active = links.filter((link) => link.status === "Active");
  return {
    activeLinks: active.length,
    expectedLinks: links.length,
    activeLinkErrors: active.reduce(
      (sum, link) => sum + link.txErrors + link.rxErrors + link.replayErrors,
      0,
    ),
  };
}

export interface PeerLinkHealth {
  /** Usable links for this pair: the weaker of the two endpoints. */
  activeLinks: number;
  /** False when either endpoint has no NVLink left, so P2P cannot be enabled. */
  p2pAvailable: boolean;
  /**
   * Multiplier on the healthy peer bandwidth, combining lost links and error
   * counters on the links that remain. 1.0 for a fully healthy pair.
   */
  bandwidthFactor: number;
}

/**
 * Health of the NVLink path between two GPUs.
 *
 * A peer pair is only as good as its weaker endpoint, so lost links are taken
 * as the minimum of the two, and the error penalty from the worse endpoint.
 */
export function getPeerLinkHealth(
  a: GPU,
  b: GPU,
  expectedLinks: number,
): PeerLinkHealth {
  const healthA = getGpuLinkHealth(a, expectedLinks);
  const healthB = getGpuLinkHealth(b, expectedLinks);

  const activeLinks = Math.min(healthA.activeLinks, healthB.activeLinks);
  const expected = Math.max(healthA.expectedLinks, healthB.expectedLinks, 1);

  if (activeLinks === 0) {
    return { activeLinks: 0, p2pAvailable: false, bandwidthFactor: 0 };
  }

  const errorPenalty = Math.min(
    MAX_ERROR_PENALTY,
    Math.max(healthA.activeLinkErrors, healthB.activeLinkErrors) *
      ERROR_PENALTY_PER_COUNT,
  );

  return {
    activeLinks,
    p2pAvailable: true,
    bandwidthFactor: (activeLinks / expected) * (1 - errorPenalty),
  };
}

// ---------------------------------------------------------------------------
// Extrapolated constants
// ---------------------------------------------------------------------------

/**
 * EXTRAPOLATED. Every constant in this block covers a measurement that is not
 * published in [HGX], [NVB] or [MW]. They are grouped here deliberately so it
 * stays obvious which figures in the simulated output are measurement-anchored
 * and which are reasoned estimates.
 */
export const EXTRAPOLATED = {
  /**
   * Achievable fraction of theoretical HBM bandwidth reported by nvbandwidth's
   * device-local testcases. Higher than the p2pBandwidthLatencyTest diagonal
   * factor because nvbandwidth explicitly counts device-memory traffic as
   * 2*size (read + write), so the figure approaches the memory interface
   * bandwidth rather than the copy throughput. 0.86 sits in the usual
   * achievable-versus-peak band for datacenter HBM.
   */
  hbmAchievedEfficiency: 0.86,

  /**
   * Fraction of the single-device host link bandwidth that one device keeps
   * when every other device is driving the host link at the same time
   * (nvbandwidth's all_to_host / host_to_all families). The loss comes from
   * contention for host memory bandwidth rather than for the per-GPU link.
   */
  contendedHostLinkFraction: 0.72,

  /**
   * Host-memory pointer-chase latency seen from a GPU kernel, nanoseconds
   * (nvbandwidth `host_device_latency_sm`). Distinct from the CPU-section
   * figures in the p2pBandwidthLatencyTest matrices, which are CPU-initiated.
   */
  hostDeviceLatencyNs: { center: 1900, halfRange: 150 },

  /**
   * Peer pointer-chase latency, nanoseconds (nvbandwidth
   * `device_to_device_latency_sm` / `_tma`). Lower than the
   * p2pBandwidthLatencyTest peer figure because that sample measures a full
   * copy round trip rather than a single dereference.
   */
  peerLatencyNs: { center: 2300, halfRange: 250 },
} as const;

// ---------------------------------------------------------------------------
// Latency
// ---------------------------------------------------------------------------

/**
 * Pointer-chase latency centres and spreads in microseconds, read off the
 * p2pBandwidthLatencyTest matrices in [HGX]:
 *
 *   P2P=Disabled  GPU: self 2.5-3.3    peer 24.5-25.8
 *   P2P=Disabled  CPU: self 4.1-4.8    peer 12.0-13.8
 *   P2P=Enabled   GPU: self 2.5-3.3    peer  2.9-3.6
 *   P2P=Enabled   CPU: self 4.2-4.5    peer  3.6-4.2
 *
 * Held constant across architectures: an NVLink hop has stayed in the low
 * microseconds across generations, and no per-generation measurements are
 * published that would justify varying it.
 */
export const LATENCY_US = {
  gpuSelf: { center: 2.9, halfRange: 0.4 },
  gpuPeerP2p: { center: 3.25, halfRange: 0.35 },
  gpuPeerStaged: { center: 25.15, halfRange: 0.65 },
  cpuSelf: { center: 4.45, halfRange: 0.35 },
  cpuPeerP2p: { center: 3.9, halfRange: 0.3 },
  cpuPeerStaged: { center: 12.9, halfRange: 0.9 },
} as const;

export function latencyUs(kind: keyof typeof LATENCY_US, seed: string): number {
  const { center, halfRange } = LATENCY_US[kind];
  return spread(seed, center, halfRange);
}
