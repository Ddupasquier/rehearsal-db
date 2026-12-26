import { expect, it, vi } from "vitest";
import {
  knexMigrationFailure,
  withKnexMigrationPhase,
} from "../../../../../dist/src/targets/native/knex/knex_migration_phase.mjs";
import {
  markKnexFailure,
  preserveKnexFailure,
  readKnexFailure,
  renderKnexFailureFrame,
} from "../../../../../dist/src/runtime/migrations/native/knex/knex_failure_diagnostic.mjs";
import { withIsolatedWorkerLabel } from "../../../../../dist/src/runtime/migrations/native/isolated_worker_label.mjs";

const workerFailure = (stage) =>
  markKnexFailure(
    new Error(
      "Isolated Knex worker execution or cleanup could not be verified; private output is withheld and the data volume is retained.",
    ),
    { phase: "worker", stage, reason: "execution-unconfirmed" },
  );
const cleanupUnconfirmed = (original) =>
  markKnexFailure(
    new AggregateError(
      [original],
      "Isolated Knex cleanup is unconfirmed; private worker evidence is retained.",
    ),
    { phase: "worker", stage: "cleanup", reason: "cleanup-unconfirmed" },
  );

it.each([
  ["candidate", "The confirmed candidate"],
  ["baseline", "The baseline"],
])(
  "names a %s migration that the worker ran and saw fail as a failed native migration",
  async (phase, lead) => {
    const original = workerFailure("worker-result-nonzero");
    const error = await withKnexMigrationPhase(phase, async () => {
      throw original;
    }).catch((failure) => failure);
    expect(error.message).toBe(
      `${lead} native migration failed (Knex migrate, exit 1). SQL, credentials and provider output are withheld.`,
    );
    // The closed failure evidence the CLI reads is unchanged.
    expect(readKnexFailure(error)).toEqual({
      schemaVersion: 1,
      kind: "knex-native-failure",
      primary: {
        phase: "worker",
        stage: "worker-result-nonzero",
        reason: "execution-unconfirmed",
      },
      cleanup: null,
    });
    const nonce = "a".repeat(64);
    expect(renderKnexFailureFrame(error, nonce)).toBe(
      renderKnexFailureFrame(original, nonce),
    );
  },
);

it("keeps other worker failures, and any failure with unconfirmed cleanup, as they were", () => {
  for (const stage of [
    "worker-result-missing",
    "worker-result-invalid",
    "worker-exit",
    "worker-abort",
    "worker-output-limit",
    "execution",
  ]) {
    const original = workerFailure(stage);
    expect(knexMigrationFailure(original, "candidate")).toBe(original);
  }
  const unconfirmed = cleanupUnconfirmed(
    workerFailure("worker-result-nonzero"),
  );
  expect(knexMigrationFailure(unconfirmed, "candidate")).toBe(unconfirmed);
  // A wrapper that carries the unconfirmed cleanup is not a plain migration failure.
  const carried = preserveKnexFailure(
    unconfirmed,
    new Error("Wrapped failure."),
  );
  expect(knexMigrationFailure(carried, "candidate")).toBe(carried);
  const plain = new Error("Synthetic failure.");
  expect(knexMigrationFailure(plain, "candidate")).toBe(plain);
});

it("returns the deploy's result, and refuses a call without its phase before running it", async () => {
  await expect(
    withKnexMigrationPhase("candidate", async () => 7),
  ).resolves.toBe(7);
  const task = vi.fn(async () => undefined);
  for (const phase of [undefined, "draft", "toString"])
    await expect(withKnexMigrationPhase(phase, task)).rejects.toThrow(
      "Native migration execution requires its baseline or candidate phase; no native migration command was started.",
    );
  expect(task).not.toHaveBeenCalled();
});

it("names TypeORM's command when the worker ran TypeORM migrations", async () => {
  const error = await withIsolatedWorkerLabel("TypeORM", () =>
    withKnexMigrationPhase("candidate", async () => {
      throw workerFailure("worker-result-nonzero");
    }),
  ).catch((failure) => failure);
  expect(error.message).toBe(
    "The confirmed candidate native migration failed (TypeORM migration:run, exit 1). SQL, credentials and provider output are withheld.",
  );
});
