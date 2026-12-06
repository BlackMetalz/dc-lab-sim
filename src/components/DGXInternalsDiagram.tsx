/**
 * DGX Internals Diagram
 *
 * A cut-away of a single DGX chassis drawn with D3: CPU sockets, the PCIe
 * switch layer, the GPU tray with its NVSwitches, network adapters and
 * storage, plus the links between them.
 *
 * Positions are computed from the component's zone and index rather than
 * stored, so the layout follows the graph in `@/data/dgxInternals` instead of
 * being a second place where the hardware is described.
 */

import React, { useEffect, useMemo, useRef } from "react";
import * as d3 from "d3";
import { useContainerSize } from "@/hooks/useContainerSize";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import type {
  DGXInternalTopology,
  InternalEdge,
  InternalEdgeKind,
  InternalNode,
} from "@/data/dgxInternals";

export interface DGXInternalsDiagramProps {
  topology: DGXInternalTopology;
  /** Ids of components to light up, e.g. search hits. */
  highlightedIds?: string[];
  selectedId?: string | null;
  onSelect?: (node: InternalNode | null) => void;
  /** Which interconnect layers to draw. */
  visibleLayers?: InternalEdgeKind[];
  /** Edge ids forming a traced route, drawn on top of everything else. */
  pathEdgeIds?: string[];
  /** Node ids on that route. */
  pathNodeIds?: string[];
}

interface Placed extends InternalNode {
  x: number;
  y: number;
  w: number;
  h: number;
}

const EMPTY_IDS: string[] = [];
const PATH_COLOR = "#ffb020";
const ALL_LAYERS: InternalEdgeKind[] = ["nvlink", "pcie", "upi"];

const KIND_FILL: Record<string, string> = {
  "cpu-socket": "#1e3a5f",
  "pcie-switch": "#3f2d56",
  gpu: "#2d4a1e",
  nvswitch: "#4a3b1e",
  hca: "#1e4a4a",
  dpu: "#4a1e3b",
  nvme: "#333945",
  bmc: "#452a2a",
};

const KIND_STROKE: Record<string, string> = {
  "cpu-socket": "#4a90d9",
  "pcie-switch": "#a070e0",
  gpu: "#76b900",
  nvswitch: "#e0b020",
  hca: "#20c0c0",
  dpu: "#e060a0",
  nvme: "#8a94a6",
  bmc: "#e07070",
};

const EDGE_STYLE: Record<InternalEdgeKind, { color: string; width: number }> = {
  nvlink: { color: "#76b900", width: 1.1 },
  pcie: { color: "#6b7a99", width: 1.6 },
  upi: { color: "#e0b020", width: 2.4 },
};

/**
 * Lay the graph out as a chassis cross-section. Rows run top to bottom in the
 * order traffic leaves the CPU: sockets, PCIe switches, adapters, GPUs, then
 * the NVSwitch fabric the GPUs sit on.
 */
function layout(
  topo: DGXInternalTopology,
  width: number,
  height: number,
): Placed[] {
  const placed: Placed[] = [];
  const pad = 24;
  const inner = width - pad * 2;

  const row = (frac: number) => pad + (height - pad * 2) * frac;

  const spread = (count: number, i: number, boxW: number) => {
    const gap = (inner - count * boxW) / (count + 1);
    return pad + gap + i * (boxW + gap);
  };

  const byKind = (k: InternalNode["kind"]) =>
    topo.nodes.filter((n) => n.kind === k);

  // CPU sockets
  const cpus = byKind("cpu-socket");
  cpus.forEach((n, i) => {
    const w = Math.min(190, inner / 3.2);
    placed.push({ ...n, w, h: 44, x: spread(cpus.length, i, w), y: row(0.02) });
  });

  // Service devices (storage/management adapters, NVMe, BMC) on a shelf
  // directly under the sockets they hang off.
  const service = [
    ...byKind("hca").filter((n) => n.role !== "compute-fabric"),
    ...byKind("nvme"),
    ...byKind("bmc"),
  ];
  service.forEach((n, i) => {
    const w = Math.min(96, inner / (service.length + 1));
    placed.push({
      ...n,
      w,
      h: 28,
      x: spread(service.length, i, w),
      y: row(0.17),
    });
  });

  // PCIe switches
  const switches = byKind("pcie-switch");
  switches.forEach((n, i) => {
    const w = Math.min(150, inner / 5);
    placed.push({
      ...n,
      w,
      h: 36,
      x: spread(switches.length, i, w),
      y: row(0.36),
    });
  });

  // Compute-fabric adapters, one per GPU, in GPU order so each sits above
  // the GPU it serves.
  const nics = byKind("hca").filter((n) => n.role === "compute-fabric");
  nics.forEach((n, i) => {
    const w = Math.min(92, inner / 9);
    placed.push({ ...n, w, h: 30, x: spread(nics.length, i, w), y: row(0.53) });
  });

  // GPUs
  const gpus = byKind("gpu");
  gpus.forEach((n, i) => {
    const w = Math.min(92, inner / 9);
    placed.push({ ...n, w, h: 44, x: spread(gpus.length, i, w), y: row(0.7) });
  });

  // NVSwitch fabric
  const nvsw = byKind("nvswitch");
  nvsw.forEach((n, i) => {
    const w = Math.min(150, inner / 5);
    placed.push({
      ...n,
      w,
      h: 34,
      x: spread(nvsw.length, i, w),
      y: row(0.89),
    });
  });

  return placed;
}

const shortLabel = (n: InternalNode): string => {
  if (n.kind === "gpu") return n.id.replace("gpu", "GPU ");
  if (n.kind === "nvswitch") return n.id.replace("nvsw", "NVSw ");
  if (n.kind === "cpu-socket") return n.id.toUpperCase().replace("CPU", "CPU ");
  if (n.kind === "pcie-switch") return n.id.replace("pcie-sw", "PCIe sw ");
  if (n.kind === "hca") return n.deviceName ?? n.label;
  if (n.kind === "nvme") return n.id === "nvme-os" ? "NVMe OS" : "NVMe data";
  if (n.kind === "bmc") return "BMC";
  return n.label;
};

export const DGXInternalsDiagram: React.FC<DGXInternalsDiagramProps> = ({
  topology,
  highlightedIds,
  selectedId,
  onSelect,
  visibleLayers,
  pathEdgeIds,
  pathNodeIds,
}) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const { containerRef, width } = useContainerSize(900, 0.6);
  const reducedMotion = useReducedMotion();

  // Clamp the height so the whole chassis fits on screen without scrolling on
  // a normal display, while staying usable on a narrow one.
  const height = Math.round(Math.min(Math.max(width * 0.52, 430), 600));

  const highlights = highlightedIds?.length ? highlightedIds : EMPTY_IDS;
  const layers = visibleLayers?.length ? visibleLayers : ALL_LAYERS;
  const pathEdges = pathEdgeIds?.length ? pathEdgeIds : EMPTY_IDS;
  const pathNodes = pathNodeIds?.length ? pathNodeIds : EMPTY_IDS;

  const placed = useMemo(
    () => layout(topology, width, height),
    [topology, width, height],
  );

  // Latest-value refs so D3 handlers never close over stale props.
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  useEffect(() => {
    if (!svgRef.current || width === 0) return;
    const svg = d3.select(svgRef.current);
    svg.selectAll("*").remove();

    const byId = new Map(placed.map((p) => [p.id, p]));
    const center = (p: Placed) => ({ cx: p.x + p.w / 2, cy: p.y + p.h / 2 });

    const isDimmed = (id: string) => {
      if (pathNodes.length > 0) return !pathNodes.includes(id);
      return highlights.length > 0 && !highlights.includes(id);
    };

    // --- zone bands -----------------------------------------------------
    const bands = svg.append("g").attr("class", "zones");
    const zoneRows: Array<[string, number, number]> = [
      ["CPU tray", 0.0, 0.3],
      ["PCIe switch layer", 0.3, 0.48],
      ["Network modules", 0.48, 0.64],
      ["GPU tray (HGX baseboard)", 0.64, 1.0],
    ];
    zoneRows.forEach(([name, from, to], i) => {
      bands
        .append("rect")
        .attr("x", 4)
        .attr("y", 24 + (height - 48) * from)
        .attr("width", Math.max(width - 8, 0))
        .attr("height", Math.max((height - 48) * (to - from), 0))
        .attr("fill", i % 2 === 0 ? "#0d1117" : "#11161f")
        .attr("stroke", "#1f2733")
        .attr("rx", 6);
      bands
        .append("text")
        .attr("x", 12)
        .attr("y", 24 + (height - 48) * from + 14)
        .attr("fill", "#52606d")
        .attr("font-size", 10)
        .attr("font-family", "JetBrains Mono, monospace")
        .text(name.toUpperCase());
    });

    // --- edges ----------------------------------------------------------
    const edgeLayer = svg.append("g").attr("class", "edges");
    const drawn = topology.edges.filter((e) => layers.includes(e.kind));

    edgeLayer
      .selectAll("line")
      .data(drawn)
      .enter()
      .append("line")
      .attr("x1", (e: InternalEdge) => {
        const p = byId.get(e.from);
        return p ? center(p).cx : 0;
      })
      .attr("y1", (e: InternalEdge) => {
        const p = byId.get(e.from);
        return p ? center(p).cy : 0;
      })
      .attr("x2", (e: InternalEdge) => {
        const p = byId.get(e.to);
        return p ? center(p).cx : 0;
      })
      .attr("y2", (e: InternalEdge) => {
        const p = byId.get(e.to);
        return p ? center(p).cy : 0;
      })
      .attr("stroke", (e: InternalEdge) =>
        pathEdges.includes(e.id) ? PATH_COLOR : EDGE_STYLE[e.kind].color,
      )
      .attr("stroke-width", (e: InternalEdge) =>
        pathEdges.includes(e.id) ? 3 : EDGE_STYLE[e.kind].width,
      )
      .attr("stroke-dasharray", (e: InternalEdge) =>
        e.sourcing === "inferred" ? "4 3" : null,
      )
      .attr("opacity", (e: InternalEdge) => {
        if (pathEdges.length > 0) return pathEdges.includes(e.id) ? 1 : 0.05;
        const touchesSelection =
          selectedId && (e.from === selectedId || e.to === selectedId);
        if (touchesSelection) return 0.95;
        if (selectedId) return 0.08;
        return e.kind === "nvlink" ? 0.16 : 0.42;
      });

    // --- component boxes -------------------------------------------------
    const nodeLayer = svg.append("g").attr("class", "components");
    const groups = nodeLayer
      .selectAll("g")
      .data(placed, (d) => (d as Placed).id)
      .enter()
      .append("g")
      .attr("transform", (d: Placed) => `translate(${d.x},${d.y})`)
      .attr("cursor", "pointer")
      .attr("role", "button")
      .attr("tabindex", 0)
      .attr("aria-label", (d: Placed) => d.label)
      .on("click", (_event, d: Placed) => {
        onSelectRef.current?.(d.id === selectedId ? null : d);
      })
      .on("keydown", (event: KeyboardEvent, d: Placed) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelectRef.current?.(d.id === selectedId ? null : d);
        }
      });

    groups
      .append("rect")
      .attr("width", (d: Placed) => d.w)
      .attr("height", (d: Placed) => d.h)
      .attr("rx", 5)
      .attr("fill", (d: Placed) => KIND_FILL[d.kind] ?? "#222")
      .attr("stroke", (d: Placed) => {
        if (pathNodes.includes(d.id)) return PATH_COLOR;
        return d.id === selectedId
          ? "#ffffff"
          : (KIND_STROKE[d.kind] ?? "#555");
      })
      .attr("stroke-width", (d: Placed) =>
        pathNodes.includes(d.id) || d.id === selectedId ? 2.5 : 1.3,
      )
      // Inferred components are drawn with a dashed outline so a guess never
      // looks like published fact.
      .attr("stroke-dasharray", (d: Placed) =>
        d.sourcing === "inferred" ? "5 3" : null,
      )
      .attr("opacity", (d: Placed) => (isDimmed(d.id) ? 0.22 : 1));

    groups
      .append("text")
      .attr("x", (d: Placed) => d.w / 2)
      .attr("y", (d: Placed) => d.h / 2 + 4)
      .attr("text-anchor", "middle")
      .attr("fill", "#e6edf3")
      .attr("font-size", (d: Placed) => (d.w < 100 ? 10 : 11))
      .attr("font-family", "JetBrains Mono, monospace")
      .attr("pointer-events", "none")
      .attr("opacity", (d: Placed) => (isDimmed(d.id) ? 0.3 : 1))
      .text((d: Placed) => shortLabel(d));

    // NUMA tag, so socket affinity is readable without opening the inspector.
    groups
      .filter((d: Placed) => d.numaNode !== undefined && d.h >= 36)
      .append("text")
      .attr("x", (d: Placed) => d.w - 6)
      .attr("y", 12)
      .attr("text-anchor", "end")
      .attr("fill", "#7d8590")
      .attr("font-size", 8)
      .attr("pointer-events", "none")
      .text((d: Placed) => `N${d.numaNode}`);

    if (!reducedMotion && selectedId) {
      nodeLayer
        .selectAll("rect")
        .filter((d) => (d as Placed).id === selectedId)
        .attr("stroke-opacity", 0.6)
        .transition()
        .duration(600)
        .attr("stroke-opacity", 1);
    }
  }, [
    placed,
    topology,
    width,
    height,
    highlights,
    selectedId,
    layers,
    pathEdges,
    pathNodes,
    reducedMotion,
  ]);

  return (
    <div ref={containerRef} className="w-full" data-tour="topology-diagram">
      <svg
        ref={svgRef}
        width={width}
        height={height}
        role="img"
        aria-label={`${topology.displayName} internal component topology`}
        className="w-full"
      />
    </div>
  );
};
