import { describe, expect, it } from "vitest";
import {
  MARIADB_DEFAULT_SQL_MODE,
  MARIADB_ENGINE,
  MARIADB_IMAGE,
  MYSQL_ENGINE,
  MYSQL_IMAGE,
  defaultMysqlServerSettings,
  mysqlApplicationPingArguments,
  mysqlClientArguments,
  mysqlEngine,
  mysqlEnvironmentFile,
  mysqlMaximumProjectIdLength,
  mysqlReadinessArguments,
  mysqlResourceNames,
  mysqlRunArguments,
  mysqlServerArguments,
} from "../../../../dist/src/targets/mysql/mysql_server.mjs";
import {
  applyMysqlPlainSql,
  mysqlHistoryInsertSql,
  mysqlHistoryTable,
  mysqlHistoryTableSql,
} from "../../../../dist/src/targets/mysql/mysql_plain_sql.mjs";
import {
  mysqlForeignKeysSql,
  mysqlSelectRowsSql,
  mysqlTablesSql,
  mysqlValueCodec,
  mysqlValueLiteral,
} from "../../../../dist/src/targets/mysql/mysql_rows.mjs";
import {
  checkMysqlHistory,
  mysqlHistorySql,
  mysqlMigrationFailureMessage,
  mysqlRestorePlanFromPolicy,
} from "../../../../dist/src/targets/mysql/mysql_runtime.mjs";
import {
  parseMysqlBaselineEngine,
  refuseMysqlBaseline,
  requireMysqlBaselineFor,
} from "../../../../dist/src/baseline/mysql_baseline_contract.mjs";
import { normalizeRehearsalConfig } from "../../../../dist/src/project/configuration/configuration_normalization.mjs";
import {
  classifyManagerFailure,
  managerMigrationFailure,
} from "../../../../dist/src/cli/runtime/manager_failure.mjs";
import { readManagerMigrationFailure } from "../../../../dist/src/runtime/migrations/migration_failure.mjs";

const digest = "a".repeat(64);
const mariadbBlock = {
  engine: "mariadb",
  version: "11.8",
  sqlMode: MARIADB_DEFAULT_SQL_MODE,
  collation: "utf8mb4_uca1400_ai_ci",
};
const mysqlBlock = {
  engine: "mysql",
  version: "8.4",
  sqlMode: MYSQL_ENGINE.defaultSqlMode,
  collation: "utf8mb4_0900_ai_ci",
};

describe("MariaDB engine profile", () => {
  it("pins MariaDB 11.8 by digest and keeps the server inert with MariaDB's own options", () => {
    expect(MARIADB_IMAGE).toMatch(/^mariadb:11\.8@sha256:[a-f0-9]{64}$/u);
    expect(mysqlEngine("mariadb")).toBe(MARIADB_ENGINE);
    expect(mysqlEngine("mysql")).toBe(MYSQL_ENGINE);
    const args = mysqlServerArguments(
      defaultMysqlServerSettings(MARIADB_ENGINE),
      MARIADB_ENGINE,
    );
    expect(args).toEqual([
      "--event-scheduler=OFF",
      "--local-infile=0",
      "--secure-file-priv=/docker-entrypoint-initdb.d",
      "--skip-log-bin",
      "--performance-schema=OFF",
      "--innodb-buffer-pool-size=128M",
      "--skip-name-resolve",
      "--default-time-zone=+00:00",
      "--character-set-server=utf8mb4",
      "--collation-server=utf8mb4_uca1400_ai_ci",
      `--sql-mode=${MARIADB_DEFAULT_SQL_MODE}`,
    ]);
    // MySQL's spellings fail MariaDB's startup, and the reverse.
    expect(args).not.toContain("--secure-file-priv=NULL");
    expect(args).not.toContain("--disable-log-bin");
    expect(mysqlServerArguments()).toContain("--secure-file-priv=NULL");
  });

  it("accepts each engine's own sql_mode names and refuses the other's", () => {
    const settings = (sqlMode) => ({
      ...defaultMysqlServerSettings(MARIADB_ENGINE),
      sqlMode,
    });
    expect(
      mysqlServerArguments(
        settings("STRICT_ALL_TABLES,EMPTY_STRING_IS_NULL,NO_AUTO_CREATE_USER"),
        MARIADB_ENGINE,
      ).at(-1),
    ).toBe(
      "--sql-mode=STRICT_ALL_TABLES,EMPTY_STRING_IS_NULL,NO_AUTO_CREATE_USER",
    );
    for (const mode of ["TIME_TRUNCATE_FRACTIONAL", "ORACLE", "MSSQL"])
      expect(() =>
        mysqlServerArguments(settings(mode), MARIADB_ENGINE),
      ).toThrow("MariaDB sql_mode lists a mode MariaDB 11.8 doesn't have.");
    expect(() =>
      mysqlServerArguments({
        ...defaultMysqlServerSettings(),
        sqlMode: "NO_AUTO_CREATE_USER",
      }),
    ).toThrow("MySQL sql_mode lists a mode MySQL 8.4 doesn't have.");
  });

  it("names its own container and volume and keeps project ids within the name limit", () => {
    expect(mysqlMaximumProjectIdLength(MARIADB_ENGINE)).toBe(50);
    expect(mysqlMaximumProjectIdLength(MYSQL_ENGINE)).toBe(52);
    expect(mysqlResourceNames("shop", MARIADB_ENGINE)).toEqual({
      container: "shop-mariadb",
      volume: "shop-mariadb-data",
      label: "com.rehearsal-db.project=shop",
    });
    expect(
      mysqlResourceNames("a".repeat(50), MARIADB_ENGINE).volume,
    ).toHaveLength(63);
    expect(() => mysqlResourceNames("a".repeat(51), MARIADB_ENGINE)).toThrow(
      "MariaDB project id is invalid.",
    );
  });

  it("writes MARIADB_ variables into the env file and nothing MySQL reads", () => {
    const rootPassword = "R".repeat(32);
    const password = "p1".repeat(16);
    const text = mysqlEnvironmentFile(
      { rootPassword, database: "app", user: "rehearsal", password },
      MARIADB_ENGINE,
    );
    expect(text).toBe(
      `MARIADB_ROOT_PASSWORD=${rootPassword}\nMARIADB_DATABASE=app\nMARIADB_USER=rehearsal\nMARIADB_PASSWORD=${password}\n`,
    );
    expect(text).not.toContain("MYSQL_");
  });

  it("runs only the pinned MariaDB image, on loopback, and never pulls", () => {
    const base = {
      projectId: "shop",
      port: 54330,
      environmentFile: "/owned/mariadb.env",
      engine: MARIADB_ENGINE,
    };
    const args = mysqlRunArguments(base);
    expect(args.slice(0, 3)).toEqual(["run", "--detach", "--pull=never"]);
    expect(args).toContain("127.0.0.1:54330:3306");
    expect(args[args.indexOf("--name") + 1]).toBe("shop-mariadb");
    expect(args[args.indexOf("--volume") + 1]).toBe(
      "shop-mariadb-data:/var/lib/mysql",
    );
    expect(args).toContain(MARIADB_IMAGE);
    expect(args).toContain("--skip-log-bin");
    expect(
      mysqlRunArguments({ ...base, image: `mariadb:11.8.10@sha256:${digest}` }),
    ).toContain(`mariadb:11.8.10@sha256:${digest}`);
    for (const image of [
      MYSQL_IMAGE,
      "mariadb:11.8",
      `mariadb:11.4@sha256:${digest}`,
      `mariadb:latest@sha256:${digest}`,
    ])
      expect(() => mysqlRunArguments({ ...base, image })).toThrow(
        "MariaDB image must be mariadb:11.8 pinned by digest.",
      );
    expect(() =>
      mysqlRunArguments({
        ...base,
        engine: MYSQL_ENGINE,
        image: MARIADB_IMAGE,
      }),
    ).toThrow("MySQL image must be mysql:8.4 pinned by digest.");
  });

  it("runs MariaDB's client and admin tool, and keeps a failed statement out of their output", () => {
    const client = mysqlClientArguments({
      container: "shop-mariadb",
      database: "app",
      engine: MARIADB_ENGINE,
    });
    expect(client.slice(0, 5)).toEqual([
      "exec",
      "--interactive",
      "shop-mariadb",
      "sh",
      "-c",
    ]);
    expect(client.at(-1)).toBe(
      'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb --user=root --batch --raw --skip-column-names --default-character-set=utf8mb4 --skip-print-query-on-error --database=app',
    );
    expect(
      mysqlClientArguments({ container: "shop-mysql", database: "app" }).at(-1),
    ).not.toContain("--skip-print-query-on-error");
    // Only MariaDB's client warns on a TCP login whose password is in the environment.
    expect(MARIADB_ENGINE.loopbackClientOptions).toEqual([
      "--skip-ssl-verify-server-cert",
    ]);
    expect(MYSQL_ENGINE.loopbackClientOptions).toEqual([]);
    expect(() =>
      mysqlClientArguments({
        container: "shop-mysql",
        database: "app",
        engine: MARIADB_ENGINE,
      }),
    ).toThrow("MariaDB container name is invalid.");
    expect(mysqlReadinessArguments("shop-mariadb", MARIADB_ENGINE).at(-1)).toBe(
      'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb-admin --user=root --silent ping',
    );
    expect(
      mysqlApplicationPingArguments("shop-mariadb", MARIADB_ENGINE).at(-1),
    ).toBe(
      'MYSQL_PWD="$MARIADB_PASSWORD" exec mariadb-admin --protocol=TCP --host=127.0.0.1 --user="$MARIADB_USER" --silent ping',
    );
  });
});

describe("MariaDB configuration", () => {
  const fixture = () => ({
    schemaVersion: 1,
    project: { name: "mariadb-config" },
    runtime: {
      target: "mariadb",
      projectId: "mariadb-test",
      databasePort: 59436,
    },
    mariadb: { migrationDirectory: "database/migrations" },
    baseline: { sanitizationPolicy: "policy.json" },
    application: {
      startCommand: "node app.mjs",
      proofCommand: "node proof.mjs",
    },
  });

  it("normalizes config.mariadb into the shared block with MariaDB's defaults", () => {
    const c = normalizeRehearsalConfig(fixture());
    expect(c.runtime.target).toBe("mariadb");
    expect(c.runtime.ports).toEqual({ database: 59436 });
    expect(c.mysql).toEqual({
      engine: "mariadb",
      migrationDirectory: "database/migrations",
      runtimeWorkdir: ".rehearsal/runtime",
      database: "app",
      user: "rehearsal",
      sqlMode: MARIADB_DEFAULT_SQL_MODE,
      collation: "utf8mb4_uca1400_ai_ci",
      bufferPoolMiB: 128,
    });
    expect(c.postgresql).toBeNull();
  });

  it("refuses the other engine's block and settings MariaDB doesn't have", () => {
    const mysqlBlockBeside = fixture();
    mysqlBlockBeside.mysql = {};
    expect(() => normalizeRehearsalConfig(mysqlBlockBeside)).toThrow(
      "config.mysql is not allowed for the selected runtime target.",
    );
    const mariadbOnMysql = fixture();
    mariadbOnMysql.runtime.target = "mysql";
    mariadbOnMysql.mysql = { migrationDirectory: "database/migrations" };
    expect(() => normalizeRehearsalConfig(mariadbOnMysql)).toThrow(
      "config.mariadb is not allowed for the selected runtime target.",
    );
    const missing = fixture();
    delete missing.mariadb;
    expect(() => normalizeRehearsalConfig(missing)).toThrow(
      "config.mariadb must be an object.",
    );
    for (const [patch, message] of [
      [
        { sqlMode: "TIME_TRUNCATE_FRACTIONAL" },
        "config.mariadb: MariaDB sql_mode lists a mode MariaDB 11.8 doesn't have.",
      ],
      [{ database: "mysql" }, "MariaDB's own mysql database"],
      [{ user: "App" }, "lowercase MariaDB name"],
      [{ image: MARIADB_IMAGE }, "Unknown"],
    ]) {
      const c = fixture();
      Object.assign(c.mariadb, patch);
      expect(() => normalizeRehearsalConfig(c)).toThrow(message);
    }
    const preparation = fixture();
    preparation.preparation = {};
    expect(() => normalizeRehearsalConfig(preparation)).toThrow(
      "config.preparation is not supported by the MariaDB target yet.",
    );
  });

  it("keeps project IDs short enough for the MariaDB volume name", () => {
    const c = fixture();
    c.runtime.projectId = "a".repeat(50);
    expect(normalizeRehearsalConfig(c).runtime.projectId).toHaveLength(50);
    c.runtime.projectId = "a".repeat(51);
    expect(() => normalizeRehearsalConfig(c)).toThrow(
      "2–50 characters for MariaDB",
    );
  });
});

describe("MariaDB baselines", () => {
  it("reads a MariaDB engine block exactly", () => {
    expect(parseMysqlBaselineEngine(mariadbBlock)).toEqual(mariadbBlock);
    for (const value of [
      { ...mariadbBlock, version: "8.4" },
      { ...mariadbBlock, version: "11.4" },
      { ...mariadbBlock, sqlMode: "TIME_TRUNCATE_FRACTIONAL" },
      { ...mysqlBlock, version: "11.8" },
    ])
      expect(() => parseMysqlBaselineEngine(value)).toThrow();
  });

  it("is restored only by the engine it was made for", () => {
    const mariadb = { formatVersion: 9, mysql: mariadbBlock };
    const mysql = { formatVersion: 9, mysql: mysqlBlock };
    expect(requireMysqlBaselineFor(mariadb, "mariadb")).toEqual(mariadbBlock);
    expect(requireMysqlBaselineFor(mysql, "mysql")).toEqual(mysqlBlock);
    expect(() => requireMysqlBaselineFor(mariadb, "mysql")).toThrow(
      "The active baseline was made for MariaDB; the MySQL target can't restore it.",
    );
    expect(() => requireMysqlBaselineFor(mysql, "mariadb")).toThrow(
      "The active baseline was made for MySQL; the MariaDB target can't restore it.",
    );
    expect(() =>
      requireMysqlBaselineFor({ formatVersion: 1 }, "mariadb"),
    ).toThrow("The active baseline wasn't made for MariaDB.");
    expect(() => refuseMysqlBaseline(mariadb, "PostgreSQL")).toThrow(
      "The active baseline was made for MariaDB; the PostgreSQL target can't restore it.",
    );
  });
});

describe("MariaDB rows", () => {
  const column = (name, dataType, extra = {}) => ({
    name,
    dataType,
    columnType: dataType,
    nullable: true,
    generated: false,
    ...extra,
  });

  it("carries uuid, inet4 and inet6 as their text form", () => {
    for (const dataType of ["uuid", "inet4", "inet6"])
      expect(mysqlValueCodec("t", column("v", dataType))).toBe("typed-text");
    const table = {
      name: "t",
      primaryKey: ["id"],
      columns: [column("id", "bigint"), column("tag", "uuid")],
    };
    expect(mysqlSelectRowsSql(table)).toBe(
      "SELECT JSON_ARRAY(CAST(`id` AS CHAR), CAST(`tag` AS CHAR)) FROM `t` ORDER BY `id`",
    );
    const uuid = "123e4567-e89b-12d3-a456-426614174000";
    expect(
      mysqlValueLiteral("t", column("tag", "uuid"), uuid, 1, "mariadb"),
    ).toBe(`_utf8mb4 X'${Buffer.from(uuid).toString("hex")}'`);
    expect(() =>
      mysqlValueLiteral("t", column("tag", "uuid"), 7, 1, "mariadb"),
    ).toThrow(
      "Record 1 for table t has a value that is not a string in column tag.",
    );
  });

  it("writes JSON as checked text, because MariaDB has no JSON cast", () => {
    const doc = column("doc", "json");
    const value = { a: [1, "é"] };
    const text = `_utf8mb4 X'${Buffer.from(JSON.stringify(value)).toString("hex")}'`;
    expect(mysqlValueLiteral("t", doc, value, 1, "mariadb")).toBe(text);
    expect(mysqlValueLiteral("t", doc, value, 1)).toBe(`CAST(${text} AS JSON)`);
  });

  it("reads foreign keys and JSON columns with MariaDB's catalog", () => {
    const mariadbKeys = mysqlForeignKeysSql("app", "mariadb");
    expect(mariadbKeys).toContain("JSON_EXTRACT(CONCAT('[', GROUP_CONCAT(");
    expect(mariadbKeys).not.toContain("AS JSON)");
    expect(mysqlForeignKeysSql("app")).toContain("AS JSON)");
    expect(mysqlTablesSql("app", "mariadb")).toContain(
      "CONCAT('json_valid(`', REPLACE(c.COLUMN_NAME, '`', '``'), '`)')",
    );
    expect(mysqlTablesSql("app")).not.toContain("json_valid");
  });
});

describe("MariaDB migrations", () => {
  const file = {
    filename: "20260101000000_create.sql",
    version: "20260101000000",
    sql: "CREATE TABLE t (id INT);",
    sha256: digest,
  };

  it("keeps its own history table", () => {
    expect(mysqlHistoryTable("mariadb")).toBe("_rehearsal_mariadb_history");
    expect(mysqlHistoryTableSql("mariadb")).toContain(
      "CREATE TABLE IF NOT EXISTS `_rehearsal_mariadb_history`",
    );
    expect(mysqlHistoryInsertSql(file, MARIADB_ENGINE)).toMatch(
      /^INSERT INTO `_rehearsal_mariadb_history` /u,
    );
    expect(mysqlHistorySql(MARIADB_ENGINE)).toBe(
      "SELECT `filename`, `sha256` FROM `_rehearsal_mariadb_history` ORDER BY `version`;",
    );
    expect(
      mysqlRestorePlanFromPolicy({
        policy: { tables: [] },
        baseline: { tableCounts: {} },
        engine: MARIADB_ENGINE,
      }).ownTables,
    ).toEqual(["_rehearsal_mariadb_history"]);
    expect(() =>
      checkMysqlHistory({
        lines: ["other.sql\tbad"],
        baselineFiles: [],
        candidates: [],
        engine: MARIADB_ENGINE,
      }),
    ).toThrow("The MariaDB sandbox's migration history differs");
  });

  it("names MariaDB when a partly applied migration blocks the next one", async () => {
    await expect(
      applyMysqlPlainSql({
        files: [file],
        run: async () => ({ status: 0, stdout: "", stderr: "" }),
        receipts: {
          read: async () => "20260101000000_create.sql",
          write: async () => undefined,
          clear: async () => undefined,
        },
        engine: MARIADB_ENGINE,
      }),
    ).rejects.toThrow(
      "MariaDB sandbox has a partly applied migration, 20260101000000_create.sql;",
    );
  });

  it("reports a failed candidate in the form the CLI reads, naming MariaDB", () => {
    const output = `Error: ${mysqlMigrationFailureMessage(
      {
        status: "failed",
        applied: [],
        filename: "20260101000200_partial_candidate.sql",
        error: { errorCode: 1146, sqlState: "42S02", line: 2 },
        exit: 1,
        stderrBytes: 95,
        providerError: null,
        partialStateRetained: true,
      },
      "candidate",
      MARIADB_ENGINE,
    )}`;
    expect(output).toContain(
      "The confirmed candidate MariaDB migration failed (",
    );
    expect(
      classifyManagerFailure({
        action: "run",
        output,
        inferredCategory: "internal_failure",
      }),
    ).toBe("migration_candidate_failure");
    expect(readManagerMigrationFailure(output)).toMatchObject({
      provider: "mysql",
      classification: "schema",
      sqlState: "42S02",
    });
    expect(output).toContain(
      "MariaDB error 1146: MariaDB keeps each statement that ran before the error",
    );
    const failure = managerMigrationFailure({
      output,
      action: "run",
      category: "migration_candidate_failure",
      target: "primary",
      candidates: [
        {
          filename: "20260101000200_partial_candidate.sql",
          sha256: digest,
        },
      ],
      debug: false,
    });
    expect(failure.message).toBe(
      "20260101000200_partial_candidate.sql failed at line 2 (migration 1 of 1 for primary). The migration references a table that is unavailable in this schema.",
    );
    expect(failure.suggestions[0]).toContain(
      "MariaDB kept the statements that ran before the error",
    );
  });
});
