import { describe, it, expect } from "vitest";
import { layoutFabric, layoutRacks, RACK_UNITS } from "../demoClusterLayout";
import {
  ALL_FABRICS,
  DEMO_CLUSTER,
  NODE_COUNT,
  COMPUTE_RACK_COUNT,
} from "@/data/demoCluster";

const W = 1400;
const H = 760;

describe("layoutFabric", () => {
  it("places something for every fabric", () => {
    for (const fabric of ALL_FABRICS) {
      const layout = layoutFabric(fabric, W, H);
      expect(layout.boxes.length, fabric).toBeGreaterThan(0);
      expect(layout.links.length, fabric).toBeGreaterThan(0);
    }
  });

  it("keeps every box inside the canvas", () => {
    for (const fabric of ALL_FABRICS) {
      for (const box of layoutFabric(fabric, W, H).boxes) {
        expect(box.x, `${fabric} ${box.id}`).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, `${fabric} ${box.id}`).toBeLessThanOrEqual(W);
        expect(box.y + box.height, `${fabric} ${box.id}`).toBeLessThanOrEqual(
          H,
        );
      }
    }
  });

  it("never overlaps two boxes in the same row", () => {
    for (const fabric of ALL_FABRICS) {
      const rows = new Map<number, Array<{ x: number; width: number }>>();
      for (const box of layoutFabric(fabric, W, H).boxes) {
        rows.set(box.y, [...(rows.get(box.y) ?? []), box]);
      }
      for (const [y, boxes] of rows) {
        const sorted = [...boxes].sort((a, b) => a.x - b.x);
        for (let i = 1; i < sorted.length; i++) {
          expect(sorted[i].x, `${fabric} row ${y}`).toBeGreaterThanOrEqual(
            sorted[i - 1].x + sorted[i - 1].width,
          );
        }
      }
    }
  });

  it("draws nodes as racks so the compute fabric stays legible", () => {
    const layout = layoutFabric("compute", W, H);
    const groups = layout.boxes.filter((b) => b.kind === "group");
    expect(groups).toHaveLength(COMPUTE_RACK_COUNT);
    expect(groups.reduce((n, g) => n + (g.memberIds?.length ?? 0), 0)).toBe(
      NODE_COUNT,
    );
    // 240 node links collapse to one line per rack and leaf.
    const nodeLines = layout.links.filter((l) => l.from.startsWith("rack-"));
    expect(nodeLines).toHaveLength(COMPUTE_RACK_COUNT * 8);
  });

  it("labels every aggregated line with the links it stands for", () => {
    for (const fabric of ALL_FABRICS) {
      for (const link of layoutFabric(fabric, W, H).links) {
        expect(link.label, link.id).toMatch(/^\d+x \d+G$/);
        expect(link.linkCount, link.id).toBeGreaterThan(0);
        expect(link.bundleIds.length, link.id).toBeGreaterThan(0);
      }
    }
  });

  it("captions a mesh once instead of labelling every line in it", () => {
    const layout = layoutFabric("compute", W, H);
    // 8 leaves x 6 spines and 8 racks x 8 leaves are both meshes.
    expect(layout.meshNotes.length).toBeGreaterThanOrEqual(2);
    const meshed = layout.links.filter((l) => !l.labelled);
    expect(meshed.length).toBeGreaterThan(100);
    expect(
      layout.meshNotes.some((n) =>
        n.text.includes("8 x 6 full mesh, 5x 800G each"),
      ),
    ).toBe(true);
  });

  it("does not call a one-to-one pairing a mesh", () => {
    // Eight racks each cabled to their own access switch is eight lines.
    // Captioning it "8 x 8" implies sixty-four.
    const note = layoutFabric("oob", W, H).meshNotes.find((n) =>
      n.text.includes("pairs"),
    );
    expect(note).toBeDefined();
    expect(note!.text).toMatch(/^\d+ pairs, one each - \d+ links at \d+G$/);
  });

  it("does not claim uniformity the ragged last rack breaks", () => {
    // 30 over 4 leaves the last rack holding two, so the rack-to-leaf
    // bundles are not all 4x and the caption must not say they are.
    const layout = layoutFabric("compute", W, H);
    const rackNote = layout.meshNotes.find((n) => n.text.includes("8 x 8"));
    expect(rackNote).toBeDefined();
    expect(rackNote!.text).not.toContain("each");
    expect(rackNote!.text).toContain("240 links");
  });

  it("loses no links to aggregation", () => {
    for (const fabric of ALL_FABRICS) {
      const layout = layoutFabric(fabric, W, H);
      const drawn = new Set(layout.links.flatMap((l) => l.bundleIds));
      const drawnBoxes = new Set(
        layout.boxes.flatMap((b) => [b.id, ...(b.memberIds ?? [])]),
      );
      const expected = DEMO_CLUSTER.bundles.filter(
        (b) =>
          b.fabric === fabric && drawnBoxes.has(b.from) && drawnBoxes.has(b.to),
      );
      // Everything drawable is drawn; a bundle whose ends land in the same
      // box (two nodes in one rack) has nothing to draw and is excluded.
      const sameBox = expected.filter((b) => {
        const boxOf = (id: string) =>
          layout.boxes.find(
            (box) => box.id === id || box.memberIds?.includes(id),
          )?.id;
        return boxOf(b.from) === boxOf(b.to);
      });
      expect(drawn.size, fabric).toBe(expected.length - sameBox.length);
    }
  });

  it("scales with the canvas", () => {
    const narrow = layoutFabric("compute", 700, H);
    const wide = layoutFabric("compute", 1600, H);
    const narrowBox = narrow.boxes.find((b) => b.id === "cl-01");
    const wideBox = wide.boxes.find((b) => b.id === "cl-01");
    expect(wideBox!.width).toBeGreaterThan(narrowBox!.width);
  });
});

describe("layoutRacks", () => {
  it("never overfills a rack", () => {
    for (const rack of layoutRacks(1400).racks) {
      expect(rack.freeUnits, rack.id).toBeGreaterThanOrEqual(0);
      expect(rack.freeUnits, rack.id).toBeLessThanOrEqual(RACK_UNITS);
    }
  });

  it("stacks slots from the bottom without overlapping", () => {
    for (const rack of layoutRacks(1400).racks) {
      const sorted = [...rack.slots].sort((a, b) => b.y - a.y);
      for (let i = 1; i < sorted.length; i++) {
        expect(sorted[i].y + sorted[i].height, rack.id).toBeLessThanOrEqual(
          sorted[i - 1].y + 1,
        );
      }
      for (const slot of rack.slots) {
        expect(slot.y, `${rack.id} ${slot.deviceId}`).toBeGreaterThanOrEqual(
          rack.y,
        );
      }
    }
  });

  it("carries the power figure that makes the view worth having", () => {
    const compute = layoutRacks(1400).racks.filter((r) => r.kind === "compute");
    expect(compute).toHaveLength(COMPUTE_RACK_COUNT);
    expect(Math.max(...compute.map((r) => r.powerKw))).toBeGreaterThan(50);
  });
});
