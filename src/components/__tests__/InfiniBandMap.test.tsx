import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { InfiniBandMap } from "../InfiniBandMap";
import { createDefaultCluster } from "@/utils/clusterFactory";
import { buildFabricSwitches } from "@/utils/fabricInventory";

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

const cluster = createDefaultCluster();
const switches = buildFabricSwitches(cluster.nodes);
const spines = switches.filter((sw) => sw.role === "spine");
const leaves = switches.filter((sw) => sw.role === "leaf");

describe("InfiniBandMap", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("draws one box per switch in the shared fabric inventory", () => {
    const { container } = render(<InfiniBandMap cluster={cluster} />);

    expect(container.querySelectorAll('[data-node-id^="spine-"]')).toHaveLength(
      spines.length,
    );
    expect(container.querySelectorAll('[data-node-id^="leaf-"]')).toHaveLength(
      leaves.length,
    );
    spines.forEach((sw) => {
      expect(
        container.querySelector(`[data-node-id="spine-${sw.index}"]`),
      ).not.toBeNull();
    });
    leaves.forEach((sw) => {
      expect(
        container.querySelector(`[data-node-id="leaf-${sw.index}"]`),
      ).not.toBeNull();
    });
  });

  it("reports the inventory's switch counts and LID range in the caption", () => {
    render(<InfiniBandMap cluster={cluster} />);

    const first = spines[0];
    const last = leaves[leaves.length - 1];
    expect(
      screen.getByText(
        new RegExp(
          `${spines.length} spine,\\s*${leaves.length} rail \\(leaf\\) switches, LIDs\\s*${first.lid}-${last.lid}`,
        ),
      ),
    ).toBeInTheDocument();
  });

  it("shows a clicked rail switch with the LID and GUID the terminal prints", () => {
    const { container } = render(<InfiniBandMap cluster={cluster} />);
    const rail = leaves[3];

    const group = container.querySelector(
      `[data-node-id="leaf-${rail.index}"]`,
    );
    expect(group).not.toBeNull();
    fireEvent.click(group as Element);

    expect(screen.getByText(String(rail.lid))).toBeInTheDocument();
    expect(screen.getByText(rail.guid)).toBeInTheDocument();
    expect(screen.getByText(rail.name)).toBeInTheDocument();
    // The model label carries the inventory's model, not a locally guessed one.
    expect(
      screen.getByText(new RegExp(`NVIDIA ${rail.model} \\(`)),
    ).toBeInTheDocument();
  });

  it("shows a clicked spine with its own LID, not a rail's", () => {
    const { container } = render(<InfiniBandMap cluster={cluster} />);
    const spine = spines[2];

    fireEvent.click(
      container.querySelector(
        `[data-node-id="spine-${spine.index}"]`,
      ) as Element,
    );

    expect(screen.getByText(String(spine.lid))).toBeInTheDocument();
    expect(screen.getByText(spine.guid)).toBeInTheDocument();
  });
});
