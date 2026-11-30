/**
 * nvbandwidth testcase registry
 *
 * Mirrors the single-node testcases registered by `createNodeTestcases()` in
 * NVIDIA/nvbandwidth (nvbandwidth.cpp), in registration order, because that
 * order is what `--list` prints and what `-t <index>` selects.
 *
 * Testcase names and descriptions are taken from the upstream source
 * (nvbandwidth.cpp, testcases.cpp, testcase.h). Descriptions are stored
 * without the leading tab the source embeds in each literal; the renderer adds
 * the indentation.
 *
 * Multinode testcases (`multinode_*`) are deliberately absent: upstream only
 * registers them under an MPI build with more than one rank, and the simulated
 * terminal runs a single node.
 *
 * @see https://github.com/NVIDIA/nvbandwidth
 */

/** Which engine drives the copy. Upstream calls this the copy initiator. */
export type NvbInitiator = "CE" | "SM" | "TMA";

/**
 * Upstream access type. For device-to-device tests, a read launches the copy
 * from the peer to the target and a write launches it from the target to the
 * peer, both using the target's context.
 */
export type NvbAccess = "read" | "write";

/**
 * Shape of the testcase: decides the matrix dimensions, the output label and
 * which part of the interconnect model supplies the numbers.
 */
export type NvbFamily =
  | "host-to-device"
  | "device-to-host"
  | "host-to-device-bidir"
  | "device-to-host-bidir"
  | "device-to-device"
  | "device-to-device-bidir"
  | "all-to-host"
  | "all-to-host-bidir"
  | "host-to-all"
  | "host-to-all-bidir"
  | "all-to-one"
  | "one-to-all"
  | "device-local-copy"
  | "device-local-read"
  | "device-local-write"
  | "host-device-latency"
  | "device-to-device-latency";

export interface NvbTestcase {
  /** Testcase key, as printed by `--list` and accepted by `-t`. */
  name: string;
  family: NvbFamily;
  initiator: NvbInitiator;
  /** Only meaningful for the device-to-device and all-to-one/one-to-all families. */
  access?: NvbAccess;
  description: string;
}

// ---------------------------------------------------------------------------
// Description fragments, assembled the same way upstream assembles them
// ---------------------------------------------------------------------------

const COPY_MECHANISM: Record<NvbInitiator, string> = {
  CE: "CE copies (cuMemcpyAsync)",
  SM: "a copy kernel",
  TMA: "TMA copies",
};

const ACCESS_SENTENCE: Record<NvbAccess, string> = {
  read: "Read tests launch a copy from the peer device to the target using the target's context.",
  write:
    "Write tests launch a copy from the target device to the peer using the target's context.",
};

/**
 * The note upstream attaches to device-local copy descriptions, explaining why
 * those tests report roughly the memory interface bandwidth rather than the
 * copy throughput.
 */
const TWO_X_SIZE_NOTE =
  "Reported bandwidth counts device-memory traffic as 2*size (read + write); " +
  "each byte crosses the memory interface twice.";

const RAW_POINTER_NOTE =
  "Always uses raw pointers, since a Handle destination owned by the " +
  "copying device would loop back through the switch.";

function hostDeviceDesc(
  direction: "host-to-device" | "device-to-host",
  initiator: NvbInitiator,
): string {
  const subject =
    direction === "host-to-device" ? "Host to device" : "Device to host";
  const mechanism =
    initiator === "CE"
      ? "CE memcpy using cuMemcpyAsync"
      : "SM memcpy using a copy kernel";
  return `${subject} ${mechanism}`;
}

function hostDeviceBidirDesc(
  measured: "host to device" | "device to host",
): string {
  const interference =
    measured === "host to device" ? "device to host" : "host to device";
  return (
    `A ${measured} copy is measured while a ${interference} copy is run simultaneously.\n` +
    `\tOnly the ${measured} copy bandwidth is reported.`
  );
}

function d2dDesc(initiator: NvbInitiator, access: NvbAccess): string {
  return (
    `Measures bandwidth of ${COPY_MECHANISM[initiator]} between each pair of accessible peers.\n` +
    `\t${ACCESS_SENTENCE[access]}`
  );
}

function d2dBidirDesc(initiator: NvbInitiator, access: NvbAccess): string {
  const preamble =
    initiator === "CE"
      ? "Measures bandwidth of CE copies (cuMemcpyAsync)\n" +
        "\tbetween each pair of accessible peers.\n" +
        "\tA copy in the opposite direction of the measured copy is run simultaneously but not measured.\n\t"
      : initiator === "SM"
        ? "Measures bandwidth of a copy kernel between each pair of accessible peers. Copies are run\n" +
          "\tin both directions between each pair, and the sum is reported.\n\t"
        : "Measures bandwidth of TMA bidirectional copies between each pair of accessible peers.\n\t";
  return preamble + ACCESS_SENTENCE[access];
}

function allToHostDesc(initiator: NvbInitiator): string {
  const mechanism = initiator === "CE" ? "cuMemcpyAsync" : "a copy kernel";
  return (
    `Measures bandwidth of ${mechanism} between a single device and the host while simultaneously\n` +
    `\trunning copies from all other devices to the host.`
  );
}

function hostToAllDesc(initiator: NvbInitiator): string {
  const mechanism = initiator === "CE" ? "cuMemcpyAsync" : "a copy kernel";
  return (
    `Measures bandwidth of ${mechanism} between the host to a single device while simultaneously\n` +
    `\trunning copies from the host to all other devices.`
  );
}

function allToHostBidirDesc(initiator: NvbInitiator): string {
  const measured = initiator === "CE" ? "copy" : "bandwidth of a copy kernel";
  const kernelSuffix = initiator === "SM" ? " using copy kernels" : "";
  return (
    `A device to host ${measured} is measured while a host to device copy is run simultaneously.\n` +
    `\tOnly the device to host copy bandwidth is reported.\n` +
    `\tAll other devices generate simultaneous host to device and device to host interfering traffic${kernelSuffix}.`
  );
}

function hostToAllBidirDesc(initiator: NvbInitiator): string {
  const measured =
    initiator === "CE"
      ? "A host to device copy"
      : "A host to device bandwidth of a copy kernel";
  const kernelSuffix = initiator === "SM" ? " using copy kernels" : "";
  return (
    `${measured} is measured while a device to host copy is run simultaneously.\n` +
    `\tOnly the host to device copy bandwidth is reported.\n` +
    `\tAll other devices generate simultaneous host to device and device to host interfering traffic${kernelSuffix}.`
  );
}

function allToOneDesc(access: NvbAccess): string {
  const aggregate = access === "write" ? "inbound" : "outbound";
  return (
    `Measures the total bandwidth of copies from all accessible peers to a single device, for each\n` +
    `\tdevice. Bandwidth is reported as the total ${aggregate} bandwidth for each device.\n` +
    `\t${ACCESS_SENTENCE[access]}`
  );
}

function oneToAllDesc(access: NvbAccess): string {
  const aggregate = access === "write" ? "outbound" : "inbound";
  return (
    `Measures the total bandwidth of copies from a single device to all accessible peers, for each\n` +
    `\tdevice. Bandwidth is reported as the total ${aggregate} bandwidth for each device.\n` +
    `\t${ACCESS_SENTENCE[access]}`
  );
}

function deviceLocalCopyDesc(initiator: NvbInitiator): string {
  const lead =
    initiator === "CE"
      ? "Measures bandwidth of CE copies (cuMemcpyAsync) between device buffers local to the GPU."
      : initiator === "SM"
        ? "Measures bandwidth of a copy kernel between device buffers local to the GPU."
        : "Measures bandwidth of TMA copies between device buffers local to the GPU.";
  const parts = [lead, TWO_X_SIZE_NOTE];
  if (initiator !== "SM") {
    parts.push(RAW_POINTER_NOTE);
  }
  return parts.join("\n\t");
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

/**
 * Single-node testcases in upstream registration order. The array index is the
 * index `--list` prints and `-t <index>` accepts.
 *
 * One upstream testcase is intentionally omitted: the Blackwell-only
 * `DeviceToDeviceLatency(CountedWrite::Yes)` entry, whose key could not be
 * verified against the source.
 */
export const NVBANDWIDTH_TESTCASES: NvbTestcase[] = [
  // --- Copy Engine, host <-> device ---
  {
    name: "host_to_device_memcpy_ce",
    family: "host-to-device",
    initiator: "CE",
    description: hostDeviceDesc("host-to-device", "CE"),
  },
  {
    name: "device_to_host_memcpy_ce",
    family: "device-to-host",
    initiator: "CE",
    description: hostDeviceDesc("device-to-host", "CE"),
  },
  {
    name: "host_to_device_bidirectional_memcpy_ce",
    family: "host-to-device-bidir",
    initiator: "CE",
    description: hostDeviceBidirDesc("host to device"),
  },
  {
    name: "device_to_host_bidirectional_memcpy_ce",
    family: "device-to-host-bidir",
    initiator: "CE",
    description: hostDeviceBidirDesc("device to host"),
  },

  // --- Copy Engine, device <-> device ---
  {
    name: "device_to_device_memcpy_read_ce",
    family: "device-to-device",
    initiator: "CE",
    access: "read",
    description: d2dDesc("CE", "read"),
  },
  {
    name: "device_to_device_memcpy_write_ce",
    family: "device-to-device",
    initiator: "CE",
    access: "write",
    description: d2dDesc("CE", "write"),
  },
  {
    name: "device_to_device_bidirectional_memcpy_read_ce",
    family: "device-to-device-bidir",
    initiator: "CE",
    access: "read",
    description: d2dBidirDesc("CE", "read"),
  },
  {
    name: "device_to_device_bidirectional_memcpy_write_ce",
    family: "device-to-device-bidir",
    initiator: "CE",
    access: "write",
    description: d2dBidirDesc("CE", "write"),
  },

  // --- Copy Engine, contended host traffic ---
  {
    name: "all_to_host_memcpy_ce",
    family: "all-to-host",
    initiator: "CE",
    description: allToHostDesc("CE"),
  },
  {
    name: "all_to_host_bidirectional_memcpy_ce",
    family: "all-to-host-bidir",
    initiator: "CE",
    description: allToHostBidirDesc("CE"),
  },
  {
    name: "host_to_all_memcpy_ce",
    family: "host-to-all",
    initiator: "CE",
    description: hostToAllDesc("CE"),
  },
  {
    name: "host_to_all_bidirectional_memcpy_ce",
    family: "host-to-all-bidir",
    initiator: "CE",
    description: hostToAllBidirDesc("CE"),
  },

  // --- Copy Engine, aggregate peer traffic ---
  {
    name: "all_to_one_write_ce",
    family: "all-to-one",
    initiator: "CE",
    access: "write",
    description: allToOneDesc("write"),
  },
  {
    name: "all_to_one_read_ce",
    family: "all-to-one",
    initiator: "CE",
    access: "read",
    description: allToOneDesc("read"),
  },
  {
    name: "one_to_all_write_ce",
    family: "one-to-all",
    initiator: "CE",
    access: "write",
    description: oneToAllDesc("write"),
  },
  {
    name: "one_to_all_read_ce",
    family: "one-to-all",
    initiator: "CE",
    access: "read",
    description: oneToAllDesc("read"),
  },

  // --- SM, host <-> device ---
  {
    name: "host_to_device_memcpy_sm",
    family: "host-to-device",
    initiator: "SM",
    description: hostDeviceDesc("host-to-device", "SM"),
  },
  {
    name: "device_to_host_memcpy_sm",
    family: "device-to-host",
    initiator: "SM",
    description: hostDeviceDesc("device-to-host", "SM"),
  },
  {
    name: "host_to_device_bidirectional_memcpy_sm",
    family: "host-to-device-bidir",
    initiator: "SM",
    description: hostDeviceBidirDesc("host to device"),
  },
  {
    name: "device_to_host_bidirectional_memcpy_sm",
    family: "device-to-host-bidir",
    initiator: "SM",
    description: hostDeviceBidirDesc("device to host"),
  },

  // --- SM, device <-> device ---
  {
    name: "device_to_device_memcpy_read_sm",
    family: "device-to-device",
    initiator: "SM",
    access: "read",
    description: d2dDesc("SM", "read"),
  },
  {
    name: "device_to_device_memcpy_write_sm",
    family: "device-to-device",
    initiator: "SM",
    access: "write",
    description: d2dDesc("SM", "write"),
  },
  {
    name: "device_to_device_bidirectional_memcpy_read_sm",
    family: "device-to-device-bidir",
    initiator: "SM",
    access: "read",
    description: d2dBidirDesc("SM", "read"),
  },
  {
    name: "device_to_device_bidirectional_memcpy_write_sm",
    family: "device-to-device-bidir",
    initiator: "SM",
    access: "write",
    description: d2dBidirDesc("SM", "write"),
  },

  // --- SM, contended host traffic ---
  {
    name: "all_to_host_memcpy_sm",
    family: "all-to-host",
    initiator: "SM",
    description: allToHostDesc("SM"),
  },
  {
    name: "all_to_host_bidirectional_memcpy_sm",
    family: "all-to-host-bidir",
    initiator: "SM",
    description: allToHostBidirDesc("SM"),
  },
  {
    name: "host_to_all_memcpy_sm",
    family: "host-to-all",
    initiator: "SM",
    description: hostToAllDesc("SM"),
  },
  {
    name: "host_to_all_bidirectional_memcpy_sm",
    family: "host-to-all-bidir",
    initiator: "SM",
    description: hostToAllBidirDesc("SM"),
  },

  // --- SM, aggregate peer traffic ---
  {
    name: "all_to_one_write_sm",
    family: "all-to-one",
    initiator: "SM",
    access: "write",
    description: allToOneDesc("write"),
  },
  {
    name: "all_to_one_read_sm",
    family: "all-to-one",
    initiator: "SM",
    access: "read",
    description: allToOneDesc("read"),
  },
  {
    name: "one_to_all_write_sm",
    family: "one-to-all",
    initiator: "SM",
    access: "write",
    description: oneToAllDesc("write"),
  },
  {
    name: "one_to_all_read_sm",
    family: "one-to-all",
    initiator: "SM",
    access: "read",
    description: oneToAllDesc("read"),
  },

  // --- Latency ---
  {
    name: "host_device_latency_sm",
    family: "host-device-latency",
    initiator: "SM",
    description:
      "Host - device access latency using a pointer chase kernel\n" +
      "\tA 2MB buffer is allocated on the host and is accessed by the GPU",
  },
  {
    name: "device_to_device_latency_sm",
    family: "device-to-device-latency",
    initiator: "SM",
    // Upstream literal, typo included.
    description:
      "Measures latency of a pointer derefernce operation between each pair of accessible peers.",
  },

  // --- TMA, device <-> device (Hopper and later) ---
  {
    name: "device_to_device_memcpy_read_tma",
    family: "device-to-device",
    initiator: "TMA",
    access: "read",
    description: d2dDesc("TMA", "read"),
  },
  {
    name: "device_to_device_memcpy_write_tma",
    family: "device-to-device",
    initiator: "TMA",
    access: "write",
    description: d2dDesc("TMA", "write"),
  },
  {
    name: "device_to_device_bidirectional_memcpy_read_tma",
    family: "device-to-device-bidir",
    initiator: "TMA",
    access: "read",
    description: d2dBidirDesc("TMA", "read"),
  },
  {
    name: "device_to_device_bidirectional_memcpy_write_tma",
    family: "device-to-device-bidir",
    initiator: "TMA",
    access: "write",
    description: d2dBidirDesc("TMA", "write"),
  },

  // --- Device-local ---
  {
    name: "device_local_copy",
    family: "device-local-copy",
    initiator: "CE",
    description: deviceLocalCopyDesc("CE"),
  },
  {
    name: "device_local_copy_sm",
    family: "device-local-copy",
    initiator: "SM",
    description: deviceLocalCopyDesc("SM"),
  },
  {
    name: "device_local_read_sm",
    family: "device-local-read",
    initiator: "SM",
    description:
      "Measures bandwidth of a kernel reading from a device buffer local to the GPU.",
  },
  {
    name: "device_local_write_sm",
    family: "device-local-write",
    initiator: "SM",
    description:
      "Measures bandwidth of a kernel writing to a device buffer local to the GPU.",
  },
  {
    name: "device_to_device_latency_tma",
    family: "device-to-device-latency",
    initiator: "TMA",
    description:
      "Measures latency of a pointer dereference operation between each pair of accessible peers using TMA.",
  },
  {
    name: "device_local_copy_tma",
    family: "device-local-copy",
    initiator: "TMA",
    description: deviceLocalCopyDesc("TMA"),
  },
];

/** Families whose matrices are indexed by GPU pair rather than by single GPU. */
const PEER_FAMILIES: ReadonlySet<NvbFamily> = new Set<NvbFamily>([
  "device-to-device",
  "device-to-device-bidir",
  "all-to-one",
  "one-to-all",
  "device-to-device-latency",
]);

/** True when the testcase needs at least one accessible peer pair to run. */
export function requiresPeerAccess(testcase: NvbTestcase): boolean {
  return PEER_FAMILIES.has(testcase.family);
}

/** Look a testcase up by name, or by its `--list` index given as a string. */
export function findTestcase(selector: string): NvbTestcase | undefined {
  const byName = NVBANDWIDTH_TESTCASES.find((t) => t.name === selector);
  if (byName) {
    return byName;
  }
  if (/^\d+$/.test(selector)) {
    return NVBANDWIDTH_TESTCASES[Number(selector)];
  }
  return undefined;
}

/** Testcases whose name starts with any of the given prefixes, in registry order. */
export function findTestcasesByPrefix(prefixes: string[]): NvbTestcase[] {
  return NVBANDWIDTH_TESTCASES.filter((testcase) =>
    prefixes.some((prefix) => testcase.name.startsWith(prefix)),
  );
}
