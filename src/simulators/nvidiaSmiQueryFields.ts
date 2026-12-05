import type { DGXNode, GPU } from "@/types/hardware";

/**
 * Field tables for nvidia-smi's CSV query options (--query-gpu,
 * --query-compute-apps, --query-remapped-rows).
 *
 * These tables are the single source of truth for each option: the same entry
 * drives field validation, the CSV header (canonical field name plus unit
 * annotation) and the value printed for every row. Keeping them together means a
 * field can never be advertised as valid while the value lookup falls through to
 * "[Not Supported]".
 *
 * Real nvidia-smi annotates numeric headers with the unit ("memory.total [MiB]")
 * and repeats the unit on every value ("81920 MiB") unless "nounits" is part of
 * --format. That is why `unit` is metadata here and `value()` returns the bare
 * value: the renderer decides whether to append it.
 */

/** Unit annotation printed in the CSV header and appended to values. */
export type QueryUnit = "MiB" | "%" | "W" | "MHz";

export interface QueryFieldSpec<TRow> {
  /** Canonical nvidia-smi field name; this is what the CSV header prints. */
  name: string;
  /** Alternate spellings nvidia-smi accepts for the same field. */
  aliases?: string[];
  unit?: QueryUnit;
  /** Shown by --help-query-gpu. */
  description: string;
  value: (row: TRow) => string;
}

/** One GPU plus the node context needed for driver/count style fields. */
export interface GpuQueryRow {
  gpu: GPU;
  node?: DGXNode;
  /** Number of GPUs visible on the node (for the "count" field). */
  gpuCount: number;
}

export interface RemappedRowsQueryRow {
  gpu: GPU;
}

/** A compute process occupying a GPU. */
export interface ComputeAppQueryRow {
  pid: number;
  processName: string;
  usedMemory: number;
  gpu: GPU;
}

const DEFAULT_DRIVER_VERSION = "535.129.03";
const DEFAULT_CUDA_VERSION = "12.2";
const VBIOS_VERSION = "96.00.89.00.01";

const pstateOf = (gpu: GPU): string =>
  gpu.utilization > 50 ? "P0" : gpu.utilization > 10 ? "P2" : "P8";

const enabled = (flag: boolean): string => (flag ? "Enabled" : "Disabled");
const active = (flag: boolean): string => (flag ? "Active" : "Not Active");

/**
 * Throttle reasons mirror formatDisplayPerformance() in nvidiaSmiFormatters so
 * `-q -d PERFORMANCE` and --query-gpu never disagree about the same GPU.
 */
const isIdle = (gpu: GPU): boolean => gpu.utilization < 5;
const isSwPowerCapped = (gpu: GPU): boolean =>
  gpu.powerDraw > gpu.powerLimit * 0.95;
const isHwThermalSlowdown = (gpu: GPU): boolean => gpu.temperature > 80;

/**
 * nvidia-smi prints clocks_throttle_reasons.active as a 64-bit hex bitmask.
 * Bit positions follow NVML's nvmlClocksThrottleReason* constants.
 */
const throttleBitmask = (gpu: GPU): string => {
  let mask = 0;
  if (isIdle(gpu)) mask |= 0x1; // GpuIdle
  if (isSwPowerCapped(gpu)) mask |= 0x4; // SwPowerCap
  if (isHwThermalSlowdown(gpu)) mask |= 0x40; // HwThermalSlowdown
  return `0x${mask.toString(16).toUpperCase().padStart(16, "0")}`;
};

/**
 * Driver 580 renamed every clocks_throttle_reasons.* field to
 * clocks_event_reasons.*. Both spellings are accepted, with the older one
 * canonical to match the documented 535.x driver this cluster reports.
 */
const throttleReasonField = (
  suffix: string,
  description: string,
  value: (gpu: GPU) => string,
): QueryFieldSpec<GpuQueryRow> => ({
  name: `clocks_throttle_reasons.${suffix}`,
  aliases: [`clocks_event_reasons.${suffix}`],
  description,
  value: ({ gpu }) => value(gpu),
});

/**
 * Board part numbers per GPU board, in NVIDIA's 692-xxxxx-xxxx-xxx form.
 *
 * This is the number stamped on the board itself, which is what ties a GPU
 * seen in software back to the part that was physically installed -- the
 * reason an acceptance record pairs it with the serial number.
 */
const BOARD_PART_NUMBERS: Record<GPU["type"], string> = {
  "A100-80GB": "692-2G506-0200-003",
  "H100-SXM": "692-2G520-0200-005",
  "H200-SXM": "692-2G520-0210-002",
  B200: "692-2G610-0200-001",
  GB200: "692-2G640-0200-001",
  R200: "692-2G710-0200-001",
  Blackwell: "692-2G610-0200-001",
};

export const GPU_QUERY_FIELDS: QueryFieldSpec<GpuQueryRow>[] = [
  // Identification
  {
    name: "timestamp",
    description: "Timestamp of when the query was made",
    value: () => new Date().toISOString(),
  },
  {
    name: "driver_version",
    description: "Version of the installed NVIDIA display driver",
    value: ({ node }) => node?.nvidiaDriverVersion || DEFAULT_DRIVER_VERSION,
  },
  {
    name: "cuda_version",
    description: "CUDA version supported by the installed driver",
    value: ({ node }) => node?.cudaVersion || DEFAULT_CUDA_VERSION,
  },
  {
    name: "vbios_version",
    description: "BIOS version of the GPU board",
    value: () => VBIOS_VERSION,
  },
  {
    name: "count",
    description: "Number of NVIDIA GPUs in the system",
    value: ({ gpuCount }) => gpuCount.toString(),
  },
  {
    name: "index",
    description: "Zero-based index of the GPU, not stable across reboots",
    value: ({ gpu }) => gpu.id.toString(),
  },
  {
    name: "name",
    aliases: ["gpu_name"],
    description: "Official product name of the GPU",
    value: ({ gpu }) => gpu.name,
  },
  {
    name: "serial",
    aliases: ["gpu_serial"],
    description: "Board serial number printed on the GPU",
    value: ({ gpu }) => gpu.uuid.split("-")[1] || "N/A",
  },
  {
    name: "uuid",
    aliases: ["gpu_uuid"],
    description: "Immutable globally unique identifier of the GPU",
    value: ({ gpu }) => gpu.uuid,
  },
  {
    name: "board_part_number",
    description: "Board part number of the physical GPU board",
    value: ({ gpu }) => BOARD_PART_NUMBERS[gpu.type] ?? "N/A",
  },
  {
    name: "board_id",
    description: "Board id reported by the driver, derived from the PCI bus",
    value: ({ gpu }) => {
      const bus = gpu.pciAddress.split(":")[1] ?? "00";
      return `0x${bus}00`;
    },
  },
  {
    name: "pci.bus_id",
    aliases: ["gpu_bus_id"],
    description: "PCI bus id as domain:bus:device.function",
    value: ({ gpu }) => gpu.pciAddress,
  },
  {
    name: "pci.domain",
    description: "PCI domain number",
    value: () => "0x0000",
  },
  {
    name: "pci.bus",
    description: "PCI bus number",
    value: ({ gpu }) => gpu.pciAddress.split(":")[0] || "00",
  },
  {
    name: "pci.device",
    description: "PCI device number",
    value: ({ gpu }) => gpu.pciAddress.split(":")[1]?.split(".")[0] || "00",
  },
  {
    name: "pci.device_id",
    description: "PCI vendor and device id",
    value: () => "0x233010DE",
  },
  {
    name: "pci.sub_device_id",
    description: "PCI sub system id",
    value: () => "0x16C110DE",
  },

  // PCIe link
  {
    name: "pcie.link.gen.current",
    aliases: ["pci.link.gen.current"],
    description: "Current PCIe link generation",
    value: () => "4",
  },
  {
    name: "pcie.link.gen.max",
    aliases: ["pci.link.gen.max"],
    description: "Maximum PCIe link generation supported by the system",
    value: () => "4",
  },
  {
    name: "pcie.link.gen.gpucurrent",
    aliases: ["pci.link.gen.gpucurrent"],
    description: "Current PCIe link generation of the GPU",
    value: () => "4",
  },
  {
    name: "pcie.link.gen.gpumax",
    aliases: ["pci.link.gen.gpumax"],
    description: "Maximum PCIe link generation supported by the GPU",
    value: () => "4",
  },
  {
    name: "pcie.link.width.current",
    aliases: ["pci.link.width.current"],
    description: "Current PCIe link width",
    value: () => "16",
  },
  {
    name: "pcie.link.width.max",
    aliases: ["pci.link.width.max"],
    description: "Maximum PCIe link width supported by the GPU",
    value: () => "16",
  },

  // Modes
  {
    name: "compute_mode",
    description: "Compute mode of the GPU",
    value: () => "Default",
  },
  {
    name: "persistence_mode",
    description: "Persistence mode state",
    value: ({ gpu }) => enabled(gpu.persistenceMode),
  },
  {
    name: "display_mode",
    description: "Whether a physical display is connected to the GPU",
    value: () => "Disabled",
  },
  {
    name: "display_active",
    description: "Whether a display is initialized on the GPU",
    value: () => "Disabled",
  },
  {
    name: "accounting.mode",
    description: "Process accounting mode state",
    value: () => "Disabled",
  },
  {
    name: "accounting.buffer_size",
    description: "Size of the circular accounting process buffer",
    value: () => "4000",
  },
  {
    name: "mig.mode.current",
    description: "Current MIG mode of the GPU",
    value: ({ gpu }) => enabled(gpu.migMode),
  },
  {
    name: "mig.mode.pending",
    description: "MIG mode that takes effect after the next reset",
    value: ({ gpu }) => enabled(gpu.migMode),
  },

  // Memory
  {
    name: "memory.total",
    unit: "MiB",
    description: "Total installed framebuffer memory",
    value: ({ gpu }) => gpu.memoryTotal.toString(),
  },
  {
    name: "memory.reserved",
    unit: "MiB",
    description: "Framebuffer memory reserved by the driver",
    value: ({ gpu }) => Math.round(gpu.memoryTotal * 0.02).toString(),
  },
  {
    name: "memory.used",
    unit: "MiB",
    description: "Framebuffer memory allocated by active contexts",
    value: ({ gpu }) => gpu.memoryUsed.toString(),
  },
  {
    name: "memory.free",
    unit: "MiB",
    description: "Unallocated framebuffer memory",
    value: ({ gpu }) => (gpu.memoryTotal - gpu.memoryUsed).toString(),
  },

  // Utilization
  {
    name: "utilization.gpu",
    unit: "%",
    description: "Percent of time one or more kernels was executing",
    value: ({ gpu }) => Math.round(gpu.utilization).toString(),
  },
  {
    name: "utilization.memory",
    unit: "%",
    description: "Percent of time framebuffer memory was being read or written",
    value: ({ gpu }) =>
      Math.round((gpu.memoryUsed / gpu.memoryTotal) * 100).toString(),
  },
  {
    name: "utilization.encoder",
    unit: "%",
    description: "Percent of time the video encoder was in use",
    value: () => "0",
  },
  {
    name: "utilization.decoder",
    unit: "%",
    description: "Percent of time the video decoder was in use",
    value: () => "0",
  },

  // Temperature
  {
    name: "temperature.gpu",
    description: "Core GPU temperature in degrees C",
    value: ({ gpu }) => Math.round(gpu.temperature).toString(),
  },
  {
    name: "temperature.memory",
    description: "HBM memory temperature in degrees C",
    value: ({ gpu }) => Math.round(gpu.temperature + 5).toString(),
  },
  {
    name: "temperature.gpu.tlimit",
    aliases: ["temperature.gpu_tlimit"],
    description: "Degrees C before the GPU reaches its thermal limit",
    value: ({ gpu }) =>
      Math.max(0, 83 - Math.round(gpu.temperature)).toString(),
  },
  {
    name: "temperature.memory_max",
    description: "Maximum HBM memory temperature in degrees C",
    value: () => "95",
  },

  // Power
  {
    name: "power.management",
    description: "Whether power management is supported",
    value: () => "Supported",
  },
  {
    name: "power.draw",
    unit: "W",
    description: "Last measured power draw of the whole board",
    value: ({ gpu }) => gpu.powerDraw.toFixed(2),
  },
  {
    name: "power.draw.average",
    unit: "W",
    description: "Averaged power draw of the whole board",
    value: ({ gpu }) => (gpu.powerDraw * 0.95).toFixed(2),
  },
  {
    name: "power.draw.instant",
    unit: "W",
    description: "Instantaneous power draw of the whole board",
    value: ({ gpu }) => gpu.powerDraw.toFixed(2),
  },
  {
    name: "power.limit",
    unit: "W",
    description: "Power management limit the driver enforces",
    value: ({ gpu }) => gpu.powerLimit.toFixed(2),
  },
  {
    name: "enforced.power.limit",
    unit: "W",
    description: "Power limit actually enforced, the lowest of all limits",
    value: ({ gpu }) => gpu.powerLimit.toFixed(2),
  },
  {
    name: "power.default_limit",
    unit: "W",
    description: "Default power management limit of the board",
    value: ({ gpu }) => gpu.powerLimit.toFixed(2),
  },
  {
    name: "power.min_limit",
    unit: "W",
    description: "Minimum power management limit that can be set",
    value: ({ gpu }) => (gpu.powerLimit * 0.5).toFixed(2),
  },
  {
    name: "power.max_limit",
    unit: "W",
    description: "Maximum power management limit that can be set",
    value: ({ gpu }) =>
      // SXM boards cap at TDP; PCIe boards allow a little headroom.
      (gpu.type?.includes("SXM")
        ? gpu.powerLimit
        : gpu.powerLimit * 1.05
      ).toFixed(2),
  },

  // Clocks
  {
    name: "clocks.current.graphics",
    aliases: ["clocks.gr"],
    unit: "MHz",
    description: "Current frequency of the graphics (shader) clock",
    value: ({ gpu }) => gpu.clocksSM.toString(),
  },
  {
    name: "clocks.current.sm",
    aliases: ["clocks.sm"],
    unit: "MHz",
    description: "Current frequency of the SM clock",
    value: ({ gpu }) => gpu.clocksSM.toString(),
  },
  {
    name: "clocks.current.memory",
    aliases: ["clocks.mem"],
    unit: "MHz",
    description: "Current frequency of the memory clock",
    value: ({ gpu }) => gpu.clocksMem.toString(),
  },
  {
    name: "clocks.current.video",
    aliases: ["clocks.video"],
    unit: "MHz",
    description: "Current frequency of the video encoder/decoder clock",
    value: ({ gpu }) => Math.round(gpu.clocksSM * 0.9).toString(),
  },
  {
    name: "clocks.max.graphics",
    aliases: ["clocks.max.gr"],
    unit: "MHz",
    description: "Maximum frequency of the graphics (shader) clock",
    value: ({ gpu }) => Math.round(gpu.clocksSM * 1.2).toString(),
  },
  {
    name: "clocks.max.sm",
    unit: "MHz",
    description: "Maximum frequency of the SM clock",
    value: ({ gpu }) => Math.round(gpu.clocksSM * 1.2).toString(),
  },
  {
    name: "clocks.max.memory",
    aliases: ["clocks.max.mem"],
    unit: "MHz",
    description: "Maximum frequency of the memory clock",
    value: ({ gpu }) => Math.round(gpu.clocksMem * 1.1).toString(),
  },
  {
    name: "clocks.applications.graphics",
    aliases: ["clocks.applications.gr"],
    unit: "MHz",
    description: "User specified frequency of the graphics clock",
    value: ({ gpu }) => gpu.clocksSM.toString(),
  },
  {
    name: "clocks.applications.memory",
    aliases: ["clocks.applications.mem"],
    unit: "MHz",
    description: "User specified frequency of the memory clock",
    value: ({ gpu }) => gpu.clocksMem.toString(),
  },
  {
    name: "pstate",
    description: "Current performance state, from P0 (maximum) to P12",
    value: ({ gpu }) => pstateOf(gpu),
  },
  {
    name: "fan.speed",
    unit: "%",
    description: "Fan speed as a percent of its maximum",
    value: ({ gpu }) =>
      Math.min(100, Math.round(30 + gpu.temperature * 0.7)).toString(),
  },

  // Clock throttle reasons
  throttleReasonField(
    "active",
    "Bitmask of the clock throttle reasons currently active",
    throttleBitmask,
  ),
  throttleReasonField(
    "supported",
    "Bitmask of the clock throttle reasons this GPU can report",
    () => "0x00000000000001FF",
  ),
  throttleReasonField(
    "gpu_idle",
    "Clocks are low because the GPU is idle",
    (gpu) => active(isIdle(gpu)),
  ),
  throttleReasonField(
    "applications_clocks_setting",
    "Clocks are capped by a user application clock setting",
    () => active(false),
  ),
  throttleReasonField(
    "sw_power_cap",
    "Clocks are capped by the software power limit",
    (gpu) => active(isSwPowerCapped(gpu)),
  ),
  throttleReasonField(
    "hw_slowdown",
    "Clocks are halved by a hardware slowdown",
    (gpu) => active(isHwThermalSlowdown(gpu)),
  ),
  throttleReasonField(
    "hw_thermal_slowdown",
    "Hardware slowdown caused by the GPU temperature",
    (gpu) => active(isHwThermalSlowdown(gpu)),
  ),
  throttleReasonField(
    "hw_power_brake_slowdown",
    "Hardware slowdown caused by the external power brake",
    () => active(false),
  ),
  throttleReasonField(
    "sw_thermal_slowdown",
    "Software thermal slowdown caused by the GPU or memory temperature",
    () => active(false),
  ),
  throttleReasonField(
    "sync_boost",
    "Clocks are aligned with other GPUs in a sync boost group",
    () => active(false),
  ),

  // ECC
  {
    name: "ecc.mode.current",
    description: "Current ECC mode of the GPU",
    value: ({ gpu }) => enabled(gpu.eccEnabled),
  },
  {
    name: "ecc.mode.pending",
    description: "ECC mode that takes effect after the next reset",
    value: ({ gpu }) => enabled(gpu.eccEnabled),
  },
  {
    name: "ecc.errors.corrected.volatile.device_memory",
    description: "Volatile correctable errors in device memory",
    value: ({ gpu }) => gpu.eccErrors.singleBit.toString(),
  },
  {
    name: "ecc.errors.corrected.volatile.dram",
    description: "Volatile correctable errors in DRAM",
    value: ({ gpu }) => gpu.eccErrors.singleBit.toString(),
  },
  {
    name: "ecc.errors.corrected.volatile.sram",
    description: "Volatile correctable errors in SRAM",
    value: () => "0",
  },
  {
    name: "ecc.errors.corrected.volatile.total",
    description: "Total volatile correctable ECC errors",
    value: ({ gpu }) => gpu.eccErrors.singleBit.toString(),
  },
  {
    name: "ecc.errors.corrected.aggregate.device_memory",
    description: "Aggregate correctable errors in device memory",
    value: ({ gpu }) => gpu.eccErrors.aggregated.singleBit.toString(),
  },
  {
    name: "ecc.errors.corrected.aggregate.dram",
    description: "Aggregate correctable errors in DRAM",
    value: ({ gpu }) => gpu.eccErrors.aggregated.singleBit.toString(),
  },
  {
    name: "ecc.errors.corrected.aggregate.sram",
    description: "Aggregate correctable errors in SRAM",
    value: () => "0",
  },
  {
    name: "ecc.errors.corrected.aggregate.total",
    description: "Total aggregate correctable ECC errors",
    value: ({ gpu }) => gpu.eccErrors.aggregated.singleBit.toString(),
  },
  {
    name: "ecc.errors.uncorrected.volatile.device_memory",
    description: "Volatile uncorrectable errors in device memory",
    value: ({ gpu }) => gpu.eccErrors.doubleBit.toString(),
  },
  {
    name: "ecc.errors.uncorrected.volatile.dram",
    description: "Volatile uncorrectable errors in DRAM",
    value: ({ gpu }) => gpu.eccErrors.doubleBit.toString(),
  },
  {
    name: "ecc.errors.uncorrected.volatile.sram",
    description: "Volatile uncorrectable errors in SRAM",
    value: () => "0",
  },
  {
    name: "ecc.errors.uncorrected.volatile.total",
    description: "Total volatile uncorrectable ECC errors",
    value: ({ gpu }) => gpu.eccErrors.doubleBit.toString(),
  },
  {
    name: "ecc.errors.uncorrected.aggregate.device_memory",
    description: "Aggregate uncorrectable errors in device memory",
    value: ({ gpu }) => gpu.eccErrors.aggregated.doubleBit.toString(),
  },
  {
    name: "ecc.errors.uncorrected.aggregate.dram",
    description: "Aggregate uncorrectable errors in DRAM",
    value: ({ gpu }) => gpu.eccErrors.aggregated.doubleBit.toString(),
  },
  {
    name: "ecc.errors.uncorrected.aggregate.sram",
    description: "Aggregate uncorrectable errors in SRAM",
    value: () => "0",
  },
  {
    name: "ecc.errors.uncorrected.aggregate.total",
    description: "Total aggregate uncorrectable ECC errors",
    value: ({ gpu }) => gpu.eccErrors.aggregated.doubleBit.toString(),
  },

  // Page retirement
  {
    name: "retired_pages.single_bit_ecc.count",
    aliases: ["retired_pages.sbe"],
    description: "Pages retired because of multiple single bit ECC errors",
    value: ({ gpu }) =>
      Math.floor(gpu.eccErrors.aggregated.singleBit / 10).toString(),
  },
  {
    name: "retired_pages.double_bit.count",
    aliases: ["retired_pages.dbe"],
    description: "Pages retired because of a double bit ECC error",
    value: ({ gpu }) => gpu.eccErrors.aggregated.doubleBit.toString(),
  },
  {
    name: "retired_pages.pending",
    description: "Whether a page retirement is pending a GPU reset",
    value: ({ gpu }) => (gpu.eccErrors.doubleBit > 0 ? "Yes" : "No"),
  },
];

export const COMPUTE_APPS_QUERY_FIELDS: QueryFieldSpec<ComputeAppQueryRow>[] = [
  {
    name: "timestamp",
    description: "Timestamp of when the query was made",
    value: () => new Date().toISOString(),
  },
  {
    name: "gpu_name",
    description: "Official product name of the GPU running the process",
    value: ({ gpu }) => gpu.name,
  },
  {
    name: "gpu_bus_id",
    description: "PCI bus id of the GPU running the process",
    value: ({ gpu }) => gpu.pciAddress,
  },
  {
    name: "gpu_serial",
    description: "Board serial number of the GPU running the process",
    value: ({ gpu }) => gpu.uuid.split("-")[1] || "N/A",
  },
  {
    name: "gpu_uuid",
    description: "UUID of the GPU running the process",
    value: ({ gpu }) => gpu.uuid,
  },
  {
    name: "pid",
    description: "Process id of the compute application",
    value: ({ pid }) => pid.toString(),
  },
  {
    name: "process_name",
    description: "Process name of the compute application",
    value: ({ processName }) => processName,
  },
  {
    name: "used_gpu_memory",
    aliases: ["used_memory"],
    unit: "MiB",
    description: "Framebuffer memory used by the process",
    value: ({ usedMemory }) => usedMemory.toString(),
  },
];

export const REMAPPED_ROWS_QUERY_FIELDS: QueryFieldSpec<RemappedRowsQueryRow>[] =
  [
    {
      name: "gpu_name",
      description: "Official product name of the GPU",
      value: ({ gpu }) => gpu.name,
    },
    {
      name: "gpu_bus_id",
      description: "PCI bus id of the GPU",
      value: ({ gpu }) => gpu.pciAddress,
    },
    {
      name: "gpu_serial",
      description: "Board serial number of the GPU",
      value: ({ gpu }) => gpu.uuid.split("-")[1] || "N/A",
    },
    {
      name: "gpu_uuid",
      description: "Immutable globally unique identifier of the GPU",
      value: ({ gpu }) => gpu.uuid,
    },
    {
      name: "remapped_rows.correctable",
      description: "Rows remapped after a correctable error",
      value: ({ gpu }) => gpu.eccErrors.aggregated.singleBit.toString(),
    },
    {
      name: "remapped_rows.uncorrectable",
      description: "Rows remapped after an uncorrectable error",
      value: ({ gpu }) => gpu.eccErrors.aggregated.doubleBit.toString(),
    },
    {
      name: "remapped_rows.pending",
      description: "Whether a row remap is pending a GPU reset",
      value: ({ gpu }) => (gpu.eccErrors.doubleBit > 0 ? "Yes" : "No"),
    },
    {
      name: "remapped_rows.failure",
      description: "Whether a row remap has failed",
      value: () => "No",
    },
  ];

/** Lowercased name and alias lookup for a field table. */
export function buildQueryFieldIndex<TRow>(
  fields: QueryFieldSpec<TRow>[],
): Map<string, QueryFieldSpec<TRow>> {
  const index = new Map<string, QueryFieldSpec<TRow>>();
  for (const field of fields) {
    index.set(field.name.toLowerCase(), field);
    for (const alias of field.aliases ?? []) {
      index.set(alias.toLowerCase(), field);
    }
  }
  return index;
}

export const GPU_QUERY_FIELD_INDEX = buildQueryFieldIndex(GPU_QUERY_FIELDS);
export const COMPUTE_APPS_QUERY_FIELD_INDEX = buildQueryFieldIndex(
  COMPUTE_APPS_QUERY_FIELDS,
);
export const REMAPPED_ROWS_QUERY_FIELD_INDEX = buildQueryFieldIndex(
  REMAPPED_ROWS_QUERY_FIELDS,
);
