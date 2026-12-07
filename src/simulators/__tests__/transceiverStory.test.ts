/**
 * The transceiver on a compute port, across the tools that print it.
 *
 * Four tools used to describe the same module four different ways: mlxlink
 * called it a 1 m passive copper DAC, mlxcables a 2 m DAC, ibdiagnet a 5 m
 * QSFP-DD AOC, and fw-check a QSFP-DD 400G. A learner who ran all four came
 * away unable to say what was plugged into the machine.
 *
 * There is one answer, and NVIDIA documents it: a DGX H100 compute port is
 * one of the two 400 Gb/s SR4 engines inside an 800 Gb/s twin-port OSFP
 * module (MMA4Z00-NS, flat-top `-FLT` on the DGX end), each engine lighting
 * its own MPO-12/APC ribbon over 850 nm multimode fiber. These tests exist to
 * stop the four drifting apart again.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { MellanoxSimulator } from "../mellanoxSimulator";
import { InfiniBandSimulator } from "../infinibandSimulator";
import { BasicSystemSimulator } from "../basicSystemSimulator";
import { parse } from "@/utils/commandParser";
import type { CommandContext, CommandResult } from "@/types/commands";
import { createCustomCluster } from "@/utils/clusterFactory";
import { useSimulationStore } from "@/store/simulationStore";

vi.mock("@/store/simulationStore");

const cluster = createCustomCluster(4, "DGX-H100");
const node = cluster.nodes[0];

const context: CommandContext = {
  currentNode: node.id,
  currentPath: "/root",
  environment: {},
  history: [],
  cluster,
};

const text = (result: CommandResult | Promise<CommandResult>) =>
  (result as CommandResult).output;

/** The host-side flat-top variant. The finned-top one goes in the switch. */
const PART_NUMBER = "MMA4Z00-NS-FLT";

describe("the transceiver story is the same in every tool", () => {
  let mellanox: MellanoxSimulator;
  let infiniband: InfiniBandSimulator;
  let basic: BasicSystemSimulator;

  beforeEach(() => {
    mellanox = new MellanoxSimulator();
    infiniband = new InfiniBandSimulator();
    basic = new BasicSystemSimulator();
    vi.mocked(useSimulationStore.getState).mockReturnValue({
      cluster,
    } as ReturnType<typeof useSimulationStore.getState>);
    // mlxlink and mlxcables both refuse to answer until MST is up.
    mellanox.execute(parse("mst start"), context);
  });

  it("mlxlink -m reports an optical twin-port OSFP, not a DAC", () => {
    const out = text(
      mellanox.execute(parse("mlxlink -d mlx5_0 -p 1 -m"), context),
    );

    expect(out).toContain("Identifier                      : OSFP");
    expect(out).toContain("Cable Technology                : Optical");
    expect(out).toContain(`Vendor Part Number              : ${PART_NUMBER}`);
    expect(out).not.toContain("Passive copper cable");
    expect(out).not.toContain("QSFP-DD");
  });

  it("mlxlink -m prints the readings only a laser has", () => {
    // A passive cable has no wavelength, no bias current and no optical
    // power; reporting the module as optical and these as N/A was the
    // self-contradiction in the old output.
    const out = text(
      mellanox.execute(parse("mlxlink -d mlx5_0 -p 1 -m"), context),
    );

    expect(out).toContain("Wavelength [nm]                 : 850");
    expect(out).toMatch(/Bias Current \[mA\] +: +[\d.]+,/);
    expect(out).toMatch(/Rx Power Current \[dBm\] +: +-[\d.]+,/);
    expect(out).toMatch(/Tx Power Current \[dBm\] +: +-[\d.]+,/);
  });

  it("mlxcables names the same module mlxlink does", () => {
    const out = text(mellanox.execute(parse("mlxcables"), context));

    expect(out).toContain("Twin-port OSFP Optical Module (2x400G SR4)");
    expect(out).toContain(`Part Number:             ${PART_NUMBER}`);
    expect(out).toContain("MPO-12/APC, 850nm multimode");
    expect(out).not.toContain("Passive Copper Cable (DAC)");
  });

  it("mlxcables and mlxlink agree on the module temperature", () => {
    const module = text(
      mellanox.execute(parse("mlxlink -d mlx5_0 -p 1 -m"), context),
    );
    const cables = text(mellanox.execute(parse("mlxcables"), context));

    expect(module).toContain("Temperature [C]                 : 32");
    expect(cables).toContain("32°C");
  });

  it("ibdiagnet --detailed validates an OSFP module, not a QSFP-DD AOC", () => {
    const out = text(
      infiniband.executeIbdiagnet(parse("ibdiagnet --detailed"), context),
    );

    expect(out).toContain("Twin-port OSFP (2x400G SR4), MPO-12/APC");
    expect(out).not.toContain("QSFP-DD");
    // Its optical power readings now belong to a module that has a laser.
    expect(out).toContain("RX Power:");
  });

  it("fw-check transceiver names the same part", () => {
    const out = text(basic.execute(parse("fw-check transceiver"), context));

    expect(out).toContain("OSFP twin-port 2x400G");
    expect(out).toContain(PART_NUMBER);
    expect(out).not.toContain("QSFP-DD");
  });

  it("every tool places a port in the same cage and engine", () => {
    // Two adjacent ports share one twin-port module, so port n sits in cage
    // floor(n/2) on engine n mod 2. Disagreeing here would send someone to
    // unplug the wrong module.
    const cables = text(mellanox.execute(parse("mlxcables"), context));
    const diag = text(
      infiniband.executeIbdiagnet(parse("ibdiagnet --detailed"), context),
    );
    const fw = text(basic.execute(parse("fw-check transceiver"), context));

    expect(cables).toContain("Cage:                    0 (flat-top), engine 0");
    expect(diag).toContain("Cage: 0 engine 0");
    expect(diag).toContain("Cage: 0 engine 1");
    expect(fw).toContain("cage 0 engine 0");
    expect(fw).toContain("cage 0 engine 1");
  });

  it("still calls an HDR run copper, in all three tools", () => {
    // The split is by rate, not by hard-coding the H100: an A100 cluster
    // runs HDR 200 on short passive copper, and saying "optical module" there
    // would just move the contradiction rather than remove it.
    const a100 = createCustomCluster(2, "DGX-A100");
    const ctx: CommandContext = {
      ...context,
      currentNode: a100.nodes[0].id,
      cluster: a100,
    };
    vi.mocked(useSimulationStore.getState).mockReturnValue({
      cluster: a100,
    } as ReturnType<typeof useSimulationStore.getState>);
    const mlx = new MellanoxSimulator();
    mlx.execute(parse("mst start"), ctx);

    const module = text(mlx.execute(parse("mlxlink -d mlx5_0 -p 1 -m"), ctx));
    expect(module).toContain("Identifier                      : QSFP56");
    expect(module).toContain("Passive copper cable");
    expect(module).toContain("Wavelength [nm]                 : N/A");

    expect(text(mlx.execute(parse("mlxcables"), ctx))).toContain(
      "Passive Copper Cable (DAC)",
    );

    const diag = text(
      infiniband.executeIbdiagnet(parse("ibdiagnet --detailed"), ctx),
    );
    expect(diag).toContain("Cable Type: Passive copper (DAC)");
    expect(diag).toContain("RX Power: N/A (passive copper)");
    expect(diag).not.toContain("OSFP");

    expect(text(basic.execute(parse("fw-check transceiver"), ctx))).toContain(
      "passive copper (DAC) - no module firmware",
    );
  });

  it("no tool still calls a compute port QSFP-DD or QSFP112", () => {
    const outputs = [
      text(mellanox.execute(parse("mlxlink -d mlx5_0 -p 1 -m"), context)),
      text(mellanox.execute(parse("mlxlink -d mlx5_0 -p 1"), context)),
      text(mellanox.execute(parse("mlxcables"), context)),
      text(infiniband.executeIbdiagnet(parse("ibdiagnet --detailed"), context)),
      text(basic.execute(parse("fw-check transceiver"), context)),
    ];

    for (const out of outputs) {
      expect(out).not.toMatch(/QSFP-DD|QSFP112/);
    }
  });
});
