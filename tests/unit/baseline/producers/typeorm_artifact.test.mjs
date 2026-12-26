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
