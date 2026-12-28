import { assertNativeBaselineManifestUnchanged } from "../../../../dist/src/runtime/lifecycle/baseline_identity.mjs";
import { createHash } from "node:crypto";
import { writeFile, readFile, chmod, access } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  TYPEORM_FIXTURE_LEDGER,
  typeormFixture,
  removeTypeormFixture,
} from "../../../helpers/typeorm_fixture.mjs";
import { createIsolatedBaseline } from "../../../../dist/src/baseline/producers/knex_builder.mjs";
import { verifyActiveBaseline } from "../../../../dist/src/baseline/artifact.mjs";
import { readConfiguredMigrationSource } from "../../../../dist/src/runtime/migrations/native/native_migration_source.mjs";
import { createCandidateMigrationReceipt } from "../../../../dist/src/runtime/recovery/restore.mjs";
import {
  MARIADB_DEFAULT_SQL_MODE,
  MYSQL_DEFAULT_SQL_MODE,
} from "../../../../dist/src/targets/mysql/mysql_server.mjs";

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await removeTypeormFixture(root);
});
const fixture = async (options) => {
  const f = await typeormFixture(options);
  roots.push(f.root);
  const loaded = {
    projectRoot: f.root,
    config: { postgresql: { migrationTool: f.tool } },
    paths: {
      migrationDirectory: f.directory,
      artifactDirectory: join(f.root, ".rehearsal"),
    },
  };
  return { ...f, loaded };
};
const cutoff = (name) => ({ kind: "typeorm", name });
const build = (f, extra = {}) =>
  createIsolatedBaseline({
    loaded: f.loaded,
    records: (async function* () {
      yield { table: "widgets", row: { id: 1 } };
    })(),
    ledger: TYPEORM_FIXTURE_LEDGER,
    policyBytes: Buffer.from("{}"),
    cutoff: cutoff("1700000001000-AddIndex.js"),
    expectedTables: ["widgets"],
    assets: [],
    ...extra,
  });
const active = (f) =>
  verifyActiveBaseline({ artifactRoot: f.loaded.paths.artifactDirectory });
const stored = (f, b, name) =>
  join(
    f.loaded.paths.artifactDirectory,
    "generations",
    b.generationId,
    "migrations",
    name,
  );
const candidates = async (f, b) => {
  const current = await readConfiguredMigrationSource(f.loaded);
  return createCandidateMigrationReceipt({
    baselineManifest: b,
    currentFiles: current.entries,
    nativeMigrations: current.binding,
  }).candidates.map((e) => e.nativeIdentity);
};

it("creates format 8 holding the compiled modules, their companions and support files, with checksums marked unavailable", async () => {
  for (const version of ["1.1.4", "0.3.31"]) {
    const f = await fixture({ version });
    await build(f);
    const b = await active(f);
    expect(b.formatVersion).toBe(8);
    expect(b.nativeMigrations).toMatchObject({
      kind: "typeorm",
      version,
      ledger: { schema: "public", table: "migrations" },
      historicalFileChecksums: "unavailable",
    });
    await assertNativeBaselineManifestUnchanged({
      artifactRoot: f.loaded.paths.artifactDirectory,
      expected: b,
    });
    expect(Object.keys(b.migrations)).toEqual([
      "1700000000000-Initial.js",
      "1700000001000-AddIndex.js",
    ]);
    expect(b.typeormHistory.sourceLedger).toEqual(TYPEORM_FIXTURE_LEDGER);
    expect(b.typeormHistory.files).toHaveLength(6);
    expect(b.knexHistory).toBeUndefined();
    expect(
      await readFile(stored(f, b, "1700000000000-Initial.js.map")),
    ).toEqual(
      await readFile(join(f.directory, "1700000000000-Initial.js.map")),
    );
    expect(await readFile(stored(f, b, "support/helper.js"))).toEqual(
      await readFile(join(f.directory, "support/helper.js")),
    );
    expect(await candidates(f, b)).toEqual([]);
  }
});

it("leaves a migration the ledger has not recorded, and its companions, as a candidate", async () => {
  const f = await fixture();
  await build(f, {
    ledger: TYPEORM_FIXTURE_LEDGER.slice(0, 1),
    cutoff: cutoff("1700000000000-Initial.js"),
  });
  const b = await active(f);
  expect(b.migrationCutoff).toEqual(cutoff("1700000000000-Initial.js"));
  expect(b.typeormHistory.files.map((x) => x.filename)).toEqual([
    "1700000000000-Initial.d.ts",
    "1700000000000-Initial.js",
    "1700000000000-Initial.js.map",
    "support/helper.js",
  ]);
  expect(b.nativeMigrations.bundleSha256).toBe(
    createHash("sha256")
      .update(JSON.stringify(b.typeormHistory.files))
      .digest("hex"),
  );
  for (const name of [
    "1700000001000-AddIndex.js",
    "1700000001000-AddIndex.js.map",
  ])
    await expect(access(stored(f, b, name))).rejects.toThrow();
  expect(await candidates(f, b)).toEqual([cutoff("1700000001000-AddIndex.js")]);
});

it("refuses a cutoff the ledger does not end at, or an empty ledger, before reading records", async () => {
  const f = await fixture();
  for (const [ledger, message] of [
    [
      TYPEORM_FIXTURE_LEDGER.slice(0, 1),
      /TypeORM baseline cutoff must be 1700000000000-Initial\.js, the last migration/,
    ],
    [[], /TypeORM baseline requires a ledger that records at least one/],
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

it("accepts a newer migration as a candidate but refuses one older than the baseline's newest, or changed support code", async () => {
  const f = await fixture();
  await build(f);
  const b = await active(f);
  await writeFile(
    join(f.directory, "1700000002000-Later.js"),
    "exports.Later1700000002000=class{async up(){}async down(){}};",
  );
  expect(await candidates(f, b)).toEqual([cutoff("1700000002000-Later.js")]);
  // TypeORM would run an older-timestamp migration out of order; Rehearsal refuses.
  await writeFile(
    join(f.directory, "1700000000500-Between.js"),
    "exports.Between1700000000500=class{async up(){}async down(){}};",
  );
  await expect(candidates(f, b)).rejects.toThrow(
    /TypeORM migration code diverges from the reviewed baseline prefix/,
  );
  const g = await fixture();
  await build(g);
  const c = await active(g);
  await writeFile(join(g.directory, "support/helper.js"), "modified");
  await expect(candidates(g, c)).rejects.toThrow(
    /TypeORM historical support code changed/,
  );
});

it("refuses changed stored companions during active verification", async () => {
  const f = await fixture();
  await build(f);
  const b = await active(f);
  const file = stored(f, b, "1700000000000-Initial.js.map");
  await chmod(file, 0o600);
  await writeFile(file, "changed");
  await expect(active(f)).rejects.toThrow(
    /TypeORM baseline code bundle changed/,
  );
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
const mysqlBlock = (engine, tool) => {
  const { version: _version, ...settings } = ENGINE_BLOCKS[engine];
  return { ...settings, migrationTool: tool };
};
const mysqlFixture = async (engine, options = {}) => {
  const f = await typeormFixture({ ...options, driver: "mysql2" });
  roots.push(f.root);
  const loaded = {
    projectRoot: f.root,
    config: { postgresql: null, mysql: mysqlBlock(engine, f.tool) },
    paths: {
      migrationDirectory: f.directory,
      artifactDirectory: join(f.root, ".rehearsal"),
    },
  };
  return { ...f, loaded };
};

it.each([
  ["mysql", "1.1.4"],
  ["mysql", "0.3.31"],
  ["mariadb", "1.1.4"],
  ["mariadb", "0.3.31"],
])(
  "creates format 11 on %s with TypeORM %s: the same code and history, bound to mysql2 and the engine",
  async (engine, version) => {
    const f = await mysqlFixture(engine, { version });
    await build(f);
    const artifactRoot = f.loaded.paths.artifactDirectory;
    const b = await active(f);
    expect(b.formatVersion).toBe(11);
    expect(b.mysql).toEqual(ENGINE_BLOCKS[engine]);
    expect(b.nativeMigrations).toMatchObject({
      kind: "typeorm",
      version,
      driver: "mysql2",
      driverVersion: "3.25.0",
      provider: engine,
      historicalFileChecksums: "unavailable",
      ledger: { table: "migrations" },
    });
    expect(b).not.toHaveProperty("migrationFormat");
    expect(b.storageAssets).toEqual({});
    expect(b.files).not.toHaveProperty("production-schema.sql");
    expect(b.migrationCutoff).toEqual(cutoff("1700000001000-AddIndex.js"));
    expect(b.typeormHistory.sourceLedger).toEqual(TYPEORM_FIXTURE_LEDGER);
    expect(b.knexHistory).toBeUndefined();
    expect(Object.keys(b.migrations)).toEqual([
      "1700000000000-Initial.js",
      "1700000001000-AddIndex.js",
    ]);
    expect(b.typeormHistory.files).toHaveLength(6);
    expect(b.nativeMigrations.codeFiles).toEqual(b.typeormHistory.files);
    await assertNativeBaselineManifestUnchanged({ artifactRoot, expected: b });
    expect(await readFile(stored(f, b, "support/helper.js"))).toEqual(
      await readFile(join(f.directory, "support/helper.js")),
    );
    expect(
      await readFile(stored(f, b, "1700000000000-Initial.js.map")),
    ).toEqual(
      await readFile(join(f.directory, "1700000000000-Initial.js.map")),
    );
    expect(await candidates(f, b)).toEqual([]);

    await writeFile(
      join(f.directory, "1700000002000-Later.js"),
      "exports.Later1700000002000=class{async up(){}async down(){}};",
    );
    const current = await readConfiguredMigrationSource(f.loaded);
    expect(current.binding).toMatchObject({
      kind: "typeorm",
      version,
      driver: "mysql2",
      provider: engine,
    });
    expect(await candidates(f, b)).toEqual([cutoff("1700000002000-Later.js")]);
  },
);

it("leaves a migration the MySQL ledger has not recorded as a candidate, with its companions", async () => {
  const f = await mysqlFixture("mysql");
  await build(f, {
    ledger: TYPEORM_FIXTURE_LEDGER.slice(0, 1),
    cutoff: cutoff("1700000000000-Initial.js"),
  });
  const b = await active(f);
  expect(b.formatVersion).toBe(11);
  expect(b.typeormHistory.files.map((x) => x.filename)).toEqual([
    "1700000000000-Initial.d.ts",
    "1700000000000-Initial.js",
    "1700000000000-Initial.js.map",
    "support/helper.js",
  ]);
  for (const name of [
    "1700000001000-AddIndex.js",
    "1700000001000-AddIndex.js.map",
  ])
    await expect(access(stored(f, b, name))).rejects.toThrow();
  expect(await candidates(f, b)).toEqual([cutoff("1700000001000-AddIndex.js")]);
});

it("does not continue a baseline made for the other engine, another release or changed code", async () => {
  const f = await mysqlFixture("mysql");
  await build(f);
  const b = await active(f);
  const receipt = (current) =>
    createCandidateMigrationReceipt({
      baselineManifest: b,
      currentFiles: current.entries,
      nativeMigrations: current.binding,
    });
  const elsewhere = await readConfiguredMigrationSource({
    ...f.loaded,
    config: { postgresql: null, mysql: mysqlBlock("mariadb", f.tool) },
  });
  expect(elsewhere.binding.provider).toBe("mariadb");
  expect(() => receipt(elsewhere)).toThrow(
    "TypeORM tool, provider or isolation policy differs from baseline.",
  );
  // The other qualified release is a different tool for the same files.
  const other = await mysqlFixture("mysql", { version: "0.3.31" });
  const otherRelease = await readConfiguredMigrationSource(other.loaded);
  expect(otherRelease.binding.version).toBe("0.3.31");
  expect(() => receipt(otherRelease)).toThrow(
    "TypeORM tool, provider or isolation policy differs from baseline.",
  );
  // So is the same release on PostgreSQL.
  const pg = await fixture();
  const onPostgresql = await readConfiguredMigrationSource(pg.loaded);
  expect(onPostgresql.binding).toMatchObject({
    driver: "pg",
    provider: "postgresql",
  });
  expect(() => receipt(onPostgresql)).toThrow(
    "TypeORM tool, provider or isolation policy differs from baseline.",
  );
  await writeFile(join(f.directory, "support/helper.js"), "modified");
  await expect(candidates(f, b)).rejects.toThrow(
    /TypeORM historical support code changed/,
  );
});

it("refuses Storage assets on a MySQL-family baseline, naming TypeORM and the engine, before any artifact", async () => {
  for (const [engine, label] of [
    ["mysql", "MySQL"],
    ["mariadb", "MariaDB"],
  ]) {
    const f = await mysqlFixture(engine);
    await expect(
      build(f, { assets: [{ bucket: "avatars", path: "a.png" }] }),
    ).rejects.toThrow(
      `TypeORM baseline requires reviewed ${label} records and native ledger; hosted preparation/Storage are unsupported.`,
    );
    await expect(access(f.loaded.paths.artifactDirectory)).rejects.toThrow();
  }
});

it("refuses a MySQL-family block whose TypeORM is not bound to mysql2", async () => {
  const f = await mysqlFixture("mysql");
  f.loaded.config.mysql.migrationTool = { ...f.tool, driver: "pg" };
  await expect(build(f)).rejects.toThrow(
    "The isolated migration tool and its profile disagree.",
  );
  await expect(access(f.loaded.paths.artifactDirectory)).rejects.toThrow();
});

it("refuses a stored format 11 manifest whose format, engine or binding disagree", async () => {
  const f = await mysqlFixture("mysql");
  await build(f);
  const artifactRoot = f.loaded.paths.artifactDirectory;
  const b = await active(f);
  const path = join(
    artifactRoot,
    "generations",
    b.generationId,
    "baseline-manifest.json",
  );
  const manifest = JSON.parse(await readFile(path, "utf8"));
  const { mysql: _engine, ...withoutEngine } = manifest;
  await chmod(path, 0o600);
  for (const changed of [
    { ...manifest, formatVersion: 9 },
    { ...manifest, formatVersion: 10 },
    { ...manifest, formatVersion: 8 },
    { ...manifest, mysql: ENGINE_BLOCKS.mariadb },
    { ...manifest, migrationFormat: { kind: "prisma" } },
    {
      ...manifest,
      nativeMigrations: { ...manifest.nativeMigrations, provider: "mariadb" },
    },
    withoutEngine,
  ]) {
    await writeFile(path, JSON.stringify(changed));
    await expect(verifyActiveBaseline({ artifactRoot })).rejects.toThrow(
      "Unsupported or inconsistent Rehearsal baseline format.",
    );
  }
  await writeFile(path, JSON.stringify(manifest));
  expect((await verifyActiveBaseline({ artifactRoot })).formatVersion).toBe(11);
});
