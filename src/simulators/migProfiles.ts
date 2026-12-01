import type { SystemType } from "@/data/hardwareSpecs";

/**
 * MIG GPU instance profiles per DGX generation.
 *
 * Source: NVIDIA Multi-Instance GPU User Guide, "Supported MIG Profiles".
 *   https://docs.nvidia.com/datacenter/tesla/mig-user-guide/supported-mig-profiles.html
 *
 * A MIG-capable GPU is cut into 7 compute slices and 8 memory slices. A
 * profile named Ng.Mgb takes N compute slices; the memory it gets is the
 * `memorySlices` eighths of the framebuffer. The profile IDs are a property of
 * the architecture, not of the board, which is why the same seven ids repeat
 * across generations with different names and sizes.
 *
 * Names, profile ids, instance counts and the engine columns come from the
 * guide. The Memory GiB column is computed from the memory slices minus the
 * reserve the guide's A100-40GB sample shows (4.75 for 1/8 of 40GB, 9.62 for
 * 2/8, 19.50 for 4/8, 39.25 for the full GPU), so the table stays consistent
 * with the framebuffer each system actually reports.
 */

export interface MigProfile {
  /** Profile id, as -cgi takes it. */
  id: number;
  /** Name without the "MIG " prefix, e.g. "1g.10gb". */
  name: string;
  /** Compute slices, the N in Ng. */
  computeSlices: number;
  /** Memory slices out of 8. */
  memorySlices: number;
  /** How many of this profile fit on one GPU. */
  maxInstances: number;
  dec: number;
  enc: number;
  ce: number;
  jpeg: number;
  ofa: number;
}

/** Reserve subtracted from the raw slice size, from the A100-40GB table. */
const MEMORY_RESERVE_GIB: Record<number, number> = {
  1: 0.25,
  2: 0.38,
  4: 0.5,
  8: 0.75,
};

/**
 * The engine counts repeat across generations; only the names and sizes
 * change. Ampere reports no encoder and fewer copy engines than Hopper.
 */
interface ProfileShape {
  id: number;
  computeSlices: number;
  memorySlices: number;
  maxInstances: number;
}

const PROFILE_SHAPES: ProfileShape[] = [
  { id: 19, computeSlices: 1, memorySlices: 1, maxInstances: 7 },
  { id: 20, computeSlices: 1, memorySlices: 1, maxInstances: 1 }, // +me
  { id: 15, computeSlices: 1, memorySlices: 2, maxInstances: 4 },
  { id: 14, computeSlices: 2, memorySlices: 2, maxInstances: 3 },
  { id: 9, computeSlices: 3, memorySlices: 4, maxInstances: 2 },
  { id: 5, computeSlices: 4, memorySlices: 4, maxInstances: 1 },
  { id: 0, computeSlices: 7, memorySlices: 8, maxInstances: 1 },
];

/** Ampere: DEC/ENC/CE/JPEG/OFA per profile, in PROFILE_SHAPES order. */
const AMPERE_ENGINES = [
  { dec: 0, enc: 0, ce: 1, jpeg: 0, ofa: 0 },
  { dec: 1, enc: 0, ce: 1, jpeg: 1, ofa: 1 },
  { dec: 1, enc: 0, ce: 1, jpeg: 0, ofa: 0 },
  { dec: 1, enc: 0, ce: 2, jpeg: 0, ofa: 0 },
  { dec: 2, enc: 0, ce: 3, jpeg: 0, ofa: 0 },
  { dec: 2, enc: 0, ce: 4, jpeg: 0, ofa: 0 },
  { dec: 5, enc: 0, ce: 7, jpeg: 1, ofa: 1 },
];

/** Hopper and later: NVDEC/JPEG counts scale with the slice count. */
const HOPPER_ENGINES = [
  { dec: 1, enc: 0, ce: 1, jpeg: 1, ofa: 0 },
  { dec: 1, enc: 0, ce: 1, jpeg: 1, ofa: 1 },
  { dec: 1, enc: 0, ce: 1, jpeg: 1, ofa: 0 },
  { dec: 2, enc: 0, ce: 2, jpeg: 2, ofa: 0 },
  { dec: 3, enc: 0, ce: 3, jpeg: 3, ofa: 0 },
  { dec: 4, enc: 0, ce: 4, jpeg: 4, ofa: 0 },
  { dec: 7, enc: 0, ce: 8, jpeg: 7, ofa: 1 },
];

/**
 * Profile names per system, in PROFILE_SHAPES order. The guide lists these
 * per board; the simulator's DGX-B200 and DGX-GB200 report the marketing
 * capacity (192GB) while the guide names the profiles after the usable
 * capacity, so the names are taken from the guide rather than recomputed.
 */
const PROFILE_NAMES: Record<SystemType, string[]> = {
  "DGX-A100": [
    "1g.10gb",
    "1g.10gb+me",
    "1g.20gb",
    "2g.20gb",
    "3g.40gb",
    "4g.40gb",
    "7g.80gb",
  ],
  "DGX-H100": [
    "1g.10gb",
    "1g.10gb+me",
    "1g.20gb",
    "2g.20gb",
    "3g.40gb",
    "4g.40gb",
    "7g.80gb",
  ],
  "DGX-H200": [
    "1g.18gb",
    "1g.18gb+me",
    "1g.35gb",
    "2g.35gb",
    "3g.71gb",
    "4g.71gb",
    "7g.141gb",
  ],
  "DGX-B200": [
    "1g.23gb",
    "1g.23gb+me",
    "1g.45gb",
    "2g.45gb",
    "3g.90gb",
    "4g.90gb",
    "7g.180gb",
  ],
  "DGX-GB200": [
    "1g.23gb",
    "1g.23gb+me",
    "1g.47gb",
    "2g.47gb",
    "3g.93gb",
    "4g.93gb",
    "7g.186gb",
  ],
  "DGX-VR200": [
    "1g.34gb",
    "1g.34gb+me",
    "1g.67gb",
    "2g.67gb",
    "3g.135gb",
    "4g.135gb",
    "7g.269gb",
  ],
};

/**
 * SM slices reported per compute slice. The A100 value is the one the guide
 * prints (14, so a full 7g instance shows 98 of the board's 108 SMs); the
 * others divide the board's SM count into seven whole slices the same way.
 */
const SM_PER_SLICE: Record<SystemType, number> = {
  "DGX-A100": 14,
  "DGX-H100": 18,
  "DGX-H200": 18,
  "DGX-B200": 21,
  "DGX-GB200": 21,
  "DGX-VR200": 32,
};

/** Framebuffer the profile sizes are cut from, in GiB. */
const PROFILE_MEMORY_GIB: Record<SystemType, number> = {
  "DGX-A100": 80,
  "DGX-H100": 80,
  "DGX-H200": 141,
  "DGX-B200": 180,
  "DGX-GB200": 186,
  "DGX-VR200": 269,
};

export function getMigProfiles(systemType: SystemType): MigProfile[] {
  const names = PROFILE_NAMES[systemType] ?? PROFILE_NAMES["DGX-A100"];
  const engines = systemType === "DGX-A100" ? AMPERE_ENGINES : HOPPER_ENGINES;

  return PROFILE_SHAPES.map((shape, index) => ({
    ...shape,
    name: names[index],
    ...engines[index],
  }));
}

/** Memory shown in the "Memory GiB" column for one profile. */
export function getMigProfileMemoryGiB(
  systemType: SystemType,
  profile: MigProfile,
): number {
  const total = PROFILE_MEMORY_GIB[systemType] ?? 80;
  const raw = (total / 8) * profile.memorySlices;
  return raw - (MEMORY_RESERVE_GIB[profile.memorySlices] ?? 0);
}

/** SMs shown for one profile. */
export function getMigProfileSMs(
  systemType: SystemType,
  profile: MigProfile,
): number {
  return (SM_PER_SLICE[systemType] ?? 14) * profile.computeSlices;
}

/**
 * Placement slots a profile can occupy, printed by `mig -lgipp` as
 * {index}:<GPU slice count>. Taken per profile id from the guide's A100
 * sample; the slots are a property of the slice layout, so they are the same
 * across generations.
 */
const PLACEMENTS: Record<number, { indexes: number[]; size: number }> = {
  19: { indexes: [0, 1, 2, 3, 4, 5, 6], size: 1 },
  20: { indexes: [0, 1, 2, 3, 4, 5, 6], size: 1 },
  15: { indexes: [0, 2, 4, 6], size: 2 },
  14: { indexes: [0, 2, 4], size: 2 },
  9: { indexes: [0, 4], size: 4 },
  5: { indexes: [0], size: 4 },
  0: { indexes: [0], size: 8 },
};

export function getMigProfilePlacements(profile: MigProfile): {
  indexes: number[];
  size: number;
} {
  return PLACEMENTS[profile.id] ?? { indexes: [0], size: profile.memorySlices };
}
