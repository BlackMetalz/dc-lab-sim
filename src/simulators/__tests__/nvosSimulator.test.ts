import { describe, it, expect, beforeEach } from "vitest";
import { NvosSimulator } from "../nvosSimulator";
import { parse } from "@/utils/commandParser";
import type { CommandContext } from "@/types/commands";

describe("NvosSimulator", () => {
  let simulator: NvosSimulator;
  let context: CommandContext;

  beforeEach(() => {
    simulator = new NvosSimulator();
    context = {
      currentNode: "nvos-switch01",
      currentPath: "/",
      environment: {},
      history: [],
    } as unknown as CommandContext;
  });

  const run = (cmd: string) => simulator.execute(parse(cmd), context);

  it("shows the firmware components", () => {
    const result = run("nv show platform firmware");

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("ASIC");
    expect(result.output).toContain("BIOS");
    expect(result.output).toContain("CPLD1");
  });

  it("stages a set and only applies it on config apply", () => {
    const set = run("nv set platform firmware ASIC fw-source custom");
    expect(set.exitCode).toBe(0);
    expect(set.output).toContain("Staged");
    expect(set.output).toContain("nv config apply");

    expect(run("nv config diff").output).toContain(
      "platform firmware ASIC fw-source = custom",
    );

    const apply = run("nv config apply");
    expect(apply.output).toContain("Applied");
    // Applying is not saving; that distinction is the one people miss.
    expect(apply.output).toContain("not saved");

    expect(run("nv config diff").output).toContain("No staged changes");
  });

  it("saves only after an apply", () => {
    expect(run("nv config save").output).toContain("Nothing to save");

    run("nv set platform firmware ASIC fw-source custom");
    run("nv config apply");

    expect(run("nv config save").output).toContain("Saved");
    expect(run("nv config save").output).toContain("Nothing to save");
  });

  it("fetches a firmware image", () => {
    const result = run(
      "nv action fetch platform firmware ASIC /host/fw-images/asic/fw.mfa",
    );

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("Action succeeded");
    expect(result.output).toContain("/host/fw-images/asic/fw.mfa");
  });

  it("prints the documented install confirmation", () => {
    const result = run("nv action install platform firmware ASIC files fw.mfa");

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain(
      "The operation will initiate a component firmware update.",
    );
    expect(result.output).toContain(
      "Type [y] to install the firmware and reboot afterwards.",
    );
    expect(result.output).toContain(
      "Type [N] to install the firmware without reboot.",
    );
    expect(result.output).toContain("Do you want to reboot? [y/N]");
  });

  it("notes that a CPLD upgrade takes the others with it", () => {
    const result = run(
      "nv action install platform firmware CPLD1 files cpld.vme",
    );

    expect(result.output).toContain("upgrades all other CPLDs");
  });

  it("rejects a component that does not exist", () => {
    const result = run("nv action install platform firmware GPU files fw.mfa");

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("is not a firmware component");
    expect(result.output).toContain("ASIC, BIOS, CPLD1");
  });

  it("requires the files keyword before the image", () => {
    const result = run("nv action install platform firmware ASIC fw.mfa");

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("files <file-name>");
  });

  it("installs transceiver firmware", () => {
    const result = run(
      "nv action install platform transceiver sw1-72 firmware files fw.bin",
    );

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("sw1-72");
    expect(result.output).toContain("Action succeeded");
  });

  it("reboots the system", () => {
    const result = run("nv action reboot system");

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("going down for reboot");
  });

  it("rejects an unknown verb", () => {
    const result = run("nv list platform firmware");

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("unknown command");
  });

  it("documents the upgrade sequence in its help", () => {
    const result = run("nv");

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("nv config apply");
    expect(result.output).toContain("nv config save");
    expect(result.output).toContain("survives a reboot only after");
  });
});
