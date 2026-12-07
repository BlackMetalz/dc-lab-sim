import { describe, it, expect } from "vitest";
import { DGX_H100_INTERNALS } from "../../data/dgxInternals";
import { GROUP_STYLE, layout } from "../dgxDiagramLayout";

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
