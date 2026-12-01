import type { CommandStream } from "@/types/commands";

/**
 * A CommandStream backed by a write function, plus the handle the terminal
 * uses to interrupt it.
 *
 * Ctrl+C has to reach a command that is already running, and the only thing
 * the terminal holds once a handler has been called is this controller.
 */
export interface CommandStreamController {
  stream: CommandStream;
  /** Interrupt the running command: `aborted` flips and any sleep resolves. */
  abort(): void;
}

export function createCommandStream(
  write: (text: string) => void,
): CommandStreamController {
  let aborted = false;
  // Pending sleeps, woken early so an interrupt does not wait out the delay.
  const sleepers = new Set<() => void>();

  const stream: CommandStream = {
    write(text: string) {
      if (aborted) return;
      write(text);
    },
    get aborted() {
      return aborted;
    },
    sleep(ms: number) {
      if (aborted) return Promise.resolve();

      return new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          sleepers.delete(wake);
          resolve();
        };
        const timer = setTimeout(wake, ms);
        sleepers.add(wake);
      });
    },
  };

  return {
    stream,
    abort() {
      if (aborted) return;
      aborted = true;
      for (const wake of [...sleepers]) wake();
    },
  };
}
