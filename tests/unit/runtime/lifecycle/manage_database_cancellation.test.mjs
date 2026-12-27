import { afterEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ calls: [], ran: 0 }));
vi.mock("../../../../dist/src/project/configuration.mjs", () => ({
  loadRehearsalConfig: async () => ({
    projectRoot: "/synthetic",
    configPath: "/synthetic/rehearsal.config.mjs",
    config: { runtime: { target: "mysql" } },
  }),
}));
vi.mock("../../../../dist/src/targets/driver.mjs", () => ({
  runRuntimeTarget: async () => {
    state.ran += 1;
  },
}));
vi.mock(
  "../../../../dist/src/runtime/lifecycle/runtime_manager_guards.mjs",
  () => ({ guardRuntimeManagerAction: async () => undefined }),
);
vi.mock(
  "../../../../dist/src/runtime/lifecycle/runtime_startup_ownership.mjs",
  () => ({ withRuntimeStartupCleanup: async ({ task }) => task() }),
);
vi.mock(
  "../../../../dist/src/shared/cancellation.mjs",
  async (importOriginal) => ({
    ...(await importOriginal()),
    runWithOperationCancellation: async (options) => {
      state.calls.push(options);
      return options.task(new AbortController().signal);
    },
  }),
);

const original = process.env.REHEARSAL_CANCELLABLE_OPERATION;
afterEach(() => {
  vi.resetModules();
  state.calls.length = 0;
  state.ran = 0;
  if (original === undefined)
    delete process.env.REHEARSAL_CANCELLABLE_OPERATION;
  else process.env.REHEARSAL_CANCELLABLE_OPERATION = original;
});

it("leaves the terminal to the CLI when the CLI forwards cancellation", async () => {
  process.env.REHEARSAL_CANCELLABLE_OPERATION = "1";
  await import("../../../../dist/scripts/runtime/manage_database.mjs");
  expect(state.calls).toHaveLength(1);
  // A terminal lease here would race the CLI for the Ctrl-C keypress.
  expect(state.calls[0].input).toBeNull();
  expect(state.ran).toBe(1);
});

it("runs without a cancellation scope when the CLI does not own one", async () => {
  delete process.env.REHEARSAL_CANCELLABLE_OPERATION;
  await import("../../../../dist/scripts/runtime/manage_database.mjs");
  expect(state.calls).toHaveLength(0);
  expect(state.ran).toBe(1);
});
