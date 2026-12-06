/**
 * Cluster Fabric Diagram
 *
 * The cluster scope of the Topology tab, drawn with D3 from the graph in
 * `@/data/clusterTopology`. Where `DGXInternalsDiagram` cuts one chassis
 * open, this one draws what sits between chassis: the compute fabric above
 * the node row, the storage and management networks below it.
 *
 * The four networks are drawn as separate link layers on a shared set of
 * components, because that is what they are -- separate cabling between the
 * same machines. Toggling them one at a time is the point of the view.
 */

import React, { useEffect, useMemo, useRef } from "react";
import * as d3 from "d3";
import { useContainerSize } from "@/hooks/useContainerSize";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import {
  type ClusterComponent,
  type ClusterTopology,
  type FabricLink,
  type FabricNetworkId,
} from "@/data/clusterTopology";
import { isSwitch, ALL_NETWORKS } from "@/data/clusterTopology";
import {
  HOST_STYLE,
  NETWORK_COLOR,
  NETWORK_FILL,
  shortLabel,
} from "@/utils/clusterFabricPresentation";

export interface ClusterFabricDiagramProps {
  topology: ClusterTopology;
  /** Which networks to draw links for. */
  visibleNetworks?: FabricNetworkId[];
  /** Ids to light up, e.g. search hits. */
  highlightedIds?: string[];
  selectedId?: string | null;
  onSelect?: (component: ClusterComponent | null) => void;
  /** Components on a traced route, in order, drawn on top of everything. */
  pathIds?: string[];
}

interface Placed {
  component: ClusterComponent;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Band {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  color: string;
}

const EMPTY_IDS: string[] = [];
const PATH_COLOR = "#ffb020";

function layout(
  topo: ClusterTopology,
  width: number,
  height: number,
): { placed: Placed[]; bands: Band[] } {
  const placed: Placed[] = [];
  const bands: Band[] = [];
  const pad = 24;
  const inner = width - pad * 2;
  const row = (frac: number) => pad + (height - pad * 2) * frac;

  /** Spread boxes evenly inside a horizontal region. */
  const place = (
    items: ClusterComponent[],
    y: number,
    h: number,
    x0: number,
    x1: number,
    maxW: number,
  ) => {
    if (items.length === 0) return;
    const span = x1 - x0;
    const w = Math.min(maxW, span / (items.length + 0.4));
    const gap = (span - items.length * w) / (items.length + 1);
    items.forEach((component, i) => {
      placed.push({ component, x: x0 + gap + i * (w + gap), y, w, h });
    });
  };

  const switchesOn = (network: FabricNetworkId, tier: "spine" | "leaf") =>
    topo.components
      .filter(isSwitch)
      .filter((s) => s.network === network && s.tier === tier);

  const hostsOf = (kind: ClusterComponent["kind"]) =>
    topo.components.filter((c) => c.kind === kind);

  // --- compute fabric, above the node row --------------------------------
  const spines = switchesOn("compute", "spine");
  const leaves = switchesOn("compute", "leaf");
  bands.push({
    id: "band-compute",
    x: pad - 6,
    y: row(0.0),
    w: inner + 12,
    h: row(0.3) - row(0.0),
    label: "COMPUTE FABRIC - InfiniBand, rail-optimized fat-tree",
    color: NETWORK_COLOR.compute,
  });
  place(spines, row(0.035), 30, pad, pad + inner, 150);
  place(leaves, row(0.185), 28, pad, pad + inner, 120);

  // UFM manages the InfiniBand fabric, so it sits with it rather than with
  // the management machines below.
  place(hostsOf("ufm"), row(0.325), 26, pad + inner * 0.62, pad + inner, 100);

  // --- the node row ------------------------------------------------------
  place(hostsOf("dgx"), row(0.45), 36, pad, pad + inner, 130);

  // --- storage and management, below the node row ------------------------
  const third = inner / 3;
  const regions: Array<{
    network: FabricNetworkId;
    label: string;
    x0: number;
  }> = [
    {
      network: "storage",
      label: "STORAGE FABRIC - separate InfiniBand, 2 ports per node",
      x0: pad,
    },
    {
      network: "in-band",
      label: "IN-BAND - 100GbE, bonded",
      x0: pad + third,
    },
    { network: "oob", label: "OUT-OF-BAND - 1GbE", x0: pad + third * 2 },
  ];

  regions.forEach(({ network, label, x0 }) => {
    bands.push({
      id: `band-${network}`,
      x: x0 + 4,
      y: row(0.6),
      w: third - 8,
      h: row(0.95) - row(0.6),
      label,
      color: NETWORK_COLOR[network],
    });
    place(
      switchesOn(network, "leaf"),
      row(0.67),
      28,
      x0 + 10,
      x0 + third - 10,
      130,
    );
  });

  // Storage appliances sit under the storage fabric, head nodes under the
  // in-band network they are reached on.
  place(hostsOf("storage"), row(0.845), 28, pad + 10, pad + third - 10, 130);
  place(
    hostsOf("management"),
    row(0.845),
    28,
    pad + third + 10,
    pad + third * 2 - 10,
    140,
  );

  return { placed, bands };
}

export const ClusterFabricDiagram: React.FC<ClusterFabricDiagramProps> = ({
  topology,
  visibleNetworks,
  highlightedIds,
  selectedId,
  onSelect,
  pathIds,
}) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const { containerRef, width } = useContainerSize(900, 0.6);
  const reducedMotion = useReducedMotion();

  const height = Math.round(Math.min(Math.max(width * 0.62, 520), 720));

  const networks = visibleNetworks?.length ? visibleNetworks : ALL_NETWORKS;
  const highlights = highlightedIds?.length ? highlightedIds : EMPTY_IDS;
  const path = pathIds?.length ? pathIds : EMPTY_IDS;

  const { placed, bands } = useMemo(
    () => layout(topology, width, height),
    [topology, width, height],
  );

  /** Link ids on the traced route: consecutive pairs of path components. */
  const pathLinkIds = useMemo(() => {
    if (path.length < 2) return EMPTY_IDS;
    const ids: string[] = [];
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i];
      const b = path[i + 1];
      const link = topology.links.find(
        (l) => (l.from === a && l.to === b) || (l.from === b && l.to === a),
      );
      if (link) ids.push(link.id);
    }
    return ids;
  }, [path, topology]);

  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  useEffect(() => {
    if (!svgRef.current || width === 0) return;
    const svg = d3.select(svgRef.current);
    svg.selectAll("*").remove();

    const byId = new Map(placed.map((p) => [p.component.id, p]));
    const centre = (p: Placed) => ({ cx: p.x + p.w / 2, cy: p.y + p.h / 2 });

    const isDimmed = (id: string) => {
      if (path.length > 0) return !path.includes(id);
      return highlights.length > 0 && !highlights.includes(id);
    };

    // --- network bands ---------------------------------------------------
    const bandLayer = svg.append("g").attr("class", "bands");
    bands.forEach((band) => {
      const visible = networks.some((n) => band.id === `band-${n}`);
      bandLayer
        .append("rect")
        .attr("x", band.x)
        .attr("y", band.y)
        .attr("width", Math.max(band.w, 0))
        .attr("height", Math.max(band.h, 0))
        .attr("rx", 6)
        .attr("fill", "none")
        .attr("stroke", band.color)
        .attr("stroke-dasharray", "3 4")
        .attr("stroke-width", 1)
        .attr("opacity", visible ? 0.4 : 0.12);
      bandLayer
        .append("text")
        .attr("x", band.x + 7)
        .attr("y", band.y + 13)
        .attr("fill", band.color)
        .attr("font-size", 8.5)
        .attr("font-family", "JetBrains Mono, monospace")
        .attr("opacity", visible ? 0.85 : 0.3)
        .text(band.label);
    });

    // --- links -----------------------------------------------------------
    const drawn = topology.links.filter((l) => networks.includes(l.network));
    svg
      .append("g")
      .attr("class", "links")
      .selectAll("line")
      .data(drawn)
      .enter()
      .append("line")
      .attr("x1", (l: FabricLink) => {
        const p = byId.get(l.from);
        return p ? centre(p).cx : 0;
      })
      .attr("y1", (l: FabricLink) => {
        const p = byId.get(l.from);
        return p ? centre(p).cy : 0;
      })
      .attr("x2", (l: FabricLink) => {
        const p = byId.get(l.to);
        return p ? centre(p).cx : 0;
      })
      .attr("y2", (l: FabricLink) => {
        const p = byId.get(l.to);
        return p ? centre(p).cy : 0;
      })
      .attr("stroke", (l: FabricLink) =>
        pathLinkIds.includes(l.id) ? PATH_COLOR : NETWORK_COLOR[l.network],
      )
      .attr("stroke-width", (l: FabricLink) =>
        pathLinkIds.includes(l.id) ? 3 : 1.1,
      )
      // Inferred wiring is dashed, so a modelled cable never looks published.
      .attr("stroke-dasharray", (l: FabricLink) =>
        l.sourcing === "inferred" ? "4 3" : null,
      )
      .attr("opacity", (l: FabricLink) => {
        if (pathLinkIds.length > 0) {
          return pathLinkIds.includes(l.id) ? 1 : 0.04;
        }
        const touchesSelection =
          selectedId && (l.from === selectedId || l.to === selectedId);
        if (touchesSelection) return 0.95;
        if (selectedId) return 0.05;
        return l.network === "compute" ? 0.16 : 0.3;
      });

    // --- component boxes -------------------------------------------------
    const nodeLayer = svg.append("g").attr("class", "components");
    const boxes = nodeLayer
      .selectAll("g")
      .data(placed, (d) => (d as Placed).component.id)
      .enter()
      .append("g")
      .attr("transform", (d: Placed) => `translate(${d.x},${d.y})`)
      .attr("cursor", "pointer")
      .attr("role", "button")
      .attr("tabindex", 0)
      .attr("aria-label", (d: Placed) => d.component.label)
      .on("click", (_event, d: Placed) => {
        onSelectRef.current?.(
          d.component.id === selectedId ? null : d.component,
        );
      })
      .on("keydown", (event: KeyboardEvent, d: Placed) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelectRef.current?.(
            d.component.id === selectedId ? null : d.component,
          );
        }
      });

    const fillOf = (c: ClusterComponent) =>
      isSwitch(c)
        ? NETWORK_FILL[c.network]
        : (HOST_STYLE[c.kind]?.fill ?? "#222");
    const strokeOf = (c: ClusterComponent) =>
      isSwitch(c)
        ? NETWORK_COLOR[c.network]
        : (HOST_STYLE[c.kind]?.stroke ?? "#555");

    boxes
      .append("rect")
      .attr("width", (d: Placed) => d.w)
      .attr("height", (d: Placed) => d.h)
      .attr("rx", 5)
      .attr("fill", (d: Placed) => fillOf(d.component))
      .attr("stroke", (d: Placed) => {
        if (path.includes(d.component.id)) return PATH_COLOR;
        return d.component.id === selectedId
          ? "#ffffff"
          : strokeOf(d.component);
      })
      .attr("stroke-width", (d: Placed) =>
        path.includes(d.component.id) || d.component.id === selectedId
          ? 2.5
          : 1.3,
      )
      .attr("stroke-dasharray", (d: Placed) =>
        d.component.sourcing === "inferred" ? "5 3" : null,
      )
      .attr("opacity", (d: Placed) => (isDimmed(d.component.id) ? 0.22 : 1));

    boxes
      .append("text")
      .attr("x", (d: Placed) => d.w / 2)
      .attr("y", (d: Placed) => d.h / 2 + 4)
      .attr("text-anchor", "middle")
      .attr("fill", "#e6edf3")
      .attr("font-size", (d: Placed) => (d.w < 90 ? 9 : 10.5))
      .attr("font-family", "JetBrains Mono, monospace")
      .attr("pointer-events", "none")
      .attr("opacity", (d: Placed) => (isDimmed(d.component.id) ? 0.3 : 1))
      .text((d: Placed) => shortLabel(d.component));

    // LID tag on InfiniBand switches, so the diagram and the terminal line up
    // without opening the inspector.
    boxes
      .filter(
        (d: Placed) => isSwitch(d.component) && d.component.lid !== undefined,
      )
      .append("text")
      .attr("x", 5)
      .attr("y", 10)
      .attr("fill", "#7d8590")
      .attr("font-size", 7.5)
      .attr("pointer-events", "none")
      .text((d: Placed) =>
        isSwitch(d.component) ? `lid ${d.component.lid}` : "",
      );

    if (!reducedMotion && selectedId) {
      nodeLayer
        .selectAll("rect")
        .filter((d) => (d as Placed).component.id === selectedId)
        .attr("stroke-opacity", 0.6)
        .transition()
        .duration(600)
        .attr("stroke-opacity", 1);
    }
  }, [
    placed,
    bands,
    topology,
    width,
    height,
    networks,
    highlights,
    selectedId,
    path,
    pathLinkIds,
    reducedMotion,
  ]);

  return (
    <div ref={containerRef} className="w-full" data-tour="cluster-diagram">
      <svg
        ref={svgRef}
        width={width}
        height={height}
        role="img"
        aria-label={`${topology.name} cluster fabric topology`}
        className="w-full"
      />
    </div>
  );
};
