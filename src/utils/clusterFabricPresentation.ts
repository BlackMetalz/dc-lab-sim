/**
 * How the cluster fabric graph is drawn: colours per network and the short
 * labels that fit inside a box.
 *
 * Kept out of `ClusterFabricDiagram` so that file exports a component and
 * nothing else, and so the view can colour its legend from the same table
 * the diagram colours its links from.
 */

import {
  isSwitch,
  type ClusterComponent,
  type FabricNetworkId,
} from "@/data/clusterTopology";

/** One colour per network, used for both its links and its switches. */
export const NETWORK_COLOR: Record<FabricNetworkId, string> = {
  compute: "#76b900",
  storage: "#20c0c0",
  "in-band": "#4a90d9",
  oob: "#e0b020",
};

export const NETWORK_FILL: Record<FabricNetworkId, string> = {
  compute: "#2d4a1e",
  storage: "#1e4a4a",
  "in-band": "#1e3a5f",
  oob: "#4a3b1e",
};

export const HOST_STYLE: Record<string, { fill: string; stroke: string }> = {
  dgx: { fill: "#24331c", stroke: "#76b900" },
  storage: { fill: "#163536", stroke: "#20c0c0" },
  management: { fill: "#1b2c44", stroke: "#4a90d9" },
  ufm: { fill: "#3f2d56", stroke: "#a070e0" },
};

/** The label drawn inside a box; the full name lives in the inspector. */
export function shortLabel(component: ClusterComponent): string {
  if (isSwitch(component)) {
    const tail = component.label.split("/")[1] ?? component.label;
    return tail;
  }
  if (component.kind === "ufm") return `UFM ${component.id.split("-")[1]}`;
  if (component.kind === "storage") return `HPS ${component.id.split("-")[1]}`;
  // Hostnames are fully qualified; only the host part fits in a box.
  return component.label.split(".")[0];
}
