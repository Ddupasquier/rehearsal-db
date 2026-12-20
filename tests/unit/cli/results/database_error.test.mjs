import {
  chmod,
  lstat,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCliSessionState } from "../../../../dist/src/cli/command_contract.mjs";
import { parseArguments } from "../../../../dist/src/cli/arguments.mjs";
import {
  MAX_RETAINED_DATABASE_ERRORS,
  attachDatabaseError,
  attachedDatabaseError,
  databaseErrorPath,
  readDatabaseError,
  writeDatabaseError,
} from "../../../../dist/src/cli/results/database_error.mjs";
import { createRuntimeResultRecorder } from "../../../../dist/src/cli/runtime/runtime_results.mjs";
import { renderCliFailureOutput } from "../../../../dist/src/cli/presentation/failure_output.mjs";
import {
  RehearsalError,
  serializeRehearsalError,
} from "../../../../dist/src/shared/diagnostics.mjs";

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
const artifacts = async () => {
  const root = await mkdtemp(join(tmpdir(), "rehearsal-database-error-"));
  roots.push(root);
  return join(root, ".rehearsal");
};
const id = (second = 0) =>
  `20261205T1200${String(second).padStart(2, "0")}Z-run-0123abcd`;
const detail = {
  message: 'ERROR: column "total" contains null values (SQLSTATE 23502)',
  token: null,
};

describe("saved database error line", () => {
  it("is written owner-only beside its result and read back", async () => {
    const artifactDirectory = await artifacts();
    const path = await writeDatabaseError({
      artifactDirectory,
      resultId: id(),
      detail,
    });
    expect(path).toBe(databaseErrorPath(artifactDirectory, id()));
    expect(path.endsWith(`${id()}-database-error.json`)).toBe(true);
    expect((await lstat(path)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
      schemaVersion: 1,
      resultId: id(),
      ...detail,
    });
    await expect(readDatabaseError(artifactDirectory, id())).resolves.toEqual(
      detail,
    );
    await expect(
      readDatabaseError(artifactDirectory, id(1)),
    ).resolves.toBeNull();
  });

  it("masks secrets before saving", async () => {
    const artifactDirectory = await artifacts();
    const path = await writeDatabaseError({
      artifactDirectory,
      resultId: id(),
      detail: {
        message:
          "ERROR: could not connect to postgresql://admin:hunter2@db.example.com:5432/app",
        token: "x",
      },
    });
    expect(await readFile(path, "utf8")).not.toContain("hunter2");
  });

  it("refuses files that are shared, oversized, mismatched or malformed", async () => {
    const artifactDirectory = await artifacts();
    const path = await writeDatabaseError({
      artifactDirectory,
      resultId: id(),
      detail,
    });
    const read = () => readDatabaseError(artifactDirectory, id());
    await chmod(path, 0o644);
    await expect(read()).resolves.toBeNull();
    await chmod(path, 0o600);
    await expect(read()).resolves.toEqual(detail);
    for (const content of [
      JSON.stringify({ schemaVersion: 1, resultId: id(1), ...detail }),
      JSON.stringify({ schemaVersion: 1, resultId: id(), ...detail, extra: 1 }),
      JSON.stringify({
        schemaVersion: 1,
        resultId: id(),
        message: "",
        token: null,
      }),
      "not json",
      JSON.stringify({
        schemaVersion: 1,
        resultId: id(),
        message: "x".repeat(5000),
        token: null,
      }),
    ]) {
      await writeFile(path, content, { mode: 0o600 });
      await expect(read()).resolves.toBeNull();
    }
    await expect(
      readDatabaseError(artifactDirectory, "../escape"),
    ).resolves.toBeNull();
  });

  it("keeps only the newest files", async () => {
    const artifactDirectory = await artifacts();
    for (let second = 0; second < MAX_RETAINED_DATABASE_ERRORS + 3; second += 1)
      await writeDatabaseError({
        artifactDirectory,
        resultId: id(second),
        detail,
      });
    const names = (await readdir(join(artifactDirectory, "results"))).sort();
    expect(names).toHaveLength(MAX_RETAINED_DATABASE_ERRORS);
    expect(names[0]).toBe(`${id(3)}-database-error.json`);
  });
});

describe("database error line on a failed run", () => {
  const digest = "b".repeat(64);
  const filename = "20260201000000_add_status.sql";
  const context = () => {
    const state = createCliSessionState();
    state.candidateSet = {
      candidateSha256: digest,
      migrations: [{ target: "primary", filename, sha256: digest }],
    };
    return {
      command: "run",
      flags: parseArguments(["--plain"]).flags,
      planOptions: { projectRoot: "/project" },
      guided: false,
      state,
    };
  };
  const fail = async ({ failureContext, attach = true, saveDatabaseError }) => {
    const save = vi.fn(async () => "/project/.rehearsal/results/x.json");
    const record = createRuntimeResultRecorder({
      loadTopology: vi.fn(async () => ({
        projectRoot: "/project",
        primary: { paths: { artifactDirectory: "/project/.rehearsal" } },
        targets: [{ name: "primary" }],
      })),
      save,
      saveDatabaseError,
      now: () => new Date("2026-12-05T12:00:00.000Z"),
    });
    const failure = new RehearsalError({
      category: "migration_candidate_failure",
      code: "MANAGER_RUN_FAILED",
      message: `${filename} failed at statement 2.`,
      context: failureContext,
    });
    if (attach) attachDatabaseError(failure, detail);
    const thrown = await record(context(), async (started) => {
      started();
      throw failure;
    }).catch((error) => error);
    return { thrown, save };
  };
  const located = {
    failedMigration: {
      target: "primary",
      filename,
      sha256: digest,
      position: 1,
      count: 1,
      statement: 2,
      line: null,
    },
  };

  it("is saved for the result and stays out of the summary and the output", async () => {
    const saveDatabaseError = vi.fn(async () => "saved");
    const { thrown, save } = await fail({
      failureContext: located,
      saveDatabaseError,
    });
    const summary = save.mock.calls[0][0].result;
    expect(saveDatabaseError).toHaveBeenCalledWith({
      artifactDirectory: "/project/.rehearsal",
      resultId: summary.resultId,
      detail,
    });
    expect(attachedDatabaseError(thrown)).toEqual(detail);
    expect(JSON.stringify(summary)).not.toContain("null values");
    expect(renderCliFailureOutput(thrown, []).text).not.toContain(
      "null values",
    );
    expect(renderCliFailureOutput(thrown, ["--json"]).text).not.toContain(
      "null values",
    );
    expect(
      JSON.stringify(serializeRehearsalError(thrown, { debug: true })),
    ).not.toContain("null values");
  });

  it("is not saved without a line, or when no failed file is named", async () => {
    const saveDatabaseError = vi.fn(async () => "saved");
    await fail({ failureContext: located, attach: false, saveDatabaseError });
    await fail({ failureContext: {}, saveDatabaseError });
    expect(saveDatabaseError).not.toHaveBeenCalled();
  });

  it("never changes the command's outcome when it cannot be saved", async () => {
    const { thrown, save } = await fail({
      failureContext: located,
      saveDatabaseError: vi.fn(async () => {
        throw new Error("disk full");
      }),
    });
    expect(thrown.code).toBe("MANAGER_RUN_FAILED");
    expect(save).toHaveBeenCalledTimes(1);
    expect(renderCliFailureOutput(thrown, []).text).not.toContain("disk full");
  });
});
