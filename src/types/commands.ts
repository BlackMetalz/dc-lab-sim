// Command types and interfaces for terminal simulation

import type { ClusterConfig } from "@/types/hardware";
import type { ScenarioContext } from "@/store/scenarioContext";

/**
 * Command execution context
 */
export interface CommandContext {
  /** Current node identifier (e.g., "dgx-00") */
  currentNode: string;
  /** Current working directory path */
  currentPath: string;
  /** Environment variables */
  environment: Record<string, string>;
  /** Command history */
  history: string[];
  /** Optional scenario context for isolated state */
  scenarioContext?: ScenarioContext;
  /** Optional cluster config override (for isolated execution) */
  cluster?: ClusterConfig;
  /**
   * Present when the terminal can show output as it is produced.
   *
   * Commands that run until interrupted -- `nvidia-smi dmon`, `dcgmi dmon`,
   * `nvidia-smi -l` -- write each sample through this and wait between them,
   * instead of returning every sample at once. Absent when nothing is there
   * to stream into (unit tests, piped execution), in which case those
   * commands fall back to emitting a fixed number of samples.
   */
  stream?: CommandStream;
}

/**
 * A sink a long-running command writes to while it runs.
 */
export interface CommandStream {
  /** Write text immediately. A trailing newline is not added. */
  write(text: string): void;
  /** True once the user interrupted the command with Ctrl+C. */
  readonly aborted: boolean;
  /**
   * Wait between samples. Resolves early when the command is interrupted, so
   * a loop only has to check `aborted` once per iteration.
   */
  sleep(ms: number): Promise<void>;
}

/**
 * Command execution result
 */
export interface CommandResult {
  /** Output text (with ANSI color codes) */
  output: string;
  /** Exit code (0 = success, non-zero = error) */
  exitCode: number;
  /** Optional execution time in milliseconds */
  executionTime?: number;
  /**
   * Optional custom prompt for interactive shell modes.
   *
   * **When to use:**
   * - Set when command enters an interactive mode (nvsm, cmsh, etc.)
   * - Return the new prompt string to display
   * - Return undefined/null to exit interactive mode and return to bash
   *
   * **Examples:**
   * ```typescript
   * // Enter interactive mode
   * return { output: 'Starting nvsm...', exitCode: 0, prompt: 'nvsm> ' };
   *
   * // Stay in interactive mode with new prompt
   * return { output: 'Switched mode', exitCode: 0, prompt: '[root@node->device]% ' };
   *
   * // Exit interactive mode
   * return { output: 'Exiting...', exitCode: 0, prompt: undefined };
   * ```
   */
  prompt?: string;
}

/**
 * Command history entry
 */
export interface CommandHistory {
  command: string;
  timestamp: Date;
  exitCode: number;
}

/**
 * Terminal theme option
 */
export type TerminalTheme = "dark" | "nvidia" | "matrix";

// Re-export types from other modules for convenience
export type { ParsedCommand } from "@/utils/commandParser";
export type {
  CommandHandler,
  SimulatorMetadata,
  CommandMetadata,
  FlagMetadata,
} from "@/simulators/BaseSimulator";
