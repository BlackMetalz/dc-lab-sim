import { describe, it, expect, beforeEach } from "vitest";
import { BfbInstallSimulator } from "../bfbInstallSimulator";
import { parse } from "@/utils/commandParser";
import type { CommandContext, CommandStream } from "@/types/commands";

describe("BfbInstallSimulator", () => {
  let simulator: BfbInstallSimulator;
  let context: CommandContext;

  beforeEach(() => {
    simulator = new BfbInstallSimulator();
    context = {
      currentNode: "dgx-00",
      currentPath: "/root",
      environment: {},
      history: [],
    } as unknown as CommandContext;
  });

  const run = (cmd: string, stream?: CommandStream) =>
    simulator.execute(parse(cmd), stream ? { ...context, stream } : context);

  const recorder = () => {
    const lines: string[] = [];
    let aborted = false;
    const stream: CommandStream = {
      write: (text: string) => {
        if (!aborted) lines.push(text);
      },
      get aborted() {
        return aborted;
      },
      sleep: () => Promise.resolve(),
    };
    return { lines, stream, abort: () => (aborted = true) };
  };

  it("requires a BFB image", async () => {
    const result = await run("bfb-install --rshim rshim0");

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("No BFB image given");
  });

  it("requires an RShim device", async () => {
    const result = await run("bfb-install --bfb bf-bundle-3.2.0.bfb");

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("No RShim device given");
    expect(result.output).toContain("/dev/rshim0");
  });

  it("rejects a file that is not a BFB image", async () => {
    const result = await run("bfb-install -b fw-ConnectX7-rel.bin -r rshim0");

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("is not a BFB image");
  });

  it("points at the rshim service when the device is not there", async () => {
    const result = await run("bfb-install -b bf-bundle-3.2.0.bfb -r rshim9");

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("Cannot open /dev/rshim9");
    expect(result.output).toContain("systemctl status rshim");
  });

  it("installs a full bundle and says the OS was replaced", async () => {
    const result = await run(
      "bfb-install --bfb bf-bundle-3.2.0-ubuntu22.04.bfb --rshim rshim0",
    );

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("Pushing bfb");
    expect(result.output).toContain("Collecting BlueField booting status");
    expect(result.output).toContain("INFO[MISC]: Installing OS image");
    expect(result.output).toContain("Ubuntu installation finished");
    expect(result.output).toContain("boot partition was overwritten");
  });

  it("updates firmware only from a fwbundle, leaving the OS in place", async () => {
    const result = await run(
      "bfb-install --bfb bf-fwbundle-3.2.0-94.bfb --rshim rshim0",
    );

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("INFO[MISC]: Firmware update finished");
    expect(result.output).toContain(
      "The Arm OS and DOCA installation are unchanged",
    );
    // A firmware bundle never reinstalls the OS.
    expect(result.output).not.toContain("Installing OS image");
    expect(result.output).not.toContain("Ubuntu installation finished");
  });

  it("notes the cfg file when one is given", async () => {
    const withCfg = await run(
      "bfb-install -b bf-bundle-3.2.0.bfb -c bf.cfg -r rshim0",
    );
    expect(withCfg.output).toContain("Pushing bfb + cfg");

    const without = await run("bfb-install -b bf-bundle-3.2.0.bfb -r rshim0");
    expect(without.output).toContain("Pushing bfb\n");
    expect(without.output).not.toContain("Pushing bfb + cfg");
  });

  it("reports a deferred activation differently", async () => {
    const result = await run(
      "bfb-install --deferred -r rshim0 -b bf-fwbundle-3.2.0-94.bfb",
    );

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("INFO[MISC]: Runtime upgrade finished");
  });

  it("streams the boot status when the terminal can show it", async () => {
    const { lines, stream } = recorder();
    const result = await run(
      "bfb-install -b bf-fwbundle-3.2.0-94.bfb -r rshim0",
      stream,
    );

    expect(result.output).toBe("");
    expect(lines[0]).toContain("Pushing bfb");
    expect(lines.some((line) => line.includes("INFO[PSC]"))).toBe(true);
    expect(lines.every((line) => line.includes("\r\n"))).toBe(true);
  });

  it("stops streaming when interrupted", async () => {
    const rec = recorder();
    let seen = 0;
    const stream: CommandStream = {
      write: (text: string) => {
        if (rec.stream.aborted) return;
        rec.lines.push(text);
        if (++seen === 5) rec.abort();
      },
      get aborted() {
        return rec.stream.aborted;
      },
      sleep: () => Promise.resolve(),
    };

    await run("bfb-install -b bf-bundle-3.2.0.bfb -r rshim0", stream);

    expect(rec.lines).toHaveLength(5);
  });

  it("documents the difference between the two image types", async () => {
    const result = await run("bfb-install --help");

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("bf-bundle-*.bfb");
    expect(result.output).toContain("bf-fwbundle-*.bfb");
    expect(result.output).toContain("BlueField firmware only");
    expect(result.output).toContain("systemctl status rshim");
  });
  it("rejects an option it does not know instead of blaming the image", async () => {
    const result = await run("bfb-install --version");

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("-E- Invalid argument: --version");
    expect(result.output).not.toContain("No BFB image given");
    // The usage still follows, so the real options are one screen away.
    expect(result.output).toContain("--bfb");
  });
});
