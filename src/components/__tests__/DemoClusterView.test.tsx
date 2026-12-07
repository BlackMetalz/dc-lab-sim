import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { DemoClusterView } from "../DemoClusterView";
import { DEMO_CLUSTER } from "@/data/demoCluster";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

(globalThis as Record<string, unknown>).ResizeObserver = vi
  .fn()
  .mockImplementation(() => ({
    observe: vi.fn(),
    unobserve: vi.fn(),
    disconnect: vi.fn(),
  }));

vi.mock("d3", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mockSelection: any = {};
  const methods = [
    "selectAll",
    "select",
    "remove",
    "data",
    "enter",
    "append",
    "attr",
    "style",
    "text",
    "on",
    "each",
    "filter",
    "transition",
    "delay",
    "duration",
  ];
  methods.forEach((m) => {
    mockSelection[m] = vi.fn(() => mockSelection);
  });
  return { select: vi.fn(() => mockSelection) };
});

describe("DemoClusterView", () => {
  it("names the cluster and its headline numbers", () => {
    render(<DemoClusterView />);
    expect(screen.getByText(DEMO_CLUSTER.name)).toBeInTheDocument();
    expect(screen.getByText(/240 GPUs/)).toBeInTheDocument();
    expect(screen.getByText(/12 racks/)).toBeInTheDocument();
  });

  it("offers every fabric plus the rack view", () => {
    render(<DemoClusterView />);
    for (const fabric of DEMO_CLUSTER.fabrics) {
      expect(
        screen.getByTestId(`demo-fabric-${fabric.id}`),
      ).toBeInTheDocument();
    }
    expect(screen.getByTestId("demo-fabric-racks")).toBeInTheDocument();
  });

  it("starts on the compute fabric and switches on click", () => {
    render(<DemoClusterView />);
    const compute = screen.getByTestId("demo-fabric-compute");
    const storage = screen.getByTestId("demo-fabric-storage");
    expect(compute).toHaveAttribute("aria-selected", "true");

    fireEvent.click(storage);
    expect(storage).toHaveAttribute("aria-selected", "true");
    expect(compute).toHaveAttribute("aria-selected", "false");
  });

  it("shows the port budget of the fabric on screen", () => {
    render(<DemoClusterView />);
    const panel = screen.getByTestId("port-budget-panel");
    expect(within(panel).getByText("Compute-Leaf-01")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("demo-fabric-storage"));
    const after = screen.getByTestId("port-budget-panel");
    expect(within(after).getByText("Storage-Leaf-A")).toBeInTheDocument();
    expect(within(after).queryByText("Compute-Leaf-01")).toBeNull();
  });

  it("opens the inspector from the port budget and shows sourcing", () => {
    render(<DemoClusterView />);
    fireEvent.click(screen.getByText("Compute-Leaf-01"));
    const inspector = screen.getByTestId("demo-inspector");
    expect(within(inspector).getByText("Q3200-RA")).toBeInTheDocument();
    expect(
      within(inspector).getByText(/Modelled, not published/),
    ).toBeInTheDocument();
    expect(within(inspector).getByText(/ports used/)).toBeInTheDocument();
  });

  it("switches between the analysis panels", () => {
    render(<DemoClusterView />);
    fireEvent.click(screen.getByTestId("demo-panel-bom"));
    expect(screen.getByTestId("cable-bom-panel")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("demo-panel-ra"));
    expect(screen.getByTestId("ra-comparison-panel")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("demo-panel-trace"));
    expect(screen.getByTestId("path-trace-panel")).toBeInTheDocument();
  });

  it("traces a path and names the narrowest hop", () => {
    render(<DemoClusterView />);
    fireEvent.click(screen.getByTestId("demo-panel-trace"));
    const panel = screen.getByTestId("path-trace-panel");
    fireEvent.change(within(panel).getByLabelText("Trace from"), {
      target: { value: "corp-core" },
    });
    fireEvent.change(within(panel).getByLabelText("Trace to"), {
      target: { value: "cp-login-01" },
    });
    expect(within(panel).getByText(/Narrowest hop is/)).toBeInTheDocument();
  });

  it("opens the headroom panel and names the bottleneck", () => {
    render(<DemoClusterView />);
    fireEvent.click(screen.getByTestId("demo-panel-headroom"));
    const panel = screen.getByTestId("headroom-panel");

    expect(within(panel).getByText(/runs out first/)).toBeInTheDocument();
    expect(within(panel).getByText("cl-01")).toBeInTheDocument();
    // The next symmetrical size, and why it is out of reach.
    expect(
      within(panel).getByText(/last symmetrical configuration/),
    ).toBeInTheDocument();
    // Rack space against rack power.
    expect(
      within(panel).getByText(/Spare rack units are not spare capacity/),
    ).toBeInTheDocument();
    expect(within(panel).getByText(/one RA scalable unit/)).toBeInTheDocument();
  });

  it("lays out the three scale paths with their ceilings and trade-offs", () => {
    render(<DemoClusterView />);
    fireEvent.click(screen.getByTestId("demo-panel-headroom"));

    for (const id of ["fixed", "leaf-headroom", "full-su"]) {
      expect(screen.getByTestId(`scale-path-${id}`)).toBeInTheDocument();
    }
    const recommended = screen.getByTestId("scale-path-leaf-headroom");
    expect(
      within(recommended).getByText("usually the right trade"),
    ).toBeInTheDocument();
    expect(within(recommended).getByText("36 nodes")).toBeInTheDocument();

    // The cost of each choice, not just the specification.
    const fixed = screen.getByTestId("scale-path-fixed");
    expect(
      within(fixed).getByText(/no second life in this fabric/),
    ).toBeInTheDocument();
    // Power is stated as the thing that gates all of it.
    expect(
      screen.getByText(/buying a future that cannot happen/),
    ).toBeInTheDocument();
  });

  it("explains what the two highlight colours mean", () => {
    render(<DemoClusterView />);
    expect(
      screen.getByText(/selected .* shown in the inspector/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/on the traced path .* set in Path trace/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/then shift-click a second box to trace between them/),
    ).toBeInTheDocument();
  });

  it("names the selected box in the shift-click hint once one is chosen", () => {
    render(<DemoClusterView />);
    fireEvent.click(screen.getByText("Compute-Leaf-01"));
    expect(
      screen.getByText(/shift-click another box to trace from/),
    ).toBeInTheDocument();
  });

  it("filters on search without throwing away the diagram", () => {
    render(<DemoClusterView />);
    fireEvent.change(screen.getByTestId("demo-cluster-search"), {
      target: { value: "Storage-Leaf" },
    });
    expect(screen.getByTestId("demo-cluster-svg")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Clear search"));
    expect(screen.getByTestId("demo-cluster-search")).toHaveValue("");
  });

  it("lists what the model does not claim to know", () => {
    render(<DemoClusterView />);
    expect(
      screen.getByText("What this model does not claim to know"),
    ).toBeInTheDocument();
    for (const caveat of DEMO_CLUSTER.caveats) {
      expect(screen.getByText(caveat)).toBeInTheDocument();
    }
  });

  it("says which routing domains leave the cluster", () => {
    render(<DemoClusterView />);
    expect(screen.getByText("SVC")).toBeInTheDocument();
    expect(screen.getByText("OOB")).toBeInTheDocument();
    expect(screen.getAllByText("kept inside").length).toBe(3);
  });
});
