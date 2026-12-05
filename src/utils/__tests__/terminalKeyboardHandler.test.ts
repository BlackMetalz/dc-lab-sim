import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Terminal as XTerm } from "@xterm/xterm";
import {
  handleKeyboardInput,
  type KeyboardHandlerConfig,
} from "../terminalKeyboardHandler";

describe("handleKeyboardInput line editing", () => {
  let written: string[];
  let term: XTerm;

  beforeEach(() => {
    written = [];
    term = {
      write: (text: string) => written.push(text),
      writeln: (text: string) => written.push(text + "\n"),
      clear: vi.fn(),
    } as unknown as XTerm;
  });

  /** A config sitting on `line` with the caret at `cursor`. */
  const config = (line: string, cursor: number): KeyboardHandlerConfig => ({
    term,
    commandHistory: [],
    historyIndex: -1,
    currentLine: line,
    cursor,
    currentNode: "dgx-00",
    onExecute: vi.fn(),
    onHistoryChange: vi.fn(),
    onLineChange: vi.fn(),
    onPrompt: vi.fn(),
  });

  it("inserts a character at the caret instead of appending", () => {
    const result = handleKeyboardInput("Z", config("ipmitool", 6));

    expect(result?.currentLine).toBe("ipmitoZol");
    expect(result?.cursor).toBe(7);
  });

  it("appends when the caret is already at the end", () => {
    const result = handleKeyboardInput("l", config("ipmitoo", 7));

    expect(result?.currentLine).toBe("ipmitool");
    expect(result?.cursor).toBe(8);
    // The fast path echoes the keystroke rather than redrawing the line.
    expect(written).toEqual(["l"]);
  });

  it("moves the caret left and right without changing the line", () => {
    const left = handleKeyboardInput("\x1b[D", config("ipmitool", 4));
    expect(left?.currentLine).toBe("ipmitool");
    expect(left?.cursor).toBe(3);

    const right = handleKeyboardInput("\x1b[C", config("ipmitool", 4));
    expect(right?.cursor).toBe(5);
  });

  it("stops the caret at each end of the line", () => {
    expect(handleKeyboardInput("\x1b[D", config("ipmitool", 0))).toBeNull();
    expect(handleKeyboardInput("\x1b[C", config("ipmitool", 8))).toBeNull();
  });

  it("backspaces the character before the caret", () => {
    const result = handleKeyboardInput("\x7f", config("ipmitool", 4));

    expect(result?.currentLine).toBe("ipmtool");
    expect(result?.cursor).toBe(3);
  });

  it("deletes the character under the caret", () => {
    const result = handleKeyboardInput("\x1b[3~", config("ipmitool", 4));

    expect(result?.currentLine).toBe("ipmiool");
    expect(result?.cursor).toBe(4);
  });

  it("ignores Delete at the end of the line", () => {
    expect(handleKeyboardInput("\x1b[3~", config("ipmitool", 8))).toBeNull();
  });

  it("jumps to the start with Home and Ctrl+A", () => {
    expect(handleKeyboardInput("\x1b[H", config("ipmitool", 5))?.cursor).toBe(
      0,
    );
    expect(handleKeyboardInput("\x01", config("ipmitool", 5))?.cursor).toBe(0);
  });

  it("jumps to the end with End and Ctrl+E", () => {
    expect(handleKeyboardInput("\x1b[F", config("ipmitool", 2))?.cursor).toBe(
      8,
    );
    expect(handleKeyboardInput("\x05", config("ipmitool", 2))?.cursor).toBe(8);
  });

  it("deletes the word before the caret with Ctrl+W", () => {
    const result = handleKeyboardInput("\x17", config("ipmitool sol info", 13));

    expect(result?.currentLine).toBe("ipmitool info");
    expect(result?.cursor).toBe(9);
  });

  it("treats a caller that tracks no caret as editing at the end", () => {
    const withoutCursor = {
      ...config("ipmitool", 0),
      cursor: undefined as unknown as number,
    };

    const result = handleKeyboardInput("s", withoutCursor);

    expect(result?.currentLine).toBe("ipmitools");
  });
});
