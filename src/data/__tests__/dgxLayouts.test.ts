import { describe, it, expect } from "vitest";
import {
  DGX_A100_LAYOUT,
  DGX_H100_LAYOUT,
  DGX_B200_LAYOUT,
  DGX_GB200_LAYOUT,
  DGX_VR200_LAYOUT,
  getLayoutForSystem,
  calculateGPUPositions,
  calculateNVSwitchPositions,
  type DGXLayout,
} from "../dgxLayouts";
import { getHardwareSpecs } from "../hardwareSpecs";

const ALL: Array<[string, DGXLayout]> = [
  ["A100", DGX_A100_LAYOUT],
  ["H100", DGX_H100_LAYOUT],
  ["B200", DGX_B200_LAYOUT],
  ["GB200", DGX_GB200_LAYOUT],
  ["VR200", DGX_VR200_LAYOUT],
];

describe("dgxLayouts", () => {
  it.each(ALL)("%s has 8 GPUs with a position each", (_name, layout) => {
    expect(layout.gpuCount).toBe(8);
    expect(layout.gpuPositions).toHaveLength(8);
    expect(layout.gpuPositions.map((p) => p.gpuIndex)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7,
    ]);
  });

  it.each(ALL)("%s has a position per NVSwitch", (_name, layout) => {
    expect(layout.nvSwitchPositions).toHaveLength(layout.nvSwitchCount);
  });

  it.each(ALL)("%s keeps coordinates normalised to 0..1", (_name, layout) => {
    for (const p of [...layout.gpuPositions, ...layout.nvSwitchPositions]) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(1);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(1);
    }
  });

  it.each(ALL)("%s is all-to-all: 28 unique GPU pairs", (_name, layout) => {
    expect(layout.nvLinkConnections).toHaveLength(28);
    const seen = new Set(
      layout.nvLinkConnections.map((c) => `${c.from}-${c.to}`),
    );
    expect(seen.size).toBe(28);
    // Every pair is ordered low-to-high, and no GPU links to itself.
    for (const c of layout.nvLinkConnections) {
      expect(c.from).toBeLessThan(c.to);
    }
  });

  it.each(ALL)("%s connects every GPU to every other", (_name, layout) => {
    for (let a = 0; a < 8; a++) {
      for (let b = a + 1; b < 8; b++) {
        expect(
          layout.nvLinkConnections.some((c) => c.from === a && c.to === b),
        ).toBe(true);
      }
    }
  });

  it.each([
    ["DGX-A100", 6],
    ["DGX-H100", 4],
    ["DGX-H200", 4],
    ["DGX-B200", 2],
  ] as const)("%s agrees with hardwareSpecs on NVSwitch count", (sys, n) => {
    expect(getLayoutForSystem(sys).nvSwitchCount).toBe(n);
    expect(getHardwareSpecs(sys).nvlink.nvSwitchCount).toBe(n);
  });

  it("maps H200 onto the H100 layout", () => {
    expect(getLayoutForSystem("DGX-H200")).toBe(DGX_H100_LAYOUT);
  });

  it("falls back to A100 for an unknown system", () => {
    expect(getLayoutForSystem("DGX-UNKNOWN")).toBe(DGX_A100_LAYOUT);
  });

  it("scales normalised positions into pixel space", () => {
    const pts = calculateGPUPositions(DGX_H100_LAYOUT, 800, 500);
    expect(pts).toHaveLength(8);
    for (const p of pts) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(800);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(500);
    }
  });

  it("scales NVSwitch positions too", () => {
    const pts = calculateNVSwitchPositions(DGX_A100_LAYOUT, 800, 500);
    expect(pts).toHaveLength(6);
  });
});
