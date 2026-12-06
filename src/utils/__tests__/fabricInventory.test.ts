import { describe, it, expect } from "vitest";
import {
  buildFabricSwitches,
  buildSwitchPort,
  describeFabricLids,
  getSwitchModel,
  parseLidDevice,
  resolveFabricLid,
} from "../fabricInventory";
import type { DGXNode, InfiniBandPort } from "@/types/hardware";

const port = (portNumber: number, lid: number, rate = 400): InfiniBandPort => ({
  portNumber,
  state: "Active",
  physicalState: "LinkUp",
  rate: rate as InfiniBandPort["rate"],
  lid,
  guid: `0x0002c90300a1b2c${portNumber}`,
  linkLayer: "InfiniBand",
  errors: {
    symbolErrors: 0,
    linkDowned: 0,
    portRcvErrors: 0,
    portXmitDiscards: 0,
    portXmitWait: 0,
  },
});

const node = (hcaCount: number, rate = 400): DGXNode =>
  ({
    id: "dgx-00",
    hostname: "dgx-00",
    hcas: Array.from({ length: hcaCount }, (_, i) => ({
      id: i,
      devicePath: `/dev/mst/mt4129_pciconf${i}`,
      caType: "ConnectX-7 HCA",
      firmwareVersion: "28.39.1002",
      ports: [port(1, 101 + i, rate)],
    })),
  }) as unknown as DGXNode;

describe("fabricInventory", () => {
  describe("getSwitchModel", () => {
    it.each([
      [800, "QM9790"],
      [400, "QM9700"],
      [200, "QM8790"],
      [100, "QM8700"],
    ])("maps %iGb/s to %s", (rate, model) => {
      expect(getSwitchModel(rate)).toBe(model);
    });
  });

  describe("parseLidDevice", () => {
    it("reads a decimal LID", () => {
      expect(parseLidDevice("lid-20")).toBe(20);
    });

    it("reads a hex LID", () => {
      expect(parseLidDevice("lid-0x14")).toBe(20);
      expect(parseLidDevice("LID-0X14")).toBe(20);
    });

    it("returns null for an MST path, which is not in band", () => {
      expect(parseLidDevice("/dev/mst/mt4129_pciconf0")).toBeNull();
      expect(parseLidDevice("mlx5_0")).toBeNull();
    });

    it("rejects LIDs outside the unicast range", () => {
      expect(parseLidDevice("lid-0")).toBeNull();
      expect(parseLidDevice("lid-0xc000")).toBeNull();
    });

    it("rejects a malformed LID rather than guessing", () => {
      expect(parseLidDevice("lid-")).toBeNull();
      expect(parseLidDevice("lid-20a")).toBeNull();
      expect(parseLidDevice("lid20")).toBeNull();
    });
  });

  describe("buildFabricSwitches", () => {
    it("builds four spines and one leaf per HCA rail", () => {
      const switches = buildFabricSwitches([node(8)]);

      expect(switches.filter((s) => s.role === "spine")).toHaveLength(4);
      expect(switches.filter((s) => s.role === "leaf")).toHaveLength(8);
    });

    it("numbers spines from LID 10 and leaves from LID 20", () => {
      const switches = buildFabricSwitches([node(8)]);

      expect(
        switches.filter((s) => s.role === "spine").map((s) => s.lid),
      ).toEqual([10, 11, 12, 13]);
      expect(
        switches.filter((s) => s.role === "leaf").map((s) => s.lid),
      ).toEqual([20, 21, 22, 23, 24, 25, 26, 27]);
    });

    it("gives every switch a distinct 16-digit GUID", () => {
      const switches = buildFabricSwitches([node(8)]);
      const guids = switches.map((s) => s.guid);

      expect(new Set(guids).size).toBe(guids.length);
      for (const guid of guids) expect(guid).toMatch(/^0x[0-9a-f]{16}$/);
    });

    it("picks the switch model from the rate the HCAs run at", () => {
      expect(buildFabricSwitches([node(2, 200)])[0].model).toBe("QM8790");
      expect(buildFabricSwitches([node(2, 800)])[0].model).toBe("QM9790");
    });

    it("falls back to eight rails when the cluster has no HCAs", () => {
      const switches = buildFabricSwitches([node(0)]);

      expect(switches.filter((s) => s.role === "leaf")).toHaveLength(8);
      expect(switches[0].model).toBe("QM9700");
    });
  });

  describe("resolveFabricLid", () => {
    const nodes = [node(8)];

    it("finds a switch by LID", () => {
      const target = resolveFabricLid(nodes, nodes[0], 21);

      expect(target?.kind).toBe("switch");
      if (target?.kind === "switch")
        expect(target.sw.name).toBe("QM9700/Rail-1");
    });

    it("finds a local HCA port by LID", () => {
      const target = resolveFabricLid(nodes, nodes[0], 103);

      expect(target?.kind).toBe("hca");
      if (target?.kind === "hca") {
        expect(target.hca.devicePath).toBe("/dev/mst/mt4129_pciconf2");
        expect(target.port.lid).toBe(103);
      }
    });

    it("resolves nothing for a LID no device answers to", () => {
      expect(resolveFabricLid(nodes, nodes[0], 3)).toBeUndefined();
    });

    it("still finds switches when there is no local node", () => {
      expect(resolveFabricLid(nodes, undefined, 10)?.kind).toBe("switch");
    });

    it("resolves a host port with no local node, since LIDs are subnet-wide", () => {
      // A LID identifies a port within the subnet. Which host is asking does
      // not change which port answers.
      const target = resolveFabricLid(nodes, undefined, 101);
      expect(target?.kind).toBe("hca");
    });

    it("names the host a resolved port belongs to", () => {
      const target = resolveFabricLid(nodes, nodes[0], 101);
      expect(target?.kind === "hca" && target.node.id).toBe(nodes[0].id);
    });
  });

  describe("describeFabricLids", () => {
    it("lists the LID ranges that exist and where to discover them", () => {
      const text = describeFabricLids([node(8)], node(8));

      expect(text).toContain("10-13");
      expect(text).toContain("20-27");
      expect(text).toContain("101-108");
      expect(text).toContain("dgx-00");
      expect(text).toContain("ibswitches");
    });

    it("still lists host LIDs when no node is current", () => {
      // They exist in the subnet whether or not a host is asking.
      const text = describeFabricLids([node(8)], undefined);

      expect(text).toContain("10-13");
      expect(text).toContain("101-108");
      expect(text).toContain("HCA ports on 1 host");
    });
  });

  describe("buildSwitchPort", () => {
    it("derives a healthy port at the switch rate", () => {
      const sw = buildFabricSwitches([node(8)])[4];
      const swPort = buildSwitchPort(sw, 7);

      expect(swPort.portNumber).toBe(7);
      expect(swPort.rate).toBe(400);
      expect(swPort.state).toBe("Active");
      expect(swPort.lid).toBe(sw.lid);
      expect(swPort.guid).toMatch(/^0x[0-9a-f]{16}$/);
    });

    it("gives each port of a switch its own GUID", () => {
      const sw = buildFabricSwitches([node(8)])[0];

      expect(buildSwitchPort(sw, 1).guid).not.toBe(buildSwitchPort(sw, 2).guid);
    });
  });
});
