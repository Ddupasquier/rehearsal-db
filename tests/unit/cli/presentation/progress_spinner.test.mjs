import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { drawProgressSpinner } from "../../../../dist/src/cli/presentation/progress_spinner.mjs";

// Color depends on the test runner's stream; compare the visible text only.
const visible = (text) => text.replace(/\u001B\[[0-9;?]*[A-Za-z]/gu, "");
const output = (columns = 80) => {
  const writes = [];
  return { writes, columns, write: (chunk) => writes.push(String(chunk)) };
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("draws frames and a final line like the guide's other progress", () => {
  const target = output();
  const spinner = drawProgressSpinner(target);
  spinner.start("Running the project-owned application proof.");
  vi.advanceTimersByTime(80 * 3);
  spinner.stop("Project proofs passed.");
  const text = target.writes.map(visible);
  expect(text[0]).toBe("│\n");
  expect(text).toContain("◒  Running the project-owned application proof");
  expect(text).toContain("◐  Running the project-owned application proof");
  expect(text.at(-1)).toBe("◇  Project proofs passed.\n");
  vi.advanceTimersByTime(800);
  expect(target.writes.map(visible).at(-1)).toBe("◇  Project proofs passed.\n");
});

it("never reads the terminal, so Ctrl+C stays with Rehearsal's cancellation", () => {
  const listeners = () => ({
    data: process.stdin.listenerCount("data"),
    keypress: process.stdin.listenerCount("keypress"),
    sigint: process.listenerCount("SIGINT"),
    sigterm: process.listenerCount("SIGTERM"),
  });
  const before = listeners();
  const spinner = drawProgressSpinner(output());
  spinner.start("Restoring the immutable baseline.");
  vi.advanceTimersByTime(80);
  expect(listeners()).toEqual(before);
  spinner.stop("Done.");
});

it("clears every wrapped line of a long message before redrawing", () => {
  const target = output(20);
  const spinner = drawProgressSpinner(target);
  spinner.start("Restoring the immutable baseline for the primary target.");
  vi.advanceTimersByTime(80 * 2);
  // 3 + 55 visible characters over 20 columns span 3 lines: move up 2, then erase.
  expect(target.writes).toContain("\u001B[2A");
  spinner.stop("Done.");
});
