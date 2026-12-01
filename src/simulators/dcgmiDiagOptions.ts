/**
 * Option tables and argument parsing for `dcgmi diag`.
 *
 * Kept beside the simulator so the suite names, test names and parameter rules
 * stay in one place: the same tables decide what --run accepts, which rows the
 * result table shows, and which test names --parameters may refer to.
 *
 * Source: DCGM 4.x command line reference for `dcgmi diag` and the diagnostic
 * plugin parameter table.
 */

/** Test names --run and --parameters accept, in the order DCGM lists them. */
export const DIAG_TEST_NAMES = [
  "context_create",
  "memory",
  "pcie",
  "diagnostic",
  "memory_bandwidth",
  "targeted_stress",
  "targeted_power",
  "nvbandwidth",
  "memtest",
  "pulse_test",
] as const;

export type DiagTestName = (typeof DIAG_TEST_NAMES)[number];

const DIAG_TEST_SET: ReadonlySet<string> = new Set(DIAG_TEST_NAMES);

export const isDiagTestName = (name: string): name is DiagTestName =>
  DIAG_TEST_SET.has(name);

/** Numeric levels and their documented aliases. */
const SUITE_LEVELS: Record<string, number> = {
  "1": 1,
  quick: 1,
  short: 1,
  "2": 2,
  medium: 2,
  "3": 3,
  long: 3,
  "4": 4,
  xlong: 4,
};

export interface DiagSuite {
  /** Numeric level used to pick which rows the result table shows. */
  level: number;
  /** The line printed before the result table. */
  heading: string;
  /** Set when --run named individual tests instead of a suite. */
  tests?: DiagTestName[];
  /** production_testing leaves out the level 4 memtest and pulse_test. */
  excluded?: DiagTestName[];
}

export type DiagSuiteResult = DiagSuite | { error: string };

/**
 * Resolve the --run value: a level, a level alias, production_testing, or a
 * comma separated list of test names.
 */
export function resolveDiagSuite(value: string): DiagSuiteResult {
  const raw = value.trim();
  if (raw === "") {
    return { error: "Error: --run requires a test suite or test name." };
  }

  const normalized = raw.toLowerCase();

  const level = SUITE_LEVELS[normalized];
  if (level !== undefined) {
    return { level, heading: `Running level ${level} diagnostic...` };
  }

  if (normalized === "production_testing") {
    // Documented as the level 4 suite without memtest and pulse_test.
    return {
      level: 4,
      heading: "Running production_testing diagnostic...",
      excluded: ["memtest", "pulse_test"],
    };
  }

  const names = normalized.split(",").map((name) => name.trim());
  const unknown = names.filter((name) => !isDiagTestName(name));
  if (unknown.length > 0) {
    return {
      error:
        `Error: "${unknown[0]}" is not a valid test suite or test name.\n` +
        `Valid suites: 1/quick/short, 2/medium, 3/long, 4/xlong, production_testing.\n` +
        `Valid tests: ${DIAG_TEST_NAMES.join(", ")}.`,
    };
  }

  return {
    level: 0,
    heading: `Running diagnostic for ${names.join(",")}...`,
    tests: names as DiagTestName[],
  };
}

export interface DiagParameter {
  test: string;
  parameter: string;
  value: string;
}

export type DiagParametersResult =
  | { parameters: DiagParameter[] }
  | { error: string };

/**
 * Parse --parameters. Each argument holds one or more semicolon separated
 * `test.parameter=value` assignments, and a key may only be defined once.
 */
export function parseDiagParameters(values: string[]): DiagParametersResult {
  const parameters: DiagParameter[] = [];
  const seen = new Set<string>();

  for (const value of values) {
    for (const assignment of value.split(";")) {
      const trimmed = assignment.trim();
      if (trimmed === "") continue;

      const eq = trimmed.indexOf("=");
      if (eq <= 0) {
        return {
          error:
            `Error: "${trimmed}" is not a valid parameter.\n` +
            `Parameters have the form test.parameter=value, for example diagnostic.test_duration=300.`,
        };
      }

      const key = trimmed.slice(0, eq).trim();
      const paramValue = trimmed.slice(eq + 1).trim();
      const dot = key.indexOf(".");
      if (dot <= 0 || dot === key.length - 1) {
        return {
          error:
            `Error: "${key}" is not a valid parameter name.\n` +
            `Parameter names have the form test.parameter, for example diagnostic.test_duration.`,
        };
      }

      const test = key.slice(0, dot);
      const parameter = key.slice(dot + 1);

      if (!isDiagTestName(test)) {
        return {
          error:
            `Error: "${test}" is not a valid test name in parameter "${key}".\n` +
            `Valid tests: ${DIAG_TEST_NAMES.join(", ")}.`,
        };
      }

      if (seen.has(key) && parameter !== "passthrough_args") {
        return {
          error: `Error: Parameter "${key}" is defined more than once.`,
        };
      }
      seen.add(key);

      parameters.push({ test, parameter, value: paramValue });
    }
  }

  return { parameters };
}

/**
 * DCGM requires the sum of any explicit test_duration values to stay below
 * --timeout. A timeout of 0 means unlimited, so nothing to check.
 */
export function checkDurationsAgainstTimeout(
  parameters: DiagParameter[],
  timeout: number,
): string | null {
  if (timeout <= 0) return null;

  const durations = parameters.filter((p) => p.parameter === "test_duration");
  if (durations.length === 0) return null;

  let total = 0;
  for (const duration of durations) {
    const seconds = Number(duration.value);
    if (!Number.isFinite(seconds) || seconds < 0) {
      return `Error: "${duration.value}" is not a valid test_duration for ${duration.test}.`;
    }
    total += seconds;
  }

  if (total >= timeout) {
    return (
      `Error: The sum of the test_duration parameters (${total}s) must be less ` +
      `than the --timeout (${timeout}s).`
    );
  }

  return null;
}

/**
 * Parse --entity-id, or the deprecated --gpuList, into GPU indices.
 * Returns null when every GPU is targeted.
 */
export function parseEntityIds(
  value: string,
  gpuCount: number,
): { gpuIds: number[] | null } | { error: string } {
  const entries = value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  if (entries.length === 0) {
    return { error: "Error: --entity-id requires at least one entity." };
  }

  const gpuIds: number[] = [];

  for (const entry of entries) {
    if (entry === "*" || entry === "gpu:*") {
      return { gpuIds: null };
    }

    // Entities not addressed to a GPU (cpu:*, switch:0, ...) do not narrow the
    // GPU list; the simulator only models GPUs.
    const [prefix, suffix] = entry.includes(":")
      ? [
          entry.slice(0, entry.indexOf(":")),
          entry.slice(entry.indexOf(":") + 1),
        ]
      : ["gpu", entry];

    if (prefix !== "gpu") continue;
    if (suffix === "*") return { gpuIds: null };

    const id = Number(suffix);
    if (!Number.isInteger(id) || id < 0) {
      return { error: `Error: "${entry}" is not a valid entity id.` };
    }
    if (id >= gpuCount) {
      return { error: `Error: GPU ${id} not found` };
    }
    gpuIds.push(id);
  }

  return { gpuIds: gpuIds.length > 0 ? gpuIds : null };
}

/** Parse --expectedNumEntities, documented as gpu:N. */
export function parseExpectedNumEntities(
  value: string,
): { expected: number } | { error: string } {
  const trimmed = value.trim();
  const suffix = trimmed.toLowerCase().startsWith("gpu:")
    ? trimmed.slice(4)
    : trimmed;
  const expected = Number(suffix);

  if (!Number.isInteger(expected) || expected < 0) {
    return {
      error:
        `Error: "${value}" is not a valid value for --expectedNumEntities.\n` +
        `Use the form gpu:N, for example -n gpu:8.`,
    };
  }

  return { expected };
}
