import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  knexFixture,
  removeKnexFixture,
} from "../../../../helpers/knex_fixture.mjs";
import {
  isIsolatedMigrationTool,
  isIsolatedToolKind,
  isolatedToolForFormat,
  isolatedToolProfile,
} from "../../../../../dist/src/runtime/migrations/native/isolated_migration_tools.mjs";
import { KNEX_LEDGER_SQL } from "../../../../../dist/src/runtime/migrations/native/knex/knex_history.mjs";
import { KNEX_WORKER_POLICY_SHA256 } from "../../../../../dist/src/runtime/migrations/native/knex/knex_isolation_contract.mjs";
import { KNEX_MYSQL_LEDGER_SQL } from "../../../../../dist/src/runtime/migrations/native/knex/knex_mysql_history.mjs";

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await removeKnexFixture(root);
});
const fixture = async (options) => {
  const f = await knexFixture(options);
  roots.push(f.root);
  return f;
};

const MISMATCH = "The isolated migration tool and its profile disagree.";
const hash = "a".repeat(64);
const codeFiles = [
  { filename: "001_initial.cjs", fileSha256: hash, bytes: 52 },
];
const bundleSha256 = createHash("sha256")
  .update(JSON.stringify(codeFiles))
  .digest("hex");
const knexWith = (driver, driverVersion) => ({
  kind: "knex",
  version: "3.3.0",
  driver,
  driverVersion,
  packageDirectory: "node_modules/knex",
  driverPackageDirectory: `node_modules/${driver}`,
});
const pgTool = knexWith("pg", "8.23.1");
const mysqlTool = knexWith("mysql2", "3.25.0");
const typeormTool = { ...pgTool, kind: "typeorm", version: "1.1.4" };

describe("isolated tool profiles, one per tool and database", () => {
  it("gives Knex on MySQL and MariaDB its own ledger query, format and provider", () => {
    const postgresql = isolatedToolProfile("knex");
    expect(isolatedToolProfile("knex", "postgresql")).toBe(postgresql);
    expect(postgresql).toMatchObject({
      provider: "postgresql",
      formatVersion: 5,
      ledgerSql: KNEX_LEDGER_SQL,
      ledgerTable: "public.knex_migrations",
    });
    for (const provider of ["mysql", "mariadb"]) {
      const profile = isolatedToolProfile("knex", provider);
      expect(isolatedToolProfile("knex", provider)).toBe(profile);
      expect(Object.isFrozen(profile)).toBe(true);
      expect(profile).toMatchObject({
        provider,
        formatVersion: 10,
        ledgerSql: KNEX_MYSQL_LEDGER_SQL,
        ledgerTable: "knex_migrations",
      });
      // What reads only a baseline's code and history is the same on each database.
      for (const shared of [
        "kind",
        "label",
        "historyKey",
        "isolationPolicySha256",
        "migrationFile",
        "readInventory",
        "normalizeLedger",
        "verifyLedger",
        "parseIdentity",
        "verifyBaselineHistory",
      ])
        expect([shared, profile[shared]]).toEqual([shared, postgresql[shared]]);
    }
    expect(isolatedToolProfile("knex", "mysql")).not.toBe(
      isolatedToolProfile("knex", "mariadb"),
    );
  });

  it("has no TypeORM profile for MySQL or MariaDB, and none for a database it does not know", () => {
    expect(isolatedToolProfile("typeorm").provider).toBe("postgresql");
    for (const [kind, provider] of [
      ["typeorm", "mysql"],
      ["typeorm", "mariadb"],
      ["knex", "sqlite"],
      ["knex", "supabase"],
    ])
      expect(() => isolatedToolProfile(kind, provider)).toThrow(
        "This isolated migration tool is not qualified for the selected database.",
      );
  });

  it("reads what each database's ledger query prints", () => {
    const rows = [
      {
        id: 1,
        name: "001_initial.cjs",
        batch: 1,
        migration_time: "2026-01-01 00:00:00+00",
      },
    ];
    const printed = `1\t${Buffer.from("001_initial.cjs").toString("hex").toUpperCase()}\t1\t2026-01-01 00:00:00+00\n`;
    expect(
      isolatedToolProfile("knex").ledgerRows(JSON.stringify(rows)),
    ).toEqual(rows);
    expect(isolatedToolProfile("typeorm").ledgerRows("[]")).toEqual([]);
    for (const provider of ["mysql", "mariadb"]) {
      const profile = isolatedToolProfile("knex", provider);
      expect(profile.ledgerRows(printed)).toEqual(rows);
      expect(profile.ledgerRows("")).toEqual([]);
      expect(() => profile.ledgerRows(JSON.stringify(rows))).toThrow(
        "printed something other than its rows",
      );
    }
    expect(() => isolatedToolProfile("knex").ledgerRows(printed)).toThrow();
  });

  it("writes the driver and database into each binding", () => {
    const common = {
      schemaVersion: 1,
      kind: "knex",
      version: "3.3.0",
    };
    const fields = {
      bundleSha256,
      toolchainSha256: hash,
      isolationPolicySha256: KNEX_WORKER_POLICY_SHA256,
      historicalFileChecksums: "unavailable",
      codeFiles,
    };
    expect(
      isolatedToolProfile("knex").binding({
        tool: pgTool,
        codeFiles,
        toolchainSha256: hash,
      }),
    ).toEqual({
      ...common,
      driver: "pg",
      driverVersion: "8.23.1",
      provider: "postgresql",
      ...fields,
      ledger: { schema: "public", table: "knex_migrations" },
    });
    for (const provider of ["mysql", "mariadb"])
      expect(
        isolatedToolProfile("knex", provider).binding({
          tool: mysqlTool,
          codeFiles,
          toolchainSha256: hash,
        }),
      ).toEqual({
        ...common,
        driver: "mysql2",
        driverVersion: "3.25.0",
        provider,
        ...fields,
        ledger: { table: "knex_migrations" },
      });
  });

  it("refuses a tool made for another driver or another profile, before any file is read", () => {
    const bind = (profile, tool) => () =>
      profile.binding({ tool, codeFiles, toolchainSha256: hash });
    const inspect = (profile, tool) => () =>
      profile.inspectToolchain({ projectRoot: "/nowhere", tool });
    for (const provider of ["mysql", "mariadb"]) {
      const profile = isolatedToolProfile("knex", provider);
      for (const tool of [pgTool, typeormTool, { kind: "knex" }]) {
        expect(bind(profile, tool)).toThrow(MISMATCH);
        expect(inspect(profile, tool)).toThrow(MISMATCH);
      }
    }
    for (const tool of [mysqlTool, typeormTool]) {
      expect(bind(isolatedToolProfile("knex"), tool)).toThrow(MISMATCH);
      expect(inspect(isolatedToolProfile("knex"), tool)).toThrow(MISMATCH);
    }
    for (const tool of [pgTool, mysqlTool]) {
      expect(bind(isolatedToolProfile("typeorm"), tool)).toThrow(MISMATCH);
      expect(inspect(isolatedToolProfile("typeorm"), tool)).toThrow(MISMATCH);
    }
  });

  it("inspects each driver's install through its own profile", async () => {
    const mysql2 = await fixture({ driver: "mysql2" });
    const viaMysql = await isolatedToolProfile(
      "knex",
      "mysql",
    ).inspectToolchain({ projectRoot: mysql2.root, tool: mysql2.tool });
    expect(viaMysql.sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(
      await isolatedToolProfile("knex", "mariadb").inspectToolchain({
        projectRoot: mysql2.root,
        tool: mysql2.tool,
      }),
    ).toEqual(viaMysql);
    const pg = await fixture();
    const viaPostgresql = await isolatedToolProfile("knex").inspectToolchain({
      projectRoot: pg.root,
      tool: pg.tool,
    });
    expect(viaPostgresql.sha256).toMatch(/^[a-f0-9]{64}$/u);
    // A PostgreSQL tool that names no driver is still pg.
    const { driver: _driver, ...unnamed } = pg.tool;
    expect(
      await isolatedToolProfile("knex").inspectToolchain({
        projectRoot: pg.root,
        tool: unnamed,
      }),
    ).toEqual(viaPostgresql);
  });

  it("names the tool a baseline format belongs to", () => {
    expect(isolatedToolForFormat(5)).toMatchObject({
      kind: "knex",
      label: "Knex",
      historyKey: "knexHistory",
    });
    expect(isolatedToolForFormat(10)).toMatchObject({
      kind: "knex",
      label: "Knex",
      historyKey: "knexHistory",
    });
    expect(isolatedToolForFormat(8)).toMatchObject({
      kind: "typeorm",
      label: "TypeORM",
      historyKey: "typeormHistory",
    });
    for (const other of [1, 2, 3, 4, 6, 7, 9, 11, "10", "5", null, undefined])
      expect(isolatedToolForFormat(other)).toBeNull();
  });

  it("knows which configured tools are project code", () => {
    for (const tool of [pgTool, typeormTool, mysqlTool])
      expect(isIsolatedMigrationTool(tool)).toBe(true);
    for (const tool of [
      { kind: "prisma" },
      { kind: "drizzle" },
      null,
      undefined,
    ])
      expect(isIsolatedMigrationTool(tool)).toBe(false);
    expect(
      ["knex", "typeorm", "prisma", "", null].map(isIsolatedToolKind),
    ).toEqual([true, true, false, false, false]);
  });
});
