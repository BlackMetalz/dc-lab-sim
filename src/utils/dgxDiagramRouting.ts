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

/** What a cabling route needs beyond the two boxes. */
export interface RouteOptions {
  /** Which optical engine of a twin-port cage this leg belongs to. */
  engine?: 0 | 1;
}

const pick = (
  a: RoutedBox,
  b: RoutedBox,
  kind: RoutedBox["kind"],
): RoutedBox | null => (a.kind === kind ? a : b.kind === kind ? b : null);

/**
 * The SVG path for one link.
 *
 * A switch-to-GPU link is an elbow down the gutter between the switch's two
 * adapter columns rather than a straight diagonal. Drawn straight it passes
 * right beside the adapter sitting between them and reads as
 * switch -> NIC -> GPU; in reality the switch fans out to the GPU and the
 * NIC as peers, which is exactly what lets them talk over PCIe without
 * going near the CPU.
 *
 * An adapter-to-cage link drops straight down its own column. Because cage k
 * spans columns 2k and 2k+1, that cage's two optical engines sit at the
 * centres of those same two columns, so the drop is vertical and the column
 * reads top to bottom as GPU n, adapter n, engine n % 2, rail n. It crosses
 * the GPU tray, which is why the component draws cabling above the boxes
 * rather than behind them: a cable passing over a tray reads as a cable,
 * while one disappearing behind an NVSwitch reads as terminating there.
 *
 * Everything else is a straight line.
 */
export function edgeRoute(
  a: RoutedBox,
  b: RoutedBox,
  opts: RouteOptions = {},
): string {
  const mid = (p: RoutedBox) => ({ cx: p.x + p.w / 2, cy: p.y + p.h / 2 });

  const sw = pick(a, b, "pcie-switch");
  const gpu = pick(a, b, "gpu");
  if (sw && gpu) {
    const trunkX = sw.x + sw.w / 2;
    const branchY = gpu.y - 14;
    return `M ${trunkX},${sw.y + sw.h} V ${branchY} H ${gpu.x + gpu.w / 2} V ${gpu.y}`;
  }

  const cage = pick(a, b, "osfp-cage");
  const engine = opts.engine ?? 0;
  // Where in the cage this engine sits: left half or right half.
  const engineX = (c: RoutedBox) => c.x + c.w * (engine === 1 ? 0.75 : 0.25);

  const nic = pick(a, b, "hca");
  if (cage && nic) {
    // One short jog near the bottom squares up the residual offset between
    // the adapter's column centre and the engine's, so the run stays vertical
    // instead of leaning by a pixel or two over its whole length.
    const jogY = cage.y - 10;
    return `M ${nic.x + nic.w / 2},${nic.y + nic.h} V ${jogY} H ${engineX(cage)} V ${cage.y}`;
  }

  const port = pick(a, b, "fabric-port");
  if (cage && port) {
    // Starts at the engine, not the cage centre, so two independent ports read
    // as two separate drops rather than one split cable.
    return `M ${engineX(cage)},${cage.y + cage.h} L ${port.x + port.w / 2},${port.y}`;
  }

  return `M ${mid(a).cx},${mid(a).cy} L ${mid(b).cx},${mid(b).cy}`;
}
