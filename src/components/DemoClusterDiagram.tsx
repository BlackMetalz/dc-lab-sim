/**
 * The demo cluster drawn with D3, one fabric at a time.
 *
 * `ClusterFabricDiagram` toggles four link layers over one shared set of
 * boxes, which works at eight nodes. At thirty, with five networks and a
 * border, the layers stop being separable by eye, so this draws one fabric
 * at a time and arranges the boxes to suit that fabric. Layout is in
 * `demoClusterLayout.ts`; this file only paints.
 */

import React, { useEffect, useMemo, useRef } from "react";
import * as d3 from "d3";
import { useContainerSize } from "@/hooks/useContainerSize";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { DEMO_CLUSTER, type DemoFabricId } from "@/data/demoCluster";
import {
  layoutFabric,
  layoutRacks,
  type PlacedBox,
} from "@/utils/demoClusterLayout";
import {
  FABRIC_COLOR,
  KIND_STYLE,
  PATH_COLOR,
  RACK_KIND_STROKE,
  shortLabel,
} from "@/utils/demoClusterPresentation";

export type DemoClusterScene = DemoFabricId | "racks";

export interface DemoClusterDiagramProps {
  scene: DemoClusterScene;
  /** Ids to keep lit; everything else dims. Empty means no filter. */
  highlightedIds?: string[];
  selectedId?: string | null;
  onSelect?: (deviceId: string | null) => void;
  /** Shift-click: trace from whatever is selected to this device. */
  onTraceTo?: (deviceId: string) => void;
  /** Device ids on a traced route, drawn over everything else. */
  pathIds?: string[];
}

const EMPTY: string[] = [];
const DIMMED = 0.18;

export const DemoClusterDiagram: React.FC<DemoClusterDiagramProps> = ({
  scene,
  highlightedIds = EMPTY,
  selectedId = null,
  onSelect,
  onTraceTo,
  pathIds = EMPTY,
}) => {
  const { containerRef, width } = useContainerSize(900, 0.62);
  const svgRef = useRef<SVGSVGElement>(null);
  const reducedMotion = useReducedMotion();

  // Latest-value ref so the draw effect does not re-run on every parent
  // render just because the callback identity changed.
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onTraceToRef = useRef(onTraceTo);
  onTraceToRef.current = onTraceTo;

  const height = useMemo(
    () => Math.round(Math.min(900, Math.max(560, width * 0.62))),
    [width],
  );

  const model = useMemo(() => {
    if (scene === "racks")
      return { kind: "racks" as const, data: layoutRacks(width) };
    return {
      kind: "fabric" as const,
      data: layoutFabric(scene, width, height),
    };
  }, [scene, width, height]);

  const svgHeight = model.kind === "racks" ? model.data.height : height;

  useEffect(() => {
    const svg = d3.select(svgRef.current);
    svg.selectAll("*").remove();
    if (width <= 0) return;

    const highlighted = new Set(highlightedIds);
    const onPath = new Set(pathIds);
    const filtering = highlighted.size > 0;

    /** A box is lit if nothing is filtering, or it or a member matches. */
    const lit = (box: PlacedBox): boolean =>
      !filtering ||
      highlighted.has(box.id) ||
      (box.memberIds ?? []).some((id) => highlighted.has(id));

    if (model.kind === "racks") {
      const g = svg.append("g");
      for (const rack of model.data.racks) {
        const stroke = RACK_KIND_STROKE[rack.kind] ?? "#6b7280";
        g.append("rect")
          .attr("x", rack.x)
          .attr("y", rack.y)
          .attr("width", rack.width)
          .attr("height", rack.height)
          .attr("rx", 3)
          .attr("fill", "#111827")
          .attr("stroke", stroke)
          .attr("stroke-width", 1);
        g.append("text")
          .attr("x", rack.x + rack.width / 2)
          .attr("y", rack.y - 16)
          .attr("text-anchor", "middle")
          .attr("fill", "#e5e7eb")
          .attr("font-size", 11)
          .text(rack.label);
        g.append("text")
          .attr("x", rack.x + rack.width / 2)
          .attr("y", rack.y - 4)
          .attr("text-anchor", "middle")
          .attr("fill", stroke)
          .attr("font-size", 10)
          .text(`${Math.round(rack.powerKw * 10) / 10} kW`);

        for (const slot of rack.slots) {
          const isLit = !filtering || highlighted.has(slot.deviceId);
          g.append("rect")
            .attr("x", rack.x + 3)
            .attr("y", slot.y)
            .attr("width", rack.width - 6)
            .attr("height", slot.height)
            .attr("rx", 1)
            .attr("fill", slot.deviceId === selectedId ? "#374151" : "#1f2937")
            .attr("stroke", slot.deviceId === selectedId ? "#ffffff" : stroke)
            .attr("stroke-width", slot.deviceId === selectedId ? 1.6 : 0.6)
            .attr("opacity", isLit ? 1 : DIMMED)
            .attr("role", "button")
            .attr("tabindex", 0)
            .attr("aria-label", slot.label)
            .style("cursor", "pointer")
            .on("click", () => onSelectRef.current?.(slot.deviceId))
            .on("keydown", (event: KeyboardEvent) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onSelectRef.current?.(slot.deviceId);
              }
            });
          if (slot.height >= 9) {
            g.append("text")
              .attr("x", rack.x + 7)
              .attr("y", slot.y + slot.height / 2 + 3)
              .attr("fill", "#d1d5db")
              .attr("font-size", 8)
              .attr("pointer-events", "none")
              .attr("opacity", isLit ? 1 : DIMMED)
              .text(shortLabel(slot.label, rack.width - 14));
          }
        }

        if (rack.freeUnits > 0) {
          g.append("text")
            .attr("x", rack.x + rack.width / 2)
            .attr("y", rack.y + rack.height + 14)
            .attr("text-anchor", "middle")
            .attr("fill", "#6b7280")
            .attr("font-size", 9)
            .text(`${rack.freeUnits}U free`);
        }
      }
      return;
    }

    const layout = model.data;
    const color = FABRIC_COLOR[scene as DemoFabricId];
    const boxById = new Map(layout.boxes.map((b) => [b.id, b]));

    // Bands first, so everything else sits on top of them.
    const bandLayer = svg.append("g");
    for (const band of layout.bands) {
      bandLayer
        .append("rect")
        .attr("x", band.x)
        .attr("y", band.y)
        .attr("width", band.width)
        .attr("height", band.height)
        .attr("rx", 4)
        .attr("fill", "none")
        .attr("stroke", "#374151")
        .attr("stroke-dasharray", "3 4")
        .attr("stroke-width", 0.8);
      bandLayer
        .append("text")
        .attr("x", band.x + 8)
        .attr("y", band.y + 11)
        .attr("fill", "#6b7280")
        .attr("font-size", 9)
        .attr("letter-spacing", "0.08em")
        .text(band.label.toUpperCase());
    }

    /**
     * Whether the traced path crosses this fabric at all.
     *
     * Without this, tracing a user session on the border fabric and then
     * switching to compute dims every line on screen to highlight nothing:
     * the view looks broken when the only thing wrong is that the path is
     * somewhere else.
     */
    const onFabricPath = (link: (typeof layout.links)[number]): boolean => {
      if (onPath.size === 0) return false;
      const a = boxById.get(link.from);
      const b = boxById.get(link.to);
      const touches = (box?: PlacedBox, id?: string) =>
        (id !== undefined && onPath.has(id)) ||
        (box?.memberIds ?? []).some((m) => onPath.has(m));
      return touches(a, link.from) && touches(b, link.to);
    };
    const pathCrossesFabric = layout.links.some(onFabricPath);

    const linkLayer = svg.append("g");
    for (const link of layout.links) {
      const a = boxById.get(link.from);
      const b = boxById.get(link.to);
      const onTracedPath = onFabricPath(link);
      const bothLit = lit(a as PlacedBox) && lit(b as PlacedBox);

      linkLayer
        .append("line")
        .attr("x1", link.x1)
        .attr("y1", link.y1)
        .attr("x2", link.x2)
        .attr("y2", link.y2)
        .attr("stroke", onTracedPath ? PATH_COLOR : color)
        .attr("stroke-width", onTracedPath ? 3 : 1)
        .attr("stroke-dasharray", link.inferred ? "4 3" : null)
        .attr(
          "opacity",
          onTracedPath ? 1 : bothLit ? (pathCrossesFabric ? 0.08 : 0.45) : 0.06,
        );

      // Label only thick, individually interesting bundles. Lines that are
      // part of a uniform mesh were captioned once by the layout instead.
      if (link.labelled && link.linkCount >= 3 && bothLit) {
        linkLayer
          .append("text")
          .attr("x", (link.x1 + link.x2) / 2)
          .attr("y", (link.y1 + link.y2) / 2 - 2)
          .attr("text-anchor", "middle")
          .attr("fill", onTracedPath ? PATH_COLOR : "#9ca3af")
          .attr("font-size", 8)
          .attr("pointer-events", "none")
          .attr("opacity", pathCrossesFabric && !onTracedPath ? 0.15 : 0.9)
          .text(link.label);
      }
    }

    // Mesh captions sit between the two rows the mesh crosses, on a plate so
    // the lines underneath do not read through the text.
    //
    // The plate is sized from the character count rather than from getBBox:
    // the app is set in a monospace face, so the arithmetic is exact, and it
    // keeps the diagram renderable where getBBox is not implemented.
    const CAPTION_FONT = 10;
    const CAPTION_ADVANCE = CAPTION_FONT * 0.6;
    for (const note of layout.meshNotes) {
      const plateWidth = note.text.length * CAPTION_ADVANCE + 16;
      linkLayer
        .append("rect")
        .attr("x", note.x - plateWidth / 2)
        .attr("y", note.y - CAPTION_FONT)
        .attr("width", plateWidth)
        .attr("height", CAPTION_FONT + 7)
        .attr("rx", 3)
        .attr("fill", "#0b0f16")
        .attr("stroke", "#374151")
        .attr("stroke-width", 0.7);
      linkLayer
        .append("text")
        .attr("x", note.x)
        .attr("y", note.y)
        .attr("text-anchor", "middle")
        .attr("fill", "#9ca3af")
        .attr("font-size", CAPTION_FONT)
        .attr("pointer-events", "none")
        .text(note.text);
    }

    const boxLayer = svg.append("g");
    for (const box of layout.boxes) {
      const style =
        box.kind === "group"
          ? { fill: "#24331c", stroke: "#76b900" }
          : (KIND_STYLE[box.device!.kind] ?? {
              fill: "#1f2937",
              stroke: "#9ca3af",
            });
      const isSelected = box.id === selectedId;
      const isOnPath =
        pathCrossesFabric &&
        (onPath.has(box.id) ||
          (box.memberIds ?? []).some((id) => onPath.has(id)));
      const opacity = lit(box) ? 1 : DIMMED;

      const group = boxLayer
        .append("g")
        .attr("opacity", opacity)
        .attr("role", "button")
        .attr("tabindex", 0)
        .attr("aria-label", box.label)
        .style("cursor", "pointer")
        .on("click", (event: MouseEvent) => {
          if (event.shiftKey) onTraceToRef.current?.(box.id);
          else onSelectRef.current?.(box.id);
        })
        .on("keydown", (event: KeyboardEvent) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (event.shiftKey) onTraceToRef.current?.(box.id);
            else onSelectRef.current?.(box.id);
          }
        });

      group
        .append("rect")
        .attr("x", box.x)
        .attr("y", box.y)
        .attr("width", box.width)
        .attr("height", box.height)
        .attr("rx", 4)
        .attr("fill", style.fill)
        .attr("stroke", isOnPath ? PATH_COLOR : style.stroke)
        .attr("stroke-width", isOnPath ? 2.5 : 1)
        .attr(
          "stroke-dasharray",
          box.device?.sourcing === "inferred" ? "5 3" : null,
        );

      // Selection is a ring outside the box, not a recoloured border.
      // Overloading the border meant that selecting a box already on the
      // traced path replaced its amber with white, breaking the path
      // exactly where the reader was looking hardest.
      if (isSelected) {
        group
          .append("rect")
          .attr("x", box.x - 3.5)
          .attr("y", box.y - 3.5)
          .attr("width", box.width + 7)
          .attr("height", box.height + 7)
          .attr("rx", 6)
          .attr("fill", "none")
          .attr("stroke", "#ffffff")
          .attr("stroke-width", 1.5)
          .attr("pointer-events", "none");
      }

      group
        .append("text")
        .attr("x", box.x + box.width / 2)
        .attr(
          "y",
          box.y + (box.sublabel && box.height > 44 ? 17 : box.height / 2 + 4),
        )
        .attr("text-anchor", "middle")
        .attr("fill", "#e5e7eb")
        .attr("font-size", 10)
        .attr("pointer-events", "none")
        .text(shortLabel(box.label, box.width));

      if (box.sublabel && box.height > 44) {
        group
          .append("text")
          .attr("x", box.x + box.width / 2)
          .attr("y", box.y + 33)
          .attr("text-anchor", "middle")
          .attr("fill", "#9ca3af")
          .attr("font-size", 8)
          .attr("pointer-events", "none")
          .text(shortLabel(box.sublabel, box.width));
      }
    }

    if (!reducedMotion && selectedId) {
      boxLayer
        .selectAll("rect")
        .filter(function () {
          return d3.select(this).attr("stroke") === "#ffffff";
        })
        .attr("stroke-opacity", 0.3)
        .transition()
        .duration(250)
        .attr("stroke-opacity", 1);
    }
  }, [model, scene, width, highlightedIds, selectedId, pathIds, reducedMotion]);

  return (
    <div ref={containerRef} className="w-full">
      <svg
        ref={svgRef}
        width={width}
        height={svgHeight}
        role="img"
        aria-label={
          scene === "racks"
            ? "Rack elevations for the demo cluster"
            : `${DEMO_CLUSTER.fabrics.find((f) => f.id === scene)?.label} diagram`
        }
        data-testid="demo-cluster-svg"
      />
    </div>
  );
};
