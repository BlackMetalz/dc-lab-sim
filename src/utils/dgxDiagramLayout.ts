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

export type GroupStyle = "module" | "pcie" | "service";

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

/**
 * Lay the graph out as a chassis cross-section on a per-GPU column grid.
 *
 * Each GPU owns a column and its dedicated adapter sits directly above it.
 * Two columns share a PCIe switch, which is centred over them and bracketed,
 * so the PCIe domain -- what actually hangs off one switch -- is visible
 * rather than implied by crossing lines. Four adapter ASICs are packaged on
 * one Cedar-7 interposer board, drawn as a band behind the adapter row.
 */
export function layout(
  topo: DGXInternalTopology,
  width: number,
  height: number,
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

  return { placed, groups };
}
