import { describe, it, expect } from "vitest";
import { DGX_H100_INTERNALS } from "../../data/dgxInternals";
import {
  GROUP_STYLE,
  REAR_PANEL_H,
  layout,
  rearPanelY,
} from "../dgxDiagramLayout";

const topo = DGX_H100_INTERNALS;

/** The width/height the component would pass at a 900px container. */
const W = 900;
const H = Math.round(Math.min(Math.max(W * 0.52, 430), 600));

const byId = (l: ReturnType<typeof layout>, id: string) => {
  const p = l.placed.find((n) => n.id === id);
  if (!p) throw new Error(`no box for ${id}`);
  return p;
};

describe("layout - what gets placed", () => {
  it("places every node the diagram draws, and nothing else", () => {
    const { placed } = layout(topo, W, H);
    const ids = new Set(placed.map((p) => p.id));
    // Every GPU, NVSwitch, CPU socket, PCIe switch and adapter.
    for (let i = 0; i < 8; i++) expect(ids.has(`gpu${i}`)).toBe(true);
    for (let i = 0; i < 4; i++) expect(ids.has(`nvsw${i}`)).toBe(true);
    for (let i = 0; i < 4; i++) expect(ids.has(`pcie-sw${i}`)).toBe(true);
    expect(ids.has("cpu0")).toBe(true);
    expect(ids.has("cpu1")).toBe(true);
    expect(ids.has("hca-mlx5_0")).toBe(true);
    // No box is placed twice.
    expect(ids.size).toBe(placed.length);
  });

  it("gives every box a positive size inside the canvas", () => {
    const { placed } = layout(topo, W, H);
    for (const p of placed) {
      expect(p.w).toBeGreaterThan(0);
      expect(p.h).toBeGreaterThan(0);
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x + p.w).toBeLessThanOrEqual(W);
      expect(p.y).toBeGreaterThanOrEqual(0);
    }
  });

  it("is a pure function of its arguments", () => {
    expect(layout(topo, W, H)).toEqual(layout(topo, W, H));
  });
});

describe("layout - the column grid", () => {
  it("puts each compute adapter directly above its GPU, in the same column", () => {
    const l = layout(topo, W, H);
    for (const gpu of l.placed.filter((p) => p.kind === "gpu")) {
      const nic = byId(l, gpu.pairedAdapterId!);
      expect(nic.x).toBeCloseTo(gpu.x, 5);
      expect(nic.w).toBeCloseTo(gpu.w, 5);
      expect(nic.y).toBeLessThan(gpu.y);
    }
  });

  it("orders the eight GPU columns left to right", () => {
    const l = layout(topo, W, H);
    const xs = Array.from({ length: 8 }, (_, i) => byId(l, `gpu${i}`).x);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    expect(new Set(xs).size).toBe(8);
  });

  it("centres each PCIe switch over the two columns it serves", () => {
    const l = layout(topo, W, H);
    for (let k = 0; k < 4; k++) {
      const sw = byId(l, `pcie-sw${k}`);
      const left = byId(l, `gpu${k * 2}`);
      const right = byId(l, `gpu${k * 2 + 1}`);
      const span = (left.x + (right.x + right.w)) / 2;
      expect(sw.x + sw.w / 2).toBeCloseTo(span, 0);
    }
  });

  it("stacks the rows in physical order: CPUs, switches, NICs, GPUs, NVSwitches", () => {
    const l = layout(topo, W, H);
    const y = (id: string) => byId(l, id).y;
    expect(y("cpu0")).toBeLessThan(y("pcie-sw0"));
    expect(y("pcie-sw0")).toBeLessThan(y("hca-mlx5_0"));
    expect(y("hca-mlx5_0")).toBeLessThan(y("gpu0"));
    expect(y("gpu0")).toBeLessThan(y("nvsw0"));
  });
});

describe("layout - the labelled boundaries", () => {
  it("emits the two Cedar-7 bands, four PCIe brackets and the service shelf", () => {
    const { groups } = layout(topo, W, H);
    const ids = groups.map((g) => g.id);
    expect(ids).toContain("module-0");
    expect(ids).toContain("module-1");
    for (let k = 0; k < 4; k++) expect(ids).toContain(`pcie-domain-${k}`);
    expect(ids.some((id) => id.startsWith("service-"))).toBe(true);
  });

  it("names the Cedar-7 part on the band", () => {
    const { groups } = layout(topo, W, H);
    const band = groups.find((g) => g.id === "module-0")!;
    expect(band.label).toMatch(/CEDAR-7 MODULE 0/);
    expect(band.label).toMatch(/4x ConnectX-7 ASIC/);
    expect(band.label).toMatch(/CPU 0/);
  });

  it("spans each Cedar-7 band across the four columns it packages", () => {
    const l = layout(topo, W, H);
    for (const m of [0, 1]) {
      const band = l.groups.find((g) => g.id === `module-${m}`)!;
      const first = byId(l, `gpu${m * 4}`);
      const last = byId(l, `gpu${m * 4 + 3}`);
      expect(band.x).toBeLessThanOrEqual(first.x);
      expect(band.x + band.w).toBeGreaterThanOrEqual(last.x + last.w);
    }
  });

  it("draws only the PCIe domain dashed, since only it is a logical boundary", () => {
    const { groups } = layout(topo, W, H);
    for (const g of groups) {
      const dashed = GROUP_STYLE[g.style].dash !== null;
      expect(dashed).toBe(g.style === "pcie");
    }
  });

  it("gives every group a style the renderer knows", () => {
    const { groups } = layout(topo, W, H);
    for (const g of groups) expect(GROUP_STYLE[g.style]).toBeDefined();
  });
});

describe("layout - across viewport widths", () => {
  // The component clamps height to [430, 600] and scales rows with it, so the
  // grid has to stay well-formed at both ends of that range.
  for (const width of [360, 768, 1366, 2560]) {
    it(`keeps the grid well-formed at ${width}px`, () => {
      const h = Math.round(Math.min(Math.max(width * 0.52, 430), 600));
      const l = layout(topo, width, h);
      for (const p of l.placed) {
        expect(p.w).toBeGreaterThan(0);
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.x + p.w).toBeLessThanOrEqual(width + 0.001);
      }
      const xs = Array.from({ length: 8 }, (_, i) => byId(l, `gpu${i}`).x);
      expect(xs).toEqual([...xs].sort((a, b) => a - b));
    });
  }
});

const PHYSICAL_KINDS = new Set(["osfp-cage", "fabric-port"]);

describe("layout - the rear panel moves nothing above it", () => {
  it("places every other box in exactly the same spot, layer on or off", () => {
    // The load-bearing property of this whole change, asserted mechanically
    // rather than eyeballed: the strip is a constant band appended below the
    // cross-section, so `layout` gets the same height in both states.
    const on = layout(topo, W, H, true);
    const off = layout(topo, W, H, false);
    expect(on.placed.filter((p) => !PHYSICAL_KINDS.has(p.kind))).toEqual(
      off.placed,
    );
    expect(on.groups.filter((g) => g.id !== "rear-panel")).toEqual(off.groups);
  });

  it("places nothing from the rear panel while the layer is off", () => {
    const { placed, groups } = layout(topo, W, H, false);
    expect(placed.some((p) => PHYSICAL_KINDS.has(p.kind))).toBe(false);
    expect(groups.some((g) => g.id === "rear-panel")).toBe(false);
  });

  it("defaults to off, so an existing caller gets today's layout", () => {
    expect(layout(topo, W, H)).toEqual(layout(topo, W, H, false));
  });
});

describe("layout - the rear panel strip", () => {
  const l = layout(topo, W, H, true);
  const cage = (k: number) => byId(l, `osfp${k}`);
  const rail = (n: number) => byId(l, `rail${n}`);

  it("draws four cages and eight rail ports", () => {
    expect(l.placed.filter((p) => p.kind === "osfp-cage")).toHaveLength(4);
    expect(l.placed.filter((p) => p.kind === "fabric-port")).toHaveLength(8);
    expect(l.groups.some((g) => g.id === "rear-panel")).toBe(true);
  });

  it("sits entirely below the chassis cross-section", () => {
    const panelY = rearPanelY(H);
    for (const p of l.placed.filter((x) => PHYSICAL_KINDS.has(x.kind))) {
      expect(p.y).toBeGreaterThanOrEqual(panelY);
      expect(p.y + p.h).toBeLessThanOrEqual(H + REAR_PANEL_H);
    }
    const strip = l.groups.find((g) => g.id === "rear-panel")!;
    expect(strip.y).toBeGreaterThanOrEqual(panelY);
    expect(strip.y + strip.h).toBeLessThanOrEqual(H + REAR_PANEL_H);
  });

  it("spans each cage across the two adapter columns it serves", () => {
    // This is the 8 / 4 / 2 nesting, encoded as shared column spans rather
    // than nested rectangles.
    for (let k = 0; k < 4; k++) {
      const left = byId(l, `gpu${k * 2}`);
      const right = byId(l, `gpu${k * 2 + 1}`);
      expect(cage(k).x).toBeCloseTo(left.x - 2, 5);
      expect(cage(k).x + cage(k).w).toBeCloseTo(right.x + right.w + 2, 5);
    }
  });

  it("puts cages 2m and 2m+1 together across Cedar-7 band m", () => {
    for (const m of [0, 1]) {
      const band = l.groups.find((g) => g.id === `module-${m}`)!;
      expect(cage(2 * m).x).toBeGreaterThanOrEqual(band.x);
      expect(cage(2 * m + 1).x + cage(2 * m + 1).w).toBeLessThanOrEqual(
        band.x + band.w,
      );
    }
  });

  it("puts rail n in GPU n's column, so the column reads top to bottom", () => {
    for (let n = 0; n < 8; n++) {
      const gpu = byId(l, `gpu${n}`);
      expect(rail(n).x).toBeCloseTo(gpu.x, 5);
      expect(rail(n).w).toBeCloseTo(gpu.w, 5);
    }
  });

  it("keeps the strip's internal offsets constant across widths", () => {
    // Absolute offsets, not fractions: a narrow viewport must not squeeze the
    // rear panel, and the clamp governs the cross-section only.
    const offsets = [360, 768, 1366, 2560].map((w) => {
      const h = Math.round(Math.min(Math.max(w * 0.52, 430), 600));
      const li = layout(topo, w, h, true);
      const c = li.placed.find((p) => p.id === "osfp0")!;
      const r = li.placed.find((p) => p.id === "rail0")!;
      return [c.y - rearPanelY(h), c.h, r.y - rearPanelY(h), r.h];
    });
    for (const o of offsets) expect(o).toEqual(offsets[0]);
  });

  it("knows a rear-panel style, drawn solid like other physical boundaries", () => {
    const strip = l.groups.find((g) => g.id === "rear-panel")!;
    expect(strip.style).toBe("rear-panel");
    expect(GROUP_STYLE["rear-panel"].dash).toBeNull();
    // Not reused from the Cedar-7 band: different kind of boundary.
    expect(GROUP_STYLE["rear-panel"]).not.toEqual(GROUP_STYLE.module);
  });
});
