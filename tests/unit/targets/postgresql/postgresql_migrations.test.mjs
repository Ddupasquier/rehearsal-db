import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  stat,
  rm,
  unlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { createPostgresqlMigrationRuntime } from "../../../../dist/src/targets/postgresql/postgresql_migrations.mjs";
import { readPrismaMigrationInventory } from "../../../../dist/src/runtime/migrations/native/prisma/prisma_history.mjs";
import { assertCandidateConfirmation } from "../../../../dist/src/runtime/lifecycle/lifecycle_engine.mjs";
import { createCandidateMigrationReceipt } from "../../../../dist/src/runtime/recovery/restore.mjs";
const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture(native = true) {
  const root = await mkdtemp(join(tmpdir(), "native-history-validation-"));
  roots.push(root);
  const directory = join(root, "migrations"),
    filename = "20260101000000_init/migration.sql",
    sql = "select 1;\n";
  await mkdir(join(directory, "20260101000000_init"), { recursive: true });
  await writeFile(join(directory, filename), sql);
  await writeFile(
    join(directory, "migration_lock.toml"),
    'provider = "postgresql"\n',
  );
  const inventory = await readPrismaMigrationInventory(
    pathToFileURL(directory + "/"),
  );
  const baseline = {
    formatVersion: 3,
    nativeMigrations: { ...inventory.binding, toolchainSha256: "a".repeat(64) },
    migrations: {
      [filename]: { sha256: createHash("sha256").update(sql).digest("hex") },
    },
  };
  const runSql = vi.fn(() => {
    throw Error("History validation must not contact a database");
  });
  const runtime = createPostgresqlMigrationRuntime({
    loaded: {
      projectRoot: root,
      config: {
        postgresql: native
          ? {
              migrationTool: {
                kind: "prisma",
                version: "7.10.1",
                packageDirectory: "node_modules/prisma",
              },
            }
          : {},
      },
      paths: { migrationDirectory: directory, runtimeWorkdir: root },
    },
    runSql,
    assertOwnedTarget: () => "b".repeat(64),
    assertExpectedBaseline: async () => {},
    containerName: "unused",
    database: "unused",
    databaseUser: "unused",
  });
  return { root, directory, filename, baseline, runtime, runSql };
}
it("validates fresh portable native history without installed executable dependencies or a candidate digest", async () => {
  const f = await fixture();
  expect(await f.runtime.validateHistory(f.baseline)).toBeUndefined();
  expect(f.runSql).not.toHaveBeenCalled();
  // Execution receipts remain strict: producer metadata cannot stand in for current bytes.
  const { toolchainSha256, ...history } = f.baseline.nativeMigrations;
  expect(() =>
    createCandidateMigrationReceipt({
      baselineManifest: f.baseline,
      currentFiles: [
        {
          version: "20260101000000",
          name: "init",
          filename: f.filename,
          fileSha256: f.baseline.migrations[f.filename].sha256,
        },
      ],
      nativeMigrations: history,
    }),
  ).toThrow();
});
it.each([
  "missing",
  "bytes",
  "lock",
  "provider",
  "baseline-format",
  "baseline-prefix",
  "baseline-tool",
])("refuses %s history before resume", async (mode) => {
  const f = await fixture();
  if (mode === "missing") await unlink(join(f.directory, f.filename));
  if (mode === "bytes")
    await writeFile(join(f.directory, f.filename), "select 2;\n");
  if (mode === "lock")
    await writeFile(
      join(f.directory, "migration_lock.toml"),
      '# changed\nprovider = "postgresql"\n',
    );
  if (mode === "provider")
    await writeFile(
      join(f.directory, "migration_lock.toml"),
      'provider = "mysql"\n',
    );
  if (mode === "baseline-format") f.baseline.formatVersion = 2;
  if (mode === "baseline-prefix")
    f.baseline.migrations[f.filename].sha256 = "c".repeat(64);
  if (mode === "baseline-tool") f.baseline.nativeMigrations.kind = "other";
  await expect(f.runtime.validateHistory(f.baseline)).rejects.toThrow();
  expect(f.runSql).not.toHaveBeenCalled();
});
it("leaves SQL mode history validation unchanged and never loads native tooling", async () => {
  const f = await fixture(false);
  await expect(
    f.runtime.validateHistory({ formatVersion: 2, migrations: {} }),
  ).resolves.toBeUndefined();
  expect(f.runSql).not.toHaveBeenCalled();
});

async function installToolchain(f) {
  const prisma = join(f.root, "node_modules/prisma"),
    engines = join(f.root, "node_modules/@prisma/engines");
  await mkdir(join(prisma, "build"), { recursive: true });
  await mkdir(engines, { recursive: true });
  await writeFile(
    join(prisma, "package.json"),
    JSON.stringify({
      name: "prisma",
      version: "7.10.1",
      bin: { prisma: "build/index.js" },
    }),
  );
  await writeFile(
    join(engines, "package.json"),
    JSON.stringify({ name: "@prisma/engines", version: "7.10.1" }),
  );
  await writeFile(
    join(engines, "schema-engine-test-native"),
    "syntheticengine-not-executed",
  );
  await writeFile(
    join(prisma, "build/index.js"),
    "throw Error('must not execute');\n",
  );
  return prisma;
}
it.each([
  "missing-toolchain",
  "unsupported-toolchain",
  "changed-toolchain-review",
  "stale-confirmation",
])("refuses %s during current native candidate preparation", async (mode) => {
  const f = await fixture();
  let confirmation = "b".repeat(64);
  if (mode !== "missing-toolchain") {
    const prisma = await installToolchain(f);
    const reviewed = await f.runtime.prepareMutation(f.baseline);
    confirmation = reviewed.candidateSha256;
    if (mode === "unsupported-toolchain")
      await writeFile(
        join(prisma, "package.json"),
        JSON.stringify({
          name: "prisma",
          version: "7.10.2",
          bin: { prisma: "build/index.js" },
        }),
      );
    if (mode === "changed-toolchain-review")
      await writeFile(
        join(prisma, "build/index.js"),
        "throw Error('changed bytes neverexecute');\n",
      );
    if (mode === "stale-confirmation") confirmation = "c".repeat(64);
  }
  await expect(
    f.runtime.prepareMutation(f.baseline, (receipt) =>
      assertCandidateConfirmation({ plan: receipt, confirmation }),
    ),
  ).rejects.toThrow();
  expect(f.runSql).not.toHaveBeenCalled();
});

it("retains an exclusive private native failure receipt without replacing prior recovery evidence", async () => {
  const f = await fixture();
  const baseline = { ...f.baseline, generationId: "owned-generation" };
  const receipt = {
    candidateSha256: "c".repeat(64),
    nativeMigrations: f.baseline.nativeMigrations,
  };
  const file = join(f.root, "native-migration-failure.json");
  await f.runtime.retainFailure(baseline, receipt);
  const bytes = await readFile(file, "utf8");
  expect(bytes).toBe(
    `${JSON.stringify({
      schemaVersion: 1,
      state: "failed_or_interrupted",
      baselineGenerationId: baseline.generationId,
      candidateSha256: receipt.candidateSha256,
      migrationTool: receipt.nativeMigrations,
      recovery: "retained-volume-review-required",
    })}\n`,
  );
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  await expect(
    f.runtime.retainFailure(baseline, {
      ...receipt,
      candidateSha256: "d".repeat(64),
    }),
  ).rejects.toMatchObject({ code: "EEXIST" });
  expect(await readFile(file, "utf8")).toBe(bytes);
  expect(f.runSql).not.toHaveBeenCalled();
});

async function dbmateFixture(files, kind = "dbmate", format = { kind }) {
  const root = await mkdtemp(join(tmpdir(), "dbmate-runtime-"));
  roots.push(root);
  const directory = join(root, "db", "migrations");
  await mkdir(directory, { recursive: true });
  const entries = [];
  for (const [filename, text] of Object.entries(files)) {
    await writeFile(join(directory, filename), text);
    const match = (
      kind === "golang-migrate"
        ? /^(\d{14})_(.+)\.up\.sql$/u
        : kind === "flyway"
          ? /^V(\d{14})__(.+)\.sql$/u
          : /^(\d{14})_(.+)\.sql$/u
    ).exec(filename);
    if (!match) continue;
    const [, version, name] = match;
    entries.push({
      version,
      name,
      filename,
      fileSha256: createHash("sha256").update(text).digest("hex"),
    });
  }
  const sql = [];
  let dbmateRows = "";
  const runSql = vi.fn(async (text) => {
    sql.push(text);
    if (text.includes("from rehearsal_internal.schema_migrations"))
      return entries
        .map((entry) => `${entry.version}\t${entry.name}\t${entry.fileSha256}`)
        .join("\n");
    if (
      text.includes("from schema_migrations") ||
      text.includes("from flyway_schema_history;")
    )
      return dbmateRows;
    return "";
  });
  const runtime = createPostgresqlMigrationRuntime({
    loaded: {
      projectRoot: root,
      config: {
        runtime: { projectId: "dbmate-runtime" },
        postgresql: { migrationFormat: format },
      },
      paths: { migrationDirectory: directory, runtimeWorkdir: root },
    },
    runSql,
    assertOwnedTarget: () => "b".repeat(64),
    assertExpectedBaseline: async () => {},
    containerName: "unused",
    database: "unused",
    databaseUser: "unused",
  });
  return {
    runtime,
    runSql,
    sql,
    entries,
    setDbmateRows: (rows) => (dbmateRows = rows),
  };
}
const dbmateText = "-- migrate:up\nselect 1;\n-- migrate:down\nselect 2;\n";

it("creates dbmate's history table beside Rehearsal's ledger", async () => {
  const f = await dbmateFixture({ "20260101000000_init.sql": dbmateText });
  await f.runtime.initialize();
  expect(f.sql.join("\n")).toContain("rehearsal_internal.schema_migrations");
  expect(f.sql.join("\n")).toContain(
    "create table if not exists schema_migrations (version varchar primary key);",
  );
});

it("checks dbmate's history against the applied migrations", async () => {
  const f = await dbmateFixture({
    "20260101000000_init.sql": dbmateText,
    "20260101000100_next.sql": dbmateText,
  });
  const baseline = {
    migrations: {
      "20260101000000_init.sql": { sha256: f.entries[0].fileSha256 },
    },
  };
  f.setDbmateRows("20260101000000,20260101000100");
  await expect(
    f.runtime.verifyLedger({ currentFiles: f.entries, baseline }),
  ).resolves.toMatchObject({ appliedCandidateCount: 1 });
  f.setDbmateRows("20260101000000");
  await expect(
    f.runtime.verifyLedger({ currentFiles: f.entries, baseline }),
  ).rejects.toThrow(/dbmate's schema_migrations table differs/u);
});

it("refuses an unreadable dbmate file while planning, before any SQL", async () => {
  const f = await dbmateFixture({
    "20260101000000_init.sql": dbmateText,
    "20260101000100_next.sql": "-- migrate:up\nselect 1;\n",
  });
  await expect(
    f.runtime.plan({ formatVersion: 2, migrations: {} }),
  ).rejects.toMatchObject({
    code: "DBMATE_MIGRATION_UNREADABLE",
    message: expect.stringContaining("20260101000100_next.sql"),
  });
  expect(f.runSql).not.toHaveBeenCalled();
});

const golangFixture = (files) => dbmateFixture(files, "golang-migrate");

it("creates golang-migrate's history table beside Rehearsal's ledger", async () => {
  const f = await golangFixture({
    "20260101000000_init.up.sql": "select 1;\n",
  });
  await f.runtime.initialize();
  expect(f.sql.join("\n")).toContain(
    "create table if not exists schema_migrations (version bigint not null primary key, dirty boolean not null);",
  );
});

it("checks golang-migrate's one row against the last applied migration", async () => {
  const f = await golangFixture({
    "20260101000000_init.up.sql": "select 1;\n",
    "20260101000000_init.down.sql": "select 2;\n",
    "20260101000100_next.up.sql": "select 3;\n",
  });
  const baseline = {
    migrations: {
      "20260101000000_init.up.sql": { sha256: f.entries[0].fileSha256 },
    },
  };
  f.setDbmateRows("20260101000100:false");
  await expect(
    f.runtime.verifyLedger({ currentFiles: f.entries, baseline }),
  ).resolves.toMatchObject({ appliedCandidateCount: 1 });
  for (const row of ["20260101000100:true", "20260101000000:false", ""]) {
    f.setDbmateRows(row);
    await expect(
      f.runtime.verifyLedger({ currentFiles: f.entries, baseline }),
    ).rejects.toThrow(/golang-migrate's schema_migrations row differs/u);
  }
});

it("plans only golang-migrate's up files", async () => {
  const f = await golangFixture({
    "20260101000000_init.up.sql": "select 1;\n",
    "20260101000000_init.down.sql": "select 2;\n",
  });
  const plan = await f.runtime.plan({
    formatVersion: 2,
    migrationCutoff: "20260101000000",
    migrations: {
      "20260101000000_init.up.sql": { sha256: f.entries[0].fileSha256 },
    },
  });
  expect(plan.currentFiles.map((file) => file.filename)).toEqual([
    "20260101000000_init.up.sql",
  ]);
});

it("refuses a SQL file golang-migrate would skip while planning, before any SQL", async () => {
  const f = await golangFixture({
    "20260101000000_init.up.sql": "select 1;\n",
    "20260101000100_next.sql": "select 2;\n",
  });
  await expect(
    f.runtime.plan({ formatVersion: 2, migrations: {} }),
  ).rejects.toMatchObject({
    code: "GOLANG_MIGRATE_MIGRATION_UNREADABLE",
    message: expect.stringContaining("20260101000100_next.sql"),
  });
  expect(f.runSql).not.toHaveBeenCalled();
});

const flywayFixture = (files, format = { kind: "flyway" }) =>
  dbmateFixture(files, "flyway", format);

it("creates Flyway's history table beside Rehearsal's ledger", async () => {
  const f = await flywayFixture({ "V20260101000000__init.sql": "select 1;\n" });
  await f.runtime.initialize();
  const sql = f.sql.join("\n");
  expect(sql).toContain("create table flyway_schema_history (installed_rank");
  expect(sql).toContain(
    "add constraint flyway_schema_history_pk primary key (installed_rank)",
  );
});

it("checks Flyway's rows, scripts and checksums against the applied migrations", async () => {
  const f = await flywayFixture({
    "V20260101000000__init.sql": "select 1;\n",
    "V20260101000100__next.sql": "select 2;\n",
  });
  const baseline = {
    migrations: {
      "V20260101000000__init.sql": { sha256: f.entries[0].fileSha256 },
    },
  };
  const row = (version, filename, text) =>
    `${version}:${filename}:${crc32(text.replace(/\n$/u, "")) | 0}:true`;
  const rows = [
    row("20260101000000", "V20260101000000__init.sql", "select 1;\n"),
    row("20260101000100", "V20260101000100__next.sql", "select 2;\n"),
  ];
  f.setDbmateRows(rows.join(","));
  await expect(
    f.runtime.verifyLedger({ currentFiles: f.entries, baseline }),
  ).resolves.toMatchObject({ appliedCandidateCount: 1 });
  for (const wrong of [
    rows[0],
    `${rows[0]},${rows[1].replace(/:true$/u, ":false")}`,
    `${rows[0]},${row("20260101000100", "V20260101000100__next.sql", "select 3;")}`,
  ]) {
    f.setDbmateRows(wrong);
    await expect(
      f.runtime.verifyLedger({ currentFiles: f.entries, baseline }),
    ).rejects.toThrow(/Flyway's flyway_schema_history table differs/u);
  }
});

it("refuses a migration Flyway would refuse while planning, before any SQL", async () => {
  const f = await flywayFixture({
    "V20260101000000__init.sql": "select 1;\n",
    "V20260101000100__next.sql":
      "create table a (id int);\ncreate index concurrently i on a (id);\n",
  });
  await expect(
    f.runtime.plan({ formatVersion: 2, migrations: {} }),
  ).rejects.toMatchObject({
    code: "FLYWAY_MIGRATION_UNREADABLE",
    message: expect.stringContaining("V20260101000100__next.sql"),
  });
  await expect(
    (await flywayFixture({ "R__view.sql": "select 1;\n" })).runtime.plan({
      formatVersion: 2,
      migrations: {},
    }),
  ).rejects.toMatchObject({ code: "FLYWAY_MIGRATION_UNREADABLE" });
  expect(f.runSql).not.toHaveBeenCalled();
});

it("refuses a candidate that would hang under Flyway's transactional lock unless it is off", async () => {
  const files = {
    "V20260101000000__index.sql": "create index concurrently i on a (id);\n",
    "V20260101000100__next.sql": "create index concurrently j on a (id);\n",
  };
  const planned = async (format) => {
    const f = await flywayFixture(files, format);
    const result = await f.runtime
      .plan({
        formatVersion: 2,
        migrationCutoff: "20260101000000",
        migrations: {
          "V20260101000000__index.sql": { sha256: f.entries[0].fileSha256 },
        },
      })
      .catch((error) => error);
    expect(f.runSql).not.toHaveBeenCalled();
    return result;
  };
  // Only the candidate counts: Flyway never runs the applied migration again.
  expect(await planned(undefined)).toMatchObject({
    code: "FLYWAY_TRANSACTIONAL_LOCK_WAIT",
    message: expect.stringMatching(
      /^The Flyway migration V20260101000100__next\.sql runs outside a transaction.*\(line 1\)\.$/u,
    ),
  });
  expect(
    await planned({ kind: "flyway", transactionalLock: true }),
  ).toMatchObject({ code: "FLYWAY_TRANSACTIONAL_LOCK_WAIT" });
  const plan = await planned({ kind: "flyway", transactionalLock: false });
  expect(plan.candidates.map((entry) => entry.filename)).toEqual([
    "V20260101000100__next.sql",
  ]);
});
