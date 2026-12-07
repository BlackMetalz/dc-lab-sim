import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

// Mock lucide-react icons
vi.mock("lucide-react", () => {
  const mk = (n: string) => {
    const C = () => null;
    C.displayName = n;
    return C;
  };
  return {
    X: mk("X"),
    MessageSquare: mk("MessageSquare"),
    ExternalLink: mk("ExternalLink"),
  };
});

// Mock useFocusTrap
vi.mock("../../hooks/useFocusTrap", () => ({
  useFocusTrap: vi.fn(),
}));

import { FeedbackModal } from "../FeedbackModal";
import { FORK_ISSUES_URL } from "@/constants/buildConfig";

describe("FeedbackModal", () => {
  const defaultProps = {
    isOpen: true,
    onClose: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("does not render when closed", () => {
    render(<FeedbackModal {...defaultProps} isOpen={false} />);
    expect(screen.queryByText("Send Feedback")).not.toBeInTheDocument();
  });

  it("renders modal when open", () => {
    render(<FeedbackModal {...defaultProps} />);
    expect(screen.getByText("Send Feedback")).toBeInTheDocument();
  });

  it("explains that this fork has no backend", () => {
    render(<FeedbackModal {...defaultProps} />);
    const notice = screen.getByTestId("feedback-fork-notice");
    expect(notice).toHaveTextContent(/no in-app feedback form/i);
  });

  it("links to the fork's issue tracker", () => {
    render(<FeedbackModal {...defaultProps} />);
    const link = screen.getByRole("link", { name: /open an issue/i });
    expect(link).toHaveAttribute("href", FORK_ISSUES_URL);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("offers no form to fill in", () => {
    render(<FeedbackModal {...defaultProps} />);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /submit/i }),
    ).not.toBeInTheDocument();
  });

  it("calls onClose when backdrop is clicked", () => {
    render(<FeedbackModal {...defaultProps} />);
    fireEvent.click(screen.getByTestId("feedback-backdrop"));
    expect(defaultProps.onClose).toHaveBeenCalled();
  });

  it("calls onClose from the close button", () => {
    render(<FeedbackModal {...defaultProps} />);
    fireEvent.click(screen.getByLabelText("Close feedback"));
    expect(defaultProps.onClose).toHaveBeenCalled();
  });
});
