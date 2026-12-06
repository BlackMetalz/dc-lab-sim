import { describe, it, expect } from "vitest";
import { edgeRoute, type RoutedBox } from "../dgxDiagramRouting";

const box = (kind: RoutedBox["kind"], x: number, y: number): RoutedBox => ({
  kind,
  x,
  y,
  w: 100,
  h: 30,
});

describe("edgeRoute", () => {
  it("draws an ordinary link as a straight line between centres", () => {
    const d = edgeRoute(box("cpu-socket", 0, 0), box("hca", 200, 100));
    expect(d).toBe("M 50,15 L 250,115");
  });

  it("routes a switch-to-GPU link as an elbow, not a diagonal", () => {
    // Drawn straight, the line passes beside the adapter sitting between the
    // switch and the GPU, which reads as switch -> NIC -> GPU. They are peers.
    const d = edgeRoute(box("pcie-switch", 100, 0), box("gpu", 0, 200));
    expect(d).toMatch(/^M [\d.]+,[\d.]+ V [\d.]+ H [\d.]+ V [\d.]+$/);
    expect(d).toBe("M 150,30 V 186 H 50 V 200");
  });

  it("routes the same whichever end of the edge the switch is", () => {
    const sw = box("pcie-switch", 100, 0);
    const gpu = box("gpu", 0, 200);
    expect(edgeRoute(gpu, sw)).toBe(edgeRoute(sw, gpu));
  });

  it("gives both GPUs under one switch the same trunk", () => {
    // The fan-out is the point: one trunk down the gutter, two branches.
    const sw = box("pcie-switch", 100, 0);
    const left = edgeRoute(sw, box("gpu", 0, 200));
    const right = edgeRoute(sw, box("gpu", 220, 200));
    const trunk = (d: string) => d.split(" H ")[0];
    expect(trunk(left)).toBe(trunk(right));
    expect(left).not.toBe(right);
  });

  it("does not elbow a switch-to-adapter link", () => {
    const d = edgeRoute(box("pcie-switch", 100, 0), box("hca", 0, 100));
    expect(d).not.toContain("V");
  });
});
