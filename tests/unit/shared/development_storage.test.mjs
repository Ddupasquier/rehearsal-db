import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { rehearsalCoordinationDirectory } from "../../../dist/src/shared/development_storage.mjs";
import {
  acquireProjectOperation,
  inspectProjectOperationLocks,
} from "../../../dist/src/shared/operation_guard.mjs";
import {
  trackOperationStage,
  withOperationProgress,
} from "../../../dist/src/shared/operation_progress.mjs";

const roots = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("Rehearsal coordination storage", () => {
  it("keeps the temporary directory default when no state directory is set", () => {
    expect(
      rehearsalCoordinationDirectory("rehearsal-db-operation-locks", {}),
    ).toBe(join(tmpdir(), "rehearsal-db-operation-locks"));
  });

  it("uses an approved external state directory for shared operation roots", async () => {
    const state = await mkdtemp(join(tmpdir(), "rehearsal-state-"));
    roots.push(state);
    expect(
      rehearsalCoordinationDirectory("rehearsal-db-operation-locks", {
        REHEARSAL_USER_STATE_DIRECTORY: state,
      }),
    ).toBe(join(state, "rehearsal-db-operation-locks"));
    expect(
      rehearsalCoordinationDirectory("rehearsal-db-operation-activity", {
        REHEARSAL_USER_STATE_DIRECTORY: state,
      }),
    ).toBe(join(state, "rehearsal-db-operation-activity"));
  });

  it("refuses invalid coordination state overrides", () => {
    for (const value of ["relative", "/state\0dir"])
      expect(() =>
        rehearsalCoordinationDirectory("rehearsal-db-operation-locks", {
          REHEARSAL_USER_STATE_DIRECTORY: value,
        }),
      ).toThrow("absolute");
  });

  it("places project operation locks and activity under the state directory", async () => {
    const state = await mkdtemp(join(tmpdir(), "rehearsal-state-"));
    const project = await mkdtemp(join(tmpdir(), "rehearsal-state-project-"));
    roots.push(state, project);
    vi.stubEnv("REHEARSAL_USER_STATE_DIRECTORY", state);
    const operation = await acquireProjectOperation({
      projectRoot: project,
      command: "reset",
    });
    try {
      const locks = await readdir(join(state, "rehearsal-db-operation-locks"));
      expect(locks).toHaveLength(1);
      await expect(inspectProjectOperationLocks()).resolves.toEqual(locks);
      await withOperationProgress({
        operation,
        task: () =>
          trackOperationStage({ phase: "application-proof" }, async () => 7),
      });
    } finally {
      await operation.release();
    }
    await expect(
      readdir(join(state, "rehearsal-db-operation-activity")),
    ).resolves.toHaveLength(1);
    await expect(
      readdir(join(state, "rehearsal-db-operation-locks")),
    ).resolves.toEqual([]);
  });
});
