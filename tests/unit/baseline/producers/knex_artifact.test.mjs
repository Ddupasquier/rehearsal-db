import { assertNativeBaselineManifestUnchanged } from "../../../../dist/src/runtime/lifecycle/baseline_identity.mjs";
import { createHash } from "node:crypto";
import { writeFile, readFile, chmod, access } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it } from "vitest";
import {
  knexFixture,
  removeKnexFixture,
} from "../../../helpers/knex_fixture.mjs";
import { createKnexBaseline } from "../../../../dist/src/baseline/producers/knex_builder.mjs";
import { verifyActiveBaseline } from "../../../../dist/src/baseline/artifact.mjs";
import { readConfiguredMigrationSource } from "../../../../dist/src/runtime/migrations/native/native_migration_source.mjs";
import { createCandidateMigrationReceipt } from "../../../../dist/src/runtime/recovery/restore.mjs";
import {
  MARIADB_DEFAULT_SQL_MODE,
  MYSQL_DEFAULT_SQL_MODE,
} from "../../../../dist/src/targets/mysql/mysql_server.mjs";
const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await removeKnexFixture(root);
});
const fixture = async () => {
  const f = await knexFixture();
  roots.push(f.root);
  const loaded = {
    projectRoot: f.root,
    config: { postgresql: { migrationTool: f.tool } },
    paths: {
      migrationDirectory: f.directory,
      artifactDirectory: join(f.root, ".rehearsal"),
    },
  };
  const ledger = [
    {
      id: 1,
      name: "001_initial.cjs",
      batch: 1,
      migration_time: "2026-10-26T12:00:00Z",
    },
    {
      id: 3,
      name: "002_index.cjs",
      batch: 2,
      migration_time: "2026-10-26T12:00:01Z",
    },
  ];
  return { ...f, loaded, ledger };
};
const build = (f, extra = {}) =>
  createKnexBaseline({
    loaded: f.loaded,
    records: (async function* () {
      yield { table: "widgets", row: { id: 1 } };
    })(),
    ledger: f.ledger,
    policyBytes: Buffer.from("{}"),
    cutoff: { kind: "knex", name: "002_index.cjs" },
    expectedTables: ["widgets"],
    assets: [],
    ...extra,
  });
it("creates format5 with byte-exact code/support, native ledger ID gaps and explicit unavailable historical checksums", async () => {
  const f = await fixture();
  await build(f);
  const b = await verifyActiveBaseline({
    artifactRoot: f.loaded.paths.artifactDirectory,
  });
  expect(b.formatVersion).toBe(5);
  await assertNativeBaselineManifestUnchanged({
    artifactRoot: f.loaded.paths.artifactDirectory,
    expected: b,
  });
  expect(b.knexHistory.sourceLedger.map((r) => r.id)).toEqual([1, 3]);
  expect(b.knexHistory.historicalFileChecksums).toBe("unavailable");
  expect(b.nativeMigrations.historicalFileChecksums).toBe("unavailable");
  expect(Object.keys(b.migrations)).toEqual([
    "001_initial.cjs",
    "002_index.cjs",
  ]);
  expect(b.knexHistory.files).toHaveLength(3);
  const source = await readFile(join(f.directory, "support/helper.cjs"));
  expect(
    await readFile(
      join(
        f.loaded.paths.artifactDirectory,
        "generations",
        b.generationId,
        "migrations/support/helper.cjs",
      ),
    ),
  ).toEqual(source);
});
it("keeps the applied migrations and every support file when the ledger stops early, leaving the rest as candidates", async () => {
  const f = await fixture();
  await build(f, {
    ledger: f.ledger.slice(0, 1),
    cutoff: { kind: "knex", name: "001_initial.cjs" },
  });
  const b = await verifyActiveBaseline({
    artifactRoot: f.loaded.paths.artifactDirectory,
  });
  expect(b.formatVersion).toBe(5);
  expect(b.migrationCutoff).toEqual({ kind: "knex", name: "001_initial.cjs" });
  expect(Object.keys(b.migrations)).toEqual(["001_initial.cjs"]);
  expect(b.knexHistory.entries.map((e) => e.filename)).toEqual([
    "001_initial.cjs",
  ]);
  expect(b.knexHistory.files.map((x) => x.filename)).toEqual([
    "001_initial.cjs",
    "support/helper.cjs",
  ]);
  expect(b.nativeMigrations.codeFiles).toEqual(b.knexHistory.files);
  expect(b.nativeMigrations.bundleSha256).toBe(
    createHash("sha256")
      .update(JSON.stringify(b.knexHistory.files))
      .digest("hex"),
  );
  await expect(
    access(
      join(
        f.loaded.paths.artifactDirectory,
        "generations",
        b.generationId,
        "migrations/002_index.cjs",
      ),
    ),
  ).rejects.toThrow();
  const current = await readConfiguredMigrationSource(f.loaded);
  expect(
    createCandidateMigrationReceipt({
      baselineManifest: b,
      currentFiles: current.entries,
      nativeMigrations: current.binding,
    }).candidates.map((e) => e.nativeIdentity),
  ).toEqual([{ kind: "knex", name: "002_index.cjs" }]);
});
it("refuses a cutoff past the ledger's last applied migration, or an empty ledger, before reading records or creating artifacts", async () => {
  const f = await fixture();
  for (const [ledger, message] of [
    [
      f.ledger.slice(0, 1),
      /cutoff must be 001_initial\.cjs, the last migration/,
    ],
    [[], /at least one applied migration/],
  ]) {
    let read = false;
    await expect(
      build(f, {
        ledger,
        records: (async function* () {
          read = true;
          yield { table: "widgets", row: { id: 1 } };
        })(),
      }),
    ).rejects.toThrow(message);
    expect(read).toBe(false);
  }
  await expect(access(f.loaded.paths.artifactDirectory)).rejects.toThrow();
});
it("accepts append with exact native prefix but refuses modified historical support bytes", async () => {
  const f = await fixture();
  await build(f);
  const b = await verifyActiveBaseline({
    artifactRoot: f.loaded.paths.artifactDirectory,
  });
  await writeFile(
    join(f.directory, "003_pending.cjs"),
    "exports.up=async()=>{};exports.down=async()=>{};",
  );
  const current = await readConfiguredMigrationSource(f.loaded);
  expect(
    createCandidateMigrationReceipt({
      baselineManifest: b,
      currentFiles: current.entries,
      nativeMigrations: current.binding,
    }).candidates.map((e) => e.nativeIdentity),
  ).toEqual([{ kind: "knex", name: "003_pending.cjs" }]);
  await writeFile(join(f.directory, "support/helper.cjs"), "modified");
  const changed = await readConfiguredMigrationSource(f.loaded);
  expect(() =>
    createCandidateMigrationReceipt({
      baselineManifest: b,
      currentFiles: changed.entries,
      nativeMigrations: changed.binding,
    }),
  ).toThrow(/support code changed/);
});
it("refuses changed immutable support bytes during active artifact verification", async () => {
  const f = await fixture();
  await build(f);
  const b = await verifyActiveBaseline({
    artifactRoot: f.loaded.paths.artifactDirectory,
  });
  const file = join(
    f.loaded.paths.artifactDirectory,
    "generations",
    b.generationId,
    "migrations/support/helper.cjs",
  );
  await chmod(file, 0o600);
  await writeFile(file, "changed");
  await expect(
    verifyActiveBaseline({ artifactRoot: f.loaded.paths.artifactDirectory }),
  ).rejects.toThrow(/code bundle changed/);
});

/** What the normalized configuration holds for each MySQL-family engine. */
const ENGINE_BLOCKS = {
  mysql: {
    engine: "mysql",
    version: "8.4",
    sqlMode: MYSQL_DEFAULT_SQL_MODE,
    collation: "utf8mb4_0900_ai_ci",
  },
  mariadb: {
    engine: "mariadb",
    version: "11.8",
    sqlMode: MARIADB_DEFAULT_SQL_MODE,
    collation: "utf8mb4_uca1400_ai_ci",
  },
};
const mysqlFixture = async (engine) => {
  const f = await knexFixture({ driver: "mysql2" });
  roots.push(f.root);
  const { version: _version, ...settings } = ENGINE_BLOCKS[engine];
  const loaded = {
    projectRoot: f.root,
    config: {
      postgresql: null,
      mysql: { ...settings, migrationTool: f.tool },
    },
    paths: {
      migrationDirectory: f.directory,
      artifactDirectory: join(f.root, ".rehearsal"),
    },
  };
  // The times as the engine's client prints them for the ledger export.
  const ledger = [
    {
      id: 1,
      name: "001_initial.cjs",
      batch: 1,
      migration_time: "2026-10-26 12:00:00+00",
    },
    {
      id: 3,
      name: "002_index.cjs",
      batch: 2,
      migration_time: "2026-10-26 12:00:01+00",
    },
  ];
  return { ...f, loaded, ledger };
};
it.each(["mysql", "mariadb"])(
  "creates format 10 on %s: the same code and history, bound to mysql2 and the engine",
  async (engine) => {
    const f = await mysqlFixture(engine);
    await build(f);
    const artifactRoot = f.loaded.paths.artifactDirectory;
    const b = await verifyActiveBaseline({ artifactRoot });
    expect(b.formatVersion).toBe(10);
    expect(b.mysql).toEqual(ENGINE_BLOCKS[engine]);
    expect(b.nativeMigrations).toMatchObject({
      kind: "knex",
      version: "3.3.0",
      driver: "mysql2",
      driverVersion: "3.25.0",
      provider: engine,
      historicalFileChecksums: "unavailable",
      ledger: { table: "knex_migrations" },
    });
    expect(b).not.toHaveProperty("migrationFormat");
    expect(b.storageAssets).toEqual({});
    expect(b.files).not.toHaveProperty("production-schema.sql");
    expect(b.migrationCutoff).toEqual({ kind: "knex", name: "002_index.cjs" });
    expect(b.knexHistory.sourceLedger).toEqual(f.ledger);
    expect(Object.keys(b.migrations)).toEqual([
      "001_initial.cjs",
      "002_index.cjs",
    ]);
    expect(b.knexHistory.files).toHaveLength(3);
    expect(b.nativeMigrations.codeFiles).toEqual(b.knexHistory.files);
    await assertNativeBaselineManifestUnchanged({ artifactRoot, expected: b });
    expect(
      await readFile(
        join(
          artifactRoot,
          "generations",
          b.generationId,
          "migrations/support/helper.cjs",
        ),
      ),
    ).toEqual(await readFile(join(f.directory, "support/helper.cjs")));

    await writeFile(
      join(f.directory, "003_pending.cjs"),
      "exports.up=async()=>{};exports.down=async()=>{};",
    );
    const current = await readConfiguredMigrationSource(f.loaded);
    expect(current.binding).toMatchObject({
      driver: "mysql2",
      provider: engine,
    });
    expect(
      createCandidateMigrationReceipt({
        baselineManifest: b,
        currentFiles: current.entries,
        nativeMigrations: current.binding,
      }).candidates.map((e) => e.nativeIdentity),
    ).toEqual([{ kind: "knex", name: "003_pending.cjs" }]);
  },
);
it("does not continue a baseline made for the other engine, or one whose code changed", async () => {
  const f = await mysqlFixture("mysql");
  await build(f);
  const b = await verifyActiveBaseline({
    artifactRoot: f.loaded.paths.artifactDirectory,
  });
  const { version: _version, ...mariadb } = ENGINE_BLOCKS.mariadb;
  const elsewhere = await readConfiguredMigrationSource({
    ...f.loaded,
    config: {
      postgresql: null,
      mysql: { ...mariadb, migrationTool: f.tool },
    },
  });
  expect(elsewhere.binding.provider).toBe("mariadb");
  expect(() =>
    createCandidateMigrationReceipt({
      baselineManifest: b,
      currentFiles: elsewhere.entries,
      nativeMigrations: elsewhere.binding,
    }),
  ).toThrow("Knex tool, provider or isolation policy differs from baseline.");
  await writeFile(join(f.directory, "support/helper.cjs"), "modified");
  const changed = await readConfiguredMigrationSource(f.loaded);
  expect(() =>
    createCandidateMigrationReceipt({
      baselineManifest: b,
      currentFiles: changed.entries,
      nativeMigrations: changed.binding,
    }),
  ).toThrow(/support code changed/);
});
it("refuses Storage assets on a MySQL-family baseline, naming the engine, before any artifact", async () => {
  for (const [engine, label] of [
    ["mysql", "MySQL"],
    ["mariadb", "MariaDB"],
  ]) {
    const f = await mysqlFixture(engine);
    await expect(
      build(f, { assets: [{ bucket: "avatars", path: "a.png" }] }),
    ).rejects.toThrow(
      `Knex baseline requires reviewed ${label} records and native ledger; hosted preparation/Storage are unsupported.`,
    );
    await expect(access(f.loaded.paths.artifactDirectory)).rejects.toThrow();
  }
});
it("refuses a MySQL-family block whose tool is not bound to mysql2", async () => {
  const f = await mysqlFixture("mysql");
  f.loaded.config.mysql.migrationTool = { ...f.tool, driver: "pg" };
  await expect(build(f)).rejects.toThrow(
    "The isolated migration tool and its profile disagree.",
  );
  await expect(access(f.loaded.paths.artifactDirectory)).rejects.toThrow();
});
it("refuses a stored format 10 manifest whose format, engine or binding disagree", async () => {
  const f = await mysqlFixture("mysql");
  await build(f);
  const artifactRoot = f.loaded.paths.artifactDirectory;
  const b = await verifyActiveBaseline({ artifactRoot });
  const path = join(
    artifactRoot,
    "generations",
    b.generationId,
    "baseline-manifest.json",
  );
  const stored = JSON.parse(await readFile(path, "utf8"));
  const { mysql: _engine, ...withoutEngine } = stored;
  await chmod(path, 0o600);
  for (const changed of [
    { ...stored, formatVersion: 9 },
    { ...stored, formatVersion: 5 },
    { ...stored, mysql: ENGINE_BLOCKS.mariadb },
    { ...stored, migrationFormat: { kind: "prisma" } },
    {
      ...stored,
      nativeMigrations: { ...stored.nativeMigrations, provider: "mariadb" },
    },
    withoutEngine,
  ]) {
    await writeFile(path, JSON.stringify(changed));
    await expect(verifyActiveBaseline({ artifactRoot })).rejects.toThrow(
      "Unsupported or inconsistent Rehearsal baseline format.",
    );
  }
  await writeFile(path, JSON.stringify(stored));
  expect((await verifyActiveBaseline({ artifactRoot })).formatVersion).toBe(10);
});
