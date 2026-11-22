import type { GPU, NVLinkConnection } from "@/types/hardware";
import { getHardwareSpecs } from "@/data/hardwareSpecs";

/**
 * Report builders for `nvidia-smi nvlink`.
 *
 * Each builder renders one query mode of the real tool over a selection of
 * GPUs and links. They are pure functions of cluster state plus the
 * session-scoped settings below, so output is deterministic and testable.
 */

/** Bandwidth modes accepted by `nvidia-smi nvlink -sBwMode`. */
export const NVLINK_BW_MODES = [
  "FULL",
  "OFF",
  "MIN",
  "HALF",
  "3QUARTER",
] as const;

export type NvlinkBwMode = (typeof NVLINK_BW_MODES)[number];

/**
 * Per-GPU NVLink tunables.
 *
 * These are knobs on the link layer rather than cluster state, so they live in
 * the simulator instance for the lifetime of a terminal session instead of in
 * the simulation store.
 */
export interface NvlinkSettings {
  bwMode: NvlinkBwMode;
  /** Low power entry threshold, in units of 100 microseconds */
  lowPowerThreshold: number;
  /** Active lanes per link */
  linkWidth: number;
}

/** GPUs and (optionally) the single link a query is restricted to. */
export interface NvlinkSelection {
  gpus: GPU[];
  linkId?: number;
  systemType?: string;
}

/**
 * Lanes per NVLink. NVLink 3.0 (A100) uses four differential pairs per
 * direction; NVLink 4.0 and later halve the lane count at a higher signalling
 * rate.
 */
export function lanesPerLink(systemType?: string): number {
  const generation = parseInt(
    getHardwareSpecs(systemType || "DGX-A100").nvlink.version,
    10,
  );
  return generation >= 4 ? 2 : 4;
}

export function defaultNvlinkSettings(systemType?: string): NvlinkSettings {
  return {
    bwMode: "FULL",
    lowPowerThreshold: 16,
    linkWidth: lanesPerLink(systemType),
  };
}

/** Links of a GPU narrowed by an optional `-l <link>` filter. */
function selectedLinks(gpu: GPU, linkId?: number): NVLinkConnection[] {
  if (linkId === undefined) return gpu.nvlinks;
  return gpu.nvlinks.filter((link) => link.linkId === linkId);
}

/** `GPU 0: NVIDIA A100-SXM4-80GB` followed by one line per link. */
function report(
  selection: NvlinkSelection,
  lines: (gpu: GPU, link: NVLinkConnection) => string[],
): string {
  let output = "";

  for (const gpu of selection.gpus) {
    output += `GPU ${gpu.id}: ${gpu.name}\n`;
    for (const link of selectedLinks(gpu, selection.linkId)) {
      for (const line of lines(gpu, link)) {
        output += `\t${line}\n`;
      }
    }
  }

  return output;
}

/** The NVSwitch a link lands on, and the switch-side port it uses. */
function remoteEndpoint(
  gpu: GPU,
  link: NVLinkConnection,
  systemType?: string,
): { switchId: number; switchPort: number; pciBusId: string } {
  const switchCount =
    getHardwareSpecs(systemType || "DGX-A100").nvlink.nvSwitchCount || 1;
  const switchId = link.linkId % switchCount;
  const switchPort = gpu.id * 2 + Math.floor(link.linkId / switchCount);
  const pciSlot = (0x07 + switchId).toString(16).padStart(2, "0");

  return {
    switchId,
    switchPort,
    pciBusId: `0000:${pciSlot}:00.0`,
  };
}

/**
 * Traffic counters in KiB. Derived from the GPU and link index so repeated
 * queries stay consistent; a down link has moved nothing.
 */
function throughputKiB(
  gpu: GPU,
  link: NVLinkConnection,
  direction: "tx" | "rx",
  raw: boolean,
): number {
  if (link.status !== "Active") return 0;

  const payload =
    (gpu.id + 1) * 131072 +
    link.linkId * 4096 +
    (direction === "rx" ? 2048 : 0);

  // Raw counters include link-layer framing on top of the payload
  return raw ? Math.round(payload * 1.08) : payload;
}

/**
 * Bandwidth still carried by the links that are up, as a share of the GPU's
 * full NVLink bandwidth.
 */
function aggregateBandwidthGBs(
  activeLinks: number,
  totalLinks: number,
  fullBandwidthGBs: number,
): number {
  if (totalLinks === 0) return 0;
  return Math.round((fullBandwidthGBs * activeLinks) / totalLinks);
}

/** `-s, --status` */
export function formatNvlinkStatus(selection: NvlinkSelection): string {
  return report(selection, (_gpu, link) => [
    `Link ${link.linkId}: ${link.status} (${link.speed} GB/s)`,
  ]);
}

/** `-c, --capabilities` */
export function formatNvlinkCapabilities(selection: NvlinkSelection): string {
  return report(selection, (_gpu, link) => {
    const usable = link.status === "Active";
    return [
      `Link ${link.linkId}, P2P is supported: ${usable}`,
      `Link ${link.linkId}, Access to system memory supported: ${usable}`,
      `Link ${link.linkId}, P2P atomics supported: ${usable}`,
      `Link ${link.linkId}, System memory atomics supported: ${usable}`,
      `Link ${link.linkId}, SLI is supported: false`,
      `Link ${link.linkId}, Link is supported: ${usable}`,
    ];
  });
}

/** `-p, --pcibusid` */
export function formatNvlinkPciBusId(selection: NvlinkSelection): string {
  return report(selection, (gpu, link) => {
    const remote = remoteEndpoint(gpu, link, selection.systemType);
    return [
      `Link ${link.linkId}: Remote Device PCI Bus ID: ${remote.pciBusId}`,
    ];
  });
}

/** `-R, --remotelinkinfo` */
export function formatNvlinkRemoteLinkInfo(selection: NvlinkSelection): string {
  return report(selection, (gpu, link) => {
    const remote = remoteEndpoint(gpu, link, selection.systemType);
    if (link.status !== "Active") {
      return [`Link ${link.linkId}: Remote Device: <unavailable>`];
    }
    return [
      `Link ${link.linkId}: Remote Device: NVSwitch ${remote.switchId} (${remote.pciBusId}), Remote Link: ${remote.switchPort}`,
    ];
  });
}

/** `-e, --errorcounters` */
export function formatNvlinkErrorCounters(selection: NvlinkSelection): string {
  let output = "";

  for (const gpu of selection.gpus) {
    output += `GPU ${gpu.id}: ${gpu.name}\n`;
    output += `NVLink Error Counters:\n`;
    for (const link of selectedLinks(gpu, selection.linkId)) {
      output += `  Link ${link.linkId}: CRC Errors: ${link.txErrors + link.rxErrors}, Replay Errors: ${link.replayErrors}\n`;
    }
  }

  return output;
}

/** `-ec, --crcerrorcounters` */
export function formatNvlinkCrcErrorCounters(
  selection: NvlinkSelection,
): string {
  const lanes = lanesPerLink(selection.systemType);

  return report(selection, (_gpu, link) => {
    const total = link.txErrors + link.rxErrors;

    // Spread the link total across its lanes, remainder on lane 0
    return Array.from({ length: lanes }, (_, lane) => {
      const share =
        Math.floor(total / lanes) + (lane === 0 ? total % lanes : 0);
      return `Link ${link.linkId}: Lane ${lane}: ${share}`;
    });
  });
}

/** `-gt, --getthroughput <d|r>` */
export function formatNvlinkThroughput(
  selection: NvlinkSelection,
  raw: boolean,
): string {
  const label = raw ? "Raw" : "Data";

  return report(selection, (gpu, link) => [
    `Link ${link.linkId}: ${label} Tx: ${throughputKiB(gpu, link, "tx", raw)} KiB`,
    `Link ${link.linkId}: ${label} Rx: ${throughputKiB(gpu, link, "rx", raw)} KiB`,
  ]);
}

/** `-gLowPwrInfo` */
export function formatNvlinkLowPowerInfo(
  selection: NvlinkSelection,
  settings: (gpu: GPU) => NvlinkSettings,
): string {
  return report(selection, (gpu, link) => {
    const threshold = settings(gpu).lowPowerThreshold;
    return [
      `Link ${link.linkId}: Low power threshold: ${threshold} (unit: 100 us)`,
      `Link ${link.linkId}: Low power state: ${link.status === "Active" ? "Not entered" : "Unavailable"}`,
    ];
  });
}

/** `-gLWidth` */
export function formatNvlinkLinkWidth(
  selection: NvlinkSelection,
  settings: (gpu: GPU) => NvlinkSettings,
): string {
  const maxWidth = lanesPerLink(selection.systemType);

  return report(selection, (gpu, link) => [
    `Link ${link.linkId}: Active link width: ${link.status === "Active" ? settings(gpu).linkWidth : 0} (max: ${maxWidth})`,
  ]);
}

/** `-gBwMode` */
export function formatNvlinkBwMode(
  selection: NvlinkSelection,
  settings: (gpu: GPU) => NvlinkSettings,
): string {
  let output = "";

  for (const gpu of selection.gpus) {
    output += `GPU ${gpu.id}: ${gpu.name}\n`;
    output += `\tCurrent NVLink bandwidth mode: ${settings(gpu).bwMode}\n`;
  }

  return output;
}

/** `-cBridge` */
export function formatNvlinkBridgeCheck(selection: NvlinkSelection): string {
  const specs = getHardwareSpecs(selection.systemType || "DGX-A100");
  let output = "";

  for (const gpu of selection.gpus) {
    output += `GPU ${gpu.id}: ${gpu.name}\n`;
    output += `\tNVLink bridge: Not present\n`;
    output += `\tLinks are routed through ${specs.nvlink.nvSwitchCount} x NVSwitch (${specs.nvlink.nvSwitchGeneration}); bridges apply to workstation GPUs only\n`;
  }

  return output;
}

/** `-info` */
export function formatNvlinkInfo(selection: NvlinkSelection): string {
  const specs = getHardwareSpecs(selection.systemType || "DGX-A100");
  let output = "";

  for (const gpu of selection.gpus) {
    const links = selectedLinks(gpu, selection.linkId);
    const active = links.filter((link) => link.status === "Active").length;

    output += `GPU ${gpu.id}: ${gpu.name} (UUID: ${gpu.uuid})\n`;
    output += `\tNVLink version: ${specs.nvlink.version}\n`;
    output += `\tLink count: ${links.length}\n`;
    output += `\tActive links: ${active}\n`;
    output += `\tLanes per link: ${lanesPerLink(selection.systemType)}\n`;
    output += `\tPer-link bandwidth: ${specs.nvlink.perLinkBandwidthGBs} GB/s\n`;
    output += `\tAggregate bandwidth: ${aggregateBandwidthGBs(active, links.length, specs.nvlink.totalBandwidthGBs)} GB/s of ${specs.nvlink.totalBandwidthGBs} GB/s\n`;
    output += `\tFabric: ${specs.nvlink.nvSwitchCount} x NVSwitch (${specs.nvlink.nvSwitchGeneration})\n`;
  }

  return output;
}
