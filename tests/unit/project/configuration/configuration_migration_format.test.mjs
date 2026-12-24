import { describe, expect, it } from "vitest";
import { normalizeMigrationFormat } from "../../../../dist/src/project/configuration/configuration_migration_format.mjs";
import { normalizeRehearsalConfig } from "../../../../dist/src/project/configuration/configuration_normalization.mjs";

const input = (postgresql) => ({
  schemaVersion: 1,
  project: { name: "dbmate-format-test" },
  postgresql: { migrationDirectory: "db/migrations", ...postgresql },
  baseline: { sanitizationPolicy: "rehearsal/sanitization-policy.json" },
  application: { startCommand: "npm run dev", proofCommand: "npm test" },
  runtime: { target: "postgresql", databasePort: 58322 },
});

describe("postgresql.migrationFormat", () => {
  it("stays off when omitted and selects dbmate explicitly", () => {
    expect(normalizeMigrationFormat(undefined)).toBeNull();
    expect(
      normalizeRehearsalConfig(input()).postgresql.migrationFormat,
    ).toBeUndefined();
    const normalized = normalizeRehearsalConfig(
      input({ migrationFormat: { kind: "dbmate" } }),
    ).postgresql.migrationFormat;
    expect(normalized).toEqual({ kind: "dbmate" });
    expect(Object.isFrozen(normalized)).toBe(true);
    expect(
      normalizeRehearsalConfig(
        input({ migrationFormat: { kind: "golang-migrate" } }),
      ).postgresql.migrationFormat,
    ).toEqual({ kind: "golang-migrate" });
    expect(
      normalizeRehearsalConfig(input({ migrationFormat: { kind: "flyway" } }))
        .postgresql.migrationFormat,
    ).toEqual({ kind: "flyway" });
  });

  it("keeps Flyway's transactional lock setting for Flyway only", () => {
    for (const transactionalLock of [false, true]) {
      const normalized = normalizeRehearsalConfig(
        input({ migrationFormat: { kind: "flyway", transactionalLock } }),
      ).postgresql.migrationFormat;
      expect(normalized).toEqual({ kind: "flyway", transactionalLock });
      expect(Object.isFrozen(normalized)).toBe(true);
    }
    expect(() =>
      normalizeMigrationFormat({ kind: "flyway", transactionalLock: "false" }),
    ).toThrow(/transactionalLock must be true or false/u);
    for (const kind of ["dbmate", "golang-migrate"])
      expect(() =>
        normalizeMigrationFormat({ kind, transactionalLock: false }),
      ).toThrow(/transactionalLock/u);
  });

  it.each([
    null,
    "dbmate",
    [],
    {},
    { kind: "Dbmate" },
    { kind: "Flyway" },
    { kind: "flyway", locations: ["db/migration"] },
    { kind: "golang_migrate" },
    { kind: "migrate" },
    { kind: "dbmate", migrationsTable: "schema_migrations" },
    { kind: "dbmate", command: "dbmate" },
  ])("refuses %j", (value) => {
    expect(() => normalizeMigrationFormat(value)).toThrow();
    expect(() =>
      normalizeRehearsalConfig(input({ migrationFormat: value })),
    ).toThrow();
  });

  it("refuses a format and a native tool together", () => {
    expect(() =>
      normalizeRehearsalConfig(
        input({
          migrationFormat: { kind: "dbmate" },
          migrationTool: {
            kind: "prisma",
            version: "7.10.1",
            packageDirectory: "node_modules/prisma",
          },
        }),
      ),
    ).toThrow(/both migrationTool and migrationFormat/u);
  });
});
