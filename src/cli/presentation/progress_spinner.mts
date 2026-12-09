/**
 * A progress spinner drawn like clack's, but without reading the terminal. clack's
 * spinner puts stdin in raw mode and exits the process with code 0 on Ctrl+C, which
 * bypasses Rehearsal's cancellation: launched processes keep running, no result is
 * saved and the project lock is left behind.
 */
import { styleText } from "node:util";
import { useStyledPrompts, type TerminalFlags } from "./terminal.mjs";

const FRAMES = ["◒", "◐", "◓", "◑"] as const;
const FRAME_DELAY_MS = 80;

export interface ProgressSpinner {
  start(message: string): void;
  stop(message: string): void;
}

/** A spinner on styled terminals; plain and machine output print their own lines. */
export const createProgressSpinner = (
  flags: TerminalFlags,
): ProgressSpinner | null =>
  useStyledPrompts(flags) ? drawProgressSpinner(process.stdout) : null;

export const drawProgressSpinner = (
  output: Pick<NodeJS.WriteStream, "write" | "columns">,
): ProgressSpinner => {
  let timer: NodeJS.Timeout | undefined;
  let drawnLength = 0;
  const clear = () => {
    if (drawnLength === 0) return;
    const lines = Math.ceil(drawnLength / Math.max(1, output.columns || 80));
    if (lines > 1) output.write(`\u001B[${lines - 1}A`);
    output.write("\u001B[1G\u001B[J");
    drawnLength = 0;
  };
  return {
    start(text) {
      if (timer) return;
      const message = text.replace(/\.+$/u, "");
      output.write(`${styleText("gray", "│")}\n`);
      let frame = 0;
      let dots = 0;
      timer = setInterval(() => {
        clear();
        const symbol = FRAMES[frame]!;
        const suffix = ".".repeat(Math.floor(dots)).slice(0, 3);
        output.write(`${styleText("magenta", symbol)}  ${message}${suffix}`);
        drawnLength = symbol.length + 2 + message.length + suffix.length;
        frame = (frame + 1) % FRAMES.length;
        dots = dots < 4 ? dots + 0.125 : 0;
      }, FRAME_DELAY_MS);
      timer.unref();
    },
    stop(text) {
      if (!timer) return;
      clearInterval(timer);
      timer = undefined;
      clear();
      output.write(`${styleText("green", "◇")}  ${text}\n`);
    },
  };
};
