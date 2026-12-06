import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { ClusterFabricView } from "../ClusterFabricView";
import { createCustomCluster } from "@/utils/clusterFactory";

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

const mockCluster = createCustomCluster(8, "DGX-H100");
vi.mock("@/store/simulationStore", () => ({
  useSimulationStore: vi.fn((selector?: (s: unknown) => unknown) => {
    const state = { cluster: mockCluster };
    return selector ? selector(state) : state;
  }),
}));

const tracePanel = () =>
  within(
    screen
      .getByLabelText("Trace between, from")
      .closest('[data-tour="cluster-trace"]') as HTMLElement,
  );

describe("ClusterFabricView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders the cluster scope with its component and link counts", () => {
    render(<ClusterFabricView />);
    expect(screen.getByText(/Between the Nodes/i)).toBeInTheDocument();
    expect(screen.getByText(/8 DGX nodes/)).toBeInTheDocument();
  });

  it("offers a toggle for each of the four networks", () => {
    render(<ClusterFabricView />);
    for (const label of [
      "Compute fabric",
      "Storage fabric",
      "In-band management",
      "Out-of-band management",
    ]) {
      expect(
        screen.getByRole("button", { name: new RegExp(label) }),
      ).toBeInTheDocument();
    }
  });

  it("starts with only the compute fabric drawn", () => {
    // Four networks at once is unreadable, and showing them one at a time is
    // what makes the point that they are separate.
    render(<ClusterFabricView />);
    expect(
      screen.getByRole("button", { name: /Compute fabric/ }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", { name: /Out-of-band management/ }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  it("toggles a network on and off", () => {
    render(<ClusterFabricView />);
    const storage = screen.getByRole("button", { name: /Storage fabric/ });
    fireEvent.click(storage);
    expect(storage).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(storage);
    expect(storage).toHaveAttribute("aria-pressed", "false");
  });

  it("says the four networks do not carry each other's traffic", () => {
    render(<ClusterFabricView />);
    expect(
      screen.getByText(/none of them carries another one's traffic/i),
    ).toBeInTheDocument();
  });

  it("traces a same-rail route as one switch hop", () => {
    render(<ClusterFabricView />);
    fireEvent.change(screen.getByLabelText("Trace between, from"), {
      target: { value: "dgx-00" },
    });
    fireEvent.change(screen.getByLabelText("Trace between, to"), {
      target: { value: "dgx-01" },
    });
    expect(tracePanel().getByText(/2 hops/)).toBeInTheDocument();
  });

  it("traces a cross-rail route through a spine", () => {
    render(<ClusterFabricView />);
    fireEvent.change(screen.getByLabelText("Trace between, from"), {
      target: { value: "compute-leaf-0" },
    });
    fireEvent.change(screen.getByLabelText("Trace between, to"), {
      target: { value: "compute-leaf-5" },
    });
    const hops = within(screen.getByTestId("cluster-trace-hops"));
    expect(hops.getByText(/Spine-0/)).toBeInTheDocument();
  });

  it("reaches storage on the storage network", () => {
    render(<ClusterFabricView />);
    fireEvent.change(screen.getByLabelText("Network"), {
      target: { value: "storage" },
    });
    fireEvent.change(screen.getByLabelText("Trace between, from"), {
      target: { value: "dgx-00" },
    });
    fireEvent.change(screen.getByLabelText("Trace between, to"), {
      target: { value: "hps-0" },
    });
    const hops = within(screen.getByTestId("cluster-trace-hops"));
    expect(hops.getByText(/HPS appliance 0/)).toBeInTheDocument();
  });

  it("explains how to read the diagram", () => {
    render(<ClusterFabricView />);
    expect(
      screen.getByText(/The compute fabric is above the node row/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Storage has its own InfiniBand fabric/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /In-band and out-of-band are both Ethernet, and both management/i,
      ),
    ).toBeInTheDocument();
  });

  it("surfaces the caveats about what is modelled", () => {
    render(<ClusterFabricView />);
    expect(
      screen.getByText(/What is documented, and what is not/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Per-port wiring is not published/i),
    ).toBeInTheDocument();
  });

  it("finds a component by name", () => {
    render(<ClusterFabricView />);
    fireEvent.change(screen.getByLabelText("Find a cluster component"), {
      target: { value: "spine" },
    });
    expect(screen.getByLabelText("Clear cluster search")).toBeInTheDocument();
  });

  it("prompts for a selection before anything is picked", () => {
    render(<ClusterFabricView />);
    expect(screen.getByText(/Select a component/i)).toBeInTheDocument();
  });
});
