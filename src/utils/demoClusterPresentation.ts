/**
 * Colours and short labels for the demo cluster diagram.
 *
 * The four fabric colours are the ones `clusterFabricPresentation.ts`
 * already uses, so a reader moving between the Topology tab and this one is
 * not relearning the palette. Border is the one addition.
 */

import type {
  DemoDeviceKind,
  DemoFabricId,
  PortRole,
} from "@/data/demoCluster";

export const FABRIC_COLOR: Record<DemoFabricId, string> = {
  compute: "#76b900",
  storage: "#20c0c0",
  "in-band": "#4a90d9",
  oob: "#e0b020",
  border: "#c070d0",
};

export const FABRIC_FILL: Record<DemoFabricId, string> = {
  compute: "#2d4a1e",
  storage: "#1e4a4a",
  "in-band": "#1e3a5f",
  oob: "#4a3b1e",
  border: "#3c2448",
};

export const KIND_STYLE: Record<
  DemoDeviceKind,
  { fill: string; stroke: string }
> = {
  "compute-node": { fill: "#24331c", stroke: "#76b900" },
  switch: { fill: "#1f2937", stroke: "#9ca3af" },
  ufm: { fill: "#3f2d56", stroke: "#a070e0" },
  "hps-appliance": { fill: "#163536", stroke: "#20c0c0" },
  nfs: { fill: "#163536", stroke: "#2f9c9c" },
  "control-plane": { fill: "#1b2c44", stroke: "#4a90d9" },
  "object-node": { fill: "#163044", stroke: "#3f7fae" },
  firewall: { fill: "#4a1f1f", stroke: "#d06060" },
  bastion: { fill: "#3c2448", stroke: "#c070d0" },
  pdu: { fill: "#3a2f18", stroke: "#b0902c" },
  external: { fill: "#2b2b2b", stroke: "#8a8a8a" },
};

export const ROLE_LABEL: Record<PortRole, string> = {
  down: "Downlink",
  up: "Uplink",
  host: "Host port",
  mgmt: "Management port",
  fnm: "Fabric management",
};

/** Highlight for a traced path, matching the Topology tab's amber. */
export const PATH_COLOR = "#ffb020";

export const RACK_KIND_STROKE: Record<string, string> = {
  compute: "#76b900",
  network: "#9ca3af",
  mgmt: "#4a90d9",
  object: "#3f7fae",
};

/**
 * Shorten a label to fit a box, keeping the part that distinguishes it.
 *
 * Truncating from the right would turn Compute-Leaf-01 and Compute-Leaf-02
 * into the same string, which is the opposite of what a label is for, so the
 * tail is what survives.
 */
export function shortLabel(label: string, boxWidth: number): string {
  const budget = Math.max(3, Math.floor(boxWidth / 7));
  if (label.length <= budget) return label;
  const parts = label.split("-");
  if (parts.length > 1) {
    const tail = parts.slice(-2).join("-");
    if (tail.length <= budget) return tail;
    const last = parts[parts.length - 1];
    if (last.length <= budget) return last;
  }
  return `${label.slice(0, budget - 1)}…`;
}

export const formatRatio = (ratio: number): string =>
  ratio >= 1
    ? `${Math.round(ratio * 100) / 100} : 1`
    : `1 : ${Math.round((1 / ratio) * 100) / 100}`;
