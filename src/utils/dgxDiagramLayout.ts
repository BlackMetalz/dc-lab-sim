/**
 * DGX internals diagram layout.
 *
 * Pure geometry: given the node graph and a width and height, where every box
 * and every labelled boundary goes. Kept out of the component file (like
 * `dgxDiagramRouting`) so the placement rules can be tested without rendering
 * D3 -- in particular the rule that a box's position depends only on its kind
 * and index, never on what is switched on in the view.
 */

import type { DGXInternalTopology, InternalNode } from "@/data/dgxInternals";

export interface Placed extends InternalNode {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A labelled boundary drawn behind the components it contains. */
export interface Group {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  style: GroupStyle;
}

export type GroupStyle =
  | "module"
  | "pcie"
  | "service"
  | "rear-panel"
  | "numa"
  | "unplaced";

/**
 * Each boundary kind is drawn differently so they cannot be mistaken for one
 * another: a PCIe domain is logical, a network module and the service shelf
 * are physical packaging.
 */
export const GROUP_STYLE: Record<
  GroupStyle,
  { fill: string; stroke: string; dash: string | null; text: string }
> = {
  module: { fill: "#12202a", stroke: "#1d4752", dash: null, text: "#4e7d8c" },
  pcie: { fill: "none", stroke: "#2f3b4d", dash: "3 4", text: "#6b7a99" },
  service: { fill: "#1f1a26", stroke: "#473a5c", dash: null, text: "#8a74ab" },
  // Not reused from "module": a Cedar-7 module is NVIDIA's packaging of
  // adapters, the rear panel is the chassis skin. The view teaches that
  // different kinds of boundary are drawn differently.
  "rear-panel": {
    fill: "#0a141f",
    stroke: "#2b4f73",
    dash: null,
    text: "#5d86ab",
  },
  // A NUMA domain is neither packaging nor a PCIe tree: it is the set of
  // things one memory controller is local to, so it gets a boundary of its
  // own rather than borrowing one that already means something else.
  numa: { fill: "#131c26", stroke: "#3a5570", dash: null, text: "#7d9cbc" },
  // Everything the split does not place. Drawn apart from the domains so a
  // reader cannot mistake "shared by both" or "not published" for "NUMA 0".
  unplaced: { fill: "none", stroke: "#4a4030", dash: "3 4", text: "#8a7a52" },
};

/** What the grey shelf in the CPU tray holds, by adapter role. */
const SERVICE_BAND: Record<string, { rank: number; label: string }> = {
  storage: {
    rank: 0,
    label: "STORAGE NICs - dual-port CX-7 in PCIe slots - no GPU pairing",
  },
  management: { rank: 1, label: "IN-BAND MGMT" },
};

export interface Layout {
  placed: Placed[];
  groups: Group[];
}

/** Fixed height of the rear-panel strip, added below the cross-section. */
export const REAR_PANEL_H = 132;

/**
 * Where the rear-panel strip starts, measured from the top of the canvas.
 * Below the GPU tray, which ends at `24 + (height - 48)`.
 */
export const rearPanelY = (chassisHeight: number) => chassisHeight - 18;

/** Compute adapters sharing one twin-port OSFP cage. */
const ADAPTERS_PER_CAGE = 2;

/**
 * Lay the graph out as a chassis cross-section on a per-GPU column grid.
 *
 * Each GPU owns a column and its dedicated adapter sits directly above it.
 * Two columns share a PCIe switch, which is centred over them and bracketed,
 * so the PCIe domain -- what actually hangs off one switch -- is visible
 * rather than implied by crossing lines. Four adapter ASICs are packaged on
 * one Cedar-7 interposer board, drawn as a band behind the adapter row.
 *
 * `height` is the height of the cross-section alone. When `showPhysical` is
 * set, the rear-panel strip is appended BELOW it as a band of constant height
 * (REAR_PANEL_H) at absolute offsets, so every fractional row above keeps the
 * same `height` and not one existing box moves. That is a structural
 * guarantee rather than a careful adjustment, and
 * dgxDiagramLayout.test.ts asserts it.
 */
export function layout(
  topo: DGXInternalTopology,
  width: number,
  height: number,
  showPhysical = false,
): Layout {
  const placed: Placed[] = [];
  const groups: Group[] = [];
  const pad = 24;
  const inner = width - pad * 2;

  const row = (frac: number) => pad + (height - pad * 2) * frac;

  const byKind = (k: InternalNode["kind"]) =>
    topo.nodes.filter((n) => n.kind === k);

  const gpus = byKind("gpu");
  const nics = byKind("hca").filter((n) => n.role === "compute-fabric");
  const switches = byKind("pcie-switch");
  const cols = Math.max(gpus.length, 1);

  const colGap = 10;
  const colW = (inner - colGap * (cols - 1)) / cols;
  const colX = (i: number) => pad + i * (colW + colGap);
  const spanX = (from: number) => colX(from);
  const spanW = (from: number, to: number) => colX(to) + colW - colX(from);

  const spread = (count: number, i: number, boxW: number) => {
    const gap = (inner - count * boxW) / (count + 1);
    return pad + gap + i * (boxW + gap);
  };

  // --- CPU sockets -------------------------------------------------------
  const cpus = byKind("cpu-socket");
  cpus.forEach((n, i) => {
    const w = Math.min(190, inner / 3.2);
    placed.push({
      ...n,
      w,
      h: 42,
      x: spread(cpus.length, i, w),
      y: row(0.015),
    });
  });

  // --- Service shelf: storage/management adapters, NVMe, BMC -------------
  // These adapters hang straight off a CPU root complex in an ordinary PCIe
  // slot. They are nothing to do with the GPU network modules, so they are
  // ordered and banded by role instead of by column.
  const rank = (n: InternalNode) => SERVICE_BAND[n.role ?? ""]?.rank ?? 9;
  const serviceNics = byKind("hca")
    .filter((n) => n.role !== "compute-fabric")
    .sort((a, b) => rank(a) - rank(b));
  const service = [...serviceNics, ...byKind("nvme"), ...byKind("bmc")];
  const serviceY = row(0.155);
  const servicePlaced: Placed[] = [];
  service.forEach((n, i) => {
    const w = Math.min(96, inner / (service.length + 1));
    const box = {
      ...n,
      w,
      h: 26,
      x: spread(service.length, i, w),
      y: serviceY,
    };
    servicePlaced.push(box);
    placed.push(box);
  });

  for (let i = 0; i < serviceNics.length; ) {
    const role = serviceNics[i].role ?? "";
    let end = i;
    while (end + 1 < serviceNics.length && serviceNics[end + 1].role === role) {
      end++;
    }
    const first = servicePlaced[i];
    const last = servicePlaced[end];
    groups.push({
      id: `service-${role || "other"}`,
      x: first.x - 8,
      y: serviceY - 18,
      w: last.x + last.w - first.x + 16,
      h: 26 + 26,
      label: SERVICE_BAND[role]?.label ?? role.toUpperCase(),
      style: "service",
    });
    i = end + 1;
  }

  // --- Cedar-7 modules: four adapter ASICs each, one per CPU socket ------
  const perModule = 4;
  const moduleCount = Math.ceil(nics.length / perModule);
  for (let m = 0; m < moduleCount; m++) {
    const from = m * perModule;
    const to = Math.min(from + perModule - 1, cols - 1);
    groups.push({
      id: `module-${m}`,
      x: spanX(from) - 8,
      y: row(0.44),
      w: spanW(from, to) + 16,
      h: row(0.6) - row(0.44),
      label: `CEDAR-7 MODULE ${m} - ${to - from + 1}x ConnectX-7 ASIC - CPU ${m}`,
      style: "module",
    });
  }

  // --- PCIe domains: one switch, two GPUs, two adapters ------------------
  const gpusPerSwitch = switches.length > 0 ? cols / switches.length : cols;
  switches.forEach((n, k) => {
    const from = Math.round(k * gpusPerSwitch);
    const to = Math.round((k + 1) * gpusPerSwitch) - 1;
    groups.push({
      id: `pcie-domain-${k}`,
      x: spanX(from) - 4,
      y: row(0.3),
      w: spanW(from, to) + 8,
      h: row(0.79) - row(0.3),
      label: "",
      style: "pcie",
    });

    const w = Math.min(spanW(from, to) - 24, 160);
    placed.push({
      ...n,
      w,
      h: 32,
      x: spanX(from) + (spanW(from, to) - w) / 2,
      y: row(0.33),
    });
  });

  // --- Adapters, one per GPU column --------------------------------------
  nics.forEach((n, i) => {
    placed.push({ ...n, w: colW, h: 28, x: colX(i), y: row(0.5) });
  });

  // --- GPUs ---------------------------------------------------------------
  gpus.forEach((n, i) => {
    placed.push({ ...n, w: colW, h: 42, x: colX(i), y: row(0.66) });
  });

  // --- NVSwitch fabric ----------------------------------------------------
  const nvsw = byKind("nvswitch");
  nvsw.forEach((n, i) => {
    const w = Math.min(150, inner / 5);
    placed.push({
      ...n,
      w,
      h: 32,
      x: spread(nvsw.length, i, w),
      y: row(0.89),
    });
  });

  if (!showPhysical) return { placed, groups };

  // --- Rear panel --------------------------------------------------------
  //
  // Absolute offsets, not fractions: the strip must not scale with width, and
  // it must not take space from the rows above.
  const panelY = rearPanelY(height);
  groups.push({
    id: "rear-panel",
    x: 4,
    y: panelY + 4,
    w: Math.max(width - 8, 0),
    h: 120,
    label: "CHASSIS REAR PANEL",
    style: "rear-panel",
  });

  // Cages: four boxes, each two columns wide, each under the two adapters it
  // serves -- so cages 2m and 2m+1 together span Cedar-7 band m, and the
  // 8 / 4 / 2 nesting is readable from the vertical alignment alone.
  const cages = byKind("osfp-cage");
  cages.forEach((n, k) => {
    const from = k * ADAPTERS_PER_CAGE;
    const to = Math.min(from + ADAPTERS_PER_CAGE - 1, cols - 1);
    placed.push({
      ...n,
      x: spanX(from) - 2,
      y: panelY + 26,
      w: spanW(from, to) + 4,
      h: 42,
    });
  });

  // Fabric ports: back to one per column, so column n reads GPU n, adapter n,
  // engine n % 2 of cage floor(n / 2), rail n, straight down.
  byKind("fabric-port").forEach((n) => {
    const i = n.rail ?? 0;
    placed.push({
      ...n,
      x: colX(Math.min(i, cols - 1)),
      y: panelY + 78,
      w: colW,
      h: 24,
    });
  });

  return { placed, groups };
}

/**
 * Lay the same graph out by NUMA domain instead of by chassis tray.
 *
 * The cross-section above answers "where is this board", which is the right
 * question when you are looking at the machine. It is the wrong question
 * when you are placing a process: for that you need to know what shares a
 * memory controller, and the cross-section scatters each domain's parts
 * across four separate bands.
 *
 * Every component that carries a `numaNode` goes in its domain's column.
 * The rest are kept out of the columns entirely and split into two bands,
 * because "shared by both domains" and "socket not published" are different
 * facts and putting them together would undo the distinction the model is
 * careful about everywhere else.
 */
export function layoutByNuma(
  topo: DGXInternalTopology,
  width: number,
  height: number,
): Layout {
  const placed: Placed[] = [];
  const groups: Group[] = [];
  const pad = 24;
  const inner = width - pad * 2;
  const row = (frac: number) => pad + (height - pad * 2) * frac;

  const domains = [
    ...new Set(
      topo.nodes
        .filter((n) => n.kind === "cpu-socket" && n.numaNode !== undefined)
        .map((n) => n.numaNode as number),
    ),
  ].sort((a, b) => a - b);

  // A gap down the middle, because the UPI hop between the domains is the
  // cost the whole view exists to make visible.
  const gutter = Math.min(72, inner * 0.07);
  const colW = (inner - gutter * (domains.length - 1)) / domains.length;
  const domainX = (i: number) => pad + i * (colW + gutter);

  /** Rows inside a domain, top to bottom, and what each holds. */
  const BANDS: Array<{
    frac: number;
    h: number;
    label: string;
    pick: (n: InternalNode) => boolean;
  }> = [
    {
      frac: 0.08,
      h: 40,
      label: "",
      pick: (n) => n.kind === "cpu-socket",
    },
    {
      frac: 0.24,
      h: 30,
      label: "PCIe switches",
      pick: (n) => n.kind === "pcie-switch",
    },
    {
      frac: 0.4,
      h: 28,
      label: "Compute fabric adapters",
      pick: (n) => n.kind === "hca" && n.role === "compute-fabric",
    },
    {
      frac: 0.56,
      h: 40,
      label: "GPUs",
      pick: (n) => n.kind === "gpu",
    },
    {
      frac: 0.74,
      h: 26,
      label: "Storage and management adapters",
      pick: (n) =>
        (n.kind === "hca" || n.kind === "dpu") && n.role !== "compute-fabric",
    },
  ];

  const spreadIn = (
    items: InternalNode[],
    x0: number,
    availW: number,
    y: number,
    h: number,
  ) => {
    if (items.length === 0) return;
    const gap = 8;
    const boxW = Math.min(
      150,
      (availW - gap * (items.length + 1)) / items.length,
    );
    const span = boxW * items.length + gap * (items.length - 1);
    const start = x0 + (availW - span) / 2;
    items.forEach((n, i) => {
      placed.push({ ...n, w: boxW, h, x: start + i * (boxW + gap), y });
    });
  };

  domains.forEach((domain, i) => {
    const x0 = domainX(i);
    const members = topo.nodes.filter((n) => n.numaNode === domain);

    groups.push({
      id: `numa-${domain}`,
      x: x0 - 8,
      y: row(0.02),
      w: colW + 16,
      h: row(0.84) - row(0.02),
      label: `NUMA NODE ${domain}`,
      style: "numa",
    });

    for (const band of BANDS) {
      spreadIn(members.filter(band.pick), x0, colW, row(band.frac), band.h);
    }
  });

  // --- What the split does not place -------------------------------------
  //
  // Two bands, not one. An NVSwitch genuinely belongs to neither domain; a
  // drive has a domain that nobody published. Drawing them together would
  // say the model knows as little about one as the other.
  const unplaced = topo.nodes.filter(
    (n) =>
      n.numaNode === undefined && ["nvswitch", "bmc", "nvme"].includes(n.kind),
  );
  const shared = unplaced.filter((n) => n.kind !== "nvme");
  const unknown = unplaced.filter((n) => n.kind === "nvme");

  const tail: Array<{ items: InternalNode[]; frac: number; label: string }> = [
    {
      items: shared,
      frac: 0.88,
      label: "SHARED BY BOTH DOMAINS - reached from either socket",
    },
    {
      items: unknown,
      frac: 0.96,
      label: "SOCKET NOT PUBLISHED - measure it on the hardware",
    },
  ];

  for (const band of tail) {
    if (band.items.length === 0) continue;
    const y = row(band.frac);
    groups.push({
      id: `unplaced-${band.frac}`,
      x: pad - 8,
      y: y - 16,
      w: inner + 16,
      h: 44,
      label: band.label,
      style: "unplaced",
    });
    spreadIn(band.items, pad, inner, y, 26);
  }

  return { placed, groups };
}
