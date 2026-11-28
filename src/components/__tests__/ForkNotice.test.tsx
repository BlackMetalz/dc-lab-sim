import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ForkNotice } from "../ForkNotice";
import {
  FORK_ISSUES_URL,
  FORK_REPO_URL,
  UPSTREAM_REPO_URL,
  UPSTREAM_SITE_URL,
} from "@/constants/buildConfig";

describe("ForkNotice", () => {
  it("renders a trigger button instead of a sign-in control", () => {
    render(<ForkNotice />);
    expect(screen.getByTestId("fork-notice-btn")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /sign in/i }),
    ).not.toBeInTheDocument();
  });

  it("does not show the dialog until the button is clicked", () => {
    render(<ForkNotice />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("fork-notice-btn"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("explains that this build has no sign-in and stores progress locally", () => {
    render(<ForkNotice />);
    fireEvent.click(screen.getByTestId("fork-notice-btn"));

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(/no sign-in in this build/i);
    expect(dialog).toHaveTextContent(/saved in this browser only/i);
  });

  it("sends bug reports to the fork tracker, not upstream", () => {
    render(<ForkNotice />);
    fireEvent.click(screen.getByTestId("fork-notice-btn"));

    expect(
      screen.getByRole("link", { name: /this fork's tracker/i }),
    ).toHaveAttribute("href", FORK_ISSUES_URL);
    expect(screen.getByTestId("fork-repo-link")).toHaveAttribute(
      "href",
      FORK_REPO_URL,
    );
  });

  it("credits the original project with links to it", () => {
    render(<ForkNotice />);
    fireEvent.click(screen.getByTestId("fork-notice-btn"));

    expect(screen.getByTestId("upstream-site-link")).toHaveAttribute(
      "href",
      UPSTREAM_SITE_URL,
    );
    expect(
      screen.getByRole("link", { name: /upstream repository/i }),
    ).toHaveAttribute("href", UPSTREAM_REPO_URL);
  });

  it("closes on the close button", () => {
    render(<ForkNotice />);
    fireEvent.click(screen.getByTestId("fork-notice-btn"));
    fireEvent.click(screen.getByRole("button", { name: /close/i }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
