import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { copyToClipboard } from "../clipboard";

describe("copyToClipboard", () => {
  const setClipboard = (value: unknown) => {
    Object.defineProperty(navigator, "clipboard", {
      value,
      configurable: true,
      writable: true,
    });
  };

  beforeEach(() => {
    setClipboard(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uses the async clipboard API when it is available", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });

    await expect(copyToClipboard("dcgmi diag -r 3")).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("dcgmi diag -r 3");
  });

  it("falls back to execCommand when the clipboard API is missing", async () => {
    const execCommand = vi.fn(() => true);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (document as any).execCommand = execCommand;

    await expect(copyToClipboard("nvidia-smi")).resolves.toBe(true);
    expect(execCommand).toHaveBeenCalledWith("copy");
    // The temporary textarea must not be left behind.
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("falls back when the clipboard API rejects, as on plain http", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("not allowed"));
    setClipboard({ writeText });
    const execCommand = vi.fn(() => true);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (document as any).execCommand = execCommand;

    await expect(copyToClipboard("ibstat")).resolves.toBe(true);
    expect(writeText).toHaveBeenCalled();
    expect(execCommand).toHaveBeenCalledWith("copy");
  });

  it("reports failure when both paths fail", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (document as any).execCommand = vi.fn(() => false);

    await expect(copyToClipboard("ipmitool sdr")).resolves.toBe(false);
  });

  it("does nothing for empty text", async () => {
    const writeText = vi.fn();
    setClipboard({ writeText });

    await expect(copyToClipboard("")).resolves.toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });
});
