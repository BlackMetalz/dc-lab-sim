import { describe, it, expect } from "vitest";
import {
  NVBANDWIDTH_TESTCASES,
  findTestcase,
  findTestcasesByPrefix,
  requiresPeerAccess,
} from "../nvbandwidthTestcases";

describe("NVBANDWIDTH_TESTCASES", () => {
  it("has no duplicate testcase names", () => {
    const names = NVBANDWIDTH_TESTCASES.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("keeps upstream's registration order, since -t accepts the index", () => {
    // Spot-check the boundaries of each upstream block rather than the whole
    // list: these indices are what `-t <index>` resolves to.
    expect(NVBANDWIDTH_TESTCASES[0].name).toBe("host_to_device_memcpy_ce");
    expect(NVBANDWIDTH_TESTCASES[4].name).toBe(
      "device_to_device_memcpy_read_ce",
    );
    expect(NVBANDWIDTH_TESTCASES[16].name).toBe("host_to_device_memcpy_sm");
    expect(NVBANDWIDTH_TESTCASES[32].name).toBe("host_device_latency_sm");
    expect(NVBANDWIDTH_TESTCASES[34].name).toBe(
      "device_to_device_memcpy_read_tma",
    );
    expect(NVBANDWIDTH_TESTCASES[38].name).toBe("device_local_copy");
  });

  it("excludes multinode testcases, which need more than one MPI rank", () => {
    expect(
      NVBANDWIDTH_TESTCASES.filter((t) => t.name.startsWith("multinode")),
    ).toHaveLength(0);
  });

  it("gives every testcase a description", () => {
    NVBANDWIDTH_TESTCASES.forEach((testcase) => {
      expect(testcase.description.length).toBeGreaterThan(20);
      // The renderer supplies the leading indentation.
      expect(testcase.description.startsWith("\t")).toBe(false);
    });
  });

  it("sets an access type on exactly the families that need one", () => {
    NVBANDWIDTH_TESTCASES.forEach((testcase) => {
      const needsAccess = [
        "device-to-device",
        "device-to-device-bidir",
        "all-to-one",
        "one-to-all",
      ].includes(testcase.family);
      expect(testcase.access !== undefined).toBe(needsAccess);
    });
  });

  it("names TMA testcases consistently with their initiator", () => {
    NVBANDWIDTH_TESTCASES.forEach((testcase) => {
      expect(testcase.name.endsWith("_tma")).toBe(testcase.initiator === "TMA");
    });
  });
});

describe("findTestcase", () => {
  it("finds a testcase by name", () => {
    expect(findTestcase("device_local_copy_sm")?.name).toBe(
      "device_local_copy_sm",
    );
  });

  it("finds a testcase by its registry index", () => {
    expect(findTestcase("0")?.name).toBe("host_to_device_memcpy_ce");
  });

  it("returns undefined for an unknown name or out-of-range index", () => {
    expect(findTestcase("not_a_testcase")).toBeUndefined();
    expect(findTestcase("9999")).toBeUndefined();
  });
});

describe("findTestcasesByPrefix", () => {
  it("returns every match in registry order", () => {
    const matches = findTestcasesByPrefix(["device_local"]);
    expect(matches.length).toBeGreaterThan(1);
    matches.forEach((testcase) => {
      expect(testcase.name.startsWith("device_local")).toBe(true);
    });
    const indices = matches.map((t) => NVBANDWIDTH_TESTCASES.indexOf(t));
    expect([...indices].sort((a, b) => a - b)).toEqual(indices);
  });

  it("accepts several prefixes at once without duplicating a match", () => {
    const matches = findTestcasesByPrefix([
      "device_local",
      "device_local_copy",
    ]);
    expect(new Set(matches).size).toBe(matches.length);
  });

  it("returns nothing for a prefix that matches no testcase", () => {
    expect(findTestcasesByPrefix(["nope"])).toHaveLength(0);
  });
});

describe("requiresPeerAccess", () => {
  it("is true for the families that measure GPU pairs", () => {
    expect(
      requiresPeerAccess(findTestcase("device_to_device_memcpy_read_ce")!),
    ).toBe(true);
    expect(requiresPeerAccess(findTestcase("all_to_one_write_ce")!)).toBe(true);
    expect(
      requiresPeerAccess(findTestcase("device_to_device_latency_sm")!),
    ).toBe(true);
  });

  it("is false for host-device and device-local families", () => {
    expect(requiresPeerAccess(findTestcase("host_to_device_memcpy_ce")!)).toBe(
      false,
    );
    expect(requiresPeerAccess(findTestcase("device_local_copy")!)).toBe(false);
    expect(requiresPeerAccess(findTestcase("host_device_latency_sm")!)).toBe(
      false,
    );
  });
});
