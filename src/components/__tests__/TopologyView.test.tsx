import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { TopologyView } from "../TopologyView";

vi.mock("../NodeInternalsView", () => ({
  NodeInternalsView: () => <div>node scope content</div>,
}));
vi.mock("../ClusterFabricView", () => ({
  ClusterFabricView: () => <div>cluster scope content</div>,
}));

describe("TopologyView", () => {
  it("opens on the node scope", () => {
    render(<TopologyView />);
    expect(screen.getByText("node scope content")).toBeInTheDocument();
    expect(screen.queryByText("cluster scope content")).toBeNull();
    expect(screen.getByRole("tab", { name: /Inside a node/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("switches to the cluster scope", () => {
    render(<TopologyView />);
    fireEvent.click(screen.getByRole("tab", { name: /Across the cluster/ }));
    expect(screen.getByText("cluster scope content")).toBeInTheDocument();
    expect(screen.queryByText("node scope content")).toBeNull();
  });

  it("switches back", () => {
    render(<TopologyView />);
    fireEvent.click(screen.getByRole("tab", { name: /Across the cluster/ }));
    fireEvent.click(screen.getByRole("tab", { name: /Inside a node/ }));
    expect(screen.getByText("node scope content")).toBeInTheDocument();
  });

  it("says what each scope covers", () => {
    render(<TopologyView />);
    expect(
      screen.getByText(/Leaf\/spine, storage, BCM, in-band and out-of-band/i),
    ).toBeInTheDocument();
  });
});
