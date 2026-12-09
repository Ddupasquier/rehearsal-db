import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({ question: vi.fn() }));
vi.mock("node:readline/promises", () => ({
  createInterface: () => ({ question: boundary.question, close() {} }),
}));
import {
  promptForChoice,
  promptForConfirmation,
} from "../../../../dist/src/cli/presentation/terminal.mjs";
import { runWithOperationCancellation } from "../../../../dist/src/shared/cancellation.mjs";

// readline/promises rejects question() this way when the user presses Ctrl+C.
const ctrlC = () =>
  Object.assign(new Error("Aborted with Ctrl+C"), {
    name: "AbortError",
    code: "ABORT_ERR",
  });
const plain = { plain: true };

afterEach(() => {
  vi.clearAllMocks();
});

it("treats Ctrl+C at a plain confirmation as declining, like a styled prompt", async () => {
  boundary.question.mockRejectedValue(ctrlC());
  await expect(promptForConfirmation("Apply?", plain)).resolves.toBe(false);
  await expect(
    promptForConfirmation("Apply?", plain, { cancelValue: null }),
  ).resolves.toBeNull();
});

it("treats Ctrl+C at a plain menu as choosing Exit", async () => {
  boundary.question.mockRejectedValue(ctrlC());
  const exit = { label: "Exit", command: "exit" };
  await expect(
    promptForChoice({
      message: "What would you like to do?",
      options: [{ label: "Run", command: "run" }, exit],
      flags: plain,
      optionsAlreadyShown: true,
    }),
  ).resolves.toBe(exit);
});

it("reports Ctrl+C inside a cancellable operation as that operation's cancellation", async () => {
  const signals = new EventEmitter();
  boundary.question.mockImplementation(async () => {
    signals.emit("SIGINT");
    throw ctrlC();
  });
  await expect(
    runWithOperationCancellation({
      signalTarget: signals,
      input: null,
      task: () => promptForConfirmation("Apply?", plain),
    }),
  ).rejects.toMatchObject({
    category: "operation_cancelled",
    code: "OPERATION_CANCELLED",
    exitCode: 130,
  });
});

it("still surfaces other prompt failures", async () => {
  boundary.question.mockRejectedValue(new Error("stdin closed"));
  await expect(promptForConfirmation("Apply?", plain)).rejects.toThrow(
    "stdin closed",
  );
});
