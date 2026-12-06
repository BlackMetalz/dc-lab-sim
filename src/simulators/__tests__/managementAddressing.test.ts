/**
 * The management planes, across the tools that print them.
 *
 * Each of these used to invent its own addressing: the BMC address in the
 * cluster factory, the in-band address inside cmsh, bond0 in the linux
 * utilities, each on an unrelated subnet. These tests exist to stop them
 * drifting apart again.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { CmshSimulator } from "../cmshSimulator";
import { IpmitoolSimulator } from "../ipmitoolSimulator";
import { LinuxUtilsSimulator } from "../linuxUtilsSimulator";
import { parse } from "@/utils/commandParser";
import type { CommandContext, CommandResult } from "@/types/commands";
import { createCustomCluster } from "@/utils/clusterFactory";
import { inBandInterface, oobInterface } from "@/data/clusterNetworks";

vi.mock("@/store/simulationStore");

const cluster = createCustomCluster(4, "DGX-H100");
const node = cluster.nodes[2];

const contextFor = (nodeId: string): CommandContext => ({
  currentNode: nodeId,
  currentPath: "/root",
  environment: {},
  history: [],
  cluster,
});

const text = (result: CommandResult | Promise<CommandResult>) =>
  (result as CommandResult).output;

describe("management addressing agrees across the tools", () => {
  let cmsh: CmshSimulator;
  let ipmitool: IpmitoolSimulator;
  let linux: LinuxUtilsSimulator;

  beforeEach(async () => {
    cmsh = new CmshSimulator();
    ipmitool = new IpmitoolSimulator();
    linux = new LinuxUtilsSimulator();
    // -I lanplus only parses as a flag once the JSON definitions are loaded.
    await ipmitool["initializeDefinitionRegistry"]();
  });

  it("cmsh lists the node's own in-band address", () => {
    const expected = inBandInterface(node)?.ipAddress;
    expect(expected).toBeTruthy();

    const ctx = contextFor(node.id);
    cmsh.executeInteractive("device", ctx);
    const out = cmsh.executeInteractive("list", ctx).output;
    expect(out).toContain(expected);
  });

  it("ip addr shows the same in-band address on bond0", () => {
    const expected = inBandInterface(node)?.ipAddress;

    const out = text(
      linux.execute(parse("ip addr show bond0"), contextFor(node.id)),
    );
    expect(out).toContain(`inet ${expected}/16`);
    expect(out).toContain(inBandInterface(node)?.macAddress ?? "");
  });

  it("ip route derives the in-band route from the same address", () => {
    const out = text(linux.execute(parse("ip route"), contextFor(node.id)));
    expect(out).toContain(
      `10.141.0.0/16 dev bond0 proto kernel scope link src ${inBandInterface(node)?.ipAddress}`,
    );
  });

  it("the two planes stay on different subnets for the same node", () => {
    const inBand = text(
      linux.execute(parse("ip addr show bond0"), contextFor(node.id)),
    );
    const oob = text(
      ipmitool.execute(parse("ipmitool lan print 1"), contextFor(node.id)),
    );
    expect(inBand).toContain("10.141.");
    expect(inBand).not.toContain("192.168.0.");
    expect(oob).toContain("192.168.0.");
    expect(oob).not.toContain("10.141.");
  });

  it("ipmitool lan print reports the out-of-band netmask and gateway", () => {
    const out = text(
      ipmitool.execute(parse("ipmitool lan print 1"), contextFor(node.id)),
    );
    expect(out).toContain(`IP Address              : ${node.bmc.ipAddress}`);
    expect(out).toContain(
      `Subnet Mask             : ${oobInterface(node)?.netmask}`,
    );
    expect(out).toContain(
      `Default Gateway IP      : ${oobInterface(node)?.gateway}`,
    );
  });

  it("ipmitool -H talks to the BMC at that address, not the local one", () => {
    // Out of band the address is the only thing selecting a machine.
    const target = cluster.nodes[3];
    const out = text(
      ipmitool.execute(
        parse(`ipmitool -I lanplus -H ${target.bmc.ipAddress} lan print 1`),
        contextFor(node.id),
      ),
    );
    expect(out).toContain(target.bmc.ipAddress);
    expect(out).not.toContain(node.bmc.ipAddress);
  });

  it("ipmitool -H refuses an address no BMC answers to", () => {
    const result = ipmitool.execute(
      parse("ipmitool -I lanplus -H 10.141.0.4 lan print 1"),
      contextFor(node.id),
    ) as CommandResult;

    // 10.141.0.4 is a real host, but on the in-band plane. A BMC is not
    // reachable there, and pretending otherwise is what this prevents.
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("Unable to establish");
  });
});
