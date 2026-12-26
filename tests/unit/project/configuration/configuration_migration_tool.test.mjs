import { expect, it } from "vitest";
import { normalizeMigrationTool } from "../../../../dist/src/project/configuration/configuration_migration_tool.mjs";
const selected = () => ({
  kind: "prisma",
  version: "7.10.1",
  packageDirectory: "node_modules/prisma",
});
const knexSelection = () => ({
  kind: "knex",
  version: "3.3.0",
  driver: "pg",
  driverVersion: "8.23.1",
  packageDirectory: "node_modules/knex",
  driverPackageDirectory: "node_modules/pg",
});
it("requires exact explicit isolated Knex pins without a host/config/image override", () => {
  expect(normalizeMigrationTool(knexSelection())).toEqual(knexSelection());
  for (const changed of [
    { version: "^3.3.0" },
    { driver: "postgres" },
    { driverVersion: "8.23.0" },
    { command: "host-command" },
    { image: "unreviewed" },
    { packageDirectory: "notes/private" },
    { packageDirectory: "../foreign" },
    { driverPackageDirectory: undefined },
  ])
    expect(() =>
      normalizeMigrationTool({ ...knexSelection(), ...changed }),
    ).toThrow();
});
it("accepts TypeORM 1.1.4 or 0.3.31 with the pinned pg, and nothing looser", () => {
  const typeorm = (version) => ({
    ...knexSelection(),
    kind: "typeorm",
    version,
    packageDirectory: "node_modules/typeorm",
  });
  for (const version of ["1.1.4", "0.3.31"])
    expect(normalizeMigrationTool(typeorm(version))).toEqual(typeorm(version));
  for (const changed of [
    { version: "1.1.3" },
    { version: "^0.3.31" },
    { version: "0.3.30" },
    { driver: "postgres" },
    { driverVersion: "8.23.0" },
    { dataSource: "src/data-source.ts" },
    { packageDirectory: "notes/private" },
    { packageDirectory: "../foreign" },
  ])
    expect(() =>
      normalizeMigrationTool({ ...typeorm("1.1.4"), ...changed }),
    ).toThrow();
  expect(() =>
    normalizeMigrationTool({ ...typeorm("1.1.4"), version: "0.2.45" }),
  ).toThrow(
    "Isolated TypeORM requires exact TypeORM 1.1.4 or 0.3.31 and pg 8.23.1 / PostgreSQL.",
  );
});
it("leaves native tool support disabled when omitted and requires explicit pinned selection", () => {
  expect(normalizeMigrationTool(undefined)).toBeNull();
  const input = selected();
  const normalized = normalizeMigrationTool(input);
  expect(normalized).toEqual(input);
  expect(Object.isFrozen(normalized)).toBe(true);
  input.version = "8.0.0";
  expect(normalized.version).toBe("7.10.1");
});
it.each([
  null,
  false,
  "prisma",
  [],
  {},
  { kind: "prisma" },
  { kind: "prisma", version: "7.10.1" },
])("refuses incomplete or non-object selection %j", (value) => {
  expect(() => normalizeMigrationTool(value)).toThrow();
});
it.each(["7.10.2", "7", "^7.10.1", "latest", "8.0.0", ""])(
  "refuses an unqualified version %s",
  (version) => {
    expect(() => normalizeMigrationTool({ ...selected(), version })).toThrow();
  },
);
it.each(["drizzle", "Prisma", "postgresql", ""])(
  "refuses unsupported tool kind %s",
  (kind) => {
    expect(() => normalizeMigrationTool({ ...selected(), kind })).toThrow();
  },
);
it.each(["provider", "command", "config", "environment", "allowInstall"])(
  "refuses unknown configuration key %s",
  (key) => {
    expect(() =>
      normalizeMigrationTool({ ...selected(), [key]: "must-not-be-evaluated" }),
    ).toThrow();
  },
);
it.each([
  undefined,
  null,
  "",
  "/absolute/prisma",
  "../prisma",
  "node_modules/../../foreign",
])("refuses unsafe or missing package path %j", (packageDirectory) => {
  expect(() =>
    normalizeMigrationTool({ ...selected(), packageDirectory }),
  ).toThrow();
});
it("accepts an explicit supported project-local package location without deriving or reading it", () => {
  expect(
    normalizeMigrationTool({ ...selected(), packageDirectory: "tools/prisma" }),
  ).toEqual({ ...selected(), packageDirectory: "tools/prisma" });
});

it("requires explicit pinned Drizzle PostgreSQL packages without guessing a driver or paths", () => {
  const tool = {
    kind: "drizzle",
    kitVersion: "0.31.11",
    ormVersion: "0.45.4",
    driver: "pg",
    driverVersion: "8.23.1",
    packageDirectory: "node_modules/drizzle-kit",
    ormPackageDirectory: "node_modules/drizzle-orm",
    driverPackageDirectory: "node_modules/pg",
  };
  expect(normalizeMigrationTool(tool)).toEqual(tool);
  for (const [key, value] of [
    ["kitVersion", "1.0.0-rc"],
    ["ormVersion", "0.44.0"],
    ["driver", "postgres"],
    ["driverVersion", "8.0.0"],
    ["packageDirectory", "../escape"],
    ["ormPackageDirectory", "/absolute"],
    ["driverPackageDirectory", undefined],
  ])
    expect(() => normalizeMigrationTool({ ...tool, [key]: value })).toThrow();
  expect(() =>
    normalizeMigrationTool({ ...tool, config: "drizzle.config.ts" }),
  ).toThrow();
});

it("adds compiled Prisma 8 separately and preserves the exact Prisma 7 selection", () => {
  const tool = {
    kind: "prisma8",
    ormVersion: "8.0.0-rc.25",
    packageDirectory: "node_modules/@prisma/orm-toolchain",
    postgresPackageDirectory: "node_modules/@prisma/orm-postgres",
    contractFile: "src/prisma/contract.json",
  };
  expect(normalizeMigrationTool(tool)).toEqual(tool);
  expect(Object.isFrozen(normalizeMigrationTool(tool))).toBe(true);
  expect(normalizeMigrationTool(selected())).toEqual(selected());
  for (const patch of [
    { ormVersion: "8.0.0" },
    { contractFile: "prisma.config.ts" },
    { contractFile: "../contract.json" },
    { postgresPackageDirectory: "/outside" },
    { command: "execute-project-code" },
  ])
    expect(() => normalizeMigrationTool({ ...tool, ...patch })).toThrow();
});
