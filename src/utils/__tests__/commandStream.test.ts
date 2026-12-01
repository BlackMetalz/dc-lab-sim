import { describe, it, expect, vi } from "vitest";
import { createCommandStream } from "../commandStream";

describe("createCommandStream", () => {
  it("writes through to the sink", () => {
    const write = vi.fn();
    const { stream } = createCommandStream(write);

    stream.write("line\r\n");

    expect(write).toHaveBeenCalledWith("line\r\n");
    expect(stream.aborted).toBe(false);
  });

  it("stops writing once aborted", () => {
    const write = vi.fn();
    const { stream, abort } = createCommandStream(write);

    abort();
    stream.write("too late");

    expect(stream.aborted).toBe(true);
    expect(write).not.toHaveBeenCalled();
  });

  it("wakes a pending sleep immediately on abort", async () => {
    const { stream, abort } = createCommandStream(() => {});

    const started = Date.now();
    const sleeping = stream.sleep(60_000);
    abort();
    await sleeping;

    // The point is that it resolves at all rather than after a minute.
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("resolves a sleep started after the abort", async () => {
    const { stream, abort } = createCommandStream(() => {});

    abort();
    await expect(stream.sleep(60_000)).resolves.toBeUndefined();
  });

  it("is idempotent on repeated aborts", () => {
    const { stream, abort } = createCommandStream(() => {});

    abort();
    abort();

    expect(stream.aborted).toBe(true);
  });
});
