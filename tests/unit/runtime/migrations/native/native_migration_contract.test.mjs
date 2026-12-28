import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  parseNativeMigrationBinding,
  sameNativeMigrationBinding,
  sameNativeMigrationHistory,
} from "../../../../../dist/src/runtime/migrations/native/native_migration_contract.mjs";
const hash = "a".repeat(64),
  other = "b".repeat(64);
const prisma8 = {
  schemaVersion: 1,
  kind: "prisma8",
  ormVersion: "8.0.0-rc.25",
  provider: "postgresql",
  contractSha256: hash,
  storageHash: hash,
  profileHash: hash,
  historySha256: hash,
  toolchainSha256: hash,
};
const prisma7 = {
  schemaVersion: 1,
  kind: "prisma",
  version: "7.10.1",
  provider: "postgresql",
  lockSha256: hash,
  toolchainSha256: hash,
};
const drizzle = {
  schemaVersion: 1,
  kind: "drizzle",
  kitVersion: "0.31.11",
  ormVersion: "0.45.4",
  driver: "pg",
  driverVersion: "8.23.1",
  journalVersion: "7",
  dialect: "postgresql",
  journalSha256: hash,
  toolchainSha256: hash,
  ledger: { schema: "drizzle", table: "__drizzle_migrations" },
};
describe("Prisma 8 native binding alongside existing producers", () => {
  it.each([prisma8, prisma7, drizzle])(
    "strictly preserves and freezes its family %j",
    (binding) => {
      const result = parseNativeMigrationBinding(binding);
      expect(result).toEqual(binding);
      expect(Object.isFrozen(result)).toBe(true);
      expect(sameNativeMigrationBinding(binding, { ...binding })).toBe(true);
      expect(
        sameNativeMigrationHistory(binding, {
          ...binding,
          toolchainSha256: other,
        }),
      ).toBe(true);
      expect(
        sameNativeMigrationBinding(binding, {
          ...binding,
          toolchainSha256: other,
        }),
      ).toBe(false);
    },
  );
  it.each(["contractSha256", "storageHash", "profileHash", "historySha256"])(
    "binds portable %s without pretending an appended graph matches",
    (key) => {
      expect(
        sameNativeMigrationHistory(prisma8, { ...prisma8, [key]: other }),
      ).toBe(false);
    },
  );
  it("does not confuse existing Prisma with new compiled graph history", () => {
    expect(sameNativeMigrationHistory(prisma7, prisma8)).toBe(false);
    expect(sameNativeMigrationHistory(prisma8, drizzle)).toBe(false);
  });
  it.each([
    { ...prisma8, ormVersion: "8.0.0" },
    { ...prisma8, provider: "sqlite" },
    { ...prisma8, schemaVersion: 2 },
    { ...prisma8, version: "7.10.1" },
    { ...prisma8, storageHash: "empty" },
    { ...prisma8, profileHash: hash.toUpperCase() },
    { ...prisma8, historySha256: `${hash}\n` },
    { ...prisma8, contractSha256: null },
    Object.fromEntries(
      Object.entries(prisma8).filter(([key]) => key !== "toolchainSha256"),
    ),
  ])("refuses unsupported or incomplete bindings %j", (value) => {
    expect(() => parseNativeMigrationBinding(value)).toThrow(
      "invalid or unsupported",
    );
  });
});

const codeFiles = [
  { filename: "001_initial.cjs", fileSha256: hash, bytes: 52 },
  { filename: "support/helper.cjs", fileSha256: other, bytes: 9 },
];
const bundleOf = (files) =>
  createHash("sha256").update(JSON.stringify(files)).digest("hex");
const knexFields = {
  bundleSha256: bundleOf(codeFiles),
  toolchainSha256: hash,
  isolationPolicySha256: other,
  historicalFileChecksums: "unavailable",
  codeFiles,
};
const knexPostgresql = {
  schemaVersion: 1,
  kind: "knex",
  version: "3.3.0",
  driver: "pg",
  driverVersion: "8.23.1",
  provider: "postgresql",
  ...knexFields,
  ledger: { schema: "public", table: "knex_migrations" },
};
const knexOn = (provider) => ({
  schemaVersion: 1,
  kind: "knex",
  version: "3.3.0",
  driver: "mysql2",
  driverVersion: "3.25.0",
  provider,
  ...knexFields,
  ledger: { table: "knex_migrations" },
});
describe("Knex binding on PostgreSQL and on MySQL or MariaDB", () => {
  it.each([knexPostgresql, knexOn("mysql"), knexOn("mariadb")])(
    "keeps and freezes %j in the key order a baseline's digest covers",
    (binding) => {
      // Given in another order, the parsed binding still serializes in its own.
      const shuffled = Object.fromEntries(Object.entries(binding).reverse());
      const result = parseNativeMigrationBinding(shuffled);
      expect(JSON.stringify(result)).toBe(JSON.stringify(binding));
      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.isFrozen(result.ledger)).toBe(true);
      expect(sameNativeMigrationBinding(binding, { ...binding })).toBe(true);
      expect(
        sameNativeMigrationHistory(binding, {
          ...binding,
          toolchainSha256: other,
        }),
      ).toBe(true);
      const grown = [...codeFiles, { ...codeFiles[0], filename: "002_b.cjs" }];
      expect(
        sameNativeMigrationHistory(binding, {
          ...binding,
          codeFiles: grown,
          bundleSha256: bundleOf(grown),
        }),
      ).toBe(false);
    },
  );
  it("tells the same code on another database or driver apart", () => {
    const [pg, mysql, mariadb] = [
      knexPostgresql,
      knexOn("mysql"),
      knexOn("mariadb"),
    ];
    for (const [a, b] of [
      [pg, mysql],
      [pg, mariadb],
      [mysql, mariadb],
    ]) {
      expect(sameNativeMigrationHistory(a, b)).toBe(false);
      expect(sameNativeMigrationHistory(b, a)).toBe(false);
      expect(sameNativeMigrationBinding(a, b)).toBe(false);
    }
  });
  it.each([
    ["pg for MySQL", { ...knexOn("mysql"), driver: "pg" }],
    [
      "pg and its version for MariaDB",
      { ...knexOn("mariadb"), driver: "pg", driverVersion: "8.23.1" },
    ],
    ["mysql2 at pg's version", { ...knexOn("mysql"), driverVersion: "8.23.1" }],
    [
      "mysql2 at another version",
      { ...knexOn("mysql"), driverVersion: "3.25.1" },
    ],
    ["mysql2 for PostgreSQL", { ...knexOn("mysql"), provider: "postgresql" }],
    [
      "mysql2 for PostgreSQL with its ledger",
      {
        ...knexPostgresql,
        driver: "mysql2",
        driverVersion: "3.25.0",
      },
    ],
    ["pg at mysql2's version", { ...knexPostgresql, driverVersion: "3.25.0" }],
    ["another database", { ...knexOn("mysql"), provider: "sqlite" }],
    [
      "a schema in a MySQL ledger",
      {
        ...knexOn("mysql"),
        ledger: { schema: "public", table: "knex_migrations" },
      },
    ],
    [
      "a second key in a MariaDB ledger",
      {
        ...knexOn("mariadb"),
        ledger: { table: "knex_migrations", database: "app" },
      },
    ],
    [
      "no schema in a PostgreSQL ledger",
      { ...knexPostgresql, ledger: { table: "knex_migrations" } },
    ],
    [
      "another ledger table",
      { ...knexOn("mysql"), ledger: { table: "migrations" } },
    ],
    [
      "a ledger that is a list",
      { ...knexOn("mysql"), ledger: ["knex_migrations"] },
    ],
    [
      "a ledger that is a name",
      { ...knexOn("mysql"), ledger: "knex_migrations" },
    ],
    ["no ledger", { ...knexOn("mysql"), ledger: null }],
    ["another Knex", { ...knexOn("mysql"), version: "3.3.1" }],
    ["a key it does not know", { ...knexOn("mysql"), database: "app" }],
  ])("refuses %s", (_name, value) => {
    expect(() => parseNativeMigrationBinding(value)).toThrow(
      "Native Knex binding is invalid or unsupported.",
    );
  });
  it("refuses code files the bundle digest does not cover", () => {
    expect(() =>
      parseNativeMigrationBinding({
        ...knexOn("mysql"),
        bundleSha256: hash,
      }),
    ).toThrow("Knex code bundle binding is inconsistent.");
  });
});

const typeormFiles = [
  { filename: "1700000000000-Initial.js", fileSha256: hash, bytes: 52 },
  { filename: "support/helper.js", fileSha256: other, bytes: 9 },
];
const typeormFields = {
  bundleSha256: bundleOf(typeormFiles),
  toolchainSha256: hash,
  isolationPolicySha256: other,
  historicalFileChecksums: "unavailable",
  codeFiles: typeormFiles,
};
const typeormPostgresql = (version = "1.1.4") => ({
  schemaVersion: 1,
  kind: "typeorm",
  version,
  driver: "pg",
  driverVersion: "8.23.1",
  provider: "postgresql",
  ...typeormFields,
  ledger: { schema: "public", table: "migrations" },
});
const typeormOn = (provider, version = "1.1.4") => ({
  schemaVersion: 1,
  kind: "typeorm",
  version,
  driver: "mysql2",
  driverVersion: "3.25.0",
  provider,
  ...typeormFields,
  ledger: { table: "migrations" },
});
describe("TypeORM binding on PostgreSQL and on MySQL or MariaDB", () => {
  it.each([
    typeormPostgresql(),
    typeormPostgresql("0.3.31"),
    typeormOn("mysql"),
    typeormOn("mysql", "0.3.31"),
    typeormOn("mariadb"),
    typeormOn("mariadb", "0.3.31"),
  ])(
    "keeps and freezes %j in the key order a baseline's digest covers",
    (binding) => {
      const shuffled = Object.fromEntries(Object.entries(binding).reverse());
      const result = parseNativeMigrationBinding(shuffled);
      expect(JSON.stringify(result)).toBe(JSON.stringify(binding));
      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.isFrozen(result.ledger)).toBe(true);
      expect(sameNativeMigrationBinding(binding, { ...binding })).toBe(true);
      expect(
        sameNativeMigrationHistory(binding, {
          ...binding,
          toolchainSha256: other,
        }),
      ).toBe(true);
      const grown = [
        ...typeormFiles.slice(0, 1),
        { ...typeormFiles[0], filename: "1700000001000-AddIndex.js" },
        ...typeormFiles.slice(1),
      ];
      expect(
        sameNativeMigrationHistory(binding, {
          ...binding,
          codeFiles: grown,
          bundleSha256: bundleOf(grown),
        }),
      ).toBe(false);
    },
  );
  it("tells the same code on another database, driver or release apart", () => {
    const [pg, mysql, mariadb] = [
      typeormPostgresql(),
      typeormOn("mysql"),
      typeormOn("mariadb"),
    ];
    for (const [a, b] of [
      [pg, mysql],
      [pg, mariadb],
      [mysql, mariadb],
      [mysql, typeormOn("mysql", "0.3.31")],
      [mariadb, typeormOn("mariadb", "0.3.31")],
    ]) {
      expect(sameNativeMigrationHistory(a, b)).toBe(false);
      expect(sameNativeMigrationHistory(b, a)).toBe(false);
      expect(sameNativeMigrationBinding(a, b)).toBe(false);
    }
    // Never Knex's history, whatever the database.
    expect(sameNativeMigrationHistory(mysql, knexOn("mysql"))).toBe(false);
    expect(sameNativeMigrationHistory(knexOn("mariadb"), mariadb)).toBe(false);
  });
  it.each([
    ["pg for MySQL", { ...typeormOn("mysql"), driver: "pg" }],
    [
      "pg and its version for MariaDB",
      { ...typeormOn("mariadb"), driver: "pg", driverVersion: "8.23.1" },
    ],
    [
      "mysql2 at pg's version",
      { ...typeormOn("mysql"), driverVersion: "8.23.1" },
    ],
    [
      "mysql2 at another version",
      { ...typeormOn("mysql"), driverVersion: "3.25.1" },
    ],
    [
      "mysql2 for PostgreSQL",
      { ...typeormOn("mysql"), provider: "postgresql" },
    ],
    [
      "mysql2 for PostgreSQL with its ledger",
      { ...typeormPostgresql(), driver: "mysql2", driverVersion: "3.25.0" },
    ],
    [
      "pg at mysql2's version",
      { ...typeormPostgresql(), driverVersion: "3.25.0" },
    ],
    ["another database", { ...typeormOn("mysql"), provider: "sqlite" }],
    [
      "a schema in a MySQL ledger",
      {
        ...typeormOn("mysql"),
        ledger: { schema: "public", table: "migrations" },
      },
    ],
    [
      "a second key in a MariaDB ledger",
      {
        ...typeormOn("mariadb"),
        ledger: { table: "migrations", database: "app" },
      },
    ],
    [
      "no schema in a PostgreSQL ledger",
      { ...typeormPostgresql(), ledger: { table: "migrations" } },
    ],
    [
      "Knex's ledger table",
      { ...typeormOn("mysql"), ledger: { table: "knex_migrations" } },
    ],
    [
      "a ledger that is a list",
      { ...typeormOn("mysql"), ledger: ["migrations"] },
    ],
    [
      "a ledger that is a name",
      { ...typeormOn("mysql"), ledger: "migrations" },
    ],
    ["no ledger", { ...typeormOn("mysql"), ledger: null }],
    ["another TypeORM", { ...typeormOn("mysql"), version: "1.1.3" }],
    ["Knex's version", { ...typeormOn("mysql"), version: "3.3.0" }],
    ["a key it does not know", { ...typeormOn("mysql"), database: "app" }],
  ])("refuses %s", (_name, value) => {
    expect(() => parseNativeMigrationBinding(value)).toThrow(
      "Native TypeORM binding is invalid or unsupported.",
    );
  });
  it("refuses code files the bundle digest does not cover", () => {
    expect(() =>
      parseNativeMigrationBinding({
        ...typeormOn("mariadb"),
        bundleSha256: hash,
      }),
    ).toThrow("TypeORM code bundle binding is inconsistent.");
  });
});
