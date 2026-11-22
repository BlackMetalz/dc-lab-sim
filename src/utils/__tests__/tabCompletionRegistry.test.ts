import { describe, it, expect, beforeAll } from "vitest";
import { getCompletions, getDefinedSubcommandFlags } from "../tabCompletion";
import { getCommandDefinitionRegistry } from "@/cli/CommandDefinitionRegistry";

/**
 * Subcommand completion is driven by the JSON command definitions once they
 * have loaded, so the flags offered match `<command> <subcommand> --help`.
 */
describe("Tab Completion - definition-driven subcommand flags", () => {
  beforeAll(async () => {
    await getCommandDefinitionRegistry();
  });

  it("should offer every documented nvlink option", () => {
    const result = getCompletions("nvidia-smi nvlink --");

    expect(result.completions).toContain("--status");
    expect(result.completions).toContain("--capabilities");
    expect(result.completions).toContain("--pcibusid");
    expect(result.completions).toContain("--remotelinkinfo");
    expect(result.completions).toContain("--errorcounters");
    expect(result.completions).toContain("--crcerrorcounters");
    expect(result.completions).toContain("--reseterrorcounters");
    expect(result.completions).toContain("--getthroughput");
    expect(result.completions).toContain("--help");
  });

  it("should preserve single-dash long forms", () => {
    const result = getCompletions("nvidia-smi nvlink -");

    expect(result.completions).toContain("-gt");
    expect(result.completions).toContain("-gLowPwrInfo");
    expect(result.completions).toContain("-sBwMode");
    expect(result.completions).toContain("-info");
    expect(result.completions).not.toContain("--gLowPwrInfo");
  });

  it("should not leak command-level flags into a subcommand", () => {
    const result = getCompletions("nvidia-smi nvlink --");

    expect(result.completions).not.toContain("--query-gpu");
    expect(result.completions).not.toContain("--format");
  });

  it("should match the options documented for other subcommands", () => {
    expect(getCompletions("nvidia-smi topo --").completions).toContain(
      "--matrix",
    );
    expect(getCompletions("nvidia-smi drain --").completions).toContain(
      "--query",
    );
  });

  it("should return null for a subcommand with no documented options", () => {
    expect(getDefinedSubcommandFlags("nvidia-smi", "boost-slider")).toBeNull();
    expect(
      getDefinedSubcommandFlags("nvidia-smi", "not-a-subcommand"),
    ).toBeNull();
  });

  it("should still complete subcommand names before a subcommand is typed", () => {
    expect(getCompletions("nvidia-smi nvl").completions).toContain("nvlink");
  });
});
