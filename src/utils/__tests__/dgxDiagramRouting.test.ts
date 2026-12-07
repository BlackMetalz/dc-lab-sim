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

describe("edgeRoute - the cable out of the chassis", () => {
  const nic = (x: number): RoutedBox => ({
    kind: "hca",
    x,
    y: 300,
    w: 120,
    h: 28,
  });
  const cage = (x: number): RoutedBox => ({
    kind: "osfp-cage",
    x,
    y: 600,
    w: 250,
    h: 42,
  });
  const port = (x: number): RoutedBox => ({
    kind: "fabric-port",
    x,
    y: 660,
    w: 120,
    h: 24,
  });

  it("drops straight down the column from the adapter to its cage", () => {
    // M nicCx,nicBottom V jog H engineX V cageTop -- the H leg exists only to
    // square up the residual offset, so the run reads as vertical.
    const d = edgeRoute(nic(100), cage(90), { engine: 0 });
    expect(d).toMatch(/^M [\d.]+,[\d.]+ V [\d.]+ H [\d.]+ V [\d.]+$/);
    expect(d).toBe("M 160,328 V 590 H 152.5 V 600");
  });

  it("sends the two engines of one cage to different halves of it", () => {
    const c = cage(90);
    const e0 = edgeRoute(nic(100), c, { engine: 0 });
    const e1 = edgeRoute(nic(260), c, { engine: 1 });
    const engineX = (d: string) => d.split(" H ")[1].split(" V ")[0];
    expect(engineX(e0)).toBe("152.5"); // 90 + 250 * 0.25
    expect(engineX(e1)).toBe("277.5"); // 90 + 250 * 0.75
  });

  it("routes the same whichever end of the edge the cage is", () => {
    const n = nic(100);
    const c = cage(90);
    expect(edgeRoute(c, n, { engine: 1 })).toBe(edgeRoute(n, c, { engine: 1 }));
  });

  it("drops the fiber from the engine, not the cage centre", () => {
    const c = cage(90);
    const e0 = edgeRoute(c, port(95), { engine: 0 });
    const e1 = edgeRoute(c, port(255), { engine: 1 });
    expect(e0).toBe("M 152.5,642 L 155,660");
    expect(e1).toBe("M 277.5,642 L 315,660");
    // Two separate drops, so the twin-port reads as two independent ports.
    expect(e0).not.toBe(e1);
  });

  it("treats a missing engine as engine 0 rather than throwing", () => {
    expect(edgeRoute(nic(100), cage(90))).toBe(
      edgeRoute(nic(100), cage(90), { engine: 0 }),
    );
  });

  it("leaves every other link a straight line", () => {
    expect(edgeRoute(box("cpu-socket", 0, 0), box("hca", 200, 100))).toBe(
      "M 50,15 L 250,115",
    );
  });
});
