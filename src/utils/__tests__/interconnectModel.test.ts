import { describe, it, expect } from "vitest";
import {
  getGpuLinkHealth,
  getHostLinkModel,
  getNvlinkFabricModel,
  getPeerLinkHealth,
  latencyUs,
  spread,
  unitJitter,
  LATENCY_US,
} from "../interconnectModel";
import type { GPU, NVLinkConnection } from "@/types/hardware";
import { HARDWARE_SPECS, type SystemType } from "@/data/hardwareSpecs";

function link(overrides: Partial<NVLinkConnection> = {}): NVLinkConnection {
  return {
    linkId: 0,
    status: "Active",
    speed: 25,
    txErrors: 0,
    rxErrors: 0,
    replayErrors: 0,
    ...overrides,
  };
}

function gpu(nvlinks: NVLinkConnection[]): GPU {
  return { id: 0, nvlinks } as unknown as GPU;
}

/** `n` healthy links, with the first `down` of them marked Down. */
function links(n: number, down = 0): NVLinkConnection[] {
  return Array.from({ length: n }, (_, i) =>
    link({ linkId: i, status: i < down ? "Down" : "Active" }),
  );
}

describe("unitJitter / spread", () => {
  it("is deterministic for the same seed", () => {
    expect(unitJitter("node-a|0-1")).toBe(unitJitter("node-a|0-1"));
    expect(spread("seed", 100, 10)).toBe(spread("seed", 100, 10));
  });

  it("stays within [0, 1)", () => {
    for (let i = 0; i < 500; i++) {
      const value = unitJitter(`seed-${i}`);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  it("keeps spread inside the requested band", () => {
    for (let i = 0; i < 500; i++) {
      const value = spread(`seed-${i}`, 270, 10);
      expect(value).toBeGreaterThanOrEqual(260);
      expect(value).toBeLessThan(280);
    }
  });

  it("scatters seeds that differ only in their last character", () => {
    // A plain FNV-1a hash leaves neighbouring seeds a near-constant distance
    // apart, which would make adjacent matrix cells drift in lockstep.
    const values = Array.from({ length: 8 }, (_, i) =>
      unitJitter(`pair|0-${i}`),
    );
    const deltas = values.slice(1).map((value, i) => value - values[i]);
    const allSameSign =
      deltas.every((d) => d > 0) || deltas.every((d) => d < 0);
    expect(allSameSign).toBe(false);
  });
});

describe("getHostLinkModel", () => {
  it("puts DGX-A100 on PCIe Gen4 and Hopper/Blackwell on Gen5", () => {
    expect(getHostLinkModel("DGX-A100").label).toBe("PCIe Gen4 x16");
    expect(getHostLinkModel("DGX-H100").label).toBe("PCIe Gen5 x16");
    expect(getHostLinkModel("DGX-B200").label).toBe("PCIe Gen5 x16");
  });

  it("routes Grace and Vera systems over NVLink-C2C instead of PCIe", () => {
    const gb200 = getHostLinkModel("DGX-GB200");
    expect(gb200.kind).toBe("nvlink-c2c");
    // C2C is an order of magnitude faster than PCIe Gen5 x16.
    expect(gb200.measuredUnidirGBs).toBeGreaterThan(
      getHostLinkModel("DGX-H100").measuredUnidirGBs * 5,
    );
  });

  it("measures lower bidirectionally than one-way", () => {
    for (const systemType of Object.keys(HARDWARE_SPECS) as SystemType[]) {
      const model = getHostLinkModel(systemType);
      expect(model.measuredBidirGBs).toBeLessThan(model.measuredUnidirGBs);
      expect(model.measuredUnidirGBs).toBeLessThan(model.theoreticalGBs);
    }
  });

  it("falls back to DGX-A100 for an unknown system type", () => {
    expect(getHostLinkModel("DGX-UNKNOWN")).toEqual(
      getHostLinkModel("DGX-A100"),
    );
  });
});

describe("getNvlinkFabricModel", () => {
  it("reproduces the published A100 one-way peer bandwidth", () => {
    // NVIDIA's HGX A100 software guide measures 263-276 GB/s between peers.
    const model = getNvlinkFabricModel("DGX-A100");
    expect(model.peerUnidirGBs).toBeGreaterThan(263);
    expect(model.peerUnidirGBs).toBeLessThan(276);
  });

  it("reproduces the published H100 one-way peer bandwidth", () => {
    // NVIDIA's nvbandwidth sample output measures ~397 GB/s.
    const model = getNvlinkFabricModel("DGX-H100");
    expect(model.peerUnidirGBs).toBeCloseTo(398.25, 1);
  });

  it("derives the aggregate from totalBandwidthGBs, not linksPerGpu", () => {
    // hardwareSpecs' perLinkBandwidthGBs disagrees with totalBandwidthGBs for
    // DGX-VR200, so the model must not multiply the per-link figure out.
    for (const systemType of Object.keys(HARDWARE_SPECS) as SystemType[]) {
      const specs = HARDWARE_SPECS[systemType];
      expect(getNvlinkFabricModel(systemType).aggregateUnidirGBs).toBe(
        specs.nvlink.totalBandwidthGBs / 2,
      );
    }
  });

  it("reports bidirectional peer bandwidth above one-way but below double", () => {
    const model = getNvlinkFabricModel("DGX-A100");
    expect(model.peerBidirGBs).toBeGreaterThan(model.peerUnidirGBs);
    expect(model.peerBidirGBs).toBeLessThan(model.peerUnidirGBs * 2);
  });

  it("keeps the host-staged fallback far below NVLink", () => {
    const model = getNvlinkFabricModel("DGX-A100");
    // The HGX guide measures 14.6-18.9 GB/s with P2P disabled.
    expect(model.stagedUnidirGBs).toBeGreaterThan(14);
    expect(model.stagedUnidirGBs).toBeLessThan(19);
    expect(model.stagedBidirGBs).toBeGreaterThan(model.stagedUnidirGBs);
  });

  it("scales the device-local figures with HBM bandwidth", () => {
    const a100 = getNvlinkFabricModel("DGX-A100");
    const h100 = getNvlinkFabricModel("DGX-H100");
    expect(h100.deviceLocalGBs).toBeGreaterThan(a100.deviceLocalGBs);
    // nvbandwidth counts read + write traffic, so it reports more than the
    // p2pBandwidthLatencyTest diagonal on the same GPU.
    expect(a100.hbmAchievedGBs).toBeGreaterThan(a100.deviceLocalGBs);
  });
});

describe("getGpuLinkHealth", () => {
  it("treats an unpopulated link array as a healthy fabric", () => {
    // Missing state is not a hardware failure; reporting one would make the
    // benchmarks claim a fault nobody injected.
    expect(getGpuLinkHealth(gpu([]), 18)).toEqual({
      activeLinks: 18,
      expectedLinks: 18,
      activeLinkErrors: 0,
    });
  });

  it("counts only links in the Active state", () => {
    const health = getGpuLinkHealth(gpu(links(12, 5)), 12);
    expect(health.activeLinks).toBe(7);
    expect(health.expectedLinks).toBe(12);
  });

  it("ignores Inactive links as well as Down ones", () => {
    const health = getGpuLinkHealth(
      gpu([link({ status: "Active" }), link({ status: "Inactive" })]),
      2,
    );
    expect(health.activeLinks).toBe(1);
  });

  it("sums error counters from the links that are still up", () => {
    const health = getGpuLinkHealth(
      gpu([
        link({ replayErrors: 10, rxErrors: 5, txErrors: 1 }),
        // Errors on a downed link do not count; the link is already excluded.
        link({ status: "Down", replayErrors: 9999 }),
      ]),
      2,
    );
    expect(health.activeLinkErrors).toBe(16);
  });
});

describe("getPeerLinkHealth", () => {
  it("reports a full factor for two healthy GPUs", () => {
    const health = getPeerLinkHealth(gpu(links(18)), gpu(links(18)), 18);
    expect(health.p2pAvailable).toBe(true);
    expect(health.activeLinks).toBe(18);
    expect(health.bandwidthFactor).toBe(1);
  });

  it("is limited by the weaker endpoint", () => {
    const health = getPeerLinkHealth(gpu(links(18)), gpu(links(18, 9)), 18);
    expect(health.activeLinks).toBe(9);
    expect(health.bandwidthFactor).toBeCloseTo(0.5, 5);
  });

  it("loses P2P entirely when either endpoint has no link left", () => {
    const health = getPeerLinkHealth(gpu(links(18)), gpu(links(18, 18)), 18);
    expect(health.p2pAvailable).toBe(false);
    expect(health.activeLinks).toBe(0);
    expect(health.bandwidthFactor).toBe(0);
  });

  it("penalises error counters on links that are still up", () => {
    const clean = getPeerLinkHealth(gpu(links(18)), gpu(links(18)), 18);
    const noisy = getPeerLinkHealth(
      gpu(links(18)),
      gpu(links(18).map((l) => ({ ...l, replayErrors: 20 }))),
      18,
    );
    expect(noisy.p2pAvailable).toBe(true);
    expect(noisy.bandwidthFactor).toBeLessThan(clean.bandwidthFactor);
  });

  it("caps the error penalty so an error storm never reads as a dead link", () => {
    const stormed = getPeerLinkHealth(
      gpu(links(18)),
      gpu(links(18).map((l) => ({ ...l, replayErrors: 1_000_000 }))),
      18,
    );
    expect(stormed.bandwidthFactor).toBeCloseTo(0.8, 5);
  });
});

describe("latencyUs", () => {
  it("keeps every figure inside its documented band", () => {
    for (const kind of Object.keys(LATENCY_US) as (keyof typeof LATENCY_US)[]) {
      const { center, halfRange } = LATENCY_US[kind];
      for (let i = 0; i < 100; i++) {
        const value = latencyUs(kind, `seed-${i}`);
        expect(value).toBeGreaterThanOrEqual(center - halfRange);
        expect(value).toBeLessThan(center + halfRange);
      }
    }
  });

  it("puts a host-staged peer copy an order of magnitude above an NVLink hop", () => {
    expect(LATENCY_US.gpuPeerStaged.center).toBeGreaterThan(
      LATENCY_US.gpuPeerP2p.center * 5,
    );
  });
});
