import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

// Mock lucide-react icons (Proxy causes vitest to hang)
vi.mock("lucide-react", () => {
  const mk = (n: string) => {
    const C = () => null;
    C.displayName = n;
    return C;
  };
  return {
    Rocket: mk("Rocket"),
    Github: mk("Github"),
    GitFork: mk("GitFork"),
    Bug: mk("Bug"),
    GitPullRequest: mk("GitPullRequest"),
    Tag: mk("Tag"),
    ExternalLink: mk("ExternalLink"),
    Sparkles: mk("Sparkles"),
    Linkedin: mk("Linkedin"),
    Shield: mk("Shield"),
    Lock: mk("Lock"),
    HelpCircle: mk("HelpCircle"),
    ChevronRight: mk("ChevronRight"),
  };
});

import { About } from "../About";

describe("About", () => {
  it("renders without crashing", () => {
    render(<About />);
    expect(screen.getByText("About")).toBeInTheDocument();
  });

  it("shows the Motivation section", () => {
    render(<About />);
    expect(screen.getByText("Motivation")).toBeInTheDocument();
  });

  it("shows the Contribute & Feedback section", () => {
    render(<About />);
    expect(screen.getByText("Contribute & Feedback")).toBeInTheDocument();
  });

  it("points the primary GitHub link at this fork, not upstream", () => {
    render(<About />);
    const link = screen.getByTestId("github-link");
    expect(link).toHaveAttribute(
      "href",
      "https://github.com/BlackMetalz/dc-lab-sim",
    );
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("still credits the original project with links to it", () => {
    render(<About />);
    expect(screen.getByTestId("upstream-site-link")).toHaveAttribute(
      "href",
      "https://www.dclabsim.com/",
    );
    expect(screen.getByTestId("upstream-repo-link")).toHaveAttribute(
      "href",
      "https://github.com/Seanbo5386/dc-lab-sim",
    );
  });

  it("displays changelog versions v0.10.0 and v0.1.0", () => {
    render(<About />);
    expect(screen.getByText("v0.10.0")).toBeInTheDocument();
    expect(screen.getByText("v0.1.0")).toBeInTheDocument();
  });

  it("marks v1.6.1 as the current version", () => {
    render(<About />);
    const current = screen.getByTestId("current-version");
    expect(current).toHaveTextContent("v1.6.1");
    expect(screen.getByText("current")).toBeInTheDocument();
  });
});
