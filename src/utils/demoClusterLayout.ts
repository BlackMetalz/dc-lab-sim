/**
 * Where every box goes, worked out without touching the DOM.
 *
 * `dgxDiagramLayout.ts` set the pattern: layout is a pure function of the
 * data and the canvas size, so it can be unit tested and so the D3 effect is
 * left with nothing to decide. This one adds two things that view needs and
 * that one did not: tier bands that vary per fabric, and bundle aggregation.
 *
 * Aggregation is the reason the compute fabric is readable at all. Thirty
 * nodes on eight rails is 240 physical links, and drawing 240 lines produces
 * a grey wash with no information in it. Drawn per rack it is 64 lines, each
 * labelled with what it stands for, which is both legible and still true.
 */

import {
  DEMO_CLUSTER,
  type DemoBundle,
  type DemoCluster,
  type DemoDevice,
  type DemoFabricId,
} from "@/data/demoCluster";

export interface PlacedBox {
  id: string;
  /** Label drawn inside the box; the inspector carries the full name. */
  label: string;
  /** Smaller text under the label, omitted when the box is too short. */
  sublabel?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  device?: DemoDevice;
  /** Set when the box stands for several devices, e.g. a rack of nodes. */
  memberIds?: string[];
  kind: "device" | "group";
}

export interface PlacedBand {
  id: string;
  label: string;
  /** Hugs the boxes rather than spanning the canvas, so the mesh crossing
   * the gap below does not appear to run through a labelled container. */
  x: number;
  width: number;
  y: number;
  height: number;
}

export interface PlacedLink {
  id: string;
  from: string;
  to: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  linkCount: number;
  rateGbs: number;
  label: string;
  bundleIds: string[];
  /** True when any contributing bundle is inferred rather than documented. */
  inferred: boolean;
  /**
   * False when the line is part of a uniform mesh summarised once instead.
   * Forty-eight identical "5x 800G" labels say nothing that one of them
   * does not, and they say it on top of the lines.
   */
  labelled: boolean;
}

/**
 * One caption standing in for a whole uniform mesh, placed in the gap the
 * mesh crosses.
 */
export interface MeshNote {
  id: string;
  x: number;
  y: number;
  text: string;
}

export interface DemoLayout {
  width: number;
  height: number;
  boxes: PlacedBox[];
  bands: PlacedBand[];
  links: PlacedLink[];
  meshNotes: MeshNote[];
}

const BOX_H = 38;
const GROUP_H = 54;
const GAP_X = 10;
const PAD_X = 24;

/** Rows are fractions of the canvas, so the picture scales with the panel. */
const row = (height: number, fraction: number): number =>
  Math.round(height * fraction);

/**
 * One tier of boxes, spread evenly across the canvas.
 *
 * Boxes shrink rather than overflow: thirty nodes in a row at 1400px is 44px
 * each, which is enough for "n07" and nothing else, and that is the right
 * trade because the alternative is a horizontal scrollbar nobody finds.
 */
function placeRow(
  entries: Array<{
    id: string;
    label: string;
    sublabel?: string;
    device?: DemoDevice;
    memberIds?: string[];
  }>,
  y: number,
  width: number,
  boxHeight: number,
  kind: PlacedBox["kind"],
): PlacedBox[] {
  if (entries.length === 0) return [];
  const usable = width - PAD_X * 2;
  const boxWidth = Math.max(
    28,
    Math.min(160, (usable - GAP_X * (entries.length - 1)) / entries.length),
  );
  const span = boxWidth * entries.length + GAP_X * (entries.length - 1);
  const startX = Math.round((width - span) / 2);

  return entries.map((entry, i) => ({
    ...entry,
    x: Math.round(startX + i * (boxWidth + GAP_X)),
    y,
    width: Math.round(boxWidth),
    height: boxHeight,
    kind,
  }));
}

/** A band drawn around a row, with a little breathing room either side. */
function bandFor(
  label: string,
  placed: PlacedBox[],
  boxHeight: number,
): PlacedBand {
  const left = Math.min(...placed.map((b) => b.x));
  const right = Math.max(...placed.map((b) => b.x + b.width));
  return {
    id: `band-${label}`,
    label,
    x: left - 12,
    width: right - left + 24,
    y: placed[0].y - 18,
    height: boxHeight + 26,
  };
}

/**
 * Collapse bundles onto the boxes that are actually drawn.
 *
 * Several bundles can land on the same pair of boxes once nodes are grouped
 * into racks. They are summed rather than drawn on top of each other, and the
 * label says how many links the one line stands for.
 */
function aggregateLinks(
  bundles: DemoBundle[],
  boxForDevice: Map<string, PlacedBox>,
): PlacedLink[] {
  const merged = new Map<string, PlacedLink>();

  for (const bundle of bundles) {
    const a = boxForDevice.get(bundle.from);
    const b = boxForDevice.get(bundle.to);
    if (!a || !b || a.id === b.id) continue;

    const key = `${a.id}|${b.id}`;
    const existing = merged.get(key);
    if (existing) {
      existing.linkCount += bundle.linkCount;
      existing.bundleIds.push(bundle.id);
      existing.inferred ||= bundle.sourcing === "inferred";
      existing.rateGbs = Math.min(existing.rateGbs, bundle.rateGbs);
    } else {
      merged.set(key, {
        id: key,
        from: a.id,
        to: b.id,
        x1: a.x + a.width / 2,
        y1: a.y + a.height / 2,
        x2: b.x + b.width / 2,
        y2: b.y + b.height / 2,
        linkCount: bundle.linkCount,
        rateGbs: bundle.rateGbs,
        label: "",
        bundleIds: [bundle.id],
        inferred: bundle.sourcing === "inferred",
        labelled: true,
      });
    }
  }

  for (const link of merged.values()) {
    link.label = `${link.linkCount}x ${link.rateGbs}G`;
  }
  return [...merged.values()];
}

const deviceSublabel = (d: DemoDevice): string | undefined =>
  d.kind === "switch" ? d.model : undefined;

/**
 * Lay out one fabric.
 *
 * Each fabric gets its own arrangement rather than a shared one, because the
 * shapes genuinely differ: compute is two tiers over a row of racks, storage
 * is one tier with endpoints on both sides of it, and the border is a chain.
 * A single generic layout would have to average them and would read as none
 * of them.
 */
export function layoutFabric(
  fabric: DemoFabricId,
  width: number,
  height: number,
  cluster: DemoCluster = DEMO_CLUSTER,
): DemoLayout {
  const boxes: PlacedBox[] = [];
  const bands: PlacedBand[] = [];
  const boxForDevice = new Map<string, PlacedBox>();

  const onFabric = cluster.devices.filter((d) => d.fabrics.includes(fabric));
  const pick = (test: (d: DemoDevice) => boolean) => onFabric.filter(test);
  const asEntries = (list: DemoDevice[]) =>
    list.map((d) => ({
      id: d.id,
      label: d.label,
      sublabel: deviceSublabel(d),
      device: d,
    }));

  const addRow = (
    list: DemoDevice[],
    fraction: number,
    bandLabel?: string,
  ): PlacedBox[] => {
    const placed = placeRow(
      asEntries(list),
      row(height, fraction),
      width,
      BOX_H,
      "device",
    );
    for (const box of placed) {
      boxes.push(box);
      if (box.device) boxForDevice.set(box.device.id, box);
    }
    if (bandLabel && placed.length) {
      bands.push(bandFor(bandLabel, placed, BOX_H));
    }
    return placed;
  };

  /** Nodes are drawn per rack: 30 boxes of lines is a wash, 8 is a diagram. */
  const addRackRow = (fraction: number, bandLabel: string) => {
    const racks = cluster.racks.filter((r) => r.kind === "compute");
    const entries = racks.map((rack) => {
      const members = rack.deviceIds.filter((id) => id.startsWith("node-"));
      return {
        id: rack.id,
        label: rack.label.replace("Compute rack ", "Rack "),
        sublabel: `${members.length} nodes`,
        memberIds: members,
      };
    });
    const placed = placeRow(
      entries,
      row(height, fraction),
      width,
      GROUP_H,
      "group",
    );
    for (const box of placed) {
      boxes.push(box);
      for (const member of box.memberIds ?? []) boxForDevice.set(member, box);
    }
    bands.push(bandFor(bandLabel, placed, GROUP_H));
  };

  /**
   * Row order per fabric, as fractions of the canvas.
   *
   * The compute racks deliberately sit directly under the leaf row they talk
   * to, with the appliances below them, rather than the other way round. Put
   * a row of subnet managers between the leaves and the racks and all sixty
   * node bundles cross it, which makes a row with four cables in it look
   * like the busiest thing on the page.
   */
  const plans: Record<
    DemoFabricId,
    Array<[number, string, "racks" | ((d: DemoDevice) => boolean)]>
  > = {
    compute: [
      [0.06, "Spine", (d) => d.id.startsWith("cs-")],
      [0.32, "Leaf, one per rail", (d) => d.id.startsWith("cl-")],
      [0.58, "Compute racks", "racks"],
      [0.88, "Subnet manager", (d) => d.kind === "ufm"],
    ],
    storage: [
      [0.06, "Filesystem", (d) => d.kind === "hps-appliance"],
      [0.3, "Single tier, no spine", (d) => d.id.startsWith("sl-")],
      [0.56, "Compute racks", "racks"],
      [
        0.87,
        "Control plane and subnet manager",
        (d) => d.kind === "control-plane" || d.kind === "ufm",
      ],
    ],
    "in-band": [
      [0.05, "Spine", (d) => d.id.startsWith("is-")],
      [0.25, "Leaf", (d) => d.id.startsWith("il-") || d.id.startsWith("ol-")],
      [0.47, "Compute racks", "racks"],
      [
        0.72,
        "Control plane, home storage, subnet managers",
        (d) =>
          d.kind === "control-plane" || d.kind === "nfs" || d.kind === "ufm",
      ],
      [0.9, "Object storage", (d) => d.kind === "object-node"],
    ],
    oob: [
      [0.05, "In-band spine", (d) => d.id.startsWith("is-")],
      [
        0.26,
        "Access switches, one per rack",
        (d) => d.kind === "switch" && d.model === "SN2201",
      ],
      [0.48, "Compute racks", "racks"],
      [
        0.73,
        "Appliances and control plane",
        (d) =>
          d.kind !== "switch" && d.kind !== "compute-node" && d.kind !== "pdu",
      ],
      [0.9, "Rack power", (d) => d.kind === "pdu"],
    ],
    border: [
      [0.1, "Outside the cluster", (d) => d.kind === "external"],
      [
        // Firewalls and bastions share a row deliberately. On separate rows
        // the firewall-to-border-leaf line runs straight through a bastion
        // box, which reads as a hop it is not: admin sessions terminate on
        // the bastion, they do not pass through it.
        0.38,
        "Firewall pair and admin access",
        (d) => d.kind === "firewall" || d.kind === "bastion",
      ],
      [0.68, "Border leaf", (d) => d.id.startsWith("bl-")],
      [0.92, "In-band spine", (d) => d.id.startsWith("is-")],
    ],
  };

  for (const [fraction, label, what] of plans[fabric]) {
    if (what === "racks") addRackRow(fraction, label);
    else addRow(pick(what), fraction, label);
  }

  const links = aggregateLinks(
    cluster.bundles.filter((b) => b.fabric === fabric),
    boxForDevice,
  );
  const meshNotes = summariseMeshes(links, boxes, width);

  return { width, height, boxes, bands, links, meshNotes };
}

/**
 * Replace a uniform mesh's labels with one caption.
 *
 * Eight leaves to six spines at five links each is forty-eight lines
 * carrying the identical string. Drawn per line they are illegible and they
 * obscure the lines they describe; drawn once, in the gap the mesh crosses,
 * they say the same thing and the mesh stays readable.
 */
function summariseMeshes(
  links: PlacedLink[],
  boxes: PlacedBox[],
  width: number,
): MeshNote[] {
  const rowOf = new Map(boxes.map((b) => [b.id, b.y]));
  const groups = new Map<string, PlacedLink[]>();
  for (const link of links) {
    const a = rowOf.get(link.from);
    const b = rowOf.get(link.to);
    if (a === undefined || b === undefined) continue;
    // Grouped by rate as well as by row pair: the spine row carries both
    // 100G uplinks and 1G management drops, and one caption covering both
    // can only call them "mixed", which tells a reader nothing.
    const key = `${Math.min(a, b)}|${Math.max(a, b)}|${link.rateGbs}`;
    groups.set(key, [...(groups.get(key) ?? []), link]);
  }

  const notes: MeshNote[] = [];
  for (const [key, group] of groups) {
    if (group.length <= 4) continue;

    const fromCount = new Set(group.map((l) => l.from)).size;
    const toCount = new Set(group.map((l) => l.to)).size;
    const rates = new Set(group.map((l) => l.rateGbs));
    const labels = new Set(group.map((l) => l.label));
    const totalLinks = group.reduce((n, l) => n + l.linkCount, 0);
    for (const link of group) link.labelled = false;

    // A caption has to survive the ragged case. Thirty nodes over eight
    // racks leaves the last rack holding two, so the rack-to-leaf bundles
    // are not all the same size - and that is exactly the kind of detail a
    // caption claiming "4x 800G each" would quietly erase.
    const rate = rates.size === 1 ? `${[...rates][0]}G` : "mixed rates";
    let text: string;
    if (fromCount * toCount === group.length && labels.size === 1) {
      text = `${fromCount} x ${toCount} full mesh, ${group[0].label} each - ${totalLinks} links`;
    } else if (fromCount === group.length && toCount === group.length) {
      // One line each, not a mesh. Calling eight rack-to-switch cables an
      // "8 x 8" implies sixty-four of them, which is a factor of eight.
      text = `${group.length} pairs, one each - ${totalLinks} links at ${rate}`;
    } else {
      text = `${fromCount} x ${toCount}, ${group.length} bundles - ${totalLinks} links at ${rate}`;
    }

    const [topY, bottomY] = key.split("|").map(Number);
    notes.push({
      id: `mesh-${key}`,
      x: Math.round(width / 2),
      y: Math.round((topY + bottomY) / 2),
      text,
    });
  }

  return notes;
}

export interface RackSlot {
  deviceId: string;
  label: string;
  rackUnits: number;
}

export interface PlacedRack {
  id: string;
  label: string;
  kind: string;
  powerKw: number;
  x: number;
  y: number;
  width: number;
  height: number;
  slots: Array<RackSlot & { y: number; height: number }>;
  /** Rack units left over, which is the number people actually ask for. */
  freeUnits: number;
}

export const RACK_UNITS = 42;

/**
 * Rack elevations, drawn to scale in rack units.
 *
 * Power is the point of this view rather than cabling: eight-rack compute
 * rows at four nodes each are a fine drawing and a 60 kW-per-rack problem,
 * and the second fact is invisible in every other view here.
 */
export function layoutRacks(
  width: number,
  cluster: DemoCluster = DEMO_CLUSTER,
): { width: number; height: number; racks: PlacedRack[] } {
  const racks = cluster.racks;
  // Wider than strictly necessary: a rack column under about 190px cannot
  // fit a device name, and an unlabelled 1U sliver is not worth drawing.
  const columns = Math.max(1, Math.min(racks.length, Math.floor(width / 190)));
  const colWidth = Math.floor((width - PAD_X * 2) / columns);
  const rackWidth = colWidth - 16;
  const unitHeight = 11;
  const rackHeight = RACK_UNITS * unitHeight;
  const rowHeight = rackHeight + 64;

  const placed: PlacedRack[] = racks.map((rack, i) => {
    const col = i % columns;
    const rowIndex = Math.floor(i / columns);
    const x = PAD_X + col * colWidth;
    const y = 34 + rowIndex * rowHeight;

    let usedUnits = 0;
    const slots = rack.deviceIds
      .map((id) => cluster.devices.find((d) => d.id === id))
      .filter((d): d is DemoDevice => Boolean(d) && (d?.rackUnits ?? 0) > 0)
      .map((device) => {
        const units = device.rackUnits ?? 1;
        const slot = {
          deviceId: device.id,
          label: device.label,
          rackUnits: units,
          // Filled from the bottom, the way a rack is actually built.
          y: y + rackHeight - (usedUnits + units) * unitHeight,
          height: units * unitHeight - 1,
        };
        usedUnits += units;
        return slot;
      });

    return {
      id: rack.id,
      label: rack.label,
      kind: rack.kind,
      powerKw: rack.powerKw,
      x,
      y,
      width: rackWidth,
      height: rackHeight,
      slots,
      freeUnits: RACK_UNITS - usedUnits,
    };
  });

  const rows = Math.ceil(racks.length / columns);
  return { width, height: 34 + rows * rowHeight, racks: placed };
}
