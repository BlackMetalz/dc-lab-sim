import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { NodeInternalsView } from "../NodeInternalsView";

// Mock window.matchMedia for the useReducedMotion hook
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

let mockSystemType = "DGX-H100";
vi.mock("@/store/simulationStore", () => ({
  useSimulationStore: vi.fn((selector?: (s: unknown) => unknown) => {
    const state = { systemType: mockSystemType };
    return selector ? selector(state) : state;
  }),
}));

const tracePanel = () =>
  within(
    screen
      .getByLabelText("Trace from")
      .closest('[data-tour="topology-trace"]') as HTMLElement,
  );

describe("NodeInternalsView", () => {
  beforeEach(() => {
    mockSystemType = "DGX-H100";
  });

  it("renders the H100 chassis heading", () => {
    render(<NodeInternalsView />);
    expect(screen.getByText(/Inside the Chassis/i)).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: /NVIDIA DGX H100/ }),
    ).toBeInTheDocument();
  });

  it("reports the component and connection counts", () => {
    render(<NodeInternalsView />);
    expect(screen.getByText(/components,/)).toBeInTheDocument();
  });

  it("offers a layer toggle per interconnect type", () => {
    render(<NodeInternalsView />);
    for (const label of ["NVLink", "PCIe", "Inter-socket (UPI)"]) {
      expect(screen.getByRole("button", { name: label })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    }
  });

  it("toggles a layer off when clicked", () => {
    render(<NodeInternalsView />);
    const nvlink = screen.getByRole("button", { name: /NVLink/i });
    fireEvent.click(nvlink);
    expect(nvlink).toHaveAttribute("aria-pressed", "false");
  });

  it("highlights matches when searching", () => {
    render(<NodeInternalsView />);
    fireEvent.change(screen.getByLabelText("Find a component"), {
      target: { value: "mlx5_0" },
    });
    expect(screen.getByText(/highlighted/)).toBeInTheDocument();
  });

  it("explains that a standard H100 has no BlueField when searched for", () => {
    render(<NodeInternalsView />);
    fireEvent.change(screen.getByLabelText("Find a component"), {
      target: { value: "bluefield" },
    });
    expect(screen.getByText(/No component matches/)).toBeInTheDocument();
    expect(
      screen.getByText(/ships ConnectX-7 adapters for storage/i),
    ).toBeInTheDocument();
  });

  it("clears the search", () => {
    render(<NodeInternalsView />);
    const input = screen.getByLabelText("Find a component");
    fireEvent.change(input, { target: { value: "gpu" } });
    fireEvent.click(screen.getByLabelText("Clear search"));
    expect(input).toHaveValue("");
  });

  it("prompts to select a component before anything is selected", () => {
    render(<NodeInternalsView />);
    expect(
      screen.getByText(/Select a component to inspect it/i),
    ).toBeInTheDocument();
  });

  it("explains how to read the diagram", () => {
    render(<NodeInternalsView />);
    expect(screen.getByText(/How to read this/i)).toBeInTheDocument();
    expect(screen.getByText(/Each column is one GPU/i)).toBeInTheDocument();
    expect(
      screen.getByText(/A dashed bracket is one PCIe domain/i),
    ).toBeInTheDocument();
  });

  it("separates the network module from the PCIe boundary", () => {
    // These are different kinds of grouping and conflating them is the
    // easiest way to misread the diagram.
    render(<NodeInternalsView />);
    expect(
      screen.getByText(/A Cedar-7 module is physical packaging/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/not a PCIe boundary/i)).toBeInTheDocument();
  });

  it("tells apart the CPU-tray service NICs from the compute NICs", () => {
    // The mlx5 numbering interleaves slot cards with compute cards, so the
    // shelf in the CPU tray reads like a continuation of the GPU adapters
    // unless the diagram says otherwise.
    render(<NodeInternalsView />);
    expect(
      screen.getByText(/The adapters in the CPU tray are not compute NICs/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/mlx5_7 and mlx5_8 are storage ports/i),
    ).toBeInTheDocument();
  });

  it("offers trace endpoint pickers", () => {
    render(<NodeInternalsView />);
    expect(screen.getByLabelText("Trace from")).toBeInTheDocument();
    expect(screen.getByLabelText("Trace to")).toBeInTheDocument();
  });

  it("explains a traced GPU-to-adapter route with its topo code", () => {
    render(<NodeInternalsView />);
    fireEvent.change(screen.getByLabelText("Trace from"), {
      target: { value: "gpu0" },
    });
    fireEvent.change(screen.getByLabelText("Trace to"), {
      target: { value: "hca-mlx5_0" },
    });
    expect(tracePanel().getByText("PXB")).toBeInTheDocument();
    expect(
      tracePanel().getByText(/multiple PCIe bridges/i),
    ).toBeInTheDocument();
    expect(
      tracePanel().getByText(/Stays on one CPU socket/i),
    ).toBeInTheDocument();
  });

  it("calls out a cross-socket route as the slowest hop", () => {
    render(<NodeInternalsView />);
    fireEvent.change(screen.getByLabelText("Trace from"), {
      target: { value: "gpu0" },
    });
    fireEvent.change(screen.getByLabelText("Trace to"), {
      target: { value: "hca-mlx5_11" },
    });
    expect(tracePanel().getByText("SYS")).toBeInTheDocument();
    expect(
      tracePanel().getByText(/Crosses the inter-socket link/i),
    ).toBeInTheDocument();
  });

  it("notes when a route never leaves NVLink", () => {
    render(<NodeInternalsView />);
    fireEvent.change(screen.getByLabelText("Trace from"), {
      target: { value: "gpu0" },
    });
    fireEvent.change(screen.getByLabelText("Trace to"), {
      target: { value: "gpu5" },
    });
    expect(screen.getByText(/never touches PCIe/i)).toBeInTheDocument();
  });

  it("asks for two different components", () => {
    render(<NodeInternalsView />);
    fireEvent.change(screen.getByLabelText("Trace from"), {
      target: { value: "gpu2" },
    });
    fireEvent.change(screen.getByLabelText("Trace to"), {
      target: { value: "gpu2" },
    });
    expect(
      screen.getByText(/Pick two different components/i),
    ).toBeInTheDocument();
  });

  it("renders the derived topo -m matrix", () => {
    render(<NodeInternalsView />);
    expect(screen.getByText("nvidia-smi topo -m")).toBeInTheDocument();
    expect(
      screen.getByText(/derived from the graph above/i),
    ).toBeInTheDocument();
    // Real per-socket affinity, not the fixed 0-63 the simulator prints today.
    expect(screen.getAllByText("0-55,112-167").length).toBeGreaterThan(0);
    expect(screen.getAllByText("56-111,168-223").length).toBeGreaterThan(0);
  });

  it("traces a pair when a matrix cell is clicked", () => {
    render(<NodeInternalsView />);
    // Every off-diagonal GPU pair is NV18; clicking one sets up a trace.
    fireEvent.click(screen.getAllByText("NV18")[0]);
    expect(screen.getByLabelText("Trace from")).toHaveValue("gpu0");
    expect(screen.getByText(/never touches PCIe/i)).toBeInTheDocument();
  });

  it("surfaces the sourcing caveats rather than burying them", () => {
    render(<NodeInternalsView />);
    expect(
      screen.getByText(/What is documented, and what is not/i),
    ).toBeInTheDocument();
    const caveats = screen
      .getByText(/What is documented, and what is not/i)
      .closest("div")!;
    expect(within(caveats).getByText(/BlueField/)).toBeInTheDocument();
    expect(within(caveats).getByText(/PCIe switch count/)).toBeInTheDocument();
  });

  it("falls back to a mapped architecture rather than dead-ending", () => {
    // The default cluster is DGX-A100, which has not been modelled. The tab
    // must still show something useful instead of an empty state.
    mockSystemType = "DGX-A100";
    render(<NodeInternalsView />);
    expect(screen.queryByText(/is not mapped yet/i)).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: /NVIDIA DGX H100/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/which has not been mapped yet/i),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Find a component")).toBeInTheDocument();
  });

  it("lets the architecture be changed independently of the cluster", () => {
    render(<NodeInternalsView />);
    const select = screen.getByLabelText("Architecture");
    expect(select).toHaveValue("DGX-H100");
    fireEvent.change(select, { target: { value: "DGX-H200" } });
    expect(
      screen.getByRole("heading", { name: /NVIDIA DGX H200/ }),
    ).toBeInTheDocument();
  });

  it("opens on the cluster architecture when that one is mapped", () => {
    mockSystemType = "DGX-H200";
    render(<NodeInternalsView />);
    expect(screen.getByLabelText("Architecture")).toHaveValue("DGX-H200");
    expect(
      screen.queryByText(/which has not been mapped yet/i),
    ).not.toBeInTheDocument();
  });

  it("renders H200 from the same graph", () => {
    mockSystemType = "DGX-H200";
    render(<NodeInternalsView />);
    expect(
      screen.getByRole("heading", { name: /NVIDIA DGX H200/ }),
    ).toBeInTheDocument();
  });
});
