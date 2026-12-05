import type { Terminal as XTerm } from "@xterm/xterm";
import {
  getCompletions,
  parseCompletionContext,
  formatCompletionsForDisplay,
  applyCompletion,
  getCompletionSuffix,
  type CompletionResult,
} from "./tabCompletion";

/**
 * Configuration for keyboard input handler
 */
export interface KeyboardHandlerConfig {
  term: XTerm;
  commandHistory: string[];
  historyIndex: number;
  currentLine: string;
  /**
   * Where the caret sits inside currentLine, from 0 to its length. Editing
   * happens here, not at the end, so the arrow keys can go back into a line
   * and fix it.
   */
  cursor: number;
  currentNode: string;
  onExecute: (cmdLine: string) => void;
  /**
   * Interrupt whatever is running. Returns true when a command consumed the
   * interrupt, in which case that command prints its own "^C" and reprompts.
   */
  onInterrupt?: () => boolean;
  /** True while a command is running, so a second Enter is ignored. */
  isExecuting?: () => boolean;
  onHistoryChange: (index: number) => void;
  onLineChange: (line: string) => void;
  onPrompt: () => void;
  shellMode?: "bash" | "nvsm" | "cmsh";
  shellPrompt?: string;
}

/**
 * Result from keyboard input handling
 * Contains updated state that should be applied by the caller
 */
export interface KeyboardHandlerResult {
  currentLine: string;
  historyIndex: number;
  /** Caret position in currentLine. Omitted means "at the end of the line". */
  cursor?: number;
  searchMode?: boolean;
  searchQuery?: string;
}

/**
 * State for history search mode (Ctrl+R)
 */
export interface HistorySearchState {
  isActive: boolean;
  query: string;
  matchIndex: number;
  matches: string[];
}

// Track history search state
let historySearchState: HistorySearchState = {
  isActive: false,
  query: "",
  matchIndex: -1,
  matches: [],
};

// Track last tab press for double-tab behavior
let lastTabTime = 0;
let lastCompletionResult: CompletionResult | null = null;

/**
 * Get the prompt string for the current shell mode
 */
function getPromptString(config: KeyboardHandlerConfig): string {
  if (config.shellMode === "nvsm") {
    return config.shellPrompt || "nvsm> ";
  } else if (config.shellMode === "cmsh") {
    return config.shellPrompt || "[root@dgx-headnode]% ";
  }
  return `\x1b[1;32mroot@${config.currentNode}\x1b[0m:\x1b[1;34m~\x1b[0m# `;
}

/**
 * Redraw the current line with prompt
 */
function redrawLine(
  term: XTerm,
  config: KeyboardHandlerConfig,
  line: string,
  cursor: number = line.length,
): void {
  term.write("\r\x1b[K"); // Clear line
  term.write(getPromptString(config));
  term.write(line);
  // The line was rewritten whole, so the caret sits at its end: walk it back
  // to where the edit is happening.
  const back = line.length - cursor;
  if (back > 0) term.write(`\x1b[${back}D`);
}

/**
 * Handle tab completion
 */
function handleTabCompletion(
  term: XTerm,
  config: KeyboardHandlerConfig,
  currentLine: string,
): KeyboardHandlerResult | null {
  const now = Date.now();
  const isDoubleTab = now - lastTabTime < 500 && lastCompletionResult !== null;
  lastTabTime = now;

  const result = getCompletions(currentLine);
  lastCompletionResult = result;

  // No completions
  if (result.completions.length === 0) {
    term.write("\x07"); // Bell
    return null;
  }

  // Single completion - apply it
  if (result.completions.length === 1) {
    const context = parseCompletionContext(currentLine);
    const completed = applyCompletion(
      currentLine,
      result.completions[0],
      context,
    );
    const suffix = getCompletionSuffix(result);
    const newLine = completed + suffix;

    redrawLine(term, config, newLine);
    return {
      currentLine: newLine,
      historyIndex: config.historyIndex,
    };
  }

  // Multiple completions
  if (
    result.commonPrefix.length >
    parseCompletionContext(currentLine).currentWord.length
  ) {
    // Partial completion possible - complete up to common prefix
    const context = parseCompletionContext(currentLine);
    const completed = applyCompletion(
      currentLine,
      result.commonPrefix,
      context,
    );

    redrawLine(term, config, completed);
    return {
      currentLine: completed,
      historyIndex: config.historyIndex,
    };
  }

  // Show all completions on double-tab or if no partial completion
  if (
    isDoubleTab ||
    result.commonPrefix === parseCompletionContext(currentLine).currentWord
  ) {
    term.writeln("");
    const display = formatCompletionsForDisplay(result.completions, 80);
    term.writeln(display);
    config.onPrompt();
    term.write(currentLine);
  } else {
    term.write("\x07"); // Bell to indicate multiple options
  }

  return null;
}

/**
 * Handle Ctrl+R history search
 */
function handleHistorySearch(
  term: XTerm,
  config: KeyboardHandlerConfig,
  data: string,
): KeyboardHandlerResult | null {
  const code = data.charCodeAt(0);

  // Start search mode
  if (!historySearchState.isActive) {
    historySearchState = {
      isActive: true,
      query: "",
      matchIndex: -1,
      matches: [],
    };
    term.write("\r\x1b[K(reverse-i-search)`': ");
    return null;
  }

  // Enter - accept match and exit search
  if (code === 13) {
    const match =
      historySearchState.matches[historySearchState.matchIndex] || "";
    historySearchState.isActive = false;
    term.writeln("");
    config.onPrompt();
    if (match) {
      term.write(match);
    }
    return {
      currentLine: match,
      historyIndex: -1,
      searchMode: false,
    };
  }

  // Ctrl+C or Escape - cancel search
  if (code === 3 || code === 27) {
    historySearchState.isActive = false;
    term.writeln("");
    config.onPrompt();
    return {
      currentLine: config.currentLine,
      historyIndex: config.historyIndex,
      searchMode: false,
    };
  }

  // Ctrl+R again - search next match
  if (code === 18) {
    if (historySearchState.matches.length > 0) {
      historySearchState.matchIndex = Math.min(
        historySearchState.matchIndex + 1,
        historySearchState.matches.length - 1,
      );
      const match =
        historySearchState.matches[historySearchState.matchIndex] || "";
      term.write(
        `\r\x1b[K(reverse-i-search)\`${historySearchState.query}': ${match}`,
      );
    }
    return null;
  }

  // Backspace - remove last char from query
  if (code === 127) {
    if (historySearchState.query.length > 0) {
      historySearchState.query = historySearchState.query.slice(0, -1);
      updateSearchMatches(config.commandHistory);
      const match = historySearchState.matches[0] || "";
      term.write(
        `\r\x1b[K(reverse-i-search)\`${historySearchState.query}': ${match}`,
      );
    }
    return null;
  }

  // Regular character - add to query
  if (code >= 32 && code < 127) {
    historySearchState.query += data;
    updateSearchMatches(config.commandHistory);
    const match = historySearchState.matches[0] || "";
    historySearchState.matchIndex = 0;
    term.write(
      `\r\x1b[K(reverse-i-search)\`${historySearchState.query}': ${match}`,
    );
    return null;
  }

  return null;
}

/**
 * Update search matches based on query
 */
function updateSearchMatches(history: string[]): void {
  const query = historySearchState.query.toLowerCase();
  historySearchState.matches = history
    .filter((cmd) => cmd.toLowerCase().includes(query))
    .reverse(); // Most recent first
  historySearchState.matchIndex = 0;
}

/**
 * Handle keyboard input for terminal
 *
 * This utility centralizes keyboard event handling including:
 * - Enter: Execute command
 * - Backspace: Delete character
 * - Ctrl+C: Cancel input
 * - Ctrl+L: Clear screen
 * - Ctrl+R: Reverse history search
 * - Up/Down arrows: Command history navigation
 * - Tab: Autocomplete
 * - Regular characters: Input
 *
 * @param data - Raw keyboard data from XTerm
 * @param config - Configuration including terminal state and callbacks
 * @returns Updated state (currentLine, historyIndex) or null if no state change
 */
export function handleKeyboardInput(
  data: string,
  config: KeyboardHandlerConfig,
): KeyboardHandlerResult | null {
  const code = data.charCodeAt(0);
  const {
    term,
    commandHistory,
    historyIndex,
    currentLine,
    onExecute,
    onPrompt,
  } = config;
  // Older callers may not track a caret; treat them as editing at the end.
  const cursor = Math.min(
    config.cursor ?? currentLine.length,
    currentLine.length,
  );

  // If in history search mode, handle specially
  if (historySearchState.isActive) {
    return handleHistorySearch(term, config, data);
  }

  // Handle Enter
  if (code === 13) {
    // A command is already running; a second Enter would interleave its
    // output with a new prompt, so swallow it.
    if (config.isExecuting?.()) {
      return null;
    }
    term.writeln("");
    onExecute(currentLine);
    return {
      currentLine: "",
      historyIndex: -1,
    };
  }

  // Handle Backspace -- removes the character before the caret, wherever it is
  if (code === 127) {
    if (cursor > 0) {
      const newLine =
        currentLine.slice(0, cursor - 1) + currentLine.slice(cursor);
      if (cursor === currentLine.length) {
        // At the end of the line, erasing in place is cheaper than a redraw.
        term.write("\b \b");
      } else {
        redrawLine(term, config, newLine, cursor - 1);
      }
      return {
        currentLine: newLine,
        historyIndex,
        cursor: cursor - 1,
      };
    }
    return null;
  }

  // Handle Delete -- removes the character under the caret
  if (data === "\x1b[3~") {
    if (cursor < currentLine.length) {
      const newLine =
        currentLine.slice(0, cursor) + currentLine.slice(cursor + 1);
      redrawLine(term, config, newLine, cursor);
      return {
        currentLine: newLine,
        historyIndex,
        cursor,
      };
    }
    return null;
  }

  // Handle Left / Right arrow -- move within the line without changing it
  if (data === "\x1b[D" || data === "\x1bOD") {
    if (cursor === 0) return null;
    term.write("\x1b[D");
    return { currentLine, historyIndex, cursor: cursor - 1 };
  }

  if (data === "\x1b[C" || data === "\x1bOC") {
    if (cursor >= currentLine.length) return null;
    term.write("\x1b[C");
    return { currentLine, historyIndex, cursor: cursor + 1 };
  }

  // Handle Home / End
  if (data === "\x1b[H" || data === "\x1bOH" || data === "\x1b[1~") {
    if (cursor > 0) term.write(`\x1b[${cursor}D`);
    return { currentLine, historyIndex, cursor: 0 };
  }

  if (data === "\x1b[F" || data === "\x1bOF" || data === "\x1b[4~") {
    const forward = currentLine.length - cursor;
    if (forward > 0) term.write(`\x1b[${forward}C`);
    return { currentLine, historyIndex, cursor: currentLine.length };
  }

  // Handle Ctrl+C
  if (code === 3) {
    // A running command owns the interrupt: it stops, prints "^C" and
    // reprompts itself. Reprompting here too would leave a stray prompt
    // above its last line of output.
    if (config.onInterrupt?.()) {
      return {
        currentLine: "",
        historyIndex,
      };
    }

    term.writeln("^C");
    onPrompt();
    return {
      currentLine: "",
      historyIndex,
    };
  }

  // Handle Ctrl+L (clear)
  if (code === 12) {
    term.clear();
    onPrompt();
    term.write(currentLine);
    const back = currentLine.length - cursor;
    if (back > 0) term.write(`\x1b[${back}D`);
    return null;
  }

  // Handle Ctrl+R (reverse history search)
  if (code === 18) {
    return handleHistorySearch(term, config, data);
  }

  // Handle Ctrl+A (move cursor to beginning of line)
  if (code === 1) {
    if (cursor > 0) term.write(`\x1b[${cursor}D`);
    return { currentLine, historyIndex, cursor: 0 };
  }

  // Handle Ctrl+E (move cursor to end of line)
  if (code === 5) {
    const forward = currentLine.length - cursor;
    if (forward > 0) term.write(`\x1b[${forward}C`);
    return { currentLine, historyIndex, cursor: currentLine.length };
  }

  // Handle Ctrl+U (clear line)
  if (code === 21) {
    redrawLine(term, config, "");
    return {
      currentLine: "",
      historyIndex,
    };
  }

  // Handle Ctrl+W (delete the word before the caret)
  if (code === 23) {
    const before = currentLine.slice(0, cursor);
    const trimmed = before.replace(/\S+\s*$/, "");
    const newLine = trimmed + currentLine.slice(cursor);
    redrawLine(term, config, newLine, trimmed.length);
    return {
      currentLine: newLine,
      historyIndex,
      cursor: trimmed.length,
    };
  }

  // Handle arrow keys
  if (data === "\x1b[A") {
    // Up arrow
    if (commandHistory.length > 0) {
      const newIndex =
        historyIndex === -1
          ? commandHistory.length - 1
          : Math.max(0, historyIndex - 1);
      const historyCmd = commandHistory[newIndex];

      redrawLine(term, config, historyCmd);

      return {
        currentLine: historyCmd,
        historyIndex: newIndex,
      };
    }
    return null;
  }

  if (data === "\x1b[B") {
    // Down arrow
    if (historyIndex !== -1) {
      const newIndex = historyIndex + 1;

      if (newIndex >= commandHistory.length) {
        // Reached end of history, clear line
        redrawLine(term, config, "");
        return {
          currentLine: "",
          historyIndex: -1,
        };
      } else {
        const historyCmd = commandHistory[newIndex];
        redrawLine(term, config, historyCmd);
        return {
          currentLine: historyCmd,
          historyIndex: newIndex,
        };
      }
    }
    return null;
  }

  // Handle Tab (autocomplete)
  if (code === 9) {
    return handleTabCompletion(term, config, currentLine);
  }

  // Regular character input -- inserted at the caret, not appended
  if (code >= 32 && code < 127) {
    const newLine =
      currentLine.slice(0, cursor) + data + currentLine.slice(cursor);
    const newCursor = cursor + data.length;
    if (cursor === currentLine.length) {
      // Appending: echo the keystroke instead of rewriting the whole line.
      term.write(data);
    } else {
      redrawLine(term, config, newLine, newCursor);
    }
    return {
      currentLine: newLine,
      historyIndex,
      cursor: newCursor,
    };
  }

  return null;
}

/**
 * Reset history search state (call when terminal is reset)
 */
export function resetHistorySearch(): void {
  historySearchState = {
    isActive: false,
    query: "",
    matchIndex: -1,
    matches: [],
  };
}

/**
 * Check if currently in history search mode
 */
export function isInHistorySearchMode(): boolean {
  return historySearchState.isActive;
}
