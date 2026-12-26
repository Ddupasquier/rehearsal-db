import { mkdir, writeFile, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import {
  TYPEORM_FIXTURE_LEDGER,
  typeormFixture,
  removeTypeormFixture,
} from "../../../../../helpers/typeorm_fixture.mjs";
import {
  TYPEORM_LEDGER_SQL,
  normalizeTypeormMigrationLedger,
  parseTypeormMigrationIdentity,
  readTypeormMigrationInventory,
  verifyTypeormMigrationLedger,
} from "../../../../../../dist/src/runtime/migrations/native/typeorm/typeorm_history.mjs";

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await removeTypeormFixture(root);
});
const fixture = async () => {
  const f = await typeormFixture();
  roots.push(f.root);
  return { ...f, url: pathToFileURL(`${f.directory}/`) };
};
const refused = /TypeORM native history or compiled migration files/;

it("reads compiled modules in timestamp order and hashes their companions and support files without loading them", async () => {
  const f = await fixture(),
    bytes = new Map();
  const inventory = await readTypeormMigrationInventory(f.url, {
    onBytes: (name, content) => bytes.set(name, content),
  });
  expect(inventory.entries.map((x) => x.nativeIdentity)).toEqual([
    { kind: "typeorm", name: "1700000000000-Initial.js" },
    { kind: "typeorm", name: "1700000001000-AddIndex.js" },
  ]);
  expect(inventory.files.map((x) => x.filename)).toEqual([
    "1700000000000-Initial.d.ts",
    "1700000000000-Initial.js",
    "1700000000000-Initial.js.map",
    "1700000001000-AddIndex.js",
    "1700000001000-AddIndex.js.map",
    "support/helper.js",
  ]);
  expect(inventory.entries[0].fileSha256).toBe(
    createHash("sha256")
      .update(bytes.get("1700000000000-Initial.js"))
      .digest("hex"),
  );
  expect(inventory.bundleSha256).toBe(
    createHash("sha256").update(JSON.stringify(inventory.files)).digest("hex"),
  );
  expect(inventory.historicalFileChecksums).toBe("unavailable");
});

it("answers a TypeScript migration folder with the build-first message", async () => {
  const f = await fixture();
  await writeFile(
    join(f.directory, "1700000002000-Later.ts"),
    "export class Later1700000002000 {}",
  );
  await expect(readTypeormMigrationInventory(f.url)).rejects.toThrow(
    "TypeORM migrations are rehearsed from compiled JavaScript. Build your project, then point migrationDirectory at the built migrations (for example dist/migrations); .ts files are not loaded.",
  );
});

it("refuses two modules with one timestamp, unknown top-level files, links and an empty folder", async () => {
  for (const change of [
    (f) =>
      writeFile(join(f.directory, "1700000001000-Other.js"), "exports.x=1;"),
    (f) => writeFile(join(f.directory, "README.md"), "notes"),
    (f) => writeFile(join(f.directory, "1700000003000-Next.json"), "{}"),
    (f) => mkdir(join(f.directory, "node_modules")),
    (f) =>
      symlink(
        join(f.directory, "support/helper.js"),
        join(f.directory, "support/link.js"),
      ),
    async (f) => {
      for (const name of [
        "1700000000000-Initial.js",
        "1700000001000-AddIndex.js",
      ])
        await rm(join(f.directory, name));
    },
  ]) {
    const f = await fixture();
    await change(f);
    await expect(readTypeormMigrationInventory(f.url)).rejects.toThrow(refused);
  }
});

it("accepts a ledger that records the first migrations by timestamp and class name", async () => {
  const f = await fixture();
  const { entries } = await readTypeormMigrationInventory(f.url);
  expect(
    verifyTypeormMigrationLedger({ rows: TYPEORM_FIXTURE_LEDGER, entries }),
  ).toEqual(TYPEORM_FIXTURE_LEDGER);
  expect(
    verifyTypeormMigrationLedger({
      rows: TYPEORM_FIXTURE_LEDGER.slice(0, 1),
      entries,
    }),
  ).toHaveLength(1);
  expect(verifyTypeormMigrationLedger({ rows: [], entries })).toEqual([]);
  expect(TYPEORM_LEDGER_SQL).toContain("from public.migrations order by id");
});

it("refuses ledgers TypeORM would read differently from the reviewed files", async () => {
  const f = await fixture();
  const { entries } = await readTypeormMigrationInventory(f.url);
  const [first, second] = TYPEORM_FIXTURE_LEDGER;
  for (const rows of [
    // Out of order: the newer migration was recorded first.
    [
      { ...second, id: 1 },
      { ...first, id: 2 },
    ],
    // Only the newer one applied, which TypeORM allows and the prefix does not.
    [second],
    // The class name's timestamp differs from the row's.
    [{ ...first, name: "Initial1700000000001" }],
    // More rows than files.
    [
      ...TYPEORM_FIXTURE_LEDGER,
      { id: 3, timestamp: "1700000002000", name: "Later1700000002000" },
    ],
    // Duplicate names, ids that do not increase, extra fields.
    [first, { ...first, id: 2 }],
    [
      { ...first, id: 2 },
      { ...second, id: 2 },
    ],
    [{ ...first, batch: 1 }],
    [{ ...first, timestamp: "01700000000000" }],
  ])
    expect(() => verifyTypeormMigrationLedger({ rows, entries })).toThrow(
      refused,
    );
  expect(() => normalizeTypeormMigrationLedger({})).toThrow(refused);
});

it("names a migration by its compiled file", () => {
  expect(
    parseTypeormMigrationIdentity({
      kind: "typeorm",
      name: "1700000000000-Initial.js",
    }),
  ).toEqual({ kind: "typeorm", name: "1700000000000-Initial.js" });
  for (const value of [
    { kind: "typeorm", name: "Initial1700000000000" },
    { kind: "typeorm", name: "1700000000000-Initial.ts" },
    { kind: "knex", name: "1700000000000-Initial.js" },
    { kind: "typeorm", name: "1700000000000-Initial.js", extra: true },
  ])
    expect(() => parseTypeormMigrationIdentity(value)).toThrow(refused);
});
