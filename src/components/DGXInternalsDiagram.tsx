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
  InternalNodeKind,
} from "@/data/dgxInternals";
import { edgeRoute } from "@/utils/dgxDiagramRouting";
import {
  GROUP_STYLE,
  REAR_PANEL_H,
  layout,
  layoutByNuma,
  rearPanelY,
  type Placed,
} from "@/utils/dgxDiagramLayout";

export interface DGXInternalsDiagramProps {
  topology: DGXInternalTopology;
  /** Ids of components to light up, e.g. search hits. */
  highlightedIds?: string[];
  selectedId?: string | null;
  onSelect?: (node: InternalNode | null) => void;
  /** Which interconnect layers to draw. */
  visibleLayers?: InternalEdgeKind[];
  /**
   * What the boxes are grouped by. "tray" is the chassis cross-section;
   * "numa" regroups the same components by the memory controller they are
   * local to, which is the arrangement you need to place a process.
   */
  groupBy?: "tray" | "numa";
  /** Edge ids forming a traced route, drawn on top of everything else. */
  pathEdgeIds?: string[];
  /** Node ids on that route. */
  pathNodeIds?: string[];
}

const EMPTY_IDS: string[] = [];
const PATH_COLOR = "#ffb020";
const ALL_LAYERS: InternalEdgeKind[] = ["nvlink", "pcie", "upi", "cabling"];

/**
 * Typed by node kind rather than `string` on purpose: a missing colour would
 * otherwise fall through to a default and ship as a grey box nobody notices,
 * so adding a kind has to be a compile error here too.
 */
const KIND_FILL: Record<InternalNodeKind, string> = {
  "cpu-socket": "#1e3a5f",
  "pcie-switch": "#3f2d56",
  gpu: "#2d4a1e",
  nvswitch: "#4a3b1e",
  hca: "#1e4a4a",
  dpu: "#4a1e3b",
  nvme: "#333945",
  bmc: "#452a2a",
  "osfp-cage": "#16304a",
  "fabric-port": "#101f2e",
};

const KIND_STROKE: Record<InternalNodeKind, string> = {
  "cpu-socket": "#4a90d9",
  "pcie-switch": "#a070e0",
  gpu: "#76b900",
  nvswitch: "#e0b020",
  hca: "#20c0c0",
  dpu: "#e060a0",
  nvme: "#8a94a6",
  bmc: "#e07070",
  "osfp-cage": "#58a6ff",
  "fabric-port": "#3f7bbf",
};

const EDGE_STYLE: Record<InternalEdgeKind, { color: string; width: number }> = {
  nvlink: { color: "#76b900", width: 1.1 },
  pcie: { color: "#6b7a99", width: 1.6 },
  upi: { color: "#e0b020", width: 2.4 },
  cabling: { color: "#58a6ff", width: 1.8 },
};

const shortLabel = (n: InternalNode): string => {
  if (n.kind === "gpu") return n.id.replace("gpu", "GPU ");
  if (n.kind === "nvswitch") return n.id.replace("nvsw", "NVSw ");
  if (n.kind === "cpu-socket") return n.id.toUpperCase().replace("CPU", "CPU ");
  if (n.kind === "pcie-switch") return n.id.replace("pcie-sw", "PCIe sw ");
  if (n.kind === "hca") return n.deviceName ?? n.label;
  if (n.kind === "nvme") return n.id === "nvme-os" ? "NVMe OS" : "NVMe data";
  if (n.kind === "bmc") return "BMC";
  if (n.kind === "osfp-cage") return n.id.replace("osfp", "OSFP ");
  if (n.kind === "fabric-port") return n.id.replace("rail", "rail ");
  return n.label;
};

export const DGXInternalsDiagram: React.FC<DGXInternalsDiagramProps> = ({
  topology,
  highlightedIds,
  selectedId,
  onSelect,
  visibleLayers,
  groupBy = "tray",
  pathEdgeIds,
  pathNodeIds,
}) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const { containerRef, width } = useContainerSize(900, 0.6);
  const reducedMotion = useReducedMotion();

  // Clamp the height so the whole chassis fits on screen without scrolling on
  // a normal display, while staying usable on a narrow one. This governs the
  // cross-section only; the rear-panel strip is a constant band outside it, so
  // it can never be squeezed on a narrow viewport.
  const chassisHeight = Math.round(Math.min(Math.max(width * 0.52, 430), 600));

  const highlights = highlightedIds?.length ? highlightedIds : EMPTY_IDS;
  const layers = visibleLayers?.length ? visibleLayers : ALL_LAYERS;
  const pathEdges = pathEdgeIds?.length ? pathEdgeIds : EMPTY_IDS;
  const pathNodes = pathNodeIds?.length ? pathNodeIds : EMPTY_IDS;

  // Read from the RESOLVED list, not the raw prop: with every layer toggled
  // off the fallback shows all of them, and reading the prop would draw
  // cabling edges with no strip for them to land in.
  const byNuma = groupBy === "numa";
  // The rear panel is chassis skin. It has no place in a logical grouping,
  // and the cages would have to be drawn in a NUMA column to appear at all,
  // which would assert something about them that this view is not about.
  const showPhysical = layers.includes("cabling") && !byNuma;
  const height = chassisHeight + (showPhysical ? REAR_PANEL_H : 0);

  const { placed, groups: boundaries } = useMemo(
    () =>
      byNuma
        ? layoutByNuma(topology, width, chassisHeight)
        : layout(topology, width, chassisHeight, showPhysical),
    [byNuma, topology, width, chassisHeight, showPhysical],
  );

  // Latest-value refs so D3 handlers never close over stale props.
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  useEffect(() => {
    if (!svgRef.current || width === 0) return;
    const svg = d3.select(svgRef.current);
    svg.selectAll("*").remove();

    const byId = new Map(placed.map((p) => [p.id, p]));

    const isDimmed = (id: string) => {
      if (pathNodes.length > 0) return !pathNodes.includes(id);
      return highlights.length > 0 && !highlights.includes(id);
    };

    // --- chassis trays ---------------------------------------------------
    const bands = svg.append("g").attr("class", "zones");
    // Tray bands describe physical placement, so they are drawn only in the
    // cross-section. In the NUMA view the domain boundaries do that job.
    const trays: Array<[string, number, number]> = byNuma
      ? []
      : [
          ["CPU TRAY", 0.0, 0.26],
          ["GPU TRAY (HGX BASEBOARD)", 0.62, 1.0],
        ];
    trays.forEach(([name, from, to]) => {
      bands
        .append("rect")
        .attr("x", 4)
        .attr("y", 24 + (chassisHeight - 48) * from)
        .attr("width", Math.max(width - 8, 0))
        .attr("height", Math.max((chassisHeight - 48) * (to - from), 0))
        .attr("fill", "#0d1117")
        .attr("stroke", "#1f2733")
        .attr("rx", 6);
      bands
        .append("text")
        // Nudged clear of the cable harness lane when the rear panel is on.
        // The label moves; the tray rect does not.
        .attr("x", showPhysical ? 26 : 12)
        .attr("y", 24 + (chassisHeight - 48) * from + 14)
        .attr("fill", "#52606d")
        .attr("font-size", 10)
        .attr("font-family", "JetBrains Mono, monospace")
        .text(name);
    });

    if (showPhysical) {
      const panelY = rearPanelY(chassisHeight);
      bands
        .append("line")
        .attr("x1", 4)
        .attr("x2", Math.max(width - 4, 4))
        .attr("y1", panelY)
        .attr("y2", panelY)
        .attr("stroke", "#58a6ff")
        .attr("stroke-width", 2)
        .attr("opacity", 0.5);
    }

    // --- groupings -------------------------------------------------------
    // A PCIe domain is everything hanging off one switch; a network module is
    // NVIDIA's physical packaging of four adapters. They are different kinds
    // of boundary, so they are drawn differently and both are labelled.
    const groupLayer = svg.append("g").attr("class", "groups");
    boundaries.forEach((g) => {
      groupLayer
        .append("rect")
        .attr("x", g.x)
        .attr("y", g.y)
        .attr("width", Math.max(g.w, 0))
        .attr("height", Math.max(g.h, 0))
        .attr("rx", 6)
        .attr("fill", GROUP_STYLE[g.style].fill)
        .attr("stroke", GROUP_STYLE[g.style].stroke)
        .attr("stroke-dasharray", GROUP_STYLE[g.style].dash)
        .attr("stroke-width", 1);
      if (g.label) {
        groupLayer
          .append("text")
          .attr("x", g.x + 6)
          .attr("y", g.y + 12)
          .attr("fill", GROUP_STYLE[g.style].text)
          .attr("font-size", 8.5)
          .attr("font-family", "JetBrains Mono, monospace")
          .text(g.label);
      }
    });

    // Label one PCIe domain so the dashed brackets read as what they are.
    const firstDomain = boundaries.find((g) => g.style === "pcie");
    if (firstDomain) {
      groupLayer
        .append("text")
        .attr("x", firstDomain.x + 4)
        .attr("y", firstDomain.y - 4)
        .attr("fill", "#6b7a99")
        .attr("font-size", 8.5)
        .attr("font-family", "JetBrains Mono, monospace")
        .text("PCIe DOMAIN - 2 GPUs + 2 adapters per switch");
    }

    // Drawn after the panel rect, or the rect's fill would cover it.
    if (showPhysical) {
      groupLayer
        .append("text")
        .attr("x", Math.max(width - 10, 10))
        .attr("y", rearPanelY(chassisHeight) + 114)
        .attr("text-anchor", "end")
        .attr("fill", "#5d86ab")
        .attr("font-size", 9)
        .attr("font-family", "JetBrains Mono, monospace")
        .text("OUTSIDE THE CHASSIS -> the leaf that serves each rail");
    }

    // --- edges ----------------------------------------------------------
    const edgeLayer = svg.append("g").attr("class", "edges");
    const drawn = topology.edges.filter(
      (e) => layers.includes(e.kind) && e.kind !== "cabling",
    );

    const edgePath = (e: InternalEdge): string => {
      const a = byId.get(e.from);
      const b = byId.get(e.to);
      return a && b ? edgeRoute(a, b, { engine: e.engine }) : "";
    };

    edgeLayer
      .selectAll("path")
      .data(drawn)
      .enter()
      .append("path")
      .attr("d", edgePath)
      .attr("fill", "none")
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
      // A cage's own label goes at the top: the body of the box is taken by
      // the two engine sub-rects.
      .attr("y", (d: Placed) => (d.kind === "osfp-cage" ? 11 : d.h / 2 + 4))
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

    // Twin-port, drawn rather than written: one cage, two independent optical
    // engines, each taking four of the eight lanes.
    const cageGroups = groups.filter((d: Placed) => d.kind === "osfp-cage");
    for (const side of [0, 1] as const) {
      cageGroups
        .append("rect")
        .attr("x", (d: Placed) => (side === 0 ? 4 : d.w / 2 + 2))
        .attr("y", 14)
        .attr("width", (d: Placed) => Math.max(d.w / 2 - 6, 0))
        .attr("height", (d: Placed) => Math.max(d.h - 18, 0))
        .attr("rx", 3)
        .attr("fill", "none")
        .attr("stroke", "#58a6ff")
        .attr("stroke-width", 1)
        .attr("opacity", (d: Placed) => (isDimmed(d.id) ? 0.2 : 0.7))
        .attr("pointer-events", "none");
      cageGroups
        .append("text")
        .attr("x", (d: Placed) => (side === 0 ? d.w / 4 : (d.w * 3) / 4))
        .attr("y", (d: Placed) => d.h - 7)
        .attr("text-anchor", "middle")
        .attr("fill", "#8cc2ff")
        .attr("font-size", 8)
        .attr("font-family", "JetBrains Mono, monospace")
        .attr("pointer-events", "none")
        .attr("opacity", (d: Placed) => (isDimmed(d.id) ? 0.3 : 1))
        .text("4x100G");
    }

    // --- cabling, drawn ABOVE the boxes ----------------------------------
    // A cable out of the chassis crosses the GPU tray. Behind the boxes it
    // would vanish into an NVSwitch and look like it ends there; over them it
    // reads as what it is -- a run passing through on its way to the rear.
    if (showPhysical) {
      const cables = topology.edges.filter((e) => e.kind === "cabling");
      svg
        .append("g")
        .attr("class", "cabling")
        .selectAll("path")
        .data(cables)
        .enter()
        .append("path")
        .attr("d", edgePath)
        .attr("fill", "none")
        .attr("stroke", (e: InternalEdge) =>
          pathEdges.includes(e.id) ? PATH_COLOR : EDGE_STYLE.cabling.color,
        )
        .attr("stroke-width", (e: InternalEdge) =>
          pathEdges.includes(e.id) ? 3 : EDGE_STYLE.cabling.width,
        )
        // Every cabling edge is inferred, so every one of them is dashed:
        // the attachment to the fabric is a model, and it looks like one.
        .attr("stroke-dasharray", (e: InternalEdge) =>
          e.sourcing === "inferred" ? "4 3" : null,
        )
        .attr("pointer-events", "none")
        .attr("opacity", (e: InternalEdge) => {
          if (pathEdges.length > 0) return pathEdges.includes(e.id) ? 1 : 0.05;
          const touchesSelection =
            selectedId && (e.from === selectedId || e.to === selectedId);
          if (touchesSelection) return 0.95;
          if (selectedId) return 0.08;
          return 0.5;
        });
    }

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
    chassisHeight,
    byNuma,
    showPhysical,
    highlights,
    selectedId,
    layers,
    pathEdges,
    pathNodes,
    boundaries,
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
