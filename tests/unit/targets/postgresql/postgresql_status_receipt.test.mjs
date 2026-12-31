import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// `status` runs the PostgreSQL manager. Everything around the status check is
// replaced, so the test sees only what the manager tells the check.
const fixture = vi.hoisted(() => ({ migrationTool: undefined, kept: [] }));
const paths = vi.hoisted(() => {
  const root = process.cwd() + "/test-results/postgresql-status-receipt";
  return {
    artifactDirectory: root,
    runtimeWorkdir: root + "/runtime",
    applicationEnvironment: root + "/runtime.env",
    sanitizationPolicy: root + "/policy.json",
  };
});
vi.mock("../../../../dist/src/project/configuration.mjs", async (original) => ({
  ...(await original()),
  loadRehearsalConfig: async () => ({
    projectRoot: process.cwd(),
    paths,
    config: {
      runtime: {
        projectId: "owned-fixture",
        protected: false,
        ports: { database: 55432 },
      },
      postgresql: {
        image: "postgres:17-alpine",
        database: "postgres",
        user: "postgres",
        ...(fixture.migrationTool
          ? { migrationTool: fixture.migrationTool }
          : {}),
      },
      containerRuntime: { autoStartColima: false },
      resources: {},
    },
  }),
}));
vi.mock("../../../../dist/src/targets/target.mjs", () => ({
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
vi.mock(
  "../../../../dist/src/targets/postgresql/postgresql_migrations.mjs",
  async (original) => ({
    ...(await original()),
    createPostgresqlMigrationRuntime: () => ({
      plan: async () => ({ candidateSha256: "a".repeat(64), candidates: [] }),
    }),
  }),
);
vi.mock(
  "../../../../dist/src/targets/postgresql/postgresql_status.mjs",
  () => ({
    inspectPostgresqlRuntimeStatus: async ({ migrationFailureKept }) => {
      fixture.kept.push(migrationFailureKept);
      throw Error("Status check reached.");
    },
  }),
);
vi.mock(
  "../../../../dist/src/runtime/lifecycle/lifecycle_engine.mjs",
  async (original) => ({
    ...(await original()),
    runRuntimeLifecycle: async ({ operations, action }) => operations[action](),
  }),
);

const receipt = join(paths.runtimeWorkdir, "native-migration-failure.json");
const status = async () => {
  await expect(
    import("../../../../dist/src/targets/postgresql.mjs"),
  ).rejects.toThrow("Status check reached.");
  return fixture.kept;
};

beforeEach(async () => {
  vi.resetModules();
  Object.assign(fixture, { migrationTool: { kind: "prisma" }, kept: [] });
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
