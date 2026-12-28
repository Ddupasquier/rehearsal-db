import { describe, expect, it } from "vitest";
import { normalizeRehearsalConfig } from "../../../../dist/src/project/configuration/configuration_normalization.mjs";
import { MYSQL_DEFAULT_SQL_MODE } from "../../../../dist/src/targets/mysql/mysql_server.mjs";

const fixture = () => ({
  schemaVersion: 1,
  project: { name: "mysql-config" },
  runtime: { target: "mysql", projectId: "mysql-test", databasePort: 59436 },
  mysql: { migrationDirectory: "database/migrations" },
  baseline: { sanitizationPolicy: "policy.json" },
  application: {
    startCommand: "node app.mjs",
    proofCommand: "node proof.mjs",
  },
});

describe("MySQL 8.4 configuration", () => {
  it("defaults the database, user and the server settings a baseline records", () => {
    const c = normalizeRehearsalConfig(fixture());
    expect(c.runtime.target).toBe("mysql");
    expect(c.runtime.ports).toEqual({ database: 59436 });
    expect(c.mysql).toEqual({
      engine: "mysql",
      migrationDirectory: "database/migrations",
      runtimeWorkdir: ".rehearsal/runtime",
      database: "app",
      user: "rehearsal",
      sqlMode: MYSQL_DEFAULT_SQL_MODE,
      collation: "utf8mb4_0900_ai_ci",
      bufferPoolMiB: 128,
    });
    expect(c.postgresql).toBeNull();
    expect(c.supabase).toBeNull();
  });

  it("keeps a reviewed sql_mode in upper case and an empty one as empty", () => {
    const c = fixture();
    c.mysql.sqlMode = "strict_all_tables,no_zero_date";
    expect(normalizeRehearsalConfig(c).mysql.sqlMode).toBe(
      "STRICT_ALL_TABLES,NO_ZERO_DATE",
    );
    c.mysql.sqlMode = "";
    expect(normalizeRehearsalConfig(c).mysql.sqlMode).toBe("");
  });

  it.each([
    [{ sqlMode: "STRICT_ALL_TABLES,NOT_A_MODE" }, "doesn't have"],
    [{ sqlMode: "ANSI,ANSI" }, "twice"],
    [{ collation: "latin1_swedish_ci" }, "utf8mb4 collation"],
    [{ bufferPoolMiB: 16 }, "32 to 1024"],
    [{ user: "root" }, "must not be root"],
    [{ user: "App" }, "lowercase MySQL name"],
    [{ database: "mysql" }, "MySQL's own mysql database"],
    [{ database: "information_schema" }, "MySQL's own"],
    [{ image: "mysql:8.4" }, "Unknown"],
  ])("refuses %o", (patch, message) => {
    const c = fixture();
    Object.assign(c.mysql, patch);
    expect(() => normalizeRehearsalConfig(c)).toThrow(message);
  });

  it.each(["supabase", "postgresql", "sqlite"])(
    "refuses a %s section beside the MySQL one",
    (key) => {
      const c = fixture();
      c[key] = {};
      expect(() => normalizeRehearsalConfig(c)).toThrow();
    },
  );

  it.each(["preparation", "runtimePolicy", "identityPolicy"])(
    "refuses PostgreSQL-only %s",
    (key) => {
      const c = fixture();
      c[key] = key === "preparation" ? {} : "policy.json";
      expect(() => normalizeRehearsalConfig(c)).toThrow(
        `config.${key} is not supported by the MySQL target yet.`,
      );
    },
  );

  it.each(["apiPort", "studioPort"])("refuses the Supabase-only %s", (key) => {
    const c = fixture();
    c.runtime[key] = 59437;
    expect(() => normalizeRehearsalConfig(c)).toThrow(`config.runtime.${key}`);
  });

  it("requires a database port, refuses runtime adapters and the COPY cache", () => {
    const withoutPort = fixture();
    delete withoutPort.runtime.databasePort;
    expect(() => normalizeRehearsalConfig(withoutPort)).toThrow();
    const adapter = fixture();
    adapter.application.runtimeAdapter = "adapter.mjs";
    expect(() => normalizeRehearsalConfig(adapter)).toThrow(
      "does not run project runtime adapters",
    );
    const cache = fixture();
    cache.resources = { restoreCache: { enabled: true } };
    expect(() => normalizeRehearsalConfig(cache)).toThrow(
      "config.resources.restoreCache is not supported by the MySQL target yet.",
    );
  });

  const knexTool = () => ({
    kind: "knex",
    version: "3.3.0",
    driver: "mysql2",
    driverVersion: "3.25.0",
    packageDirectory: "node_modules/knex",
    driverPackageDirectory: "node_modules/mysql2",
  });
  const mariadbFixture = () => {
    const { mysql, ...rest } = fixture();
    return {
      ...rest,
      runtime: { ...rest.runtime, target: "mariadb" },
      mariadb: mysql,
    };
  };

  it.each([
    ["mysql", fixture, "1.1.4"],
    ["mariadb", mariadbFixture, "0.3.31"],
  ])(
    "keeps a pinned TypeORM migrationTool in the %s block, beside no migrationFormat",
    (block, make, version) => {
      const typeormTool = () => ({
        ...knexTool(),
        kind: "typeorm",
        version,
        packageDirectory: "node_modules/typeorm",
      });
      const c = make();
      c[block].migrationTool = typeormTool();
      const normalized = normalizeRehearsalConfig(c);
      expect(normalized.mysql.engine).toBe(block);
      expect(normalized.mysql.migrationTool).toEqual(typeormTool());
      expect(Object.isFrozen(normalized.mysql.migrationTool)).toBe(true);
      expect(normalized.mysql).not.toHaveProperty("migrationFormat");
      expect(normalized.postgresql).toBeNull();

      c[block].migrationFormat = { kind: "drizzle" };
      expect(() => normalizeRehearsalConfig(c)).toThrow(
        `config.${block} sets both migrationTool and migrationFormat.`,
      );
      delete c[block].migrationFormat;
      c[block].migrationTool = { ...typeormTool(), driver: "pg" };
      expect(() => normalizeRehearsalConfig(c)).toThrow(
        "Isolated TypeORM requires exact TypeORM 1.1.4 or 0.3.31 and mysql2 3.25.0",
      );
    },
  );

  it.each([
    ["mysql", fixture],
    ["mariadb", mariadbFixture],
  ])(
    "keeps a pinned Knex migrationTool in the %s block, beside no migrationFormat",
    (block, make) => {
      const c = make();
      expect(normalizeRehearsalConfig(c).mysql).not.toHaveProperty(
        "migrationTool",
      );
      c[block].migrationTool = knexTool();
      const normalized = normalizeRehearsalConfig(c);
      expect(normalized.mysql.engine).toBe(block);
      expect(normalized.mysql.migrationTool).toEqual(knexTool());
      expect(Object.isFrozen(normalized.mysql.migrationTool)).toBe(true);
      expect(normalized.mysql).not.toHaveProperty("migrationFormat");
      expect(normalized.postgresql).toBeNull();

      c[block].migrationFormat = { kind: "prisma" };
      expect(() => normalizeRehearsalConfig(c)).toThrow(
        `config.${block} sets both migrationTool and migrationFormat. Keep migrationTool for a pinned tool that Rehearsal runs, or migrationFormat for SQL files Rehearsal applies itself.`,
      );
      delete c[block].migrationFormat;
      c[block].migrationTool = { ...knexTool(), driver: "pg" };
      expect(() => normalizeRehearsalConfig(c)).toThrow(
        "Isolated Knex requires exact Knex 3.3.0 and mysql2 3.25.0",
      );
      c[block].migrationTool = { kind: "prisma" };
      expect(() => normalizeRehearsalConfig(c)).toThrow(
        `Set config.${block}.migrationFormat: { kind: "prisma" } instead.`,
      );
    },
  );

  it("keeps project IDs short enough for the volume name", () => {
    const c = fixture();
    c.runtime.projectId = "a".repeat(52);
    expect(normalizeRehearsalConfig(c).runtime.projectId).toHaveLength(52);
    c.runtime.projectId = "a".repeat(53);
    expect(() => normalizeRehearsalConfig(c)).toThrow(
      "2–52 characters for MySQL",
    );
  });
});
