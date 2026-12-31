import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// `status` runs the MySQL manager. Everything around the status check is
// replaced, so the test sees only what the manager tells the check.
const fixture = vi.hoisted(() => ({ migrationTool: undefined, kept: [] }));
const paths = vi.hoisted(() => {
  const root = process.cwd() + "/test-results/mysql-status-receipt";
  return {
    artifactDirectory: root,
    runtimeWorkdir: root + "/runtime",
    applicationEnvironment: root + "/runtime.env",
    migrationDirectory: root + "/migrations",
  };
});
vi.mock("../../../../dist/src/project/configuration.mjs", async (original) => ({
  ...(await original()),
  loadRehearsalConfig: async () => ({
    projectRoot: process.cwd(),
    paths,
    config: {
      runtime: {
        target: "mysql",
        projectId: "owned-fixture",
        protected: false,
        ports: { database: 59436 },
      },
      mysql: {
        engine: "mysql",
        database: "app",
        user: "app",
        sqlMode: "STRICT_ALL_TABLES",
        collation: "utf8mb4_0900_ai_ci",
        bufferPoolMiB: 128,
        ...(fixture.migrationTool
          ? { migrationTool: fixture.migrationTool }
          : {}),
      },
      containerRuntime: { autoStartColima: false },
      resources: {},
    },
  }),
}));
vi.mock("../../../../dist/src/targets/target.mjs", async (original) => ({
  ...(await original()),
  parseRuntimeInvocation: () => ({ action: "status", structuredResult: true }),
}));
vi.mock(
  "../../../../dist/src/runtime/lifecycle/runtime_manager_guards.mjs",
  () => ({ guardRuntimeManagerAction: async () => {} }),
);
vi.mock("../../../../dist/src/baseline/artifact.mjs", async (original) => ({
  ...(await original()),
  verifyActiveBaseline: async () => ({
    generationId: "20261009T120000Z-example",
    files: { "sanitized-data.ndjson": { sha256: "b".repeat(64) } },
  }),
}));
const plan = vi.hoisted(() => async () => ({
  candidateSha256: "a".repeat(64),
  candidates: [],
}));
vi.mock(
  "../../../../dist/src/targets/mysql/mysql_isolated_runtime.mjs",
  async (original) => ({
    ...(await original()),
    createMysqlIsolatedRuntime: () => ({ plan }),
  }),
);
vi.mock(
  "../../../../dist/src/targets/mysql/mysql_status.mjs",
  async (original) => ({
    ...(await original()),
    inspectMysqlRuntimeStatus: async ({ migrationFailureKept }) => {
      fixture.kept.push(migrationFailureKept);
      throw Error("Status check reached.");
    },
  }),
);
vi.mock(
  "../../../../dist/src/runtime/lifecycle/lifecycle_engine.mjs",
  async (original) => ({
    ...(await original()),
    readCandidateMigrationPlan: plan,
    runRuntimeLifecycle: async ({ operations, action }) => operations[action](),
  }),
);

const receipt = join(paths.runtimeWorkdir, "native-migration-failure.json");
const status = async () => {
  await expect(
    import("../../../../dist/src/targets/mysql.mjs"),
  ).rejects.toThrow("Status check reached.");
  return fixture.kept;
};

beforeEach(async () => {
  vi.resetModules();
  Object.assign(fixture, { migrationTool: { kind: "knex" }, kept: [] });
  await rm(paths.artifactDirectory, { recursive: true, force: true });
  await mkdir(paths.runtimeWorkdir, { recursive: true });
});
afterEach(() => rm(paths.artifactDirectory, { recursive: true, force: true }));

it("tells the status check a migration tool's kept failure receipt makes a reset necessary", async () => {
  await writeFile(receipt, "{}\n");
  expect(await status()).toEqual([true]);
});

it("reports no kept failure once the receipt is gone, as after a reset", async () => {
  expect(await status()).toEqual([false]);
});

it("ignores a receipt when no migration tool is configured, since start does too", async () => {
  fixture.migrationTool = undefined;
  await writeFile(receipt, "{}\n");
  expect(await status()).toEqual([false]);
});
