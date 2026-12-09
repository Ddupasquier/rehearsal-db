import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { materializeTrySample } from "../../../dist/src/cli/try/try_sample.mjs";
import { renderCliFailureOutput } from "../../../dist/src/cli/presentation/failure_output.mjs";
import { RehearsalError } from "../../../dist/src/shared/diagnostics.mjs";
import { createCleanProcessEnvironment } from "../../../dist/src/shared/process_environment.mjs";
import { requireContainerTarget } from "../../../dist/src/targets/target.mjs";
import { QUALIFIED_SQLITE_VERSIONS } from "../../../dist/src/targets/sqlite/sqlite_qualification.mjs";

const cli = fileURLToPath(
  new URL("../../../dist/src/cli/rehearsal.mjs", import.meta.url),
);
const directories = [];
afterEach(async () => {
  for (const path of directories.splice(0))
    await rm(path, { recursive: true, force: true });
});
const directory = async (prefix) => {
  const path = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  directories.push(path);
  return path;
};

// PATH holds only Node, so no command can reach a container engine.
const invoke = (cwd, args, overrides = {}) => {
  const result = spawnSync(process.execPath, [cli, ...args, "--json"], {
    cwd,
    encoding: "utf8",
    timeout: 60_000,
    env: createCleanProcessEnvironment({
      overrides: { PATH: dirname(process.execPath), ...overrides },
    }),
  });
  return { status: result.status, error: JSON.parse(result.stdout).error };
};

describe("valid requests that do not apply", () => {
  it("refuses container-only work on SQLite as a configuration mismatch with SQLite next steps", () => {
    expect(requireContainerTarget("postgresql")).toBe("postgresql");
    expect(requireContainerTarget("supabase")).toBe("supabase");
    let refusal;
    try {
      requireContainerTarget("sqlite");
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(RehearsalError);
    expect(refusal).toMatchObject({
      category: "configuration_invalid",
      code: "CONTAINER_TARGET_REQUIRED",
      exitCode: 2,
    });
    expect(refusal.suggestions.join(" ")).toContain("rehearsal discard");
  });
});

describe("unclassified failures", () => {
  it("prints the message once in human output and keeps JSON fields unchanged", () => {
    const error = new Error("Synthetic unclassified fault");
    const human = renderCliFailureOutput(error, []).text;
    expect(human.match(/Synthetic unclassified fault/gu)).toHaveLength(1);
    expect(human).not.toContain("Expected:");
    expect(human).not.toContain("Actual:");
    const json = JSON.parse(renderCliFailureOutput(error, ["--json"]).text);
    expect(json.error.expected).toBe(
      "a safe, versioned, local-only Rehearsal operation",
    );
    expect(json.error.actual).toBe("Synthetic unclassified fault");
  });

  it("keeps a specific Expected and a different Actual", () => {
    const error = new RehearsalError({
      category: "migration_candidate_failure",
      code: "SYNTHETIC",
      message: "The confirmation does not match.",
      expected: "abc",
      actual: "missing",
    });
    const human = renderCliFailureOutput(error, []).text;
    expect(human).toContain("Expected: abc");
    expect(human).toContain("Actual: missing");
  });
});

describe("first run outside a ready project", () => {
  it("points a folder with no configuration at setup", async () => {
    const cwd = await directory("rehearsal-no-config-");
    const { status, error } = invoke(cwd, ["status"]);
    expect(status).toBe(2);
    expect(error.code).toBe("CONFIGURATION_NOT_FOUND");
    expect(error.suggestions.join(" ")).toContain("rehearsal setup");
  });

  it("names a missing or malformed package.json instead of a raw file error", async () => {
    const cwd = await directory("rehearsal-no-package-");
    const missing = invoke(cwd, ["setup"]);
    expect(missing.status).toBe(2);
    expect(missing.error.code).toBe("PACKAGE_JSON_NOT_FOUND");
    expect(missing.error.message).not.toContain("ENOENT");
    expect(missing.error.suggestions.join(" ")).toContain(
      "folder that holds your project's package.json",
    );
    for (const text of ['{"name": "x",}', "[]", "null"]) {
      await writeFile(join(cwd, "package.json"), text);
      const invalid = invoke(cwd, ["init"]);
      expect(invalid.status).toBe(2);
      expect(invalid.error.code).toBe("PACKAGE_JSON_INVALID");
    }
    expect(await readdir(cwd)).toEqual(["package.json"]);
  });
});

const probe = new DatabaseSync(":memory:");
const qualified =
  QUALIFIED_SQLITE_VERSIONS.includes(
    probe.prepare("SELECT sqlite_version() AS v").get().v,
  ) &&
  typeof probe.setAuthorizer === "function" &&
  typeof probe.enableDefensive === "function";
probe.close();

describe.skipIf(!qualified)("first run on the bundled SQLite sample", () => {
  const sample = async () => {
    const parent = await directory("rehearsal-first-run-");
    const created = await materializeTrySample({ temporaryDirectory: parent });
    const run = (args) =>
      invoke(created.projectRoot, args, {
        REHEARSAL_USER_STATE_DIRECTORY: created.stateDirectory,
      });
    return { ...created, run };
  };

  it("refuses Docker-only commands without treating them as internal faults", async () => {
    const { run } = await sample();
    for (const command of ["cleanup", "resources", "stop-stale"]) {
      const { status, error } = run([command]);
      expect(status).toBe(2);
      expect(error.category).toBe("configuration_invalid");
      expect(error.code).toBe("CONTAINER_TARGET_REQUIRED");
    }
  });

  it("says the baseline is missing, both in process and through the runtime manager", async () => {
    const { run } = await sample();
    // candidates inspects in the CLI process; status goes through the manager child.
    for (const command of ["candidates", "status"]) {
      const { status, error } = run([command]);
      expect(status).toBe(4);
      expect(error.code).toBe("SQLITE_BASELINE_MISSING");
      expect(error.message).toBe("This SQLite project has no baseline yet.");
      expect(error.suggestions[0]).toContain(
        "rehearsal baseline create --records=data/library.sqlite --ledger=",
      );
    }
  });

  it("gives the exact empty-set confirmation when no migration is pending", async () => {
    const { projectRoot, run } = await sample();
    const files = (await readdir(join(projectRoot, "migrations"))).sort();
    const ledger = await Promise.all(
      files.map(async (filename) => ({
        filename,
        sha256: createHash("sha256")
          .update(await readFile(join(projectRoot, "migrations", filename)))
          .digest("hex"),
      })),
    );
    await writeFile(
      join(projectRoot, "rehearsal/full-ledger.json"),
      JSON.stringify(ledger),
    );
    expect(
      run([
        "baseline",
        "create",
        "--records=data/library.sqlite",
        "--ledger=rehearsal/full-ledger.json",
      ]).status,
    ).toBe(0);
    const { status, error } = run(["discard"]);
    expect(status).toBe(6);
    expect(error.context.candidateCount).toBe(0);
    expect(error.suggestions).toEqual([
      `No candidate migrations are pending, so there is nothing to review. Confirm the empty set with rehearsal discard --confirm-candidates=${error.expected}.`,
    ]);
  }, 120_000);
});
