import {
  chmod,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createAndActivateBaseline,
  createBaselineGenerationId,
  inspectBaselineGenerations,
  verifyActiveBaseline,
} from "../../../dist/src/baseline/artifact.mjs";
import {
  isMysqlBaselineFormat,
  mysqlBaselineFormatFor,
  mysqlBaselineShapeIsConsistent,
  parseMysqlBaselineEngine,
  refuseMysqlBaseline,
  requireMysqlBaselineFor,
} from "../../../dist/src/baseline/mysql_baseline_contract.mjs";
import {
  MARIADB_DEFAULT_SQL_MODE,
  MYSQL_DEFAULT_SQL_MODE,
} from "../../../dist/src/targets/mysql/mysql_server.mjs";

const engine = {
  engine: "mysql",
  version: "8.4",
  sqlMode: MYSQL_DEFAULT_SQL_MODE,
  collation: "utf8mb4_0900_ai_ci",
};
const metadata = {
  migrationCutoff: "20260101000000",
  migrationHistorySha256: "a".repeat(64),
  sanitizationPolicySha256: "b".repeat(64),
};
const roots = [];
const writable = async (path) => {
  await chmod(path, 0o700).catch(() => undefined);
  for (const entry of await readdir(path, { withFileTypes: true }).catch(
    () => [],
  )) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) await writable(child);
    else if (!entry.isSymbolicLink()) await chmod(child, 0o600);
  }
};
const artifactRoot = async () => {
  const parent = await mkdtemp(join(tmpdir(), "rehearsal-mysql-baseline-"));
  roots.push(parent);
  return join(parent, ".rehearsal");
};
const create = (root, extra = {}) =>
  createAndActivateBaseline({
    artifactRoot: root,
    generationId: createBaselineGenerationId(),
    metadata: { ...metadata, mysql: engine, ...extra },
    expectedTables: ["accounts"],
    records: [{ table: "accounts", row: { id: "1" } }],
    migrationFiles: [
      {
        filename: "20260101000000_create_accounts.sql",
        content: "CREATE TABLE accounts (id BIGINT PRIMARY KEY);\n",
      },
    ],
  });

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map(async (root) => {
      await writable(root);
      await rm(root, { recursive: true, force: true });
    }),
  );
});

describe("MySQL baseline format 9", () => {
  it("writes format 9 with the engine block and verifies it", async () => {
    const root = await artifactRoot();
    const manifest = await create(root);
    expect(manifest.formatVersion).toBe(9);
    expect(manifest.mysql).toEqual(engine);
    const active = await verifyActiveBaseline({ artifactRoot: root });
    expect(active.formatVersion).toBe(9);
    const [summary] = await inspectBaselineGenerations({ artifactRoot: root });
    expect(summary).toMatchObject({ formatVersion: 9, active: true });
  });

  it.each([
    ["prisma", "20260101000000_create_accounts.sql"],
    ["drizzle", "0000_create_accounts.sql"],
  ])(
    "holds %s files under the tool's own names and verifies them",
    async (kind, filename) => {
      const root = await artifactRoot();
      const manifest = await createAndActivateBaseline({
        artifactRoot: root,
        generationId: createBaselineGenerationId(),
        metadata: { ...metadata, mysql: engine, migrationFormat: { kind } },
        expectedTables: ["accounts"],
        records: [{ table: "accounts", row: { id: "1" } }],
        migrationFiles: [
          {
            filename,
            content: "CREATE TABLE accounts (id BIGINT PRIMARY KEY);\n",
          },
        ],
      });
      expect(manifest).toMatchObject({
        formatVersion: 9,
        migrationFormat: { kind },
      });
      expect(Object.keys(manifest.migrations)).toEqual([filename]);
      expect(
        (await verifyActiveBaseline({ artifactRoot: root })).migrationFormat,
      ).toEqual({ kind });
    },
  );

  it("refuses a Drizzle tag in a plain SQL baseline", async () => {
    const root = await artifactRoot();
    await expect(
      createAndActivateBaseline({
        artifactRoot: root,
        generationId: createBaselineGenerationId(),
        metadata: { ...metadata, mysql: engine },
        expectedTables: ["accounts"],
        records: [{ table: "accounts", row: { id: "1" } }],
        migrationFiles: [
          { filename: "0000_create_accounts.sql", content: "SELECT 1;\n" },
        ],
      }),
    ).rejects.toThrow(/after its 14-digit version/u);
  });

  it("keeps plain PostgreSQL baselines at format 1", async () => {
    const root = await artifactRoot();
    const manifest = await createAndActivateBaseline({
      artifactRoot: root,
      generationId: createBaselineGenerationId(),
      metadata,
      expectedTables: ["accounts"],
      records: [],
      migrationFiles: [
        { filename: "20260101000000_a.sql", content: "select 1;\n" },
      ],
    });
    expect(manifest.formatVersion).toBe(1);
    expect(manifest.mysql).toBeUndefined();
  });

  it("refuses to write an invalid engine block", async () => {
    const root = await artifactRoot();
    await expect(
      create(root, { mysql: { ...engine, sqlMode: "NOT_A_MODE" } }),
    ).rejects.toThrow(
      "A MySQL or MariaDB baseline carries SQL migrations (plain, Prisma or Drizzle files) or Knex or TypeORM migrations made for its engine, and rows, with a valid engine block.",
    );
  });

  it("refuses a stored manifest whose format and engine block disagree", async () => {
    const root = await artifactRoot();
    const manifest = await create(root);
    const path = join(
      root,
      "generations",
      manifest.generationId,
      "baseline-manifest.json",
    );
    const stored = JSON.parse(await readFile(path, "utf8"));
    await chmod(path, 0o600);
    await writeFile(path, JSON.stringify({ ...stored, formatVersion: 1 }));
    await expect(verifyActiveBaseline({ artifactRoot: root })).rejects.toThrow(
      "Unsupported or inconsistent Rehearsal baseline format.",
    );
    const { mysql: _removed, ...withoutEngine } = stored;
    await writeFile(path, JSON.stringify(withoutEngine));
    await expect(verifyActiveBaseline({ artifactRoot: root })).rejects.toThrow(
      "Unsupported or inconsistent Rehearsal baseline format.",
    );
  });

  it("reads the engine block exactly", () => {
    expect(parseMysqlBaselineEngine(engine)).toEqual(engine);
    for (const value of [
      null,
      { ...engine, version: "8.0" },
      { ...engine, engine: "mariadb" },
      { ...engine, extra: true },
      { ...engine, collation: "latin1_swedish_ci" },
    ])
      expect(() => parseMysqlBaselineEngine(value)).toThrow();
  });

  it("allows no native tool, schema snapshot or Storage assets in format 9", () => {
    const base = {
      formatVersion: 9,
      mysql: engine,
      storageAssets: {},
      files: { "sanitized-data.ndjson": {} },
    };
    expect(mysqlBaselineShapeIsConsistent(base)).toBe(true);
    expect(
      mysqlBaselineShapeIsConsistent({ ...base, nativeMigrations: {} }),
    ).toBe(false);
    expect(
      mysqlBaselineShapeIsConsistent({ ...base, storageAssets: { a: {} } }),
    ).toBe(false);
    expect(
      mysqlBaselineShapeIsConsistent({
        ...base,
        files: { ...base.files, "production-schema.sql": {} },
      }),
    ).toBe(false);
    expect(mysqlBaselineShapeIsConsistent({ formatVersion: 1 })).toBe(true);
  });

  it("is refused by name by the PostgreSQL and Supabase targets", () => {
    expect(() =>
      refuseMysqlBaseline({ formatVersion: 9 }, "PostgreSQL"),
    ).toThrow(
      "The active baseline was made for MySQL; the PostgreSQL target can't restore it.",
    );
    expect(() =>
      refuseMysqlBaseline({ formatVersion: 2 }, "Supabase"),
    ).not.toThrow();
  });
});

describe("MySQL and MariaDB baseline format 10", () => {
  const mariadb = {
    engine: "mariadb",
    version: "11.8",
    sqlMode: MARIADB_DEFAULT_SQL_MODE,
    collation: "utf8mb4_uca1400_ai_ci",
  };
  const knex = (provider) => ({ kind: "knex", driver: "mysql2", provider });
  const base = {
    formatVersion: 10,
    mysql: engine,
    nativeMigrations: knex("mysql"),
    storageAssets: {},
    files: { "sanitized-data.ndjson": {} },
  };

  it("holds Knex migrations bound to mysql2 and to the engine of its own block", () => {
    expect(mysqlBaselineShapeIsConsistent(base)).toBe(true);
    expect(
      mysqlBaselineShapeIsConsistent({
        ...base,
        mysql: mariadb,
        nativeMigrations: knex("mariadb"),
      }),
    ).toBe(true);
    for (const changed of [
      { nativeMigrations: undefined },
      { nativeMigrations: knex("mariadb") },
      { nativeMigrations: knex("postgresql") },
      { nativeMigrations: { ...knex("mysql"), driver: "pg" } },
      { nativeMigrations: { ...knex("mysql"), kind: "typeorm" } },
      { nativeMigrations: [knex("mysql")] },
      { mysql: mariadb },
      { mysql: undefined },
      { mysql: { ...engine, sqlMode: "NOT_A_MODE" } },
      { migrationFormat: { kind: "prisma" } },
      { migrationFormat: { kind: "drizzle" } },
      { migrationFormat: null },
      { storageAssets: { a: {} } },
      { files: { ...base.files, "production-schema.sql": {} } },
    ])
      expect([
        changed,
        mysqlBaselineShapeIsConsistent({ ...base, ...changed }),
      ]).toEqual([changed, false]);
  });

  it("keeps a mysql2 binding out of every other format", () => {
    // SQL files and project code are different baselines on the same engine.
    expect(mysqlBaselineShapeIsConsistent({ ...base, formatVersion: 9 })).toBe(
      false,
    );
    const postgresql = {
      formatVersion: 5,
      nativeMigrations: { kind: "knex", driver: "pg", provider: "postgresql" },
    };
    expect(mysqlBaselineShapeIsConsistent(postgresql)).toBe(true);
    expect(
      mysqlBaselineShapeIsConsistent({
        ...postgresql,
        nativeMigrations: knex("mysql"),
      }),
    ).toBe(false);
    expect(
      mysqlBaselineShapeIsConsistent({ ...postgresql, mysql: engine }),
    ).toBe(false);
  });

  it("is a MySQL-family baseline to every target", () => {
    expect([9, 10, 11].map(isMysqlBaselineFormat)).toEqual([true, true, true]);
    expect(
      [0, 1, 5, 8, 12, "9", "10", "11", "knex", null, undefined].map(
        isMysqlBaselineFormat,
      ),
    ).toEqual(Array(11).fill(false));
    expect(() =>
      refuseMysqlBaseline({ formatVersion: 10, mysql: engine }, "PostgreSQL"),
    ).toThrow(
      "The active baseline was made for MySQL; the PostgreSQL target can't restore it.",
    );
    expect(() =>
      refuseMysqlBaseline({ formatVersion: 10, mysql: mariadb }, "Supabase"),
    ).toThrow(
      "The active baseline was made for MariaDB; the Supabase target can't restore it.",
    );
    expect(
      requireMysqlBaselineFor({ formatVersion: 10, mysql: engine }, "mysql"),
    ).toEqual(engine);
    expect(
      requireMysqlBaselineFor({ formatVersion: 10, mysql: mariadb }, "mariadb"),
    ).toEqual(mariadb);
    expect(() =>
      requireMysqlBaselineFor({ formatVersion: 10, mysql: engine }, "mariadb"),
    ).toThrow(
      "The active baseline was made for MySQL; the MariaDB target can't restore it.",
    );
    expect(() =>
      requireMysqlBaselineFor({ formatVersion: 5 }, "mysql"),
    ).toThrow("The active baseline wasn't made for MySQL.");
  });
});

describe("MySQL and MariaDB baseline format 11", () => {
  const mariadb = {
    engine: "mariadb",
    version: "11.8",
    sqlMode: MARIADB_DEFAULT_SQL_MODE,
    collation: "utf8mb4_uca1400_ai_ci",
  };
  const bound = (kind, provider) => ({ kind, driver: "mysql2", provider });
  const typeorm = (provider) => bound("typeorm", provider);
  const base = {
    formatVersion: 11,
    mysql: engine,
    nativeMigrations: typeorm("mysql"),
    storageAssets: {},
    files: { "sanitized-data.ndjson": {} },
  };

  it("holds TypeORM migrations bound to mysql2 and to the engine of its own block", () => {
    expect(mysqlBaselineShapeIsConsistent(base)).toBe(true);
    expect(
      mysqlBaselineShapeIsConsistent({
        ...base,
        mysql: mariadb,
        nativeMigrations: typeorm("mariadb"),
      }),
    ).toBe(true);
    for (const changed of [
      { nativeMigrations: undefined },
      { nativeMigrations: typeorm("mariadb") },
      { nativeMigrations: typeorm("postgresql") },
      { nativeMigrations: { ...typeorm("mysql"), driver: "pg" } },
      { nativeMigrations: { ...typeorm("mysql"), driver: undefined } },
      // Knex's code is a different baseline on the same engine.
      { nativeMigrations: bound("knex", "mysql") },
      { nativeMigrations: [typeorm("mysql")] },
      { nativeMigrations: null },
      { mysql: mariadb },
      { mysql: undefined },
      { mysql: { ...engine, sqlMode: "NOT_A_MODE" } },
      { migrationFormat: { kind: "prisma" } },
      { migrationFormat: { kind: "drizzle" } },
      { migrationFormat: null },
      { storageAssets: { a: {} } },
      { files: { ...base.files, "production-schema.sql": {} } },
    ])
      expect([
        changed,
        mysqlBaselineShapeIsConsistent({ ...base, ...changed }),
      ]).toEqual([changed, false]);
  });

  it("keeps each tool's binding in its own format", () => {
    for (const [formatVersion, kind, consistent] of [
      [9, "typeorm", false],
      [9, "knex", false],
      [10, "knex", true],
      [10, "typeorm", false],
      [11, "typeorm", true],
      [11, "knex", false],
    ])
      expect([
        formatVersion,
        kind,
        mysqlBaselineShapeIsConsistent({
          ...base,
          formatVersion,
          nativeMigrations: bound(kind, "mysql"),
        }),
      ]).toEqual([formatVersion, kind, consistent]);
    // A PostgreSQL TypeORM baseline never holds a mysql2 binding or an engine block.
    const postgresql = {
      formatVersion: 8,
      nativeMigrations: {
        kind: "typeorm",
        driver: "pg",
        provider: "postgresql",
      },
    };
    expect(mysqlBaselineShapeIsConsistent(postgresql)).toBe(true);
    expect(
      mysqlBaselineShapeIsConsistent({
        ...postgresql,
        nativeMigrations: typeorm("mysql"),
      }),
    ).toBe(false);
    expect(
      mysqlBaselineShapeIsConsistent({ ...postgresql, mysql: engine }),
    ).toBe(false);
  });

  it("names the format for the tool a binding holds", () => {
    expect(["knex", "typeorm", undefined].map(mysqlBaselineFormatFor)).toEqual([
      10, 11, 9,
    ]);
    // Any other name is no isolated tool, so the baseline holds SQL files.
    expect(
      ["prisma", "drizzle", "prisma8", "", "Knex"].map(mysqlBaselineFormatFor),
    ).toEqual(Array(5).fill(9));
  });

  it("is a MySQL-family baseline to every target", () => {
    expect(() =>
      refuseMysqlBaseline({ formatVersion: 11, mysql: engine }, "PostgreSQL"),
    ).toThrow(
      "The active baseline was made for MySQL; the PostgreSQL target can't restore it.",
    );
    expect(() =>
      refuseMysqlBaseline({ formatVersion: 11, mysql: mariadb }, "Supabase"),
    ).toThrow(
      "The active baseline was made for MariaDB; the Supabase target can't restore it.",
    );
    expect(() =>
      refuseMysqlBaseline({ formatVersion: 8 }, "PostgreSQL"),
    ).not.toThrow();
    expect(
      requireMysqlBaselineFor({ formatVersion: 11, mysql: engine }, "mysql"),
    ).toEqual(engine);
    expect(
      requireMysqlBaselineFor({ formatVersion: 11, mysql: mariadb }, "mariadb"),
    ).toEqual(mariadb);
    expect(() =>
      requireMysqlBaselineFor({ formatVersion: 11, mysql: mariadb }, "mysql"),
    ).toThrow(
      "The active baseline was made for MariaDB; the MySQL target can't restore it.",
    );
    expect(() =>
      requireMysqlBaselineFor({ formatVersion: 8 }, "mariadb"),
    ).toThrow("The active baseline wasn't made for MariaDB.");
  });
});
