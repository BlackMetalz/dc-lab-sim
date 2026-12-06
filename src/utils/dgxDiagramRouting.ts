/**
 * Edge routing for the DGX internals diagram.
 *
 * Kept out of the component file so the diagram stays a single-component
 * module, and so the routing rule can be tested without rendering D3.
 */

import type { InternalNode } from "@/data/dgxInternals";

/** The minimum a routing decision needs to know about a laid-out box. */
export interface RoutedBox {
  kind: InternalNode["kind"];
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The SVG path for one link.
 *
 * A switch-to-GPU link is an elbow down the gutter between the switch's two
 * adapter columns rather than a straight diagonal. Drawn straight it passes
 * right beside the adapter sitting between them and reads as
 * switch -> NIC -> GPU; in reality the switch fans out to the GPU and the
 * NIC as peers, which is exactly what lets them talk over PCIe without
 * going near the CPU. Everything else is a straight line.
 */
export function edgeRoute(a: RoutedBox, b: RoutedBox): string {
  const mid = (p: RoutedBox) => ({ cx: p.x + p.w / 2, cy: p.y + p.h / 2 });
  const sw = a.kind === "pcie-switch" ? a : b.kind === "pcie-switch" ? b : null;
  const gpu = a.kind === "gpu" ? a : b.kind === "gpu" ? b : null;
  if (sw && gpu) {
    const trunkX = sw.x + sw.w / 2;
    const branchY = gpu.y - 14;
    return `M ${trunkX},${sw.y + sw.h} V ${branchY} H ${gpu.x + gpu.w / 2} V ${gpu.y}`;
  }
  return `M ${mid(a).cx},${mid(a).cy} L ${mid(b).cx},${mid(b).cy}`;
}
